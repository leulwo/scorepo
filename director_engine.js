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
import {
    applySdpBitrateHints,
    createFramePacer,
    createScorebugCache,
    createCornerBugCache,
    drawProAlertBug,
    buildBroadcastLineupPayload,
    drawBroadcastLineup,
    drawPremierBottomScoreboard
} from "./compositor_core.js";

const RTC_CONFIG = {
    iceCandidatePoolSize: 4,
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' }
    ]
};

const POSITIONS = ['top-left', 'top-center', 'bottom'];
const AUTO_ALERTS_KEY = 'scorepo-auto-alerts';
const BANNER_INTERVAL_KEY = 'scorepo-banner-interval-mins';

export function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[m]));
}

export function getShortCode(teamOrName = '') {
    if (teamOrName && typeof teamOrName === 'object') {
        const custom = String(teamOrName.shortName || teamOrName.abbr || '').trim().toUpperCase();
        if (custom) return custom.slice(0, 5);
        return getShortCode(teamOrName.name || '');
    }
    const clean = String(teamOrName || '').trim();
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
    getTournamentLogo,
    getTeamKitMeta,
    getMatchSeconds,
    isAuthorizedOrganizer,
    getCurrentUserEmail,
    showToast,
    uiConfirm,
    uiPrompt,
    onSessionReady,
    onLineupOverlayChange
}) {
    const myViewerId = 'dir_' + Math.random().toString(36).slice(2, 10);

    let sessionKey = '';
    let started = false;
    let wakeLockObj = null;
    let broadcastChannel = null;
    let framePacer = null;
    const scorebugCache = createScorebugCache({ showRedCardPips: true });
    const cornerBugCache = createCornerBugCache();

    // WebRTC Viewer Pool
    const CAM_STALE_MS = 45000;
    const CAM_HARD_STALE_MS = 90000;
    const VIEWER_HEARTBEAT_MS = 15000;
    const viewerPeerConnections = {};
    const viewerDocRefs = {};
    const viewerHeartbeats = {};
    const viewerUnsubs = {};
    const viewerHandledHostCandidates = {};
    const lastOfferSdpByCam = {};
    const iceRecoveryTimers = {};
    const iceRetryCounts = {};
    const camUpdatedTracker = {};
    const remoteCameraStreams = {};
    const camTelemetryPrev = {};
    let camTelemetryInterval = null;
    let onlineCameras = {};
    let pendingCameras = {};
    let streamsCollUnsub = null;
    let directorStateUnsub = null;
    let directorLeaseUnsub = null;
    let directorLeaseHeartbeat = null;
    const DIRECTOR_LEASE_HEARTBEAT_MS = 8000;
    const DIRECTOR_LEASE_TTL_MS = 22000;
    let directorLeaseState = {
        isHolder: true,
        holderId: '',
        holderEmail: '',
        heartbeatAt: 0
    };
    let staleCamInterval = null;
    let pageUnloadHandler = null;

    // Switcher State
    let activeCamId = '';
    let previewCamId = '';
    let previousCamId = null;
    let transitionMode = 'cut';
    let transitionProgress = 1.0;

    // Canvas Compositor State (Native 1080p @ 30fps default for crisp 1:1 sharpness)
    let selectedResolution = '1080p';
    let canvasW = 1920;
    let canvasH = 1080;
    let targetFps = 30;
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
    let vuBarsCache = null;
    let lastVuLitCount = -1;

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
    const REC_WARN_BYTES = 512 * 1024 * 1024;
    const REC_MAX_BYTES = 896 * 1024 * 1024;
    let mediaRecorder = null;
    let recordedChunks = [];
    let activeRecStream = null;
    let recWritableStream = null;
    let recWriteChain = Promise.resolve();
    let recordedBytes = 0;
    let warnedRecMemory = false;
    let recordStartTime = 0;
    let recordTimerInterval = null;

    // Live Alerts State
    let autoAlertsEnabled = localStorage.getItem(AUTO_ALERTS_KEY) !== 'false';
    let activeAlerts = [];
    let lastShownAlertId = null;

    // Broadcast Lineup Overlay State
    let lineupOverlayState = {
        active: false,
        id: null,
        side: null, // 'A' | 'B'
        mode: 'manual', // 'manual' | 'sequence'
        startedAt: 0,
        closingAt: 0,
        seqDurationMs: 15000,
        seqStepEndsAt: 0,
        payload: null
    };
    let lineupSeqTimer = null;
    let lineupUiTickTimer = null;

    // Premier League Bottom Scoreboard Banner State
    let bottomBannerIntervalMins = (() => {
        try {
            const raw = parseInt(localStorage.getItem(BANNER_INTERVAL_KEY), 10);
            if ([0, 10, 15].includes(raw)) return raw;
        } catch (_) {}
        return 15;
    })();
    let bottomBannerState = {
        active: false,
        id: null,
        reason: 'manual',
        startedAt: 0,
        closingAt: 0,
        expiresAt: 0,
        persistent: false
    };
    let lastObservedMatchStatus = '';
    const triggeredIntervalMarks = new Set();

    const VAR_CAM_ID = 'cam_var_replay';
    const VAR_REVIEW_CAM_ID = 'cam_var_review';
    const VAR_CAPTURE_INTERVAL_MS = 150;
    const VAR_MAX_FRAMES = 200; // ~30s rewind at 150ms capture interval
    const STINGER_DURATION_MS = 720;
    const varReplayBuffers = new Map(); // sourceId -> { label, frames: [{ ts, clockStr, dataUrl }] }
    const revokeFrameUrl = (url) => {
        if (url && typeof url === 'string' && url.startsWith('blob:')) {
            try { URL.revokeObjectURL(url); } catch (_) {}
        }
        if (url) varReplayImgCache.delete(url);
    };
    let lastVarCaptureAt = 0;
    let varCaptureCanvas = null;
    let varCaptureCtx = null;
    let varSyncCanvas = null;
    let varSyncCtx = null;
    const varReplayImgCache = new Map();
    let varFirestoreSyncTimer = null;
    let lastVarFirestoreSyncAt = 0;
    let stingerSnapCanvas = null;
    let stingerSnapCtx = null;
    let stingerState = {
        active: false,
        direction: 'in', // 'in' (cam -> replay/var) | 'out' (replay/var -> cam)
        kind: 'replay',  // 'replay' | 'var'
        startTime: 0,
        lastTriggeredAt: 0,
        hasSnapshot: false
    };
    let varOnAirState = {
        active: false,
        mode: 'replay', // 'replay' (auto-return) | 'var' (manual scrub, stays on air)
        id: '',
        sourceId: 'program',
        frames: [],
        startTs: 0,
        endTs: 0,
        speed: 0.5,
        zoom: 1,
        panX: 0,
        panY: 0,
        returnCamId: '',
        startedAtMs: 0,
        lastImgDrawn: null,
        liveFrameUrl: '',
        liveFrameTs: 0,
        liveClockStr: '',
        queue: [],
        queueIndex: 0,
        clipLabel: '',
        showBannerAfter: false
    };
    const isSpecialClipCam = (id) => id === VAR_CAM_ID || id === VAR_REVIEW_CAM_ID;

    let localNetworkInfo = null;
    let networkInfoPromise = null;

    const isLoopbackHostname = () => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(window.location.hostname);

    async function loadLocalNetworkInfo() {
        if (localNetworkInfo) return localNetworkInfo;
        if (!isLoopbackHostname()) return null;
        if (!networkInfoPromise) {
            networkInfoPromise = fetch('/api/network-info', { cache: 'no-store' })
                .then((r) => (r.ok ? r.json() : null))
                .then((data) => {
                    if (data && data.ip) {
                        localNetworkInfo = data;
                        window.dispatchEvent(new CustomEvent('scorepo:network-info-ready', { detail: data }));
                    }
                    return localNetworkInfo;
                })
                .catch(() => null);
        }
        return networkInfoPromise;
    }

    const getBaseOverlayPath = () => {
        const cleanDir = window.location.pathname.replace(/[^/]*$/, '');
        return `${window.location.origin}${cleanDir}broadcast_overlay.html`;
    };

    const getMobileOverlayPath = () => {
        const cleanDir = window.location.pathname.replace(/[^/]*$/, '');
        if (isLoopbackHostname() && localNetworkInfo?.ip) {
            const proto = localNetworkInfo.httpsEnabled ? 'https' : 'http';
            const port = localNetworkInfo.httpsEnabled ? localNetworkInfo.httpsPort : localNetworkInfo.httpPort;
            const portPart = port ? `:${port}` : '';
            return `${proto}://${localNetworkInfo.ip}${portPart}${cleanDir}broadcast_overlay.html`;
        }
        return getBaseOverlayPath();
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
        const effectiveActiveCam = isSpecialClipCam(activeCamId) ? varOnAirState.returnCamId : activeCamId;
        Object.entries(audioSources).forEach(([id, node]) => {
            let targetGain = 0;
            if (audioMode === 'follow' && id === effectiveActiveCam) targetGain = 1;
            else if (audioMode === 'locked' && id === lockedAudioCamId) targetGain = 1;
            else if (audioMode === 'director_mic' && id === '_director_mic') targetGain = 1;
            else if (audioMode === 'mix') {
                if (id === '_director_mic') targetGain = micGainLevel;
                else if (id === effectiveActiveCam) targetGain = camMixGainLevel;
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
        if (!vuBarsCache || vuBarsCache.length === 0 || !vuBarsCache[0].isConnected) {
            vuBarsCache = Array.from(document.querySelectorAll('#audio-vu-meter .vu-bar'));
            lastVuLitCount = -1;
        }
        const bars = vuBarsCache;
        if (!bars || bars.length === 0) return;
        if (!audioAnalyser || !audioFrequencyData) {
            if (lastVuLitCount !== 0) {
                for (let i = 0; i < bars.length; i++) bars[i].classList.remove('lit');
                lastVuLitCount = 0;
            }
            return;
        }
        audioAnalyser.getByteFrequencyData(audioFrequencyData);
        let sum = 0;
        for (let i = 0; i < audioFrequencyData.length; i++) sum += audioFrequencyData[i];
        const avg = sum / (audioFrequencyData.length * 255);
        const litCount = Math.round(avg * bars.length * 2.2);
        if (litCount !== lastVuLitCount) {
            for (let i = 0; i < bars.length; i++) {
                bars[i].classList.toggle('lit', i < litCount);
            }
            lastVuLitCount = litCount;
        }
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
        const newKey = generateRandomSessionKey();
        try {
            await setDoc(privRef, {
                cameraKey: newKey,
                rotatedAt: Date.now(),
                rotatedBy: getCurrentUserEmail() || 'organizer'
            }, { merge: true });
            sessionKey = newKey;
            onSessionReady?.(sessionKey);
            return sessionKey;
        } catch (e) {
            console.warn('Could not save private/broadcast:', e);
            return sessionKey || '';
        }
    }

    function disconnectViewerFromCamera(camId, { preserveRetryCount = false } = {}) {
        if (iceRecoveryTimers[camId]) {
            clearTimeout(iceRecoveryTimers[camId]);
            delete iceRecoveryTimers[camId];
        }
        if (!preserveRetryCount) {
            delete iceRetryCounts[camId];
        }
        if (viewerHeartbeats[camId]) {
            clearInterval(viewerHeartbeats[camId]);
            delete viewerHeartbeats[camId];
        }
        if (viewerUnsubs[camId]) {
            viewerUnsubs[camId]();
            delete viewerUnsubs[camId];
        }
        if (viewerPeerConnections[camId]) {
            try {
                viewerPeerConnections[camId].oniceconnectionstatechange = null;
                viewerPeerConnections[camId].onconnectionstatechange = null;
                viewerPeerConnections[camId].close();
            } catch (_) {}
            delete viewerPeerConnections[camId];
        }
        if (viewerDocRefs[camId]) {
            deleteDoc(viewerDocRefs[camId]).catch(() => {});
            delete viewerDocRefs[camId];
        }
        delete lastOfferSdpByCam[camId];
        delete viewerHandledHostCandidates[camId];
        delete remoteCameraStreams[camId];
        detachStreamFromAudioMixer(camId);
        document.getElementById(`webrtc-vid-${camId}`)?.remove();
        document.getElementById(`cam-tile-${camId}`)?.remove();
        if (activeCamId === camId) activeCamId = '';
    }

    function teardownSessionSubscriptions() {
        if (staleCamInterval) { clearInterval(staleCamInterval); staleCamInterval = null; }
        if (streamsCollUnsub) { streamsCollUnsub(); streamsCollUnsub = null; }
        if (directorStateUnsub) { directorStateUnsub(); directorStateUnsub = null; }
        Object.keys(viewerPeerConnections).forEach((camId) => disconnectViewerFromCamera(camId));
        Object.keys(iceRecoveryTimers).forEach((camId) => {
            clearTimeout(iceRecoveryTimers[camId]);
            delete iceRecoveryTimers[camId];
        });
        Object.keys(iceRetryCounts).forEach((k) => delete iceRetryCounts[k]);
        Object.keys(camUpdatedTracker).forEach((k) => delete camUpdatedTracker[k]);
        onlineCameras = {};
        pendingCameras = {};
        activeCamId = '';
        previewCamId = '';
    }

    function scheduleIceReconnect(camId, delayMs) {
        if (iceRecoveryTimers[camId]) return;
        const attempt = iceRetryCounts[camId] || 0;
        if (attempt >= 5) return;
        iceRecoveryTimers[camId] = setTimeout(() => {
            delete iceRecoveryTimers[camId];
            if (!started) return;
            const camData = onlineCameras[camId];
            if (!camData || camData.approvalStatus !== 'approved') return;
            const pc = viewerPeerConnections[camId];
            const iceState = pc?.iceConnectionState || '';
            const connState = pc?.connectionState || '';
            if (iceState === 'connected' || iceState === 'completed' || connState === 'connected') return;
            iceRetryCounts[camId] = attempt + 1;
            disconnectViewerFromCamera(camId, { preserveRetryCount: true });
            setTimeout(() => {
                if (!started) return;
                if (onlineCameras[camId]?.approvalStatus === 'approved') {
                    connectViewerToCamera(camId);
                }
            }, 350);
        }, delayMs);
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
            if (event.receiver) {
                try { if ('playoutDelayHint' in event.receiver) event.receiver.playoutDelayHint = 0.05; } catch (_) {}
                try { if ('jitterBufferTarget' in event.receiver) event.receiver.jitterBufferTarget = 50; } catch (_) {}
            }
            if (event.streams && event.streams[0]) {
                videoEl.srcObject = event.streams[0];
                videoEl.play().catch(() => {});
                remoteCameraStreams[camId] = event.streams[0];
                attachStreamToAudioMixer(camId, event.streams[0]);
                renderDirectorCameraGrid();
                if (!activeCamId) setActiveCamera(camId, true);
            }
        };

        const handleIceOrConnChange = () => {
            if (viewerPeerConnections[camId] !== pc) return;
            const iceState = pc.iceConnectionState;
            const connState = pc.connectionState;
            if (iceState === 'connected' || iceState === 'completed' || connState === 'connected') {
                if (iceRecoveryTimers[camId]) {
                    clearTimeout(iceRecoveryTimers[camId]);
                    delete iceRecoveryTimers[camId];
                }
                iceRetryCounts[camId] = 0;
            } else if (iceState === 'failed' || connState === 'failed') {
                const attempt = iceRetryCounts[camId] || 0;
                scheduleIceReconnect(camId, Math.min(8000, 1000 * (2 ** attempt)));
            } else if (iceState === 'disconnected' || connState === 'disconnected') {
                scheduleIceReconnect(camId, 4500);
            }
        };
        pc.oniceconnectionstatechange = handleIceOrConnChange;
        pc.onconnectionstatechange = handleIceOrConnChange;

        const viewerDocRef = doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'cams', camId, 'viewers', myViewerId);
        viewerDocRefs[camId] = viewerDocRef;

        pc.onicecandidate = (event) => {
            if (event.candidate) {
                updateDoc(viewerDocRef, {
                    viewerCandidates: arrayUnion(event.candidate.toJSON()),
                    updatedAt: Date.now()
                }).catch(() => {});
            }
        };

        try {
            const nowTs = Date.now();
            await setDoc(viewerDocRef, {
                viewerId: myViewerId,
                role: 'director',
                request: true,
                viewerCandidates: [],
                createdAt: nowTs,
                updatedAt: nowTs
            });
        } catch (err) {
            console.warn(`Viewer doc create failed for ${camId}:`, err);
            disconnectViewerFromCamera(camId);
            return;
        }

        if (viewerPeerConnections[camId] !== pc) {
            deleteDoc(viewerDocRef).catch(() => {});
            return;
        }

        viewerHeartbeats[camId] = setInterval(() => {
            updateDoc(viewerDocRef, { updatedAt: Date.now() }).catch(() => {});
        }, VIEWER_HEARTBEAT_MS);

        viewerUnsubs[camId] = onSnapshot(viewerDocRef, async (snap) => {
            if (!snap.exists()) return;
            const data = snap.data();

            if (data.offer && data.offer.sdp && pc.signalingState === 'stable' && data.offer.sdp !== lastOfferSdpByCam[camId]) {
                lastOfferSdpByCam[camId] = data.offer.sdp;
                viewerHandledHostCandidates[camId]?.clear();
                try {
                    await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
                    const answer = await pc.createAnswer();
                    const camMeta = onlineCameras[camId] || {};
                    const tunedAnsSdp = applySdpBitrateHints(answer.sdp || '', {
                        res: camMeta.resolution || selectedResolution,
                        viewerRole: 'director',
                        fps: camMeta.fps || targetFps
                    });
                    try {
                        await pc.setLocalDescription({ type: answer.type, sdp: tunedAnsSdp });
                    } catch (_) {
                        await pc.setLocalDescription(answer);
                    }
                    await updateDoc(viewerDocRef, {
                        answer: { type: answer.type, sdp: pc.localDescription?.sdp || tunedAnsSdp, offerEpoch: data.offer.offerEpoch || 0 },
                        updatedAt: Date.now()
                    });
                } catch (e) {
                    delete lastOfferSdpByCam[camId];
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

        const rawCamIds = [...Object.keys(onlineCameras), VAR_CAM_ID, VAR_REVIEW_CAM_ID];
        const pinnedList = loadPinnedCameras();
        const camIds = [...rawCamIds].sort((a, b) => {
            const idxA = pinnedList.indexOf(a);
            const idxB = pinnedList.indexOf(b);
            if (idxA !== -1 && idxB !== -1) return idxA - idxB;
            if (idxA !== -1) return -1;
            if (idxB !== -1) return 1;
            const orderWeight = (id) => (id === VAR_CAM_ID ? 1 : (id === VAR_REVIEW_CAM_ID ? 2 : 0));
            return orderWeight(a) - orderWeight(b);
        });

        const approvedCount = Object.keys(onlineCameras).length;
        const countEl = document.getElementById('connected-cam-count');
        if (countEl) countEl.innerText = `${approvedCount} Approved Camera${approvedCount === 1 ? '' : 's'} + Replay & VAR`;

        Array.from(grid.children).forEach((el) => {
            if (!el.id || !el.id.startsWith('cam-tile-')) el.remove();
        });

        const progCount = varReplayBuffers.get('program')?.frames?.length || 0;
        const liveSourceCount = Object.keys(onlineCameras).reduce((acc, id) => Math.max(acc, varReplayBuffers.get(id)?.frames?.length || 0), progCount);
        const readySecs = Math.round((liveSourceCount * VAR_CAPTURE_INTERVAL_MS) / 1000);

        camIds.forEach((camId) => {
            const isReplayTile = camId === VAR_CAM_ID;
            const isVarTile = camId === VAR_REVIEW_CAM_ID;
            const camData = isReplayTile
                ? { name: 'Instant Replay (-8s @ 0.5x)' }
                : (isVarTile ? { name: 'VAR Live Review (Manual)' } : onlineCameras[camId]);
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
            if (isReplayTile) {
                if (tile.dataset.tileKind !== 'replay') {
                    tile.dataset.tileKind = 'replay';
                    tile.innerHTML = `
                        <div class="cam-tile-video-container" style="display:flex; flex-direction:column; align-items:center; justify-content:center; background:#090d16; padding:12px; text-align:center;">
                            <canvas id="thumb-replay-canvas" width="320" height="180" style="position:absolute; inset:0; width:100%; height:100%; object-fit:cover;"></canvas>
                            <div class="cam-tile-overlay-top" style="z-index:2;">
                                <span class="cam-name-pill" style="background:#0284c7; color:#fff;">REPLAY</span>
                                <div style="display:flex; gap:4px; align-items:center;">
                                    <span class="cam-pin-badge" style="display:none;">PINNED</span>
                                    <span class="cam-tally-pill"></span>
                                </div>
                            </div>
                        </div>
                        <div class="cam-tile-controls">
                            <button type="button" class="cam-tile-btn btn-take"></button>
                            <button type="button" class="cam-tile-btn btn-pin" onclick="togglePinCamera('${VAR_CAM_ID}')"></button>
                        </div>
                    `;
                }
                const box = tile.querySelector('.cam-tile-video-container');
                const canvas = tile.querySelector('#thumb-replay-canvas');
                const pinBadge = tile.querySelector('.cam-pin-badge');
                const tally = tile.querySelector('.cam-tally-pill');
                const takeBtn = tile.querySelector('.btn-take');
                const pinBtn = tile.querySelector('.btn-pin');
                if (canvas) canvas.style.opacity = isActive ? '1' : '0.45';
                if (pinBadge) pinBadge.style.display = isPinned ? '' : 'none';
                if (tally) tally.innerText = isActive ? 'ON AIR' : `${readySecs}s READY`;
                const handler = isActive ? () => stopVarOnAirReplay() : () => setActiveCamera(VAR_CAM_ID, true);
                if (box) box.onclick = handler;
                if (takeBtn) { takeBtn.onclick = handler; takeBtn.innerText = isActive ? 'RETURN LIVE' : 'TAKE REPLAY'; }
                if (pinBtn) {
                    pinBtn.classList.toggle('is-pinned', isPinned);
                    pinBtn.innerText = isPinned ? 'Pinned' : 'Pin';
                    pinBtn.title = isPinned ? 'Unpin Replay tile' : 'Pin Replay tile first';
                }
                return;
            }
            if (isVarTile) {
                if (tile.dataset.tileKind !== 'var') {
                    tile.dataset.tileKind = 'var';
                    tile.innerHTML = `
                        <div class="cam-tile-video-container" style="display:flex; flex-direction:column; align-items:center; justify-content:center; background:#090d16; padding:12px; text-align:center;">
                            <canvas id="thumb-var-canvas" width="320" height="180" style="position:absolute; inset:0; width:100%; height:100%; object-fit:cover;"></canvas>
                            <div class="cam-tile-overlay-top" style="z-index:2;">
                                <span class="cam-name-pill" style="background:#dc2626; color:#fff;">VAR REVIEW</span>
                                <div style="display:flex; gap:4px; align-items:center;">
                                    <span class="cam-pin-badge" style="display:none;">PINNED</span>
                                    <span class="cam-tally-pill"></span>
                                </div>
                            </div>
                        </div>
                        <div class="cam-tile-controls">
                            <button type="button" class="cam-tile-btn btn-take"></button>
                            <button type="button" class="cam-tile-btn btn-pin" onclick="togglePinCamera('${VAR_REVIEW_CAM_ID}')"></button>
                            <button type="button" class="cam-tile-btn" onclick="openVarReviewModal()" title="Open VAR Scrubber & Angles">Review</button>
                        </div>
                    `;
                }
                const box = tile.querySelector('.cam-tile-video-container');
                const canvas = tile.querySelector('#thumb-var-canvas');
                const pinBadge = tile.querySelector('.cam-pin-badge');
                const tally = tile.querySelector('.cam-tally-pill');
                const takeBtn = tile.querySelector('.btn-take');
                const pinBtn = tile.querySelector('.btn-pin');
                if (canvas) canvas.style.opacity = isActive ? '1' : '0.45';
                if (pinBadge) pinBadge.style.display = isPinned ? '' : 'none';
                if (tally) tally.innerText = isActive ? 'ON AIR • MANUAL' : `${readySecs}s READY`;
                const handler = isActive ? () => stopVarManualReview() : () => takeVarReviewOnAir();
                if (box) box.onclick = handler;
                if (takeBtn) { takeBtn.onclick = handler; takeBtn.innerText = isActive ? 'RETURN LIVE' : 'TAKE VAR'; }
                if (pinBtn) {
                    pinBtn.classList.toggle('is-pinned', isPinned);
                    pinBtn.innerText = isPinned ? 'Pinned' : 'Pin';
                    pinBtn.title = isPinned ? 'Unpin VAR tile' : 'Pin VAR tile first';
                }
                return;
            }

            if (tile.dataset.tileKind !== 'cam') {
                tile.dataset.tileKind = 'cam';
                tile.innerHTML = `
                    <div class="cam-tile-video-container" onclick="setActiveCamera('${escapeHtml(camId)}', true)">
                        <video class="cam-tile-video" id="thumb-video-${escapeHtml(camId)}" autoplay playsinline muted></video>
                        <div class="cam-tile-overlay-top">
                            <span class="cam-name-pill"></span>
                            <div style="display:flex; gap:4px; align-items:center;">
                                <span class="cam-pin-badge" style="display:none;">PINNED</span>
                                <span class="cam-tally-pill"></span>
                            </div>
                        </div>
                        <span class="cam-stats-pill" id="cam-stats-${escapeHtml(camId)}" style="display:none;"></span>
                    </div>
                    <div class="cam-tile-controls">
                        <button type="button" class="cam-tile-btn btn-take" onclick="setActiveCamera('${escapeHtml(camId)}', true)"></button>
                        <button type="button" class="cam-tile-btn btn-pin" onclick="togglePinCamera('${escapeHtml(camId)}')"></button>
                        <button type="button" class="cam-tile-btn btn-kick" onclick="rejectOrKickCamera('${escapeHtml(camId)}')" title="Remove Camera">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                            </svg>
                        </button>
                    </div>
                `;
            }

            const namePill = tile.querySelector('.cam-name-pill');
            const pinBadge = tile.querySelector('.cam-pin-badge');
            const tallyPill = tile.querySelector('.cam-tally-pill');
            const takeBtn = tile.querySelector('.btn-take');
            const pinBtn = tile.querySelector('.btn-pin');
            if (namePill) namePill.innerText = camData.name || camId;
            if (pinBadge) pinBadge.style.display = isPinned ? '' : 'none';
            if (tallyPill) tallyPill.innerText = isActive ? 'ON AIR' : (isPreview ? 'PREVIEW' : 'READY');
            if (takeBtn) takeBtn.innerText = isActive ? 'ON AIR' : 'TAKE';
            if (pinBtn) {
                pinBtn.classList.toggle('is-pinned', isPinned);
                pinBtn.innerText = isPinned ? 'Pinned' : 'Pin';
                pinBtn.title = isPinned ? 'Unpin camera' : 'Pin camera first';
            }

            const thumbVid = document.getElementById(`thumb-video-${camId}`);
            if (thumbVid && remoteCameraStreams[camId] && thumbVid.srcObject !== remoteCameraStreams[camId]) {
                thumbVid.srcObject = remoteCameraStreams[camId];
                thumbVid.play().catch(() => {});
            }
        });
    }

    function isCameraDocStale(camId, data, now = Date.now()) {
        if (!data) return true;
        const ts = Number(data.updatedAt || data.createdAt || 0);
        if (!ts) return false;
        const prev = camUpdatedTracker[camId];
        if (!prev || prev.remoteUpdatedAt !== ts) {
            camUpdatedTracker[camId] = { remoteUpdatedAt: ts, localSeenAt: now };
        }
        const remoteAge = now - ts;
        const localAge = now - camUpdatedTracker[camId].localSeenAt;
        if (remoteAge <= CAM_STALE_MS && localAge <= CAM_STALE_MS) return false;
        const pc = viewerPeerConnections[camId];
        const iceOk = pc && (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed');
        if (iceOk && remoteAge <= CAM_HARD_STALE_MS && localAge <= CAM_HARD_STALE_MS) return false;
        return true;
    }

    function sweepStaleCameras() {
        const now = Date.now();
        let changed = false;
        Object.entries(onlineCameras).forEach(([camId, data]) => {
            if (camId === 'cam_director_pc' || camId === 'cam_screenshare') return;
            if (isCameraDocStale(camId, data, now)) {
                delete onlineCameras[camId];
                delete camUpdatedTracker[camId];
                disconnectViewerFromCamera(camId);
                changed = true;
            }
        });
        Object.entries(pendingCameras).forEach(([camId, data]) => {
            if (isCameraDocStale(camId, data, now)) {
                delete pendingCameras[camId];
                delete camUpdatedTracker[camId];
                changed = true;
            }
        });
        if (changed) {
            renderPendingLobby();
            renderDirectorCameraGrid();
            updateAudioLockOptions();
        }
    }

    function subscribeToBroadcastSession() {
        const matchId = getMatchId();
        if (!matchId || !sessionKey || !isAuthorizedOrganizer()) return;
        teardownSessionSubscriptions();
        varReplayBuffers.forEach((b) => (b.frames || []).forEach((f) => revokeFrameUrl(f?.dataUrl)));
        varReplayBuffers.clear();

        const camsColl = collection(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'cams');
        streamsCollUnsub = onSnapshot(camsColl, (snapshot) => {
            const nextOnline = {};
            const nextPending = {};
            const now = Date.now();
            const seenIds = new Set();

            snapshot.forEach((docSnap) => {
                const camId = docSnap.id;
                seenIds.add(camId);
                const data = docSnap.data();
                if (data.status !== 'online' || data.kicked || data.approvalStatus === 'rejected' || isCameraDocStale(camId, data, now)) {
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

            Object.keys(camUpdatedTracker).forEach((id) => {
                if (!seenIds.has(id)) delete camUpdatedTracker[id];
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

        staleCamInterval = setInterval(sweepStaleCameras, 15000);

        directorStateUnsub = onSnapshot(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'meta', 'director_state'), (snap) => {
            if (!snap.exists() || snap.metadata?.hasPendingWrites) return;
            const d = snap.data();
            if (isSpecialClipCam(d.activeCamId)) {
                if (d.varReplay?.active === true && d.varReplay.id) {
                    if (d.varReplay.mode === 'var') {
                        pushVarReviewFrame(d.varReplay, false);
                    } else if (d.varReplay.id !== varOnAirState.id) {
                        startVarOnAirReplay(d.varReplay);
                    }
                }
            } else if (d.activeCamId !== undefined && d.activeCamId !== activeCamId) {
                varOnAirState.active = false;
                varOnAirState.lastImgDrawn = null;
                setActiveCamera(d.activeCamId, false);
            }
            if (d.liveAlert?.id) {
                lastShownAlertId = d.liveAlert.id;
            }
            if (d.lineupOverlay && d.lineupOverlay.id && d.lineupOverlay.id !== lineupOverlayState.id) {
                if (d.lineupOverlay.active) {
                    showLineupOverlay(d.lineupOverlay.side || 'A', {
                        mode: d.lineupOverlay.mode || 'manual',
                        seqDurationMs: d.lineupOverlay.seqDurationMs || 15000,
                        broadcast: false,
                        incomingId: d.lineupOverlay.id
                    });
                } else if (lineupOverlayState.active) {
                    hideLineupOverlay(false);
                }
            }
            if (d.bottomBanner && d.bottomBanner.id && d.bottomBanner.id !== bottomBannerState.id) {
                if (d.bottomBanner.active) {
                    showBottomScoreBanner({
                        reason: d.bottomBanner.reason || 'manual',
                        durationMs: d.bottomBanner.durationMs || 10000,
                        persistent: Boolean(d.bottomBanner.persistent),
                        broadcast: false,
                        incomingId: d.bottomBanner.id
                    });
                } else if (bottomBannerState.active) {
                    hideBottomScoreBanner(false);
                }
            }
        }, (err) => {
            console.warn('Director state listener error:', err.message);
        });
    }

    function captureStingerSnapshot() {
        try {
            const sc = getStreamCanvas();
            if (!sc || !sc.width || !sc.height) return false;
            if (!stingerSnapCanvas) {
                stingerSnapCanvas = document.createElement('canvas');
                stingerSnapCanvas.width = 960;
                stingerSnapCanvas.height = 540;
                stingerSnapCtx = stingerSnapCanvas.getContext('2d');
            }
            if (!stingerSnapCtx) return false;
            stingerSnapCtx.drawImage(sc, 0, 0, 960, 540);
            return true;
        } catch (_) {
            return false;
        }
    }

    function triggerBroadcastStinger(direction = 'in', kind = 'replay') {
        // Stinger wipe is enabled specifically for Goal Replay (2x); VAR & generic replay stay clean cuts
        if (kind !== 'goal_replay') {
            stingerState.active = false;
            return;
        }
        const now = performance.now();
        stingerState.hasSnapshot = captureStingerSnapshot();
        stingerState.active = true;
        stingerState.direction = direction === 'out' ? 'out' : 'in';
        stingerState.kind = 'goal_replay';
        stingerState.startTime = now;
        stingerState.lastTriggeredAt = now;
    }

    function getCompactFrameDataUrl(dataUrl) {
        if (!dataUrl) return '';
        if (!dataUrl.startsWith('blob:') && dataUrl.length <= 120000) return dataUrl;
        const cachedImg = varReplayImgCache.get(dataUrl);
        if (!cachedImg || !cachedImg.complete) return '';
        try {
            if (!varSyncCanvas) {
                varSyncCanvas = document.createElement('canvas');
                varSyncCanvas.width = 640;
                varSyncCanvas.height = 360;
                varSyncCtx = varSyncCanvas.getContext('2d');
            }
            if (!varSyncCtx) return '';
            varSyncCtx.fillStyle = '#06090e';
            varSyncCtx.fillRect(0, 0, 640, 360);
            varSyncCtx.drawImage(cachedImg, 0, 0, 640, 360);
            return varSyncCanvas.toDataURL('image/jpeg', 0.62);
        } catch (_) {
            return '';
        }
    }

    function notifyVarStateChange() {
        window.dispatchEvent(new CustomEvent('scorepo:var-live-changed', {
            detail: { active: varOnAirState.active && varOnAirState.mode === 'var', mode: varOnAirState.mode }
        }));
    }

    function startVarOnAirReplay(opts = {}) {
        const comingFromLive = !isSpecialClipCam(activeCamId);
        const prevLive = comingFromLive
            ? activeCamId
            : (varOnAirState.returnCamId || Object.keys(onlineCameras)[0] || '');
        const chosenSource = opts.sourceId || (prevLive && varReplayBuffers.get(prevLive)?.frames?.length ? prevLive : 'program');
        const bucket = varReplayBuffers.get(chosenSource) || varReplayBuffers.get('program');
        const allFrames = bucket?.frames || [];
        if (allFrames.length === 0) {
            showToast('No replay frames buffered yet — let camera/feed run for a second first.', 'warning');
            return false;
        }
        if (comingFromLive || activeCamId !== VAR_CAM_ID) {
            triggerBroadcastStinger('in', 'replay');
        }
        const latestTs = allFrames[allFrames.length - 1].ts;
        const startTs = Number(opts.startTs) || (latestTs - 8000);
        const endTs = Number(opts.endTs) || latestTs;
        let clipFrames = allFrames.filter((f) => f.ts >= startTs && f.ts <= endTs);
        if (clipFrames.length === 0) clipFrames = allFrames.slice(-80);

        const speed = Number(opts.speed) || 0.5;
        const zoom = Number(opts.zoom) || 1;
        const panX = Number(opts.panX) || 0;
        const panY = Number(opts.panY) || 0;
        const replayId = 'rep_' + Date.now();

        varOnAirState = {
            active: true,
            mode: 'replay',
            id: replayId,
            sourceId: chosenSource,
            frames: clipFrames,
            startTs: clipFrames[0].ts,
            endTs: clipFrames[clipFrames.length - 1].ts,
            speed,
            zoom,
            panX,
            panY,
            returnCamId: prevLive,
            startedAtMs: performance.now(),
            lastImgDrawn: null,
            liveFrameUrl: '',
            liveFrameTs: 0,
            liveClockStr: ''
        };

        previousCamId = prevLive;
        activeCamId = VAR_CAM_ID;
        transitionProgress = 1.0;

        const activeLabel = document.getElementById('program-active-name');
        const tallyLabel = document.getElementById('program-tally-label');
        if (activeLabel) activeLabel.innerText = `Active: Instant Replay (${speed}x)`;
        if (tallyLabel) tallyLabel.innerText = `ON AIR: REPLAY ${speed}x`;

        renderDirectorCameraGrid();
        updateAudioGains();
        notifyVarStateChange();

        const syncPayload = {
            active: true,
            mode: 'replay',
            id: replayId,
            sourceId: chosenSource,
            startTs: varOnAirState.startTs,
            endTs: varOnAirState.endTs,
            speed,
            zoom,
            panX,
            panY,
            returnCamId: prevLive
        };
        broadcastChannel?.postMessage({ type: 'VAR_REPLAY_STATE', varReplay: syncPayload });
        const matchId = getMatchId();
        if (matchId && sessionKey && isAuthorizedOrganizer()) {
            setDoc(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'meta', 'director_state'), {
                activeCamId: VAR_CAM_ID,
                varReplay: syncPayload,
                updatedAt: Date.now()
            }, { merge: true }).catch(() => {});
        }
        showToast(`Instant Replay ON AIR (${speed}x) — tap RETURN LIVE to go back.`, 'success');
        return true;
    }

    function startGoalReplaySequence(opts = {}) {
        const comingFromLive = !isSpecialClipCam(activeCamId);
        const prevLive = comingFromLive
            ? activeCamId
            : (varOnAirState.returnCamId || Object.keys(onlineCameras)[0] || '');
        const primarySource = opts.sourceId || (prevLive && varReplayBuffers.get(prevLive)?.frames?.length ? prevLive : 'program');
        const primaryBucket = varReplayBuffers.get(primarySource) || varReplayBuffers.get('program');
        const primaryFramesAll = primaryBucket?.frames || [];
        if (primaryFramesAll.length === 0) {
            showToast('No goal replay frames buffered yet — let camera/feed run for a few seconds first.', 'warning');
            return false;
        }

        const latestTs = primaryFramesAll[primaryFramesAll.length - 1].ts;
        const clipWindowMs = Number(opts.windowMs) || 8000;
        const startTs = Number(opts.startTs) || (latestTs - clipWindowMs);
        const endTs = Number(opts.endTs) || latestTs;

        let clip1Frames = primaryFramesAll.filter((f) => f.ts >= startTs && f.ts <= endTs);
        if (clip1Frames.length === 0) clip1Frames = primaryFramesAll.slice(-55);

        // Pick a second distinct camera buffer if available (preferring pinned cameras)
        const pinnedSet = new Set(loadPinnedCameras());
        const otherSources = [...varReplayBuffers.entries()]
            .filter(([srcId, b]) => srcId !== primarySource && srcId !== 'program' && (b?.frames?.length || 0) >= 8)
            .sort((a, b) => (pinnedSet.has(b[0]) ? 1 : 0) - (pinnedSet.has(a[0]) ? 1 : 0));

        let clip2;
        if (otherSources.length > 0) {
            const [secSourceId, secBucket] = otherSources[0];
            let secFrames = (secBucket.frames || []).filter((f) => f.ts >= startTs && f.ts <= endTs);
            if (secFrames.length < 8) secFrames = (secBucket.frames || []).slice(-55);
            clip2 = {
                sourceId: secSourceId,
                frames: secFrames,
                startTs: secFrames[0].ts,
                endTs: secFrames[secFrames.length - 1].ts,
                speed: 0.55,
                zoom: 1,
                panX: 0,
                panY: 0,
                label: 'GOAL REPLAY 2/2'
            };
        } else {
            clip2 = {
                sourceId: primarySource,
                frames: clip1Frames,
                startTs: clip1Frames[0].ts,
                endTs: clip1Frames[clip1Frames.length - 1].ts,
                speed: 0.45,
                zoom: 1.5,
                panX: 0,
                panY: 0,
                label: 'GOAL REPLAY 2/2'
            };
        }

        const clip1 = {
            sourceId: primarySource,
            frames: clip1Frames,
            startTs: clip1Frames[0].ts,
            endTs: clip1Frames[clip1Frames.length - 1].ts,
            speed: 0.65,
            zoom: 1,
            panX: 0,
            panY: 0,
            label: 'GOAL REPLAY 1/2'
        };

        const queue = [clip1, clip2];
        const replayId = 'goalrep_' + Date.now();

        triggerBroadcastStinger('in', 'goal_replay');

        varOnAirState = {
            active: true,
            mode: 'goal_replay',
            id: replayId,
            sourceId: clip1.sourceId,
            frames: clip1.frames,
            startTs: clip1.startTs,
            endTs: clip1.endTs,
            speed: clip1.speed,
            zoom: clip1.zoom,
            panX: clip1.panX,
            panY: clip1.panY,
            returnCamId: prevLive,
            startedAtMs: performance.now(),
            lastImgDrawn: null,
            liveFrameUrl: '',
            liveFrameTs: 0,
            liveClockStr: '',
            queue,
            queueIndex: 0,
            clipLabel: clip1.label,
            showBannerAfter: true
        };

        previousCamId = prevLive;
        activeCamId = VAR_CAM_ID;
        transitionProgress = 1.0;

        const activeLabel = document.getElementById('program-active-name');
        const tallyLabel = document.getElementById('program-tally-label');
        if (activeLabel) activeLabel.innerText = `Active: Goal Replay 1/2 (${clip1.speed}x)`;
        if (tallyLabel) tallyLabel.innerText = 'ON AIR: GOAL REPLAY 1/2';

        renderDirectorCameraGrid();
        updateAudioGains();
        notifyVarStateChange();

        const syncPayload = {
            active: true,
            mode: 'goal_replay',
            id: replayId,
            clips: queue.map((c) => ({
                sourceId: c.sourceId,
                startTs: c.startTs,
                endTs: c.endTs,
                speed: c.speed,
                zoom: c.zoom,
                panX: c.panX,
                panY: c.panY,
                label: c.label
            })),
            returnCamId: prevLive
        };
        broadcastChannel?.postMessage({ type: 'VAR_REPLAY_STATE', varReplay: syncPayload });
        const matchId = getMatchId();
        if (matchId && sessionKey && isAuthorizedOrganizer()) {
            setDoc(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'meta', 'director_state'), {
                activeCamId: VAR_CAM_ID,
                varReplay: syncPayload,
                updatedAt: Date.now()
            }, { merge: true }).catch(() => {});
        }
        showToast(otherSources.length > 0
            ? 'Goal Replay (2×) ON AIR — Main Angle → Angle 2 → Score Banner.'
            : 'Goal Replay (2×) ON AIR — Replay 1 → Slow-Mo Close-Up → Score Banner.', 'success');
        return true;
    }

    function pushVarReviewFrame(opts = {}, broadcast = true) {
        const wasVarManual = varOnAirState.active && varOnAirState.mode === 'var' && activeCamId === VAR_REVIEW_CAM_ID;
        const comingFromLive = !isSpecialClipCam(activeCamId);
        const prevLive = comingFromLive
            ? activeCamId
            : (varOnAirState.returnCamId || Object.keys(onlineCameras)[0] || '');

        const chosenSource = opts.sourceId || varOnAirState.sourceId || (prevLive && varReplayBuffers.get(prevLive)?.frames?.length ? prevLive : 'program');
        let dataUrl = opts.dataUrl || opts.frameDataUrl || '';
        let frameTs = Number(opts.ts || opts.frameTs) || 0;
        let clockStr = opts.clockStr || '';

        if (!dataUrl) {
            const bucket = varReplayBuffers.get(chosenSource) || varReplayBuffers.get('program');
            const frames = bucket?.frames || [];
            if (frames.length === 0) {
                if (broadcast) showToast('No VAR frames buffered yet — let camera/feed run first.', 'warning');
                return false;
            }
            const pick = frameTs
                ? frames.reduce((best, f) => (!best || Math.abs(f.ts - frameTs) < Math.abs(best.ts - frameTs) ? f : best), null)
                : frames[frames.length - 1];
            dataUrl = pick?.dataUrl || '';
            frameTs = pick?.ts || Date.now();
            clockStr = pick?.clockStr || '';
        }

        if (!wasVarManual && activeCamId !== VAR_REVIEW_CAM_ID) {
            triggerBroadcastStinger('in', 'var');
        }

        const revId = opts.id || (wasVarManual && varOnAirState.id ? varOnAirState.id : ('varrev_' + Date.now()));
        const speed = Number(opts.speed) || varOnAirState.speed || 0.5;
        const zoom = Number(opts.zoom) || 1;
        const panX = Number(opts.panX) || 0;
        const panY = Number(opts.panY) || 0;

        varOnAirState = {
            ...varOnAirState,
            active: true,
            mode: 'var',
            id: revId,
            sourceId: chosenSource,
            speed,
            zoom,
            panX,
            panY,
            returnCamId: prevLive,
            liveFrameUrl: dataUrl,
            liveFrameTs: frameTs,
            liveClockStr: clockStr
        };

        if (activeCamId !== VAR_REVIEW_CAM_ID) {
            previousCamId = prevLive;
            activeCamId = VAR_REVIEW_CAM_ID;
            transitionProgress = 1.0;
            renderDirectorCameraGrid();
            updateAudioGains();
            notifyVarStateChange();
        }

        const activeLabel = document.getElementById('program-active-name');
        const tallyLabel = document.getElementById('program-tally-label');
        if (activeLabel) activeLabel.innerText = `Active: VAR Review (${zoom}x)`;
        if (tallyLabel) tallyLabel.innerText = `ON AIR: VAR REVIEW`;

        if (!broadcast) return true;

        const compactSyncUrl = getCompactFrameDataUrl(dataUrl) || dataUrl;
        const channelPayload = {
            active: true,
            mode: 'var',
            id: revId,
            sourceId: chosenSource,
            frameTs,
            clockStr,
            speed,
            zoom,
            panX,
            panY,
            returnCamId: prevLive,
            frameDataUrl: compactSyncUrl
        };
        broadcastChannel?.postMessage({ type: 'VAR_REPLAY_STATE', varReplay: channelPayload });

        const matchId = getMatchId();
        if (matchId && sessionKey && isAuthorizedOrganizer()) {
            const flushFirestore = () => {
                lastVarFirestoreSyncAt = Date.now();
                const compactUrl = getCompactFrameDataUrl(varOnAirState.liveFrameUrl);
                const dbPayload = {
                    active: true,
                    mode: 'var',
                    id: varOnAirState.id,
                    sourceId: varOnAirState.sourceId,
                    frameTs: varOnAirState.liveFrameTs,
                    clockStr: varOnAirState.liveClockStr,
                    speed: varOnAirState.speed,
                    zoom: varOnAirState.zoom,
                    panX: varOnAirState.panX,
                    panY: varOnAirState.panY,
                    returnCamId: varOnAirState.returnCamId,
                    ...(compactUrl ? { frameDataUrl: compactUrl } : {})
                };
                setDoc(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'meta', 'director_state'), {
                    activeCamId: VAR_REVIEW_CAM_ID,
                    varReplay: dbPayload,
                    updatedAt: Date.now()
                }, { merge: true }).catch(() => {});
            };
            const elapsed = Date.now() - lastVarFirestoreSyncAt;
            if (varFirestoreSyncTimer) {
                clearTimeout(varFirestoreSyncTimer);
                varFirestoreSyncTimer = null;
            }
            if (!wasVarManual || elapsed >= 150) {
                flushFirestore();
            } else {
                varFirestoreSyncTimer = setTimeout(() => {
                    varFirestoreSyncTimer = null;
                    if (varOnAirState.active && varOnAirState.mode === 'var') flushFirestore();
                }, 150 - elapsed);
            }
        }
        return true;
    }

    function stopVarManualReview(nextCamId = null) {
        if (varFirestoreSyncTimer) {
            clearTimeout(varFirestoreSyncTimer);
            varFirestoreSyncTimer = null;
        }
        if (!(varOnAirState.active && varOnAirState.mode === 'var') && activeCamId !== VAR_REVIEW_CAM_ID) return;
        const prevValid = varOnAirState.returnCamId && onlineCameras[varOnAirState.returnCamId]
            ? varOnAirState.returnCamId
            : '';
        const firstOnline = Object.keys(onlineCameras)[0] || '';
        const targetCam = (nextCamId !== null && !isSpecialClipCam(nextCamId))
            ? nextCamId
            : (prevValid || firstOnline);
        triggerBroadcastStinger('out', 'var');
        varOnAirState.active = false;
        varOnAirState.lastImgDrawn = null;
        notifyVarStateChange();
        setActiveCamera(targetCam, true, true);
    }

    function stopVarOnAirReplay(nextCamId = null) {
        if (varFirestoreSyncTimer) {
            clearTimeout(varFirestoreSyncTimer);
            varFirestoreSyncTimer = null;
        }
        if (!varOnAirState.active && !isSpecialClipCam(activeCamId)) return;
        const prevMode = varOnAirState.mode || (activeCamId === VAR_REVIEW_CAM_ID ? 'var' : 'replay');
        const prevValid = varOnAirState.returnCamId && onlineCameras[varOnAirState.returnCamId]
            ? varOnAirState.returnCamId
            : '';
        const firstOnline = Object.keys(onlineCameras)[0] || '';
        const targetCam = (nextCamId !== null && !isSpecialClipCam(nextCamId))
            ? nextCamId
            : (prevValid || firstOnline);
        triggerBroadcastStinger('out', prevMode);
        varOnAirState.active = false;
        varOnAirState.lastImgDrawn = null;
        notifyVarStateChange();
        if (isSpecialClipCam(activeCamId) || (targetCam && targetCam !== activeCamId)) {
            setActiveCamera(targetCam, true, true);
            return;
        }
        broadcastChannel?.postMessage({ type: 'VAR_REPLAY_STATE', varReplay: { active: false, targetCamId: targetCam } });
        const matchId = getMatchId();
        if (matchId && sessionKey && isAuthorizedOrganizer()) {
            setDoc(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'meta', 'director_state'), {
                activeCamId: targetCam,
                varReplay: { active: false },
                updatedAt: Date.now()
            }, { merge: true }).catch(() => {});
        }
    }

    function setActiveCamera(camId, broadcast = true, skipExitStinger = false) {
        if (camId === VAR_CAM_ID) {
            return startVarOnAirReplay({});
        }
        if (camId === VAR_REVIEW_CAM_ID) {
            return pushVarReviewFrame({}, broadcast);
        }
        if (varFirestoreSyncTimer) {
            clearTimeout(varFirestoreSyncTimer);
            varFirestoreSyncTimer = null;
        }
        const wasVarActive = varOnAirState.active || isSpecialClipCam(activeCamId);
        const prevMode = varOnAirState.mode || (activeCamId === VAR_REVIEW_CAM_ID ? 'var' : 'replay');
        if (wasVarActive) {
            if (!skipExitStinger) triggerBroadcastStinger('out', prevMode);
            varOnAirState.active = false;
            varOnAirState.lastImgDrawn = null;
            notifyVarStateChange();
            if (broadcast) {
                broadcastChannel?.postMessage({ type: 'VAR_REPLAY_STATE', varReplay: { active: false, targetCamId: camId } });
            }
        }
        ensureAudioContext();
        if (camId !== activeCamId) {
            previousCamId = isSpecialClipCam(activeCamId) ? '' : activeCamId;
            activeCamId = camId;
            transitionProgress = transitionMode === 'dissolve' ? 0.0 : 1.0;
        }

        const camData = onlineCameras[camId];
        const name = camData?.name || (camId ? camId : 'Standby');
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
                    ...(wasVarActive ? { varReplay: { active: false } } : {}),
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

        if (broadcast) showToast(camId ? `Live program switched to ${name}` : 'Switched back to Standby', 'success');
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

    function getCaptureDims(res = selectedResolution) {
        if (res === '1080p') return { width: 1920, height: 1080 };
        if (res === '480p') return { width: 854, height: 480 };
        return { width: 1280, height: 720 };
    }

    async function acquireStreamWithFallback(attempts) {
        let lastErr = null;
        for (const constraints of attempts) {
            try {
                return await navigator.mediaDevices.getUserMedia(constraints);
            } catch (e) {
                lastErr = e;
                if (e?.name === 'NotAllowedError') throw e;
            }
        }
        throw lastErr || new Error('Camera unavailable');
    }

    async function addLocalDirectorWebcam() {
        if (!isAuthorizedOrganizer()) return;
        ensureAudioContext();
        try {
            const { width, height } = getCaptureDims(selectedResolution);
            const attempts = [
                {
                    video: {
                        facingMode: { ideal: 'environment' },
                        width: { ideal: width },
                        height: { ideal: height },
                        frameRate: { ideal: targetFps, max: targetFps }
                    },
                    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
                },
                {
                    video: {
                        facingMode: { ideal: 'environment' },
                        width: { ideal: width },
                        height: { ideal: height },
                        frameRate: { ideal: targetFps }
                    },
                    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
                },
                { video: { facingMode: { ideal: 'environment' }, width: { ideal: width }, height: { ideal: height } }, audio: true },
                ...(selectedResolution === '1080p'
                    ? [{ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: true }]
                    : []),
                {
                    video: {
                        facingMode: { ideal: 'environment' },
                        width: { ideal: width },
                        height: { ideal: height },
                        frameRate: { ideal: targetFps }
                    },
                    audio: false
                },
                { video: { width: { ideal: width }, height: { ideal: height } }, audio: false },
                { video: { facingMode: { ideal: 'environment' } }, audio: true },
                { video: true, audio: false }
            ];

            const camId = 'cam_director_pc';
            const oldStream = remoteCameraStreams[camId] || null;
            let stream = null;
            try {
                stream = await acquireStreamWithFallback(attempts);
            } catch (err) {
                if (oldStream && (err?.name === 'NotReadableError' || err?.name === 'AbortError')) {
                    oldStream.getTracks().forEach((t) => t.stop());
                    delete remoteCameraStreams[camId];
                    detachStreamFromAudioMixer(camId);
                    await new Promise((r) => setTimeout(r, 120));
                    stream = await acquireStreamWithFallback(attempts);
                } else {
                    throw err;
                }
            }

            stream.getVideoTracks().forEach((t) => { try { t.contentHint = 'motion'; } catch (_) {} });
            if (oldStream && oldStream !== stream) {
                oldStream.getTracks().forEach((t) => t.stop());
                detachStreamFromAudioMixer(camId);
            }
            remoteCameraStreams[camId] = stream;
            onlineCameras[camId] = { camId, name: 'This Device Cam', status: 'online', approvalStatus: 'approved', resolution: selectedResolution, fps: targetFps };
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
            if (videoEl) {
                videoEl.srcObject = stream;
                videoEl.play().catch(() => {});
            }
            if (!activeCamId) setActiveCamera(camId, true);
            renderDirectorCameraGrid();
            updateAudioLockOptions();
            showToast(`This device camera ready (${selectedResolution} @ ${targetFps}fps).`, 'success');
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
            if (remoteCameraStreams[camId]) {
                remoteCameraStreams[camId].getTracks().forEach((t) => t.stop());
                detachStreamFromAudioMixer(camId);
            }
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
            if (videoEl) {
                videoEl.srcObject = stream;
                videoEl.play().catch(() => {});
            }
            if (!activeCamId) setActiveCamera(camId, true);
            renderDirectorCameraGrid();
            updateAudioLockOptions();
            showToast('Screen share added to switcher.', 'success');
        } catch (err) {
            showToast('Screen share cancelled or blocked: ' + err.message, 'warning');
        }
    }

    function syncAudioModeToProgram() {
        const matchId = getMatchId();
        if (!matchId || !sessionKey || !isAuthorizedOrganizer()) return;
        setDoc(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'meta', 'director_state'), {
            audioMode,
            lockedAudioCamId: lockedAudioCamId || '',
            updatedAt: Date.now()
        }, { merge: true }).catch(() => {});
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
            lockedAudioCamId = '';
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
        syncAudioModeToProgram();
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
        syncAudioModeToProgram();
        showToast(`Audio locked to ${onlineCameras[camId]?.name || camId}`, 'success');
    }

    async function syncLocalDirectorCamConstraints() {
        const localStream = remoteCameraStreams['cam_director_pc'];
        if (!localStream) return;
        const { width, height } = getCaptureDims(selectedResolution);
        const vTrack = localStream.getVideoTracks()[0];
        if (!vTrack || vTrack.readyState === 'ended' || typeof vTrack.applyConstraints !== 'function') return;

        const constraintSteps = [
            { width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: targetFps, max: targetFps } },
            { width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: targetFps } },
            { width: { ideal: width }, height: { ideal: height } }
        ];
        for (const c of constraintSteps) {
            try {
                await vTrack.applyConstraints(c);
                if (onlineCameras['cam_director_pc']) {
                    onlineCameras['cam_director_pc'].resolution = selectedResolution;
                    onlineCameras['cam_director_pc'].fps = targetFps;
                }
                return;
            } catch (_) {}
        }
        console.warn('Director webcam applyConstraints fallback exhausted for', selectedResolution, targetFps);
    }

    function setDirectorResolution(res) {
        if (mediaRecorder && mediaRecorder.state === 'recording') {
            const sel = document.getElementById('director-res-select');
            if (sel) sel.value = selectedResolution;
            showToast('Stop recording before changing program output resolution.', 'warning');
            return;
        }
        selectedResolution = ['480p', '720p', '1080p'].includes(res) ? res : '720p';
        const dims = getCaptureDims(selectedResolution);
        canvasW = dims.width;
        canvasH = dims.height;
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
        syncLocalDirectorCamConstraints();
        showToast(`Program output resolution: ${selectedResolution}`, 'success');
    }

    function setDirectorFrameRate(fps) {
        const num = Number(fps);
        targetFps = [24, 30, 60].includes(num) ? num : 30;
        framePacer?.setFps(targetFps);
        syncLocalDirectorCamConstraints();
        showToast(`Broadcast frame rate: ${targetFps} FPS`, 'success');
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
        ctx.fillText('SCOREPO TV • BROADCAST PROGRAM FEED', 960, 540);
        ctx.restore();
    }

    function drawVideoCover(ctx, videoEl) {
        const vw = videoEl.videoWidth || 1280;
        const vh = videoEl.videoHeight || 720;
        const targetRatio = 1920 / 1080;
        const videoRatio = vw / vh;
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        if (videoRatio < 1.0) {
            // Vertical phone feed: avoid extreme 2.67x cover zoom blur; render dimmed cover backdrop + sharp centered frame
            const bgW = 1920;
            const bgH = 1920 / videoRatio;
            ctx.globalAlpha = 0.25;
            ctx.drawImage(videoEl, 0, (1080 - bgH) / 2, bgW, bgH);
            ctx.globalAlpha = 1;
            const fgH = 1080;
            const fgW = 1080 * videoRatio;
            ctx.drawImage(videoEl, (1920 - fgW) / 2, 0, fgW, fgH);
            ctx.restore();
            return;
        }
        let drawW = 1920;
        let drawH = 1080;
        let dx = 0;
        let dy = 0;
        if (Math.abs(videoRatio - targetRatio) > 0.02) {
            if (videoRatio > targetRatio) {
                drawH = 1080;
                drawW = 1080 * videoRatio;
                dx = (1920 - drawW) / 2;
            } else {
                drawW = 1920;
                drawH = 1920 / videoRatio;
                dy = (1080 - drawH) / 2;
            }
        }
        ctx.drawImage(videoEl, dx, dy, drawW, drawH);
        ctx.restore();
    }

    function getLiveCameraVideoEl(preferredCamId = '') {
        const candidates = [];
        if (preferredCamId && !isSpecialClipCam(preferredCamId)) candidates.push(preferredCamId);
        if (activeCamId && !isSpecialClipCam(activeCamId) && !candidates.includes(activeCamId)) candidates.push(activeCamId);
        Object.keys(onlineCameras).forEach((id) => {
            if (!isSpecialClipCam(id) && !candidates.includes(id)) candidates.push(id);
        });
        for (const id of candidates) {
            const vid = document.getElementById(`webrtc-vid-${id}`);
            if (vid && vid.readyState >= 2 && !vid.paused) return vid;
        }
        return null;
    }

    function drawVideoIntoBox(ctx, videoEl, bx, by, bw, bh) {
        if (!videoEl) return false;
        const vw = videoEl.videoWidth || 1280;
        const vh = videoEl.videoHeight || 720;
        const srcRatio = vw / vh;
        const dstRatio = bw / bh;
        let dw = bw, dh = bh, dx = bx, dy = by;
        if (srcRatio > dstRatio) {
            dh = bh;
            dw = bh * srcRatio;
            dx = bx + (bw - dw) / 2;
        } else {
            dw = bw;
            dh = bw / srcRatio;
            dy = by + (bh - dh) / 2;
        }
        ctx.save();
        ctx.beginPath();
        ctx.rect(bx, by, bw, bh);
        ctx.clip();
        ctx.drawImage(videoEl, dx, dy, dw, dh);
        ctx.restore();
        return true;
    }

    function drawVarPillBadge(ctx, text, color, x, y, alignRight = false) {
        ctx.save();
        ctx.font = '900 16px Inter, system-ui, sans-serif';
        const tw = ctx.measureText(text).width;
        const bw = tw + 44;
        const bx = alignRight ? (x - bw) : x;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.roundRect(bx, y, bw, 36, 8);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(bx + 18, y + 18, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.textAlign = 'left';
        ctx.fillText(text, bx + 32, y + 24);
        ctx.restore();
    }

    function drawCachedReplayOrVarFrame(ctx, dataUrl, badgeText, badgeColor, sideBySide = false) {
        if (!dataUrl && !varOnAirState.lastImgDrawn) return false;
        let cached = dataUrl ? varReplayImgCache.get(dataUrl) : null;
        if (dataUrl && !cached) {
            const img = new Image();
            img.src = dataUrl;
            varReplayImgCache.set(dataUrl, img);
            if (varReplayImgCache.size > 320) {
                varReplayImgCache.delete(varReplayImgCache.keys().next().value);
            }
            cached = img;
        }
        const imgToDraw = (cached && cached.complete) ? cached : varOnAirState.lastImgDrawn;
        ctx.fillStyle = '#06090e';
        ctx.fillRect(0, 0, 1920, 1080);

        if (sideBySide) {
            // LEFT PANE: Live Camera Feed (clean, no overlays)
            const leftW = 957;
            const rightX = 963;
            const rightW = 957;
            const liveVid = getLiveCameraVideoEl(varOnAirState.returnCamId);
            if (liveVid) {
                drawVideoIntoBox(ctx, liveVid, 0, 0, leftW, 1080);
            } else {
                ctx.fillStyle = '#0b1220';
                ctx.fillRect(0, 0, leftW, 1080);
                ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
                ctx.font = '800 22px Inter, system-ui, sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('LIVE CAMERA STANDBY', leftW / 2, 540);
            }
            drawVarPillBadge(ctx, 'LIVE STREAM', '#16a34a', 32, 36, false);

            // RIGHT PANE: VAR Review Frame (with zoom & pan)
            ctx.save();
            ctx.beginPath();
            ctx.rect(rightX, 0, rightW, 1080);
            ctx.clip();
            if (imgToDraw && imgToDraw.complete) {
                varOnAirState.lastImgDrawn = imgToDraw;
                const iw = imgToDraw.naturalWidth || 854;
                const ih = imgToDraw.naturalHeight || 480;
                const baseScale = Math.max(rightW / iw, 1080 / ih);
                const z = varOnAirState.zoom || 1;
                const dw = iw * baseScale * z;
                const dh = ih * baseScale * z;
                const maxX = Math.max(0, (dw - rightW) / 2);
                const maxY = Math.max(0, (dh - 1080) / 2);
                const px = Math.max(-maxX, Math.min(maxX, (varOnAirState.panX || 0) * (rightW / 960)));
                const py = Math.max(-maxY, Math.min(maxY, (varOnAirState.panY || 0) * (1080 / 540)));
                ctx.drawImage(imgToDraw, rightX + (rightW - dw) / 2 + px, (1080 - dh) / 2 + py, dw, dh);
            }
            ctx.restore();
            drawVarPillBadge(ctx, badgeText, badgeColor, 1920 - 32, 36, true);

            // Crisp Broadcast Split Divider
            const divGrad = ctx.createLinearGradient(0, 0, 0, 1080);
            divGrad.addColorStop(0, '#ef4444');
            divGrad.addColorStop(0.5, '#f59e0b');
            divGrad.addColorStop(1, '#ef4444');
            ctx.fillStyle = divGrad;
            ctx.fillRect(leftW, 0, 6, 1080);
            return true;
        }

        if (imgToDraw && imgToDraw.complete) {
            varOnAirState.lastImgDrawn = imgToDraw;
            const z = varOnAirState.zoom || 1;
            const scaleFactor = 1920 / 960;
            const dw = 1920 * z;
            const dh = 1080 * z;
            const maxX = Math.max(0, (dw - 1920) / 2);
            const maxY = Math.max(0, (dh - 1080) / 2);
            const px = Math.max(-maxX, Math.min(maxX, (varOnAirState.panX || 0) * scaleFactor));
            const py = Math.max(-maxY, Math.min(maxY, (varOnAirState.panY || 0) * scaleFactor));
            ctx.drawImage(imgToDraw, (1920 - dw) / 2 + px, (1080 - dh) / 2 + py, dw, dh);
        }

        drawVarPillBadge(ctx, badgeText, badgeColor, 1920 - 60, 48, true);
        return true;
    }

    function drawVarReplayFrame(ctx) {
        if (varOnAirState.mode === 'var') {
            const zoomTxt = (varOnAirState.zoom || 1) > 1 ? ` • ${varOnAirState.zoom}x` : '';
            return drawCachedReplayOrVarFrame(ctx, varOnAirState.liveFrameUrl, `VAR REVIEW${zoomTxt}`, '#dc2626', true);
        }
        const frames = varOnAirState.frames || [];
        if (frames.length === 0) {
            stopVarOnAirReplay();
            return false;
        }
        const elapsedMs = performance.now() - varOnAirState.startedAtMs;
        const rawIdx = Math.floor((elapsedMs * varOnAirState.speed) / VAR_CAPTURE_INTERVAL_MS);

        if (varOnAirState.mode === 'goal_replay' && rawIdx >= frames.length) {
            const nextIdx = (varOnAirState.queueIndex || 0) + 1;
            if (Array.isArray(varOnAirState.queue) && nextIdx < varOnAirState.queue.length) {
                const nextClip = varOnAirState.queue[nextIdx];
                triggerBroadcastStinger('in', 'goal_replay');
                varOnAirState.queueIndex = nextIdx;
                varOnAirState.sourceId = nextClip.sourceId;
                varOnAirState.frames = nextClip.frames;
                varOnAirState.startTs = nextClip.startTs;
                varOnAirState.endTs = nextClip.endTs;
                varOnAirState.speed = nextClip.speed;
                varOnAirState.zoom = nextClip.zoom;
                varOnAirState.panX = nextClip.panX || 0;
                varOnAirState.panY = nextClip.panY || 0;
                varOnAirState.clipLabel = nextClip.label || `GOAL REPLAY ${nextIdx + 1}/${varOnAirState.queue.length}`;
                varOnAirState.startedAtMs = performance.now();
                const activeLabel = document.getElementById('program-active-name');
                const tallyLabel = document.getElementById('program-tally-label');
                if (activeLabel) activeLabel.innerText = `Active: ${varOnAirState.clipLabel} (${nextClip.speed}x)`;
                if (tallyLabel) tallyLabel.innerText = `ON AIR: ${varOnAirState.clipLabel}`;
                const firstFrame = nextClip.frames[0];
                return firstFrame
                    ? drawCachedReplayOrVarFrame(ctx, firstFrame.dataUrl, varOnAirState.clipLabel, '#16a34a', false)
                    : false;
            }
            const shouldShowBanner = Boolean(varOnAirState.showBannerAfter);
            varOnAirState.showBannerAfter = false;
            stopVarOnAirReplay();
            if (shouldShowBanner) {
                showBottomScoreBanner({ reason: 'goal', durationMs: 10000, persistent: false, broadcast: true });
            }
            return false;
        }

        const idx = Math.min(rawIdx, frames.length - 1);
        const frame = frames[Math.max(0, idx)];
        const badgeTxt = varOnAirState.mode === 'goal_replay'
            ? (varOnAirState.clipLabel || 'GOAL REPLAY')
            : `REPLAY • ${varOnAirState.speed}x`;
        const badgeCol = varOnAirState.mode === 'goal_replay' ? '#16a34a' : '#0284c7';
        return drawCachedReplayOrVarFrame(ctx, frame.dataUrl, badgeTxt, badgeCol, false);
    }

    function easeInOutCubic(t) {
        return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    }

    function drawBroadcastStinger(ctx, now) {
        if (!stingerState.active) return;
        const p = Math.min(1, Math.max(0, (now - stingerState.startTime) / STINGER_DURATION_MS));
        if (p >= 1) {
            stingerState.active = false;
            return;
        }
        const m = getMatchData();
        const rawLogo = (typeof getTournamentLogo === 'function' ? getTournamentLogo() : '') || m?.tournamentLogo || m?.logo || '';
        const logoEntry = rawLogo ? getCachedLogoImage(rawLogo) : null;
        const hasLogo = Boolean(logoEntry && logoEntry.loaded && !logoEntry.failed);

        const dir = stingerState.direction === 'out' ? -1 : 1;
        const slant = 280;
        const totalSpan = 1920 + slant * 2;
        const accentColor = stingerState.kind === 'var' ? '#dc2626' : '#22c55e';
        const secondAccent = stingerState.kind === 'var' ? '#f59e0b' : '#38bdf8';

        // Left-to-right on 'in', right-to-left on 'out'
        let leadEdge, trailEdge;
        if (p < 0.44) {
            const k = easeInOutCubic(p / 0.44);
            leadEdge = dir > 0 ? (-slant + k * totalSpan) : (1920 + slant - k * totalSpan);
            trailEdge = dir > 0 ? -slant * 2 : (1920 + slant * 2);
        } else if (p <= 0.56) {
            leadEdge = dir > 0 ? (1920 + slant * 2) : -slant * 2;
            trailEdge = dir > 0 ? -slant * 2 : (1920 + slant * 2);
        } else {
            const k = easeInOutCubic((p - 0.56) / 0.44);
            leadEdge = dir > 0 ? (1920 + slant * 2) : -slant * 2;
            trailEdge = dir > 0 ? (-slant + k * totalSpan) : (1920 + slant - k * totalSpan);
        }

        const fillSlantedBand = (xA, xB, color) => {
            const minX = Math.min(xA, xB);
            const maxX = Math.max(xA, xB);
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.moveTo(minX - slant * 0.5, 0);
            ctx.lineTo(maxX + slant * 0.5, 0);
            ctx.lineTo(maxX - slant * 0.5, 1080);
            ctx.lineTo(minX - slant * 1.5, 1080);
            ctx.closePath();
            ctx.fill();
        };

        ctx.save();
        if (p < 0.44) {
            fillSlantedBand(leadEdge, trailEdge, secondAccent);
            fillSlantedBand(leadEdge - dir * 56, trailEdge, accentColor);
            fillSlantedBand(leadEdge - dir * 112, trailEdge, '#1e1b4b');
        } else if (p <= 0.56) {
            ctx.fillStyle = '#1e1b4b';
            ctx.fillRect(0, 0, 1920, 1080);
        } else {
            fillSlantedBand(trailEdge + dir * 112, leadEdge, secondAccent);
            fillSlantedBand(trailEdge + dir * 56, leadEdge, accentColor);
            fillSlantedBand(trailEdge, leadEdge, '#1e1b4b');
        }

        if (hasLogo && p > 0.16 && p < 0.84) {
            let alpha = 1;
            if (p < 0.36) alpha = (p - 0.16) / 0.2;
            else if (p > 0.64) alpha = (0.84 - p) / 0.2;
            const scale = 0.82 + easeInOutCubic(Math.min(1, p / 0.65)) * 0.24;
            ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
            ctx.translate(960, 540);
            ctx.scale(scale, scale);

            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(0, 0, 175, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = accentColor;
            ctx.lineWidth = 8;
            ctx.beginPath();
            ctx.arc(0, 0, 188, 0, Math.PI * 2);
            ctx.stroke();

            drawContainedLogo(ctx, logoEntry, 0, 0, 240, 240);
        }
        ctx.restore();
    }

    function drawActiveVideo(ctx) {
        if (stingerState.active && stingerState.hasSnapshot && stingerSnapCanvas) {
            const p = (performance.now() - stingerState.startTime) / STINGER_DURATION_MS;
            if (p < 0.48) {
                ctx.drawImage(stingerSnapCanvas, 0, 0, 1920, 1080);
                return;
            }
        }
        if (isSpecialClipCam(activeCamId) && varOnAirState.active) {
            if (drawVarReplayFrame(ctx)) return;
        }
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
                drawVideoCover(ctx, prevVid);
                ctx.globalAlpha = transitionProgress;
                drawVideoCover(ctx, activeVid);
                ctx.globalAlpha = 1.0;
            } else {
                drawVideoCover(ctx, activeVid);
            }
        } else {
            drawStandbyCard(ctx);
        }
    }

    const cachedLogoImages = new Map();
    function getCachedLogoImage(src) {
        const key = String(src || '').trim();
        if (!key) return null;
        if (cachedLogoImages.has(key)) return cachedLogoImages.get(key);
        const img = new Image();
        if (!key.startsWith('data:')) img.crossOrigin = 'anonymous';
        const entry = { img, loaded: false, failed: false };
        img.onload = () => { entry.loaded = true; };
        img.onerror = () => { entry.failed = true; };
        img.src = key;
        cachedLogoImages.set(key, entry);
        return entry;
    }

    function drawContainedLogo(ctx, entry, centerX, centerY, maxW, maxH) {
        if (!entry || !entry.loaded || entry.failed) return;
        const img = entry.img;
        const nw = img.naturalWidth || maxW;
        const nh = img.naturalHeight || maxH;
        const scale = Math.min(maxW / nw, maxH / nh);
        const dw = nw * scale;
        const dh = nh * scale;
        try {
            ctx.drawImage(img, centerX - dw / 2, centerY - dh / 2, dw, dh);
        } catch {}
    }

    function drawScorebug(ctx) {
        const m = getMatchData();
        if (!m || m.status === 'Pending') return;

        const pos = POSITIONS[currentPosIndex];
        const totalSeconds = Math.max(0, Number(getMatchSeconds()) || 0);
        const mins = Math.floor(totalSeconds / 60);
        const secs = totalSeconds % 60;
        const clockStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
        const addedTime = m.status === '1H' ? m.addedTime?.firstHalf
            : m.status === '2H' ? m.addedTime?.secondHalf
            : m.status === 'ET1' ? m.addedTime?.etFirstHalf
            : m.status === 'ET2' ? m.addedTime?.etSecondHalf : null;

        scorebugCache.draw(ctx, {
            pos,
            codeA: getShortCode(m.teamA || 'Team A'),
            codeB: getShortCode(m.teamB || 'Team B'),
            sA: m.scoreA !== undefined ? m.scoreA : 0,
            sB: m.scoreB !== undefined ? m.scoreB : 0,
            rA: m.stats?.A?.reds?.length || 0,
            rB: m.stats?.B?.reds?.length || 0,
            clockStr,
            addedTime,
            logoA: getCachedLogoImage(m.teamA?.logo || 'logo.png'),
            logoB: getCachedLogoImage(m.teamB?.logo || 'logo.png')
        });
    }

    function drawLiveCornerBug(ctx) {
        const m = getMatchData();
        if (!m) return;

        const isLive = Boolean(m.status) && !['Pending', 'FINISHED', 'FT', 'HT', 'ET HT'].includes(m.status);
        const statusText = isLive ? 'LIVE' : formatPhaseLabel(m.status);
        cornerBugCache.draw(ctx, { statusText, isLive });
    }

    function drawAlerts(ctx) {
        if (activeAlerts.length === 0) return;

        const now = performance.now();
        activeAlerts = activeAlerts.filter((a) => (now - a.startTime) <= a.duration);

        activeAlerts.forEach((alert) => {
            drawProAlertBug(ctx, alert, { now, getImage: getCachedLogoImage });
        });
    }

    function clearLineupTimers() {
        if (lineupSeqTimer) {
            clearTimeout(lineupSeqTimer);
            lineupSeqTimer = null;
        }
        if (lineupUiTickTimer) {
            clearInterval(lineupUiTickTimer);
            lineupUiTickTimer = null;
        }
    }

    function notifyLineupOverlayUi() {
        if (typeof onLineupOverlayChange === 'function') {
            onLineupOverlayChange(getLineupOverlayState());
        }
    }

    function getLineupOverlayState() {
        const remainingSec = (lineupOverlayState.active && lineupOverlayState.mode === 'sequence' && lineupOverlayState.seqStepEndsAt > 0)
            ? Math.max(0, Math.ceil((lineupOverlayState.seqStepEndsAt - Date.now()) / 1000))
            : 0;
        return {
            active: Boolean(lineupOverlayState.active),
            side: lineupOverlayState.side,
            mode: lineupOverlayState.mode,
            remainingSec
        };
    }

    function syncLineupOverlayState(syncObj) {
        try {
            broadcastChannel?.postMessage({ type: 'LINEUP_OVERLAY_STATE', lineupOverlay: syncObj });
        } catch (_) {}

        const matchId = getMatchId();
        if (!matchId || !isAuthorizedOrganizer()) return;

        if (sessionKey) {
            setDoc(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'meta', 'director_state'), {
                lineupOverlay: syncObj,
                updatedAt: Date.now()
            }, { merge: true }).catch(() => {});
        }
        updateDoc(doc(db, 'matches', matchId), {
            broadcastLineup: syncObj
        }).catch(() => {});
    }

    function showLineupOverlay(side = 'A', { mode = 'manual', seqDurationMs = 15000, broadcast = true, incomingId = null } = {}) {
        const m = getMatchData();
        if (!m) {
            if (broadcast) showToast('Match data not loaded yet.', 'warning');
            return false;
        }
        const teamKey = side === 'B' ? 'B' : 'A';
        const kitAll = typeof getTeamKitMeta === 'function' ? (getTeamKitMeta() || {}) : {};
        const payload = buildBroadcastLineupPayload(m, teamKey, {
            kitMeta: kitAll[teamKey] || {},
            tournamentLogo: typeof getTournamentLogo === 'function' ? getTournamentLogo() : (m.tournamentLogo || 'logo.png'),
            tournamentName: m.tournamentName || 'ScorePo TV'
        });

        if (!payload || !payload.starters || payload.starters.length === 0) {
            if (broadcast) {
                showToast(`No starters set for ${payload?.teamName || ('Team ' + teamKey)}. Open Edit Lineups first.`, 'warning');
            }
            return false;
        }

        clearLineupTimers();
        const id = incomingId || `lu_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const durMs = Math.max(5000, Number(seqDurationMs) || 15000);

        lineupOverlayState = {
            active: true,
            id,
            side: teamKey,
            mode,
            startedAt: performance.now(),
            closingAt: 0,
            seqDurationMs: durMs,
            seqStepEndsAt: mode === 'sequence' ? (Date.now() + durMs) : 0,
            payload
        };

        if (broadcast) {
            syncLineupOverlayState({
                active: true,
                id,
                side: teamKey,
                mode,
                seqDurationMs: durMs,
                primaryColor: payload.primaryColor || '',
                secondaryColor: payload.secondaryColor || '',
                coach: payload.coach || '',
                updatedAt: Date.now()
            });
        }

        notifyLineupOverlayUi();
        return true;
    }

    function startLineupSequence(seqDurationMs = 15000) {
        const durMs = Math.max(5000, Number(seqDurationMs) || 15000);
        const startedA = showLineupOverlay('A', { mode: 'sequence', seqDurationMs: durMs, broadcast: true });
        if (!startedA) {
            // If Team A has no starters, try Team B directly
            const startedB = showLineupOverlay('B', { mode: 'sequence', seqDurationMs: durMs, broadcast: true });
            if (!startedB) return false;
            lineupSeqTimer = setTimeout(() => hideLineupOverlay(true), durMs);
            lineupUiTickTimer = setInterval(notifyLineupOverlayUi, 500);
            return true;
        }

        showToast(`Lineup Sequence On Air: Team A (${Math.round(durMs / 1000)}s) → Team B (${Math.round(durMs / 1000)}s)`, 'info');
        lineupUiTickTimer = setInterval(notifyLineupOverlayUi, 500);

        lineupSeqTimer = setTimeout(() => {
            const okB = showLineupOverlay('B', { mode: 'sequence', seqDurationMs: durMs, broadcast: true });
            if (!okB) {
                hideLineupOverlay(true);
                return;
            }
            lineupUiTickTimer = setInterval(notifyLineupOverlayUi, 500);
            lineupSeqTimer = setTimeout(() => {
                hideLineupOverlay(true);
            }, durMs);
        }, durMs);
        return true;
    }

    function hideLineupOverlay(broadcast = true) {
        clearLineupTimers();
        if (!lineupOverlayState.active && !lineupOverlayState.closingAt) {
            notifyLineupOverlayUi();
            return;
        }
        const closeId = `lu_off_${Date.now()}`;
        lineupOverlayState.active = false;
        lineupOverlayState.mode = 'manual';
        lineupOverlayState.seqStepEndsAt = 0;
        lineupOverlayState.closingAt = performance.now();
        lineupOverlayState.id = closeId;

        if (broadcast) {
            syncLineupOverlayState({
                active: false,
                id: closeId,
                side: null,
                mode: 'manual',
                updatedAt: Date.now()
            });
        }
        notifyLineupOverlayUi();
    }

    function drawLineupOverlay(ctx, now) {
        if (!lineupOverlayState.active && !lineupOverlayState.closingAt) {
            return { visible: false, hideScorebug: false };
        }
        if (!lineupOverlayState.payload) {
            lineupOverlayState.active = false;
            lineupOverlayState.closingAt = 0;
            return { visible: false, hideScorebug: false };
        }
        const res = drawBroadcastLineup(ctx, {
            ...lineupOverlayState.payload,
            active: lineupOverlayState.active,
            startedAt: lineupOverlayState.startedAt,
            closingAt: lineupOverlayState.closingAt
        }, { now, getImage: getCachedLogoImage });

        if (!res.visible && lineupOverlayState.closingAt) {
            lineupOverlayState.closingAt = 0;
            lineupOverlayState.side = null;
            lineupOverlayState.payload = null;
        }
        return res;
    }

    function syncBottomBannerUi() {
        const btn = document.getElementById('btn-bottom-banner-toggle');
        if (btn) {
            const on = Boolean(bottomBannerState.active);
            btn.classList.toggle('is-active', on);
            btn.innerText = on ? 'Bottom Score: ON' : 'Bottom Score';
        }
    }

    function syncBottomBannerRemote(payload) {
        broadcastChannel?.postMessage({ type: 'BOTTOM_BANNER_STATE', bottomBanner: payload });
        const matchId = getMatchId();
        if (matchId && sessionKey && isAuthorizedOrganizer()) {
            setDoc(doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'meta', 'director_state'), {
                bottomBanner: payload,
                updatedAt: Date.now()
            }, { merge: true }).catch(() => {});
        }
    }

    function showBottomScoreBanner({ reason = 'manual', durationMs = 10000, persistent = false, broadcast = true, incomingId = null } = {}) {
        const m = getMatchData();
        if (!m || m.status === 'Pending') return false;
        const now = performance.now();
        const id = incomingId || `bb_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
        bottomBannerState = {
            active: true,
            id,
            reason,
            startedAt: now,
            closingAt: 0,
            expiresAt: persistent ? 0 : (now + Math.max(3000, Number(durationMs) || 10000)),
            persistent: Boolean(persistent)
        };
        syncBottomBannerUi();
        if (broadcast) {
            syncBottomBannerRemote({
                active: true,
                id,
                reason,
                durationMs: Number(durationMs) || 10000,
                persistent: Boolean(persistent),
                updatedAt: Date.now()
            });
        }
        return true;
    }

    function hideBottomScoreBanner(broadcast = true) {
        if (!bottomBannerState.active && !bottomBannerState.closingAt) {
            syncBottomBannerUi();
            return;
        }
        const closeId = `bb_off_${Date.now()}`;
        bottomBannerState.active = false;
        bottomBannerState.persistent = false;
        bottomBannerState.expiresAt = 0;
        bottomBannerState.closingAt = performance.now();
        bottomBannerState.id = closeId;
        syncBottomBannerUi();
        if (broadcast) {
            syncBottomBannerRemote({
                active: false,
                id: closeId,
                updatedAt: Date.now()
            });
        }
    }

    function toggleBottomScoreBanner() {
        const m = getMatchData();
        if (!m || m.status === 'Pending') {
            showToast('Start the match before showing the bottom scoreboard.', 'warning');
            return;
        }
        if (bottomBannerState.active) {
            hideBottomScoreBanner(true);
        } else {
            showBottomScoreBanner({ reason: 'manual', durationMs: 12000, persistent: false, broadcast: true });
        }
    }

    function setBottomBannerInterval(mins) {
        const parsed = parseInt(mins, 10);
        bottomBannerIntervalMins = [0, 10, 15].includes(parsed) ? parsed : 15;
        try { localStorage.setItem(BANNER_INTERVAL_KEY, String(bottomBannerIntervalMins)); } catch (_) {}
        showToast(bottomBannerIntervalMins > 0
            ? `Bottom score banner will show every ${bottomBannerIntervalMins} minutes.`
            : 'Automatic interval score banner turned off.', 'success');
    }

    function evaluateBottomBannerLifecycle(now) {
        const m = getMatchData();
        if (!m) return;
        const status = m.status || 'Pending';

        if (status === 'Pending') {
            lastObservedMatchStatus = status;
            if (bottomBannerState.active) hideBottomScoreBanner(true);
            return;
        }

        const isHalfBreakStatus = ['HT', 'ET HT'].includes(status);
        const isFullTimeStatus = ['FT', 'FINISHED'].includes(status);
        const isLivePlayStatus = ['1H', '2H', 'ET1', 'ET2'].includes(status);

        if (lastObservedMatchStatus && status !== lastObservedMatchStatus) {
            const wasFullTime = ['FT', 'FINISHED'].includes(lastObservedMatchStatus);
            if (isLivePlayStatus && ['Pending', 'HT', 'FT', 'ET HT'].includes(lastObservedMatchStatus)) {
                showBottomScoreBanner({ reason: 'kickoff', durationMs: 10000, persistent: false, broadcast: true });
            } else if (isHalfBreakStatus) {
                showBottomScoreBanner({ reason: 'break', durationMs: 15000, persistent: false, broadcast: true });
            } else if (isFullTimeStatus && !wasFullTime) {
                showBottomScoreBanner({ reason: 'fulltime', durationMs: 15000, persistent: false, broadcast: true });
            } else if (bottomBannerState.persistent) {
                hideBottomScoreBanner(true);
            }
        } else if (!lastObservedMatchStatus && isHalfBreakStatus) {
            showBottomScoreBanner({ reason: 'break', durationMs: 15000, persistent: false, broadcast: true });
        } else if (!lastObservedMatchStatus && isFullTimeStatus) {
            showBottomScoreBanner({ reason: 'fulltime', durationMs: 15000, persistent: false, broadcast: true });
        }
        lastObservedMatchStatus = status;

        if (isLivePlayStatus && bottomBannerIntervalMins > 0 && !bottomBannerState.active && !lineupOverlayState.active) {
            const totalSeconds = Math.max(0, Number(getMatchSeconds()) || 0);
            const curMin = Math.floor(totalSeconds / 60);
            if (curMin > 0 && curMin % bottomBannerIntervalMins === 0) {
                const key = `${status}:${curMin}`;
                if (!triggeredIntervalMarks.has(key)) {
                    triggeredIntervalMarks.add(key);
                    showBottomScoreBanner({ reason: 'interval', durationMs: 10000, persistent: false, broadcast: true });
                }
            }
        }

        if (bottomBannerState.active && !bottomBannerState.persistent && bottomBannerState.expiresAt && now >= bottomBannerState.expiresAt) {
            hideBottomScoreBanner(true);
        }
    }

    function drawBottomScoreBanner(ctx, now) {
        const m = getMatchData();
        if (!m || m.status === 'Pending') return { visible: false };
        if (!bottomBannerState.active && !bottomBannerState.closingAt) return { visible: false };

        const totalSeconds = Math.max(0, Number(getMatchSeconds()) || 0);
        const mins = Math.floor(totalSeconds / 60);
        const secs = totalSeconds % 60;
        const isBreakStatus = ['HT', 'FT', 'ET HT', 'FINISHED', 'PEN'].includes(m.status);
        const clockStr = isBreakStatus
            ? formatPhaseLabel(m.status)
            : `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
        const addedTime = m.status === '1H' ? m.addedTime?.firstHalf
            : m.status === '2H' ? m.addedTime?.secondHalf
            : m.status === 'ET1' ? m.addedTime?.etFirstHalf
            : m.status === 'ET2' ? m.addedTime?.etSecondHalf : null;
        const kitAll = typeof getTeamKitMeta === 'function' ? (getTeamKitMeta() || {}) : {};

        const res = drawPremierBottomScoreboard(ctx, {
            active: bottomBannerState.active,
            startedAt: bottomBannerState.startedAt,
            closingAt: bottomBannerState.closingAt,
            reason: bottomBannerState.reason,
            nameA: m.teamA?.name || 'Home',
            nameB: m.teamB?.name || 'Away',
            codeA: getShortCode(m.teamA || 'Team A'),
            codeB: getShortCode(m.teamB || 'Team B'),
            sA: m.scoreA !== undefined ? m.scoreA : 0,
            sB: m.scoreB !== undefined ? m.scoreB : 0,
            rA: m.stats?.A?.reds?.length || 0,
            rB: m.stats?.B?.reds?.length || 0,
            scorersA: m.stats?.A?.scorers || [],
            scorersB: m.stats?.B?.scorers || [],
            clockStr,
            addedTime: isBreakStatus ? null : addedTime,
            logoA: m.teamA?.logo || 'logo.png',
            logoB: m.teamB?.logo || 'logo.png',
            colorA: kitAll?.A?.jerseyColor || m.teamA?.jerseyColor || '',
            colorB: kitAll?.B?.jerseyColor || m.teamB?.jerseyColor || ''
        }, { now, getImage: getCachedLogoImage });

        if (!res.visible && bottomBannerState.closingAt) {
            bottomBannerState.closingAt = 0;
        }
        return res;
    }

    function renderCompositorFrame(now) {
        if (!started) return;

        const streamCanvas = getStreamCanvas();
        if (!streamCanvas) return;
        const streamCtx = streamCanvas.getContext('2d');
        if (!streamCtx) return;

        streamCtx.save();
        streamCtx.imageSmoothingEnabled = true;
        streamCtx.imageSmoothingQuality = 'high';
        streamCtx.scale(canvasW / 1920, canvasH / 1080);
        streamCtx.fillStyle = '#0b0f14';
        streamCtx.fillRect(0, 0, 1920, 1080);

        const isCleanReplayOrVar = Boolean(varOnAirState.active || isSpecialClipCam(activeCamId));
        drawActiveVideo(streamCtx);
        if (!isCleanReplayOrVar) {
            evaluateBottomBannerLifecycle(now);
            const lineupRes = drawLineupOverlay(streamCtx, now);
            const bottomRes = lineupRes.visible ? { visible: false } : drawBottomScoreBanner(streamCtx, now);
            if (!lineupRes.hideScorebug && !bottomRes.visible) {
                drawScorebug(streamCtx);
            }
            drawLiveCornerBug(streamCtx);
            drawAlerts(streamCtx);
        }
        if (stingerState.active) {
            drawBroadcastStinger(streamCtx, now);
        }
        streamCtx.restore();

        const isTabHidden = document.hidden === true;
        const previewCanvas = getPreviewCanvas();
        if (!isTabHidden && previewCanvas && previewCanvas.offsetParent !== null) {
            const pCtx = previewCanvas.getContext('2d');
            if (pCtx) {
                pCtx.imageSmoothingEnabled = true;
                pCtx.imageSmoothingQuality = 'high';
                pCtx.drawImage(streamCanvas, 0, 0, canvasW, canvasH);
            }
        }
        if (!isTabHidden) {
            updateAudioVuMeter();
        }
        if (!varOnAirState.active) {
            captureVarFrames(now, streamCanvas);
        }
        if (!isTabHidden) {
            ['thumb-replay-canvas', 'thumb-var-canvas'].forEach((thumbId) => {
                const th = document.getElementById(thumbId);
                if (th && th.offsetParent !== null) {
                    const tCtx = th.getContext('2d');
                    if (tCtx) tCtx.drawImage(streamCanvas, 0, 0, th.width, th.height);
                }
            });
        }
    }

    function captureVarFrames(now, streamCanvas) {
        if (now - lastVarCaptureAt < VAR_CAPTURE_INTERVAL_MS) return;
        lastVarCaptureAt = now;

        if (!varCaptureCanvas) {
            varCaptureCanvas = document.createElement('canvas');
            varCaptureCanvas.width = 854;
            varCaptureCanvas.height = 480;
            varCaptureCtx = varCaptureCanvas.getContext('2d');
        }
        if (!varCaptureCtx) return;

        const totalSeconds = Math.max(0, Number(getMatchSeconds()) || 0);
        const mins = Math.floor(totalSeconds / 60);
        const secs = totalSeconds % 60;
        const clockStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
        const ts = Date.now();

        const pushSourceFrame = (sourceId, label, drawSource, vw, vh) => {
            try {
                varCaptureCtx.fillStyle = '#06090e';
                varCaptureCtx.fillRect(0, 0, 854, 480);
                const srcRatio = (vw || 16) / (vh || 9);
                const dstRatio = 854 / 480;
                let dw = 854, dh = 480, dx = 0, dy = 0;
                if (Math.abs(srcRatio - dstRatio) > 0.02) {
                    if (srcRatio > dstRatio) {
                        dw = 854; dh = 854 / srcRatio; dy = (480 - dh) / 2;
                    } else {
                        dh = 480; dw = 480 * srcRatio; dx = (854 - dw) / 2;
                    }
                }
                varCaptureCtx.drawImage(drawSource, dx, dy, dw, dh);
                const pushBlobUrl = (dataUrl) => {
                    if (!dataUrl) return;
                    let bucket = varReplayBuffers.get(sourceId);
                    if (!bucket) {
                        bucket = { label, frames: [] };
                        varReplayBuffers.set(sourceId, bucket);
                    } else {
                        bucket.label = label;
                    }
                    bucket.frames.push({ ts, clockStr, dataUrl });
                    while (bucket.frames.length > VAR_MAX_FRAMES) {
                        const evicted = bucket.frames.shift();
                        revokeFrameUrl(evicted?.dataUrl);
                    }
                };
                if (typeof varCaptureCanvas.toBlob === 'function') {
                    varCaptureCanvas.toBlob((blob) => {
                        if (blob) pushBlobUrl(URL.createObjectURL(blob));
                    }, 'image/jpeg', 0.68);
                } else {
                    pushBlobUrl(varCaptureCanvas.toDataURL('image/jpeg', 0.68));
                }
            } catch (_) {}
        };

        // Capture ONLY the clean raw active camera feed (no scorebug, alerts, lineup, or transitions)
        const cleanActiveVid = (!isSpecialClipCam(activeCamId) && activeCamId)
            ? document.getElementById(`webrtc-vid-${activeCamId}`)
            : null;
        if (cleanActiveVid && cleanActiveVid.readyState >= 2 && !cleanActiveVid.paused) {
            pushSourceFrame('program', 'Clean Camera Feed', cleanActiveVid, cleanActiveVid.videoWidth || 1280, cleanActiveVid.videoHeight || 720);
        }

        // VAR buffers ONLY pinned cameras; unpinned camera buffers are freed immediately.
        const pinnedSet = new Set(loadPinnedCameras());
        varReplayBuffers.forEach((bucket, id) => {
            if (id !== 'program' && !pinnedSet.has(id)) {
                (bucket.frames || []).forEach((f) => revokeFrameUrl(f?.dataUrl));
                varReplayBuffers.delete(id);
            }
        });
        Object.entries(onlineCameras).forEach(([camId, camData]) => {
            if (!pinnedSet.has(camId)) return;
            const vid = document.getElementById(`webrtc-vid-${camId}`);
            if (vid && vid.readyState >= 2 && !vid.paused) {
                pushSourceFrame(camId, camData?.label || camId, vid, vid.videoWidth || 1280, vid.videoHeight || 720);
            }
        });
    }

    function getVarSources() {
        const list = [];
        const prog = varReplayBuffers.get('program');
        list.push({ id: 'program', label: 'Program Feed', count: prog ? prog.frames.length : 0 });
        const pinnedSet = new Set(loadPinnedCameras());
        Object.entries(onlineCameras).forEach(([camId, camData]) => {
            if (!pinnedSet.has(camId)) return;
            const buf = varReplayBuffers.get(camId);
            if (buf && buf.frames.length > 0) {
                list.push({ id: camId, label: camData?.label || buf.label || camId, count: buf.frames.length });
            }
        });
        return list;
    }

    function getVarSnapshot(sourceId = 'program') {
        const bucket = varReplayBuffers.get(sourceId) || varReplayBuffers.get('program');
        if (!bucket) return { sourceId, label: 'Program Feed', frames: [], frameMs: VAR_CAPTURE_INTERVAL_MS };
        return { sourceId, label: bucket.label, frames: [...bucket.frames], frameMs: VAR_CAPTURE_INTERVAL_MS };
    }

    function clearVarBuffer() {
        varReplayBuffers.forEach((b) => (b.frames || []).forEach((f) => revokeFrameUrl(f?.dataUrl)));
        varReplayBuffers.forEach((b) => (b.frames || []).forEach((f) => revokeFrameUrl(f?.dataUrl)));
        varReplayBuffers.clear();
        showToast('VAR replay buffer cleared.', 'success');
    }

    async function announceVarBanner(message = 'VAR Check in Progress') {
        const m = getMatchData();
        const mins = Math.floor(Math.max(0, Number(getMatchSeconds()) || 0) / 60);
        return emitLiveAlert('custom', m?.tournamentName || 'Match Official', message, `${mins}'`, { isAuto: false });
    }

    function triggerLocalAlert(type, teamName, detail, minute = '', meta = {}) {
        const alertObj = {
            id: 'alert_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
            type,
            teamName,
            detail,
            minute,
            playerName: meta.playerName || detail || '',
            playerPhoto: meta.playerPhoto || '',
            teamLogo: meta.teamLogo || '',
            teamColor: meta.teamColor || '',
            scoreText: meta.scoreText || '',
            subDetail: meta.subDetail || '',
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

        const safePhoto = (typeof opts.playerPhoto === 'string' && opts.playerPhoto.length <= 120000) ? opts.playerPhoto : '';
        const safeLogo = (typeof opts.teamLogo === 'string' && opts.teamLogo.length <= 120000) ? opts.teamLogo : '';
        const payload = {
            id: 'al_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
            type: String(type || 'custom'),
            teamName: String(teamName || 'Live Match').trim(),
            detail: String(detail || 'Match Event').trim(),
            minute: String(minute || ''),
            playerName: String(opts.playerName || detail || '').trim(),
            playerPhoto: safePhoto,
            teamLogo: safeLogo,
            teamColor: String(opts.teamColor || '').trim(),
            scoreText: String(opts.scoreText || '').trim(),
            subDetail: String(opts.subDetail || '').trim()
        };

        lastShownAlertId = payload.id;
        triggerLocalAlert(payload.type, payload.teamName, payload.detail, payload.minute, payload);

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

    function cleanupRecordingResources() {
        clearInterval(recordTimerInterval);
        recordTimerInterval = null;
        if (activeRecStream) {
            activeRecStream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
            activeRecStream = null;
        }
        recordedChunks = [];
        recordedBytes = 0;
        warnedRecMemory = false;
        mediaRecorder = null;
        const btn = document.getElementById('btn-director-record');
        if (btn) {
            btn.classList.remove('is-recording');
            btn.innerText = 'Record Match';
        }
    }

    async function startDirectorRecording() {
        if (mediaRecorder && mediaRecorder.state === 'recording') return;
        ensureAudioContext();
        const btn = document.getElementById('btn-director-record');
        const streamCanvas = getStreamCanvas();
        if (!streamCanvas) return;

        try {
            const mimeTypes = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
            const chosenMime = mimeTypes.find((type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) || '';
            const finalType = chosenMime || 'video/webm';
            const ext = finalType.includes('mp4') ? 'mp4' : 'webm';
            const m = getMatchData();
            const matchName = m ? `${m.teamA?.name || 'TMA'}_vs_${m.teamB?.name || 'TMB'}`.replace(/\s+/g, '_') : 'Match';
            const suggestedName = `ScorePo_${matchName}_${new Date().toISOString().slice(0, 10)}.${ext}`;

            recWritableStream = null;
            recWriteChain = Promise.resolve();
            if (typeof window.showSaveFilePicker === 'function') {
                try {
                    const fileHandle = await window.showSaveFilePicker({
                        suggestedName,
                        types: [{
                            description: 'Video Recording',
                            accept: { [ext === 'mp4' ? 'video/mp4' : 'video/webm']: [`.${ext}`] }
                        }]
                    });
                    recWritableStream = await fileHandle.createWritable();
                } catch (pickerErr) {
                    if (pickerErr?.name === 'AbortError') {
                        showToast('Recording cancelled.', 'info');
                        return;
                    }
                    recWritableStream = null;
                }
            }

            const stream = streamCanvas.captureStream(targetFps);
            activeRecStream = stream;
            let srcAudioTrack = null;
            if (audioDest && audioDest.stream.getAudioTracks().length > 0) {
                srcAudioTrack = audioDest.stream.getAudioTracks()[0];
            } else if (activeCamId && remoteCameraStreams[activeCamId]) {
                const audioTracks = remoteCameraStreams[activeCamId].getAudioTracks();
                if (audioTracks.length > 0) srcAudioTrack = audioTracks[0];
            }
            if (srcAudioTrack) {
                stream.addTrack(typeof srcAudioTrack.clone === 'function' ? srcAudioTrack.clone() : srcAudioTrack);
            }

            recordedChunks = [];
            recordedBytes = 0;
            warnedRecMemory = false;

            mediaRecorder = chosenMime
                ? new MediaRecorder(stream, { mimeType: chosenMime, videoBitsPerSecond: 3500000 })
                : new MediaRecorder(stream);

            mediaRecorder.ondataavailable = (e) => {
                if (!e.data || e.data.size <= 0) return;
                if (recWritableStream) {
                    const writer = recWritableStream;
                    recWriteChain = recWriteChain.then(() => writer.write(e.data)).catch((writeErr) => {
                        console.error('Recording disk write error:', writeErr);
                    });
                    return;
                }
                recordedChunks.push(e.data);
                recordedBytes += e.data.size;
                if (!warnedRecMemory && recordedBytes >= REC_WARN_BYTES) {
                    warnedRecMemory = true;
                    showToast('Recording buffer reached 512MB — save soon to avoid memory limits.', 'warning');
                }
                if (recordedBytes >= REC_MAX_BYTES && mediaRecorder && mediaRecorder.state === 'recording') {
                    showToast('Recording reached 896MB safety limit — stopping and saving.', 'warning');
                    try { mediaRecorder.stop(); } catch (_) {}
                }
            };

            mediaRecorder.onerror = async (ev) => {
                console.error('MediaRecorder error:', ev?.error || ev);
                const writer = recWritableStream;
                recWritableStream = null;
                if (writer) {
                    try { await recWriteChain; await writer.abort?.(); } catch (_) {}
                }
                cleanupRecordingResources();
                showToast('Recording stopped due to an encoder error.', 'error');
            };

            mediaRecorder.onstop = async () => {
                const writer = recWritableStream;
                recWritableStream = null;
                if (writer) {
                    try {
                        await recWriteChain;
                        await writer.close();
                        showToast('Match recording saved to disk.', 'success');
                    } catch (closeErr) {
                        console.error('Failed to finalize recording file:', closeErr);
                        showToast('Failed to finalize recording file.', 'error');
                    } finally {
                        cleanupRecordingResources();
                    }
                    return;
                }

                try {
                    if (recordedChunks.length > 0) {
                        const blob = new Blob(recordedChunks, { type: finalType });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.style.display = 'none';
                        a.href = url;
                        a.download = suggestedName;
                        document.body.appendChild(a);
                        a.click();
                        setTimeout(() => {
                            document.body.removeChild(a);
                            URL.revokeObjectURL(url);
                        }, 200);
                        showToast('Match recording saved to your device.', 'success');
                    }
                } finally {
                    cleanupRecordingResources();
                }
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

            showToast(recWritableStream ? 'Live program recording started (streaming to disk).' : 'Live program recording started.', 'success');
        } catch (err) {
            console.error('MediaRecorder failed:', err);
            if (recWritableStream) {
                try { await recWritableStream.abort?.(); } catch (_) {}
                recWritableStream = null;
            }
            cleanupRecordingResources();
            showToast('Recording error: ' + err.message, 'error');
        }
    }

    function toggleDirectorRecording() {
        const btn = document.getElementById('btn-director-record');
        if (mediaRecorder && mediaRecorder.state === 'recording') {
            try { mediaRecorder.stop(); } catch (_) { cleanupRecordingResources(); }
            clearInterval(recordTimerInterval);
            recordTimerInterval = null;
            if (btn) {
                btn.classList.remove('is-recording');
                btn.innerText = 'Record Match';
            }
            showToast('Saving broadcast recording...', 'success');
        } else {
            startDirectorRecording().catch((err) => {
                console.error('Start recording error:', err);
                cleanupRecordingResources();
            });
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
        return `${getMobileOverlayPath()}?id=${encodeURIComponent(matchId)}&mode=camera&key=${encodeURIComponent(sessionKey)}`;
    }

    function getProgramUrl() {
        const matchId = getMatchId();
        if (!matchId || !sessionKey) return '';
        return `${getBaseOverlayPath()}?id=${encodeURIComponent(matchId)}&mode=program&key=${encodeURIComponent(sessionKey)}`;
    }

    function getOverlayUrl(clean = false) {
        const matchId = getMatchId();
        if (!matchId) return '';
        const base = `${getBaseOverlayPath()}?id=${encodeURIComponent(matchId)}&mode=overlay`;
        return clean ? `${base}&hud=0` : base;
    }

    function syncDirectorLeaseUi() {
        const banner = document.getElementById('director-standby-banner');
        const textEl = document.getElementById('director-standby-text');
        const gridEl = document.getElementById('director-camera-grid');
        if (banner) {
            if (!directorLeaseState.isHolder && directorLeaseState.holderId) {
                banner.style.display = 'flex';
                if (textEl) {
                    const who = directorLeaseState.holderEmail || 'another organizer';
                    textEl.innerText = `Co-Operator Standby: ${who} is currently directing cameras & overlays.`;
                }
            } else {
                banner.style.display = 'none';
            }
        }
        if (gridEl) {
            gridEl.style.opacity = directorLeaseState.isHolder ? '' : '0.45';
            gridEl.style.pointerEvents = directorLeaseState.isHolder ? '' : 'none';
        }
    }

    function getDirectorLeaseDocRef() {
        const matchId = getMatchId();
        if (!matchId || !sessionKey) return null;
        return doc(db, 'matches', matchId, 'broadcast_sessions', sessionKey, 'meta', 'director_lock');
    }

    async function writeDirectorLeaseHeartbeat() {
        const ref = getDirectorLeaseDocRef();
        if (!ref || !isAuthorizedOrganizer()) return;
        const email = typeof getCurrentUserEmail === 'function' ? (getCurrentUserEmail() || '') : '';
        const now = Date.now();
        directorLeaseState = { isHolder: true, holderId: myViewerId, holderEmail: email, heartbeatAt: now };
        syncDirectorLeaseUi();
        await setDoc(ref, {
            holderId: myViewerId,
            holderEmail: email,
            heartbeatAt: now
        }, { merge: true }).catch(() => {});
    }

    function stopDirectorLeaseHeartbeat() {
        if (directorLeaseHeartbeat) {
            clearInterval(directorLeaseHeartbeat);
            directorLeaseHeartbeat = null;
        }
    }

    function enterDirectorActiveMode() {
        directorLeaseState.isHolder = true;
        directorLeaseState.holderId = myViewerId;
        syncDirectorLeaseUi();
        stopDirectorLeaseHeartbeat();
        writeDirectorLeaseHeartbeat();
        directorLeaseHeartbeat = setInterval(() => {
            if (started && directorLeaseState.isHolder) writeDirectorLeaseHeartbeat();
        }, DIRECTOR_LEASE_HEARTBEAT_MS);
        if (!streamsCollUnsub) {
            subscribeToBroadcastSession();
        }
        startCamTelemetryLoop();
        if (framePacer) framePacer.start();
    }

    function enterDirectorStandbyMode(holderId, holderEmail, heartbeatAt) {
        const wasHolder = directorLeaseState.isHolder;
        directorLeaseState = { isHolder: false, holderId, holderEmail: holderEmail || '', heartbeatAt: heartbeatAt || 0 };
        stopDirectorLeaseHeartbeat();
        stopCamTelemetryLoop();
        if (wasHolder) {
            teardownSessionSubscriptions();
            if (framePacer) framePacer.stop();
        }
        syncDirectorLeaseUi();
    }

    async function takeOverDirectorControl() {
        if (!isAuthorizedOrganizer()) {
            showToast('Organizer access required to take over Director Control.', 'warning');
            return false;
        }
        await ensureSessionKey(false);
        await writeDirectorLeaseHeartbeat();
        enterDirectorActiveMode();
        showToast('You are now the Active Broadcast Director.', 'success');
        return true;
    }

    function startDirectorLeaseWatcher() {
        if (directorLeaseUnsub) {
            directorLeaseUnsub();
            directorLeaseUnsub = null;
        }
        const ref = getDirectorLeaseDocRef();
        if (!ref) return;
        directorLeaseUnsub = onSnapshot(ref, (snap) => {
            if (!started) return;
            const d = snap.exists() ? snap.data() : null;
            const now = Date.now();
            const isStale = !d || !d.holderId || (now - (Number(d.heartbeatAt) || 0)) > DIRECTOR_LEASE_TTL_MS;
            if (isStale || d.holderId === myViewerId) {
                if (!directorLeaseState.isHolder || !streamsCollUnsub) {
                    enterDirectorActiveMode();
                }
            } else {
                enterDirectorStandbyMode(d.holderId, d.holderEmail, d.heartbeatAt);
            }
        }, () => {
            // If lock read fails transiently, keep operating smoothly
            if (!streamsCollUnsub) enterDirectorActiveMode();
        });
    }

    function startCamTelemetryLoop() {
        if (camTelemetryInterval) return;
        camTelemetryInterval = setInterval(async () => {
            if (!started || document.hidden || !directorLeaseState.isHolder) return;
            const entries = Object.entries(viewerPeerConnections);
            for (const [camId, pc] of entries) {
                const pill = document.getElementById(`cam-stats-${camId}`);
                if (!pill || !pc || pc.connectionState === 'closed') continue;
                try {
                    const stats = await pc.getStats();
                    let bytesRecv = 0;
                    let fps = 0;
                    let packetsLost = 0;
                    let packetsRecv = 0;
                    let rttMs = null;
                    stats.forEach((rep) => {
                        if (rep.type === 'inbound-rtp' && rep.kind === 'video') {
                            bytesRecv = rep.bytesReceived || 0;
                            fps = Math.round(rep.framesPerSecond || 0);
                            packetsLost = rep.packetsLost || 0;
                            packetsRecv = rep.packetsReceived || 0;
                        }
                        if (rep.type === 'candidate-pair' && rep.state === 'succeeded' && Number.isFinite(rep.currentRoundTripTime)) {
                            rttMs = Math.round(rep.currentRoundTripTime * 1000);
                        }
                    });
                    const nowTs = Date.now();
                    const prev = camTelemetryPrev[camId];
                    let mbps = 0;
                    let lossPct = 0;
                    if (prev && nowTs > prev.ts) {
                        const dtSec = (nowTs - prev.ts) / 1000;
                        mbps = Math.max(0, ((bytesRecv - prev.bytes) * 8) / (dtSec * 1_000_000));
                        const dLost = Math.max(0, packetsLost - prev.lost);
                        const dRecv = Math.max(0, packetsRecv - prev.recv);
                        lossPct = (dLost + dRecv) > 0 ? Math.round((dLost / (dLost + dRecv)) * 100) : 0;
                    }
                    camTelemetryPrev[camId] = { ts: nowTs, bytes: bytesRecv, lost: packetsLost, recv: packetsRecv };
                    const parts = [];
                    if (rttMs !== null) parts.push(`${rttMs}ms`);
                    if (fps > 0) parts.push(`${fps}fps`);
                    if (mbps > 0.05) parts.push(`${mbps.toFixed(1)}M`);
                    if (lossPct >= 2) parts.push(`${lossPct}% loss`);
                    if (parts.length > 0) {
                        pill.style.display = 'inline-flex';
                        pill.innerText = parts.join(' • ');
                        const isBad = (rttMs !== null && rttMs > 200) || lossPct >= 4;
                        const isWarn = !isBad && ((rttMs !== null && rttMs > 110) || lossPct >= 2);
                        pill.dataset.health = isBad ? 'bad' : (isWarn ? 'warn' : 'ok');
                    }
                } catch (_) {}
            }
        }, 2000);
    }

    function stopCamTelemetryLoop() {
        if (camTelemetryInterval) {
            clearInterval(camTelemetryInterval);
            camTelemetryInterval = null;
        }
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
        loadLocalNetworkInfo();

        if (!pageUnloadHandler) {
            pageUnloadHandler = () => {
                if (directorLeaseState.isHolder) {
                    const leaseRef = getDirectorLeaseDocRef();
                    if (leaseRef) deleteDoc(leaseRef).catch(() => {});
                }
                Object.values(viewerDocRefs).forEach((ref) => {
                    if (ref) deleteDoc(ref).catch(() => {});
                });
            };
            window.addEventListener('beforeunload', pageUnloadHandler);
            window.addEventListener('pagehide', pageUnloadHandler);
        }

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
        if (!framePacer) {
            framePacer = createFramePacer({ fps: targetFps, onFrame: renderCompositorFrame });
        } else {
            framePacer.setFps(targetFps);
        }
        startDirectorLeaseWatcher();
        renderPendingLobby();
        renderDirectorCameraGrid();
    }

    function teardown() {
        started = false;
        stopDirectorLeaseHeartbeat();
        stopCamTelemetryLoop();
        if (directorLeaseUnsub) {
            directorLeaseUnsub();
            directorLeaseUnsub = null;
        }
        if (directorLeaseState.isHolder) {
            const leaseRef = getDirectorLeaseDocRef();
            if (leaseRef) deleteDoc(leaseRef).catch(() => {});
        }
        directorLeaseState = { isHolder: false, holderId: '', holderEmail: '', heartbeatAt: 0 };
        syncDirectorLeaseUi();
        if (framePacer) {
            framePacer.stop();
            framePacer = null;
        }
        if (varFirestoreSyncTimer) {
            clearTimeout(varFirestoreSyncTimer);
            varFirestoreSyncTimer = null;
        }
        clearLineupTimers();
        if (pageUnloadHandler) {
            window.removeEventListener('beforeunload', pageUnloadHandler);
            window.removeEventListener('pagehide', pageUnloadHandler);
            pageUnloadHandler = null;
        }
        if (mediaRecorder && mediaRecorder.state === 'recording') {
            try { mediaRecorder.stop(); } catch (_) { cleanupRecordingResources(); }
        } else {
            cleanupRecordingResources();
        }
        teardownSessionSubscriptions();
        varReplayBuffers.forEach((b) => (b.frames || []).forEach((f) => revokeFrameUrl(f?.dataUrl)));
        varReplayBuffers.clear();
        if (directorMicStream) {
            directorMicStream.getTracks().forEach((t) => t.stop());
            directorMicStream = null;
        }
        if (wakeLockObj) {
            try { wakeLockObj.release().catch(() => {}); } catch (_) {}
            wakeLockObj = null;
        }
        if (audioCtx) {
            try { audioCtx.close().catch(() => {}); } catch (_) {}
            audioCtx = null;
            audioDest = null;
            audioAnalyser = null;
            audioFrequencyData = null;
        }
        vuBarsCache = null;
        lastVuLitCount = -1;
        if (broadcastChannel) {
            broadcastChannel.close();
            broadcastChannel = null;
        }
    }

    return {
        start,
        teardown,
        takeOverDirectorControl,
        isDirectorLeaseHolder: () => Boolean(directorLeaseState.isHolder),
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
        setDirectorFrameRate,
        getVarSources,
        getVarSnapshot,
        clearVarBuffer,
        announceVarBanner,
        startVarOnAirReplay,
        startGoalReplaySequence,
        stopVarOnAirReplay,
        showBottomScoreBanner,
        hideBottomScoreBanner,
        toggleBottomScoreBanner,
        getBottomBannerInterval: () => bottomBannerIntervalMins,
        setBottomBannerInterval,
        pushVarReviewFrame,
        stopVarManualReview,
        isVarReviewOnAir: () => Boolean(varOnAirState.active && varOnAirState.mode === 'var' && activeCamId === VAR_REVIEW_CAM_ID),
        loadLocalNetworkInfo,
        getNetworkInfo: () => localNetworkInfo,
        cycleScorebugPosition,
        openProgramFullscreen,
        isAutoAlertsEnabled: () => autoAlertsEnabled,
        setAutoAlertsEnabled,
        toggleAutoAlerts,
        emitLiveAlert,
        sendCustomAlert,
        showLineupOverlay,
        startLineupSequence,
        hideLineupOverlay,
        getLineupOverlayState,
        toggleDirectorRecording
    };
}
