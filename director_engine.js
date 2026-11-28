import {
    doc,
    getDoc,
    setDoc,
    updateDoc,
    deleteDoc,
    collection,
    onSnapshot,
    arrayUnion
} from "https://www.gstatic.com/firebasejs/10.11.0/firebase-firestore.js";

const RTC_CONFIG = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' }
    ]
};

const POSITIONS = ['top-left', 'top-center', 'bottom'];
const AUTO_ALERTS_KEY = 'scorepo-auto-alerts';

export function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[m]));
}

export function getShortCode(name = '') {
    const clean = String(name || '').trim();
    if (!clean) return 'TEA';
    const words = clean.split(/\s+/);
    if (words.length >= 3) return (words[0][0] + words[1][0] + words[2][0]).toUpperCase();
    if (words.length === 2) return (words[0].slice(0, 2) + words[1][0]).toUpperCase();
    return clean.slice(0, 3).toUpperCase();
}

function formatPhaseLabel(status) {
    const map = {
        Pending: 'PRE-MATCH',
        '1H': '1ST HALF',
        HT: 'HALF TIME',
        '2H': '2ND HALF',
        FT: 'FULL TIME',
        ET1: 'ET 1ST HALF',
        'ET HT': 'ET HT',
        ET2: 'ET 2ND HALF',
        PEN: 'PENALTIES',
        FINISHED: 'FULL TIME'
    };
    return map[status] || String(status || 'LIVE').toUpperCase();
}

function generateRandomSessionKey() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const arr = new Uint8Array(24);
    crypto.getRandomValues(arr);
    return Array.from(arr, (b) => chars[b % chars.length]).join('');
}

export function createDirectorEngine({
    db,
    getMatchId,
    getMatchData,
    getMatchSeconds,
    isAuthorizedOrganizer,
    getCurrentUserEmail,
    showToast,
    uiConfirm,
    uiPrompt,
    onSessionReady
}) {
    const myViewerId = 'dir_' + Math.random().toString(36).slice(2, 10);

    let sessionKey = '';
    let started = false;
    let wakeLockObj = null;
    let broadcastChannel = null;
    let compositorRafId = null;

    // WebRTC Viewer Pool
    const viewerPeerConnections = {};
    const viewerUnsubs = {};
    const viewerHandledHostCandidates = {};
    const remoteCameraStreams = {};
    let onlineCameras = {};
    let pendingCameras = {};
    let streamsCollUnsub = null;
    let directorStateUnsub = null;

    // Switcher State
    let activeCamId = '';
    let previewCamId = '';
    let previousCamId = null;
    let transitionMode = 'cut';
    let transitionProgress = 1.0;

    // Canvas Compositor State
    let canvasW = 1280;
    let canvasH = 720;
    const targetFpsInterval = 1000 / 30;
    let lastDrawTime = 0;
    let currentPosIndex = 0;

    // Audio Mixer State
    let audioCtx = null;
    let audioDest = null;
    let audioAnalyser = null;
    let audioFrequencyData = null;
    const audioSources = {};
    let directorMicStream = null;
    let audioMode = 'follow';
    let lockedAudioCamId = '';
    let camMixGainLevel = 0.45;
    let micGainLevel = 1.0;

    // Pinned Cameras Persistence
    const getPinStorageKey = () => `scorepo-pinned-cams-${getMatchId() || 'default'}`;
    function loadPinnedCameras() {
        try {
            const raw = localStorage.getItem(getPinStorageKey());
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
            return [];
        }
    }
    function savePinnedCameras(ids) {
        try {
            localStorage.setItem(getPinStorageKey(), JSON.stringify(ids));
        } catch (_) {}
    }

    // Recording State
    let mediaRecorder = null;
    let recordedChunks = [];
    let recordStartTime = 0;
    let recordTimerInterval = null;

    // Live Alerts State
    let autoAlertsEnabled = localStorage.getItem(AUTO_ALERTS_KEY) !== 'false';
    let activeAlerts = [];
    let lastShownAlertId = null;

    const getBaseOverlayPath = () => {
        const cleanDir = window.location.pathname.replace(/[^/]*$/, '');
        return `${window.location.origin}${cleanDir}broadcast_overlay.html`;
    };

    const getStreamCanvas = () => document.getElementById('director-stream-canvas');
    const getPreviewCanvas = () => document.getElementById('director-preview-canvas');
    const getVideoPool = () => document.getElementById('webrtc-video-pool');

    async function requestScreenWakeLock() {
        try {
            if ('wakeLock' in navigator && !wakeLockObj) {
                wakeLockObj = await navigator.wakeLock.request('screen');
                wakeLockObj.addEventListener('release', () => { wakeLockObj = null; });
            }
        } catch (_) {}
    }

    function ensureAudioContext() {
        if (!audioCtx) {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            audioCtx = new AC();
            audioDest = audioCtx.createMediaStreamDestination();
            audioAnalyser = audioCtx.createAnalyser();
            audioAnalyser.fftSize = 64;
            audioFrequencyData = new Uint8Array(audioAnalyser.frequencyBinCount);
        }
        if (audioCtx && audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => {});
        }
    }

    function attachStreamToAudioMixer(id, stream) {
        if (!stream || stream.getAudioTracks().length === 0) return;
        ensureAudioContext();
        if (!audioCtx || audioSources[id]) return;
        try {
            const src = audioCtx.createMediaStreamSource(stream);
            const gain = audioCtx.createGain();
            gain.gain.value = 0;
            src.connect(gain);
            gain.connect(audioDest);
            gain.connect(audioAnalyser);
            audioSources[id] = { src, gain };
            updateAudioGains();
        } catch (_) {}
    }

    function detachStreamFromAudioMixer(id) {
        if (!audioSources[id]) return;
        try { audioSources[id].src.disconnect(); } catch (_) {}
        try { audioSources[id].gain.disconnect(); } catch (_) {}
        delete audioSources[id];
    }

    function updateAudioGains() {
        if (!audioCtx) return;
        Object.entries(audioSources).forEach(([id, node]) => {
            let targetGain = 0;
            if (audioMode === 'follow' && id === activeCamId) targetGain = 1;
            else if (audioMode === 'locked' && id === lockedAudioCamId) targetGain = 1;
            else if (audioMode === 'director_mic' && id === '_director_mic') targetGain = 1;
            else if (audioMode === 'mix') {
                if (id === '_director_mic') targetGain = micGainLevel;
                else if (id === activeCamId) targetGain = camMixGainLevel;
            }
            node.gain.gain.setTargetAtTime(targetGain, audioCtx.currentTime, 0.05);
        });
    }

    function setMixVolumes(camPercent, micPercent) {
        const c = Math.max(0, Math.min(100, Number(camPercent) || 0));
        const m = Math.max(0, Math.min(100, Number(micPercent) || 0));
        camMixGainLevel = c / 100;
        micGainLevel = m / 100;
        updateAudioGains();
    }

    function updateAudioLockOptions() {
        const sel = document.getElementById('audio-lock-select');
        if (!sel) return;
        const prev = sel.value;
        sel.innerHTML = '<option value="">Lock to Cam...</option>';
        Object.entries(onlineCameras).forEach(([id, data]) => {
            sel.add(new Option(data.name || id, id));
        });
        if (prev && onlineCameras[prev]) sel.value = prev;
    }

    function updateAudioVuMeter() {
        const bars = document.querySelectorAll('#audio-vu-meter .vu-bar');
        if (!bars || bars.length === 0) return;
        if (!audioAnalyser || !audioFrequencyData) {
            bars.forEach((b) => b.classList.remove('lit'));
            return;
        }
        audioAnalyser.getByteFrequencyData(audioFrequencyData);
        let sum = 0;
        for (let i = 0; i < audioFrequencyData.length; i++) sum += audioFrequencyData[i];
        const avg = sum / (audioFrequencyData.length * 255);
        const litCount = Math.round(avg * bars.length * 2.2);
        bars.forEach((b, i) => b.classList.toggle('lit', i < litCount));
    }

    async function ensureSessionKey(forceRotate = false) {
        const matchId = getMatchId();
        if (!matchId || !isAuthorizedOrganizer()) return '';
        const privRef = doc(db, 'matches', matchId, 'private', 'broadcast');
        if (!forceRotate) {
            if (sessionKey) return sessionKey;
            try {
                const snap = await getDoc(privRef);
                if (snap.exists() && snap.data().cameraKey) {
                    sessionKey = snap.data().cameraKey;
                    onSessionReady?.(sessionKey);
                    return sessionKey;
                }
            } catch (e) {
                console.warn('Could not read private/broadcast:', e);
            }
        }
        sessionKey = generateRandomSessionKey();
        await setDoc(privRef, {
            cameraKey: sessionKey,
            rotatedAt: Date.now(),
            rotatedBy: getCurrentUserEmail() || 'organizer'
        }, { merge: true });
        onSessionReady?.(sessionKey);
        return sessionKey;
    }

    function disconnectViewerFromCamera(camId) {
        if (viewerUnsubs[camId]) {
            viewerUnsubs[camId]();
            delete viewerUnsubs[camId];
        }
        if (viewerPeerConnections[camId]) {
            try { viewerPeerConnections[camId].close(); } catch (_) {}
            delete viewerPeerConnections[camId];
        }
        delete viewerHandledHostCandidates[camId];
        delete remoteCameraStreams[camId];
        detachStreamFromAudioMixer(camId);
        document.getElementById(`webrtc-vid-${camId}`)?.remove();
        document.getElementById(`cam-tile-${camId}`)?.remove();
        if (activeCamId === camId) activeCamId = '';
    }

    function teardownSessionSubscriptions() {
        if (streamsCollUnsub) { streamsCollUnsub(); streamsCollUnsub = null; }
        if (directorStateUnsub) { directorStateUnsub(); directorStateUnsub = null; }
        Object.keys(viewerPeerConnections).forEach(disconnectViewerFromCamera);
        onlineCameras = {};
        pendingCameras = {};
        activeCamId = '';
        previewCamId = '';
    }

    async function connectViewerToCamera(camId) {
        const matchId = getMatchId();
        const pool = getVideoPool();
        if (!matchId || !sessionKey || !pool || viewerPeerConnections[camId]) return;

        const pc = new RTCPeerConnection(RTC_CONFIG);
        viewerPeerConnections[camId] = pc;
        viewerHandledHostCandidates[camId] = new Set();

        let videoEl = document.getElementById(`webrtc-vid-${camId}`);
        if (!videoEl) {
            videoEl = document.createElement('video');
            videoEl.id = `webrtc-vid-${camId}`;
            videoEl.autoplay = true;
            videoEl.playsInline = true;
            videoEl.muted = true;
            pool.appendChild(videoEl);
        }

        pc.ontrack = (event) => {
            if (event.streams && event.streams[0]) {
                videoEl.srcObject = event.streams[0];
                remoteCameraStreams[camId] = event.streams[0];
                attachStreamToAudioMixer(camId, event.streams[0]);
                renderDirectorCameraGrid();
                if (!activeCamId) setActiveCamera(camId, true);
            }
        };

        const viewerDocRef = doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'cams', camId, 'viewers', myViewerId);
        pc.onicecandidate = (event) => {
            if (event.candidate) {
                updateDoc(viewerDocRef, {
                    viewerCandidates: arrayUnion(event.candidate.toJSON())
                }).catch(() => {});
            }
        };

        await setDoc(viewerDocRef, {
            viewerId: myViewerId,
            role: 'director',
            request: true,
            viewerCandidates: [],
            createdAt: Date.now()
        });

        viewerUnsubs[camId] = onSnapshot(viewerDocRef, async (snap) => {
            if (!snap.exists()) return;
            const data = snap.data();

            if (data.offer && pc.signalingState === 'stable' && !pc.currentRemoteDescription) {
                try {
                    await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
                    const answer = await pc.createAnswer();
                    await pc.setLocalDescription(answer);
                    await updateDoc(viewerDocRef, {
                        answer: { type: answer.type, sdp: answer.sdp }
                    });
                } catch (e) {
                    console.warn(`Viewer answer error for ${camId}:`, e);
                }
            }

            if (Array.isArray(data.hostCandidates) && pc.remoteDescription) {
                const seen = viewerHandledHostCandidates[camId];
                for (const c of data.hostCandidates) {
                    const key = c.candidate || JSON.stringify(c);
                    if (!seen.has(key)) {
                        seen.add(key);
                        try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch (_) {}
                    }
                }
            }
        });

        window.addEventListener('beforeunload', () => {
            deleteDoc(viewerDocRef).catch(() => {});
        }, { once: true });
    }

    function renderPendingLobby() {
        const lobby = document.getElementById('pending-cameras-lobby');
        const list = document.getElementById('pending-cameras-list');
        const countEl = document.getElementById('pending-cam-count');
        const tabBadge = document.getElementById('tab-broadcast-badge');
        const ids = Object.keys(pendingCameras);

        if (countEl) countEl.innerText = ids.length;
        if (tabBadge) {
            tabBadge.innerText = ids.length;
            tabBadge.style.display = ids.length > 0 ? 'inline-flex' : 'none';
        }
        if (!lobby || !list) return;

        lobby.classList.toggle('has-pending', ids.length > 0);
        if (ids.length === 0) {
            list.innerHTML = '';
            return;
        }

        list.innerHTML = ids.map((camId) => {
            const cam = pendingCameras[camId];
            return `
                <div class="pending-cam-item">
                    <div class="pending-cam-meta">
                        <strong>${escapeHtml(cam.name || camId)}</strong>
                        <span>${escapeHtml(cam.resolution || '720p')}</span>
                    </div>
                    <div class="pending-cam-actions">
                        <button type="button" class="ctrl-btn ctrl-btn-primary" onclick="approvePendingCamera('${escapeHtml(camId)}')">Accept</button>
                        <button type="button" class="ctrl-btn ctrl-btn-danger" onclick="rejectOrKickCamera('${escapeHtml(camId)}')">Reject</button>
                    </div>
                </div>
            `;
        }).join('');
    }

    function togglePinCamera(camId) {
        if (!camId) return;
        const pinned = loadPinnedCameras();
        const idx = pinned.indexOf(camId);
        if (idx === -1) {
            pinned.push(camId);
            savePinnedCameras(pinned);
            showToast(`${onlineCameras[camId]?.name || 'Camera'} pinned to first slot.`, 'success');
        } else {
            pinned.splice(idx, 1);
            savePinnedCameras(pinned);
            showToast(`${onlineCameras[camId]?.name || 'Camera'} unpinned.`, 'success');
        }
        renderDirectorCameraGrid();
    }

    function renderDirectorCameraGrid() {
        const grid = document.getElementById('director-camera-grid');
        if (!grid) return;

        const rawCamIds = Object.keys(onlineCameras);
        const pinnedList = loadPinnedCameras();
        const camIds = [...rawCamIds].sort((a, b) => {
            const idxA = pinnedList.indexOf(a);
            const idxB = pinnedList.indexOf(b);
            if (idxA !== -1 && idxB !== -1) return idxA - idxB;
            if (idxA !== -1) return -1;
            if (idxB !== -1) return 1;
            return 0;
        });

        const countEl = document.getElementById('connected-cam-count');
        if (countEl) countEl.innerText = `${camIds.length} Approved Camera${camIds.length === 1 ? '' : 's'}`;

        if (camIds.length === 0) {
            grid.innerHTML = `
                <div class="cam-grid-empty">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="width:28px;height:28px;">
                        <path d="M23 7l-7 5 7 5V7z"></path>
                        <rect x="1" y="5" width="15" height="14" rx="2"></rect>
                    </svg>
                    <strong>No approved cameras connected</strong>
                    <p>Share the secret Fan Camera Link or QR code under Staff &amp; Links, or tap This Device Cam to stream directly.</p>
                    <button type="button" class="ctrl-btn" onclick="openStaffLinksTab()">Open Staff &amp; Links</button>
                </div>
            `;
            return;
        }

        Array.from(grid.children).forEach((el) => {
            if (!el.id || !el.id.startsWith('cam-tile-')) el.remove();
        });

        camIds.forEach((camId) => {
            const camData = onlineCameras[camId];
            let tile = document.getElementById(`cam-tile-${camId}`);
            const isActive = camId === activeCamId;
            const isPreview = camId === previewCamId;
            const isPinned = pinnedList.includes(camId);

            if (!tile) {
                tile = document.createElement('div');
                tile.id = `cam-tile-${camId}`;
            }
            grid.appendChild(tile);

            tile.className = `camera-tile ${isActive ? 'is-active' : ''} ${isPreview ? 'is-preview' : ''} ${isPinned ? 'is-pinned' : ''}`;
            tile.innerHTML = `
                <div class="cam-tile-video-container" onclick="setActiveCamera('${escapeHtml(camId)}', true)">
                    <video class="cam-tile-video" id="thumb-video-${escapeHtml(camId)}" autoplay playsinline muted></video>
                    <div class="cam-tile-overlay-top">
                        <span class="cam-name-pill">${escapeHtml(camData.name || camId)}</span>
                        <div style="display:flex; gap:4px; align-items:center;">
                            ${isPinned ? '<span class="cam-pin-badge">PINNED</span>' : ''}
                            <span class="cam-tally-pill">${isActive ? 'ON AIR' : (isPreview ? 'PREVIEW' : 'READY')}</span>
                        </div>
                    </div>
                </div>
                <div class="cam-tile-controls">
                    <button type="button" class="cam-tile-btn btn-take" onclick="setActiveCamera('${escapeHtml(camId)}', true)">
                        ${isActive ? 'ON AIR' : 'TAKE'}
                    </button>
                    <button type="button" class="cam-tile-btn btn-pin ${isPinned ? 'is-pinned' : ''}" onclick="togglePinCamera('${escapeHtml(camId)}')" title="${isPinned ? 'Unpin camera' : 'Pin camera first'}">
                        ${isPinned ? 'Pinned' : 'Pin'}
                    </button>
                    <button type="button" class="cam-tile-btn btn-kick" onclick="rejectOrKickCamera('${escapeHtml(camId)}')" title="Remove Camera">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;">
                            <line x1="18" y1="6" x2="6" y2="18"></line>
                            <line x1="6" y1="6" x2="18" y2="18"></line>
                        </svg>
                    </button>
                </div>
            `;

            const thumbVid = document.getElementById(`thumb-video-${camId}`);
            if (thumbVid && remoteCameraStreams[camId] && thumbVid.srcObject !== remoteCameraStreams[camId]) {
                thumbVid.srcObject = remoteCameraStreams[camId];
            }
        });
    }

    function subscribeToBroadcastSession() {
        const matchId = getMatchId();
        if (!matchId || !sessionKey || !isAuthorizedOrganizer()) return;
        teardownSessionSubscriptions();

        const camsColl = collection(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'cams');
        streamsCollUnsub = onSnapshot(camsColl, (snapshot) => {
            const nextOnline = {};
            const nextPending = {};

            snapshot.forEach((docSnap) => {
                const camId = docSnap.id;
                const data = docSnap.data();
                if (data.status !== 'online' || data.kicked || data.approvalStatus === 'rejected') {
                    disconnectViewerFromCamera(camId);
                    return;
                }
                if (data.approvalStatus === 'pending') {
                    nextPending[camId] = data;
                    disconnectViewerFromCamera(camId);
                } else if (data.approvalStatus === 'approved') {
                    nextOnline[camId] = data;
                    connectViewerToCamera(camId);
                }
            });

            Object.keys(onlineCameras).forEach((k) => {
                if (k === 'cam_director_pc' || k === 'cam_screenshare') {
                    nextOnline[k] = onlineCameras[k];
                }
            });

            onlineCameras = nextOnline;
            pendingCameras = nextPending;

            renderPendingLobby();
            renderDirectorCameraGrid();
            updateAudioLockOptions();
        }, (err) => {
            console.warn('Broadcast session stream error:', err.message);
            showToast('Broadcast session rotated or unavailable.', 'warning');
        });

        directorStateUnsub = onSnapshot(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'meta', 'director_state'), (snap) => {
            if (!snap.exists()) return;
            const d = snap.data();
            if (d.activeCamId && d.activeCamId !== activeCamId) {
                setActiveCamera(d.activeCamId, false);
            }
            if (d.liveAlert?.id) {
                lastShownAlertId = d.liveAlert.id;
            }
        }, (err) => {
            console.warn('Director state listener error:', err.message);
        });
    }

    function setActiveCamera(camId, broadcast = true) {
        ensureAudioContext();
        if (camId !== activeCamId) {
            previousCamId = activeCamId;
            activeCamId = camId;
            transitionProgress = transitionMode === 'dissolve' ? 0.0 : 1.0;
        }

        const camData = onlineCameras[camId];
        const name = camData?.name || camId || 'Standby';
        const activeLabel = document.getElementById('program-active-name');
        const tallyLabel = document.getElementById('program-tally-label');
        if (activeLabel) activeLabel.innerText = `Active: ${name}`;
        if (tallyLabel) tallyLabel.innerText = camId ? `ON AIR: ${name}` : 'STANDBY';

        renderDirectorCameraGrid();
        updateAudioGains();

        const matchId = getMatchId();
        if (broadcast && isAuthorizedOrganizer()) {
            broadcastChannel?.postMessage({ type: 'SWITCH_ACTIVE_CAM', camId });
            if (matchId && sessionKey) {
                setDoc(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'meta', 'director_state'), {
                    activeCamId: camId,
                    updatedAt: Date.now()
                }, { merge: true }).catch(() => {});

                Object.keys(onlineCameras).forEach((id) => {
                    if (id === 'cam_director_pc' || id === 'cam_screenshare') return;
                    updateDoc(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'cams', id), {
                        onAir: id === camId
                    }).catch(() => {});
                });
            }
        }

        if (broadcast) showToast(`Live program switched to ${name}`, 'success');
    }

    async function approvePendingCamera(camId) {
        const matchId = getMatchId();
        if (!matchId || !sessionKey || !isAuthorizedOrganizer()) return;
        try {
            await updateDoc(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'cams', camId), {
                approvalStatus: 'approved',
                updatedAt: Date.now()
            });
            showToast('Camera approved and added to switcher.', 'success');
        } catch (e) {
            showToast('Approve failed: ' + e.message, 'error');
        }
    }

    async function rejectOrKickCamera(camId) {
        const matchId = getMatchId();
        if (!matchId || !sessionKey || !isAuthorizedOrganizer()) return;
        if (camId === 'cam_director_pc' || camId === 'cam_screenshare') {
            if (remoteCameraStreams[camId]) {
                remoteCameraStreams[camId].getTracks().forEach((t) => t.stop());
            }
            delete onlineCameras[camId];
            delete remoteCameraStreams[camId];
            detachStreamFromAudioMixer(camId);
            document.getElementById(`webrtc-vid-${camId}`)?.remove();
            document.getElementById(`cam-tile-${camId}`)?.remove();
            if (activeCamId === camId) activeCamId = '';
            renderDirectorCameraGrid();
            updateAudioLockOptions();
            return;
        }
        try {
            await updateDoc(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'cams', camId), {
                approvalStatus: 'rejected',
                kicked: true,
                onAir: false,
                status: 'offline'
            });
            disconnectViewerFromCamera(camId);
            renderDirectorCameraGrid();
            updateAudioLockOptions();
            showToast('Camera removed from broadcast.', 'warning');
        } catch (e) {
            showToast('Remove failed: ' + e.message, 'error');
        }
    }

    function setTransitionMode(mode) {
        transitionMode = mode === 'dissolve' ? 'dissolve' : 'cut';
        document.getElementById('btn-trans-cut')?.classList.toggle('is-active', transitionMode === 'cut');
        document.getElementById('btn-trans-fade')?.classList.toggle('is-active', transitionMode === 'dissolve');
        showToast(`Transition mode: ${transitionMode.toUpperCase()}`, 'success');
    }

    async function addLocalDirectorWebcam() {
        if (!isAuthorizedOrganizer()) return;
        ensureAudioContext();
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: true });
            const camId = 'cam_director_pc';
            remoteCameraStreams[camId] = stream;
            onlineCameras[camId] = { camId, name: 'This Device Cam', status: 'online', approvalStatus: 'approved' };
            attachStreamToAudioMixer(camId, stream);

            const pool = getVideoPool();
            let videoEl = document.getElementById(`webrtc-vid-${camId}`);
            if (!videoEl && pool) {
                videoEl = document.createElement('video');
                videoEl.id = `webrtc-vid-${camId}`;
                videoEl.autoplay = true;
                videoEl.playsInline = true;
                videoEl.muted = true;
                pool.appendChild(videoEl);
            }
            if (videoEl) videoEl.srcObject = stream;
            if (!activeCamId) setActiveCamera(camId, true);
            renderDirectorCameraGrid();
            updateAudioLockOptions();
            showToast('This device camera added to switcher.', 'success');
        } catch (err) {
            showToast('Camera access error: ' + err.message, 'error');
        }
    }

    async function addLocalScreenShare() {
        if (!isAuthorizedOrganizer()) return;
        ensureAudioContext();
        try {
            const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
            const camId = 'cam_screenshare';
            remoteCameraStreams[camId] = stream;
            onlineCameras[camId] = { camId, name: 'Screen Share', status: 'online', approvalStatus: 'approved' };
            attachStreamToAudioMixer(camId, stream);

            const pool = getVideoPool();
            let videoEl = document.getElementById(`webrtc-vid-${camId}`);
            if (!videoEl && pool) {
                videoEl = document.createElement('video');
                videoEl.id = `webrtc-vid-${camId}`;
                videoEl.autoplay = true;
                videoEl.playsInline = true;
                videoEl.muted = true;
                pool.appendChild(videoEl);
            }
            if (videoEl) videoEl.srcObject = stream;
            if (!activeCamId) setActiveCamera(camId, true);
            renderDirectorCameraGrid();
            updateAudioLockOptions();
            showToast('Screen share added to switcher.', 'success');
        } catch (err) {
            showToast('Screen share cancelled or blocked: ' + err.message, 'warning');
        }
    }

    async function setAudioMode(mode) {
        ensureAudioContext();
        audioMode = mode;
        const syncMixUi = () => {
            document.getElementById('audio-mode-follow')?.classList.toggle('is-active', audioMode === 'follow');
            document.getElementById('audio-mode-mix')?.classList.toggle('is-active', audioMode === 'mix');
            document.getElementById('audio-mode-mic')?.classList.toggle('is-active', audioMode === 'director_mic');
            document.getElementById('audio-mode-mute')?.classList.toggle('is-active', audioMode === 'mute');
            const sliders = document.getElementById('audio-mix-sliders');
            if (sliders) sliders.style.display = audioMode === 'mix' ? 'grid' : 'none';
        };
        syncMixUi();
        if (mode !== 'locked') {
            const sel = document.getElementById('audio-lock-select');
            if (sel) sel.value = '';
        }
        if ((mode === 'director_mic' || mode === 'mix') && !directorMicStream) {
            try {
                directorMicStream = await navigator.mediaDevices.getUserMedia({ audio: true });
                attachStreamToAudioMixer('_director_mic', directorMicStream);
            } catch (_) {
                showToast('Director microphone permission denied.', 'error');
                audioMode = 'follow';
                syncMixUi();
            }
        }
        updateAudioGains();
        const label = audioMode === 'mix' ? 'Cam + Mic Mix' : audioMode.replace('_', ' ');
        showToast(`Audio source: ${label}`, 'success');
    }

    function lockAudioToCamera(camId) {
        if (!camId) return setAudioMode('follow');
        ensureAudioContext();
        audioMode = 'locked';
        lockedAudioCamId = camId;
        document.getElementById('audio-mode-follow')?.classList.remove('is-active');
        document.getElementById('audio-mode-mix')?.classList.remove('is-active');
        document.getElementById('audio-mode-mic')?.classList.remove('is-active');
        document.getElementById('audio-mode-mute')?.classList.remove('is-active');
        const sliders = document.getElementById('audio-mix-sliders');
        if (sliders) sliders.style.display = 'none';
        updateAudioGains();
        showToast(`Audio locked to ${onlineCameras[camId]?.name || camId}`, 'success');
    }

    function setDirectorResolution(res) {
        if (res === '1080p') {
            canvasW = 1920;
            canvasH = 1080;
        } else {
            canvasW = 1280;
            canvasH = 720;
        }
        const streamCanvas = getStreamCanvas();
        const previewCanvas = getPreviewCanvas();
        if (streamCanvas) {
            streamCanvas.width = canvasW;
            streamCanvas.height = canvasH;
        }
        if (previewCanvas) {
            previewCanvas.width = canvasW;
            previewCanvas.height = canvasH;
        }
        showToast(`Program output resolution: ${res}`, 'success');
    }

    function cycleScorebugPosition() {
        currentPosIndex = (currentPosIndex + 1) % POSITIONS.length;
        showToast(`Scorebug position: ${POSITIONS[currentPosIndex]}`, 'success');
    }

    function drawStandbyCard(ctx) {
        ctx.fillStyle = '#0b0f14';
        ctx.fillRect(0, 0, 1920, 1080);

        ctx.save();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#f8fafc';
        ctx.font = '800 38px Inter, system-ui, sans-serif';
        ctx.fillText('SCOREPO TV • BROADCAST PROGRAM FEED', 960, 515);

        ctx.fillStyle = '#94a3b8';
        ctx.font = '600 21px Inter, system-ui, sans-serif';
        ctx.fillText('Waiting for live camera feed — accept a phone cam or add This Device Cam', 960, 565);
        ctx.restore();
    }

    function drawActiveVideo(ctx) {
        const activeVid = activeCamId ? document.getElementById(`webrtc-vid-${activeCamId}`) : null;
        const prevVid = previousCamId ? document.getElementById(`webrtc-vid-${previousCamId}`) : null;

        if (transitionProgress < 1.0) {
            transitionProgress = Math.min(1.0, transitionProgress + 0.08);
        }

        const hasActiveVideo = activeVid && activeVid.readyState >= 2 && !activeVid.paused;
        const hasPrevVideo = prevVid && prevVid.readyState >= 2 && !prevVid.paused;

        if (hasActiveVideo) {
            if (transitionProgress < 1.0 && hasPrevVideo) {
                ctx.globalAlpha = 1.0 - transitionProgress;
                ctx.drawImage(prevVid, 0, 0, 1920, 1080);
                ctx.globalAlpha = transitionProgress;
                ctx.drawImage(activeVid, 0, 0, 1920, 1080);
                ctx.globalAlpha = 1.0;
            } else {
                ctx.drawImage(activeVid, 0, 0, 1920, 1080);
            }
        } else {
            drawStandbyCard(ctx);
        }
    }

    function drawScorebug(ctx) {
        const m = getMatchData();
        if (!m) return;

        ctx.save();
        const pos = POSITIONS[currentPosIndex];
        let x = 60;
        let y = 52;
        const sbWidth = 480;
        const sbHeight = 54;

        if (pos === 'top-center') {
            x = (1920 - sbWidth) / 2;
            y = 52;
        } else if (pos === 'bottom') {
            x = (1920 - sbWidth) / 2;
            y = 1080 - 118;
        }

        const headerHeight = 24;
        const headerWidth = 286;
        ctx.fillStyle = '#0d131d';
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 1.5;

        ctx.beginPath();
        ctx.roundRect(x, y - headerHeight, headerWidth, headerHeight, [8, 8, 0, 0]);
        ctx.fill();
        ctx.stroke();

        ctx.font = '800 11px Inter, system-ui, sans-serif';
        ctx.fillStyle = '#cbd5e1';
        ctx.textAlign = 'left';
        const tourneyTitle = (m.tournamentName || 'SCOREPO TV').slice(0, 22).toUpperCase();
        ctx.fillText(tourneyTitle, x + 12, y - 7);

        const phaseLabel = formatPhaseLabel(m.status);
        ctx.fillStyle = m.status === 'FINISHED' ? '#475569' : '#dc2626';
        ctx.beginPath();
        ctx.roundRect(x + headerWidth - 82, y - headerHeight + 4, 74, 16, 4);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = '900 9px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(phaseLabel.slice(0, 11), x + headerWidth - 45, y - 8);

        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.roundRect(x, y, sbWidth, sbHeight, [0, 12, 12, 12]);
        ctx.fill();
        ctx.stroke();

        const codeA = getShortCode(m.teamA?.name || 'Team A');
        const codeB = getShortCode(m.teamB?.name || 'Team B');
        const sA = m.scoreA !== undefined ? m.scoreA : 0;
        const sB = m.scoreB !== undefined ? m.scoreB : 0;
        const totalSeconds = Math.max(0, Number(getMatchSeconds()) || 0);
        const mins = Math.floor(totalSeconds / 60);
        const secs = totalSeconds % 60;
        const clockStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

        ctx.font = '900 20px Inter, system-ui, sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'left';
        ctx.fillText(codeA, x + 20, y + 34);

        ctx.font = '900 28px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`${sA} - ${sB}`, x + 235, y + 37);

        ctx.font = '800 17px monospace';
        ctx.fillStyle = '#22c55e';
        ctx.fillText(clockStr, x + 336, y + 34);

        ctx.font = '900 20px Inter, system-ui, sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'right';
        ctx.fillText(codeB, x + sbWidth - 20, y + 34);

        ctx.restore();
    }

    function drawAlerts(ctx) {
        if (activeAlerts.length === 0) return;

        const now = performance.now();
        activeAlerts = activeAlerts.filter((a) => (now - a.startTime) <= a.duration);

        activeAlerts.forEach((alert) => {
            const elapsed = now - alert.startTime;
            let alpha = 1.0;
            let offsetY = 0;
            if (elapsed < 350) {
                const p = elapsed / 350;
                alpha = p;
                offsetY = (1 - p) * 24;
            } else if (elapsed > alert.duration - 350) {
                const p = (alert.duration - elapsed) / 350;
                alpha = Math.max(0, p);
                offsetY = (1 - p) * 18;
            }

            ctx.save();
            ctx.globalAlpha = alpha;

            const bx = 60;
            const by = 1080 - 134 + offsetY;
            const bw = 480;
            const bh = 78;

            ctx.fillStyle = '#0f172a';
            ctx.beginPath();
            ctx.roundRect(bx, by, bw, bh, 12);
            ctx.fill();

            ctx.strokeStyle = '#334155';
            ctx.lineWidth = 1.5;
            ctx.stroke();

            let accentColor = '#22c55e';
            let tag = 'GL';
            let typeTitle = 'GOAL';
            if (alert.type === 'yellow') { accentColor = '#f59e0b'; tag = 'YC'; typeTitle = 'YELLOW CARD'; }
            if (alert.type === 'red') { accentColor = '#ef4444'; tag = 'RC'; typeTitle = 'RED CARD'; }
            if (alert.type === 'sub') { accentColor = '#06b6d4'; tag = 'SUB'; typeTitle = 'SUBSTITUTION'; }
            if (alert.type === 'custom') { accentColor = '#3b82f6'; tag = 'TV'; typeTitle = 'MATCH ALERT'; }

            ctx.fillStyle = accentColor;
            ctx.beginPath();
            ctx.roundRect(bx, by, 8, bh, [12, 0, 0, 12]);
            ctx.fill();

            ctx.fillStyle = accentColor;
            ctx.font = '900 16px Inter, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(tag, bx + 42, by + 45);

            ctx.textAlign = 'left';
            ctx.font = '800 12px Inter, system-ui, sans-serif';
            ctx.fillStyle = accentColor;
            ctx.fillText(`${typeTitle}${alert.minute ? ' • ' + alert.minute : ''}`, bx + 78, by + 27);

            ctx.font = '800 19px Inter, system-ui, sans-serif';
            ctx.fillStyle = '#ffffff';
            ctx.fillText(String(alert.detail || '').slice(0, 34), bx + 78, by + 51);

            ctx.font = '600 12px Inter, system-ui, sans-serif';
            ctx.fillStyle = '#94a3b8';
            ctx.fillText(String(alert.teamName || '').slice(0, 42), bx + 78, by + 68);

            ctx.restore();
        });
    }

    function renderCompositorLoop(now) {
        if (!started) return;
        compositorRafId = requestAnimationFrame(renderCompositorLoop);
        if (now - lastDrawTime < targetFpsInterval) return;
        lastDrawTime = now;

        const streamCanvas = getStreamCanvas();
        if (!streamCanvas) return;
        const streamCtx = streamCanvas.getContext('2d');
        if (!streamCtx) return;

        streamCtx.save();
        streamCtx.scale(canvasW / 1920, canvasH / 1080);
        streamCtx.fillStyle = '#0b0f14';
        streamCtx.fillRect(0, 0, 1920, 1080);

        drawActiveVideo(streamCtx);
        drawScorebug(streamCtx);
        drawAlerts(streamCtx);
        streamCtx.restore();

        const previewCanvas = getPreviewCanvas();
        if (previewCanvas) {
            const pCtx = previewCanvas.getContext('2d');
            if (pCtx) {
                pCtx.drawImage(streamCanvas, 0, 0, canvasW, canvasH);
            }
        }
        updateAudioVuMeter();
    }

    function triggerLocalAlert(type, teamName, detail, minute = '') {
        const alertObj = {
            id: 'alert_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
            type,
            teamName,
            detail,
            minute,
            startTime: performance.now(),
            duration: 7500
        };
        activeAlerts.push(alertObj);
    }

    async function emitLiveAlert(type, teamName, detail, minute = '', opts = {}) {
        const matchId = getMatchId();
        if (!isAuthorizedOrganizer() || !matchId) return false;
        if (opts.isAuto && !autoAlertsEnabled) return false;

        await ensureSessionKey(false);
        if (!sessionKey) return false;

        const payload = {
            id: 'al_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
            type: String(type || 'custom'),
            teamName: String(teamName || 'Live Match').trim(),
            detail: String(detail || 'Match Event').trim(),
            minute: String(minute || '')
        };

        lastShownAlertId = payload.id;
        triggerLocalAlert(payload.type, payload.teamName, payload.detail, payload.minute);

        try {
            await setDoc(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'meta', 'director_state'), {
                liveAlert: payload,
                updatedAt: Date.now()
            }, { merge: true });
            if (!opts.isAuto) showToast('Broadcast alert pushed on-air.', 'success');
            return true;
        } catch (e) {
            if (!opts.isAuto) showToast('Broadcast alert failed: ' + e.message, 'error');
            return false;
        }
    }

    async function sendCustomAlert() {
        if (!isAuthorizedOrganizer()) {
            showToast('Organizer access is required for broadcast alerts.', 'warning');
            return;
        }
        const m = getMatchData();
        const headline = await uiPrompt(
            'Enter the TV banner headline (e.g. "VAR Check", "Cooling Break", "Kickoff Delayed"):',
            '',
            { title: 'Custom On-Air Alert', confirmText: 'Go On Air', placeholder: 'e.g. VAR Check in progress' }
        );
        if (!headline || !headline.trim()) return;
        const mins = Math.floor(Math.max(0, Number(getMatchSeconds()) || 0) / 60);
        await emitLiveAlert('custom', m?.tournamentName || 'Match Official', headline.trim(), `${mins}'`, { isAuto: false });
    }

    function syncAutoAlertsButton() {
        const btn = document.getElementById('btn-auto-alerts-toggle');
        if (!btn) return;
        btn.classList.toggle('is-active', autoAlertsEnabled);
        btn.innerText = autoAlertsEnabled ? 'On-Air Alerts: ON' : 'On-Air Alerts: OFF';
    }

    function setAutoAlertsEnabled(enabled) {
        autoAlertsEnabled = !!enabled;
        localStorage.setItem(AUTO_ALERTS_KEY, autoAlertsEnabled ? 'true' : 'false');
        syncAutoAlertsButton();
        showToast(autoAlertsEnabled ? 'Automatic On-Air TV Alerts enabled.' : 'Automatic On-Air TV Alerts paused.', 'success');
    }

    function toggleAutoAlerts() {
        setAutoAlertsEnabled(!autoAlertsEnabled);
    }

    function startDirectorRecording() {
        ensureAudioContext();
        const btn = document.getElementById('btn-director-record');
        const streamCanvas = getStreamCanvas();
        if (!streamCanvas) return;

        try {
            const stream = streamCanvas.captureStream(30);
            if (audioDest && audioDest.stream.getAudioTracks().length > 0) {
                stream.addTrack(audioDest.stream.getAudioTracks()[0]);
            } else if (activeCamId && remoteCameraStreams[activeCamId]) {
                const audioTracks = remoteCameraStreams[activeCamId].getAudioTracks();
                if (audioTracks.length > 0) stream.addTrack(audioTracks[0]);
            }

            recordedChunks = [];
            const mimeTypes = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
            const chosenMime = mimeTypes.find((type) => MediaRecorder.isTypeSupported(type)) || '';
            mediaRecorder = chosenMime
                ? new MediaRecorder(stream, { mimeType: chosenMime, videoBitsPerSecond: 3500000 })
                : new MediaRecorder(stream);

            mediaRecorder.ondataavailable = (e) => {
                if (e.data && e.data.size > 0) recordedChunks.push(e.data);
            };

            mediaRecorder.onstop = () => {
                const finalType = chosenMime || 'video/webm';
                const ext = finalType.includes('mp4') ? 'mp4' : 'webm';
                const blob = new Blob(recordedChunks, { type: finalType });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.style.display = 'none';
                a.href = url;
                const m = getMatchData();
                const matchName = m ? `${m.teamA?.name || 'TMA'}_vs_${m.teamB?.name || 'TMB'}`.replace(/\s+/g, '_') : 'Match';
                a.download = `ScorePo_${matchName}_${new Date().toISOString().slice(0, 10)}.${ext}`;
                document.body.appendChild(a);
                a.click();
                setTimeout(() => {
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);
                }, 200);
                showToast('Match recording saved to your device.', 'success');
            };

            mediaRecorder.start(1000);
            recordStartTime = Date.now();
            if (btn) btn.classList.add('is-recording');

            recordTimerInterval = setInterval(() => {
                const sec = Math.floor((Date.now() - recordStartTime) / 1000);
                const mm = String(Math.floor(sec / 60)).padStart(2, '0');
                const ss = String(sec % 60).padStart(2, '0');
                if (btn) btn.innerText = `Stop REC (${mm}:${ss})`;
            }, 1000);

            showToast('Live program recording started.', 'success');
        } catch (err) {
            console.error('MediaRecorder failed:', err);
            showToast('Recording error: ' + err.message, 'error');
        }
    }

    function toggleDirectorRecording() {
        const btn = document.getElementById('btn-director-record');
        if (mediaRecorder && mediaRecorder.state === 'recording') {
            mediaRecorder.stop();
            clearInterval(recordTimerInterval);
            if (btn) {
                btn.classList.remove('is-recording');
                btn.innerText = 'Record Match';
            }
            showToast('Saving broadcast recording...', 'success');
        } else {
            startDirectorRecording();
        }
    }

    async function rotateCameraLink() {
        if (!isAuthorizedOrganizer()) {
            showToast('Only this tournament organizer can rotate camera links.', 'warning');
            return;
        }
        const ok = await uiConfirm(
            'Generate a new secret Fan Camera link? Any phones connected via the old link will be disconnected.',
            { title: 'Rotate Camera Link', confirmText: 'Rotate Link', danger: true }
        );
        if (!ok) return;
        await ensureSessionKey(true);
        subscribeToBroadcastSession();
        showToast('Secret camera link rotated.', 'success');
        return getCameraLink();
    }

    async function openProgramFullscreen() {
        if (!isAuthorizedOrganizer()) {
            showToast('Organizer access required for Program View.', 'warning');
            return;
        }
        await ensureSessionKey(false);
        const matchId = getMatchId();
        window.open(`${getBaseOverlayPath()}?id=${encodeURIComponent(matchId)}&mode=program&key=${encodeURIComponent(sessionKey)}`, '_blank');
    }

    function getCameraLink() {
        const matchId = getMatchId();
        if (!matchId || !sessionKey) return '';
        return `${getBaseOverlayPath()}?id=${encodeURIComponent(matchId)}&mode=camera&key=${encodeURIComponent(sessionKey)}`;
    }

    function getProgramUrl() {
        const matchId = getMatchId();
        if (!matchId || !sessionKey) return '';
        return `${getBaseOverlayPath()}?id=${encodeURIComponent(matchId)}&mode=program&key=${encodeURIComponent(sessionKey)}`;
    }

    function getOverlayUrl() {
        const matchId = getMatchId();
        if (!matchId) return '';
        return `${getBaseOverlayPath()}?id=${encodeURIComponent(matchId)}&mode=overlay`;
    }

    async function start() {
        const matchId = getMatchId();
        if (!matchId || !isAuthorizedOrganizer()) return;
        if (started) {
            syncAutoAlertsButton();
            return;
        }
        started = true;
        syncAutoAlertsButton();

        if (!broadcastChannel && matchId) {
            broadcastChannel = new BroadcastChannel('scorepo_broadcast_' + matchId);
            broadcastChannel.onmessage = (event) => {
                if (event.data?.type === 'SWITCH_ACTIVE_CAM') {
                    setActiveCamera(event.data.camId, false);
                }
            };
        }

        await requestScreenWakeLock();
        await ensureSessionKey(false);
        subscribeToBroadcastSession();
        renderPendingLobby();
        renderDirectorCameraGrid();
        compositorRafId = requestAnimationFrame(renderCompositorLoop);
    }

    function teardown() {
        started = false;
        if (compositorRafId) {
            cancelAnimationFrame(compositorRafId);
            compositorRafId = null;
        }
        if (mediaRecorder && mediaRecorder.state === 'recording') {
            try { mediaRecorder.stop(); } catch (_) {}
        }
        clearInterval(recordTimerInterval);
        teardownSessionSubscriptions();
        if (directorMicStream) {
            directorMicStream.getTracks().forEach((t) => t.stop());
            directorMicStream = null;
        }
        if (broadcastChannel) {
            broadcastChannel.close();
            broadcastChannel = null;
        }
    }

    return {
        start,
        teardown,
        ensureSessionKey,
        getSessionKey: () => sessionKey,
        getCameraLink,
        getProgramUrl,
        getOverlayUrl,
        rotateCameraLink,
        approvePendingCamera,
        rejectOrKickCamera,
        setActiveCamera,
        setTransitionMode,
        addLocalDirectorWebcam,
        addLocalScreenShare,
        setAudioMode,
        setMixVolumes,
        lockAudioToCamera,
        togglePinCamera,
        setDirectorResolution,
        cycleScorebugPosition,
        openProgramFullscreen,
        isAutoAlertsEnabled: () => autoAlertsEnabled,
        setAutoAlertsEnabled,
        toggleAutoAlerts,
        emitLiveAlert,
        sendCustomAlert,
        toggleDirectorRecording
    };
}
