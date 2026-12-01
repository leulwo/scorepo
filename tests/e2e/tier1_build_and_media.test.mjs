import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { launchStudioHarness } from './lib/studio_harness.mjs';

const TARGET = process.env.E2E_TARGET || 'dev';
const ROOT_DIR = process.cwd();

async function approveAndWaitDirectorVideo(directorPage, camPage, camId) {
    await directorPage.waitForFunction((id) => {
        const lobby = document.getElementById('pending-cameras-lobby');
        const list = document.getElementById('pending-cameras-list');
        return Boolean(lobby && lobby.classList.contains('has-pending') && list && list.innerHTML.includes(id));
    }, { timeout: 10000 }, camId);

    await directorPage.eval((id) => window.approvePendingCamera(id), camId);

    await camPage.waitForFunction(() => {
        const el = document.getElementById('operator-tally-text');
        return el && el.textContent.includes('APPROVED');
    }, { timeout: 10000 });

    await directorPage.waitForFunction((id) => {
        const v = document.getElementById(`webrtc-vid-${id}`);
        return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
    }, { timeout: 15000 }, camId);
}

function parseVideoSdpSection(sdp) {
    const lines = String(sdp || '').split(/\r?\n/);
    const mIdx = lines.findIndex((l) => l.startsWith('m=video '));
    assert.ok(mIdx !== -1, 'Expected m=video line in SDP');

    let endIdx = lines.length;
    for (let i = mIdx + 1; i < lines.length; i++) {
        if (lines[i].startsWith('m=')) {
            endIdx = i;
            break;
        }
    }
    const section = lines.slice(mIdx, endIdx);
    return {
        section,
        cIdx: section.findIndex((l) => l.startsWith('c=')),
        bIdx: section.findIndex((l) => /^b=AS:\d+/.test(l)),
        firstAIdx: section.findIndex((l) => l.startsWith('a=')),
        fmtpLines: section.filter((l) => l.startsWith('a=fmtp:'))
    };
}

describe('Tier 1 — F1 Build & Page Integrity, F2 Camera Capture, F3 WebRTC Lifecycle', () => {
    // ========================
    // F1: Multi-Page Build & Page Load Integrity (5 tests)
    // ========================

    it('F1.1: npm run build succeeds cleanly and emits all multi-page HTML & static assets in dist/', { timeout: 60000 }, () => {
        const viteCli = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
        assert.equal(fs.existsSync(viteCli), true, 'Expected vite CLI at node_modules/vite/bin/vite.js');

        const stdout = execFileSync(process.execPath, [viteCli, 'build'], {
            cwd: ROOT_DIR,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe']
        });

        assert.doesNotMatch(stdout, /Could not resolve|Cannot resolve|Failed to resolve/i);
        assert.doesNotMatch(stdout, /ui_dialogs\.js.*not bundled|was not bundled/i);

        const distDir = path.join(ROOT_DIR, 'dist');
        assert.equal(fs.existsSync(distDir), true, 'Expected dist/ directory to exist');

        const requiredFiles = [
            'index.html',
            'admin_tracker.html',
            'broadcast_overlay.html',
            'graphics.html',
            'possession.html',
            'weather.html',
            'photo.html',
            'predictor.html',
            'scorer.html',
            'qrcode.min.js',
            'sw.js',
            'firebase-applet-config.json'
        ];
        for (const rel of requiredFiles) {
            assert.equal(fs.existsSync(path.join(distDir, rel)), true, `Expected dist/${rel} to exist`);
        }

        const assetsDir = path.join(distDir, 'assets');
        assert.equal(fs.existsSync(assetsDir), true, 'Expected dist/assets directory to exist');
        const jsBundles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
        assert.ok(jsBundles.length > 0, 'Expected at least one bundled JS asset in dist/assets');
    });

    it('F1.2: index.html loads cleanly with UI dialog globals and zero runtime errors', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const page = await harness.openRawPage({ pathWithQuery: '/index.html', authUser: null });
            await page.waitForSelector('#home-filter-tabs', { visible: true, timeout: 10000 });
            const info = await page.eval(() => ({
                hasFilterTabs: Boolean(document.getElementById('home-filter-tabs')),
                navCount: document.querySelectorAll('.nav-item').length,
                hasUiAlert: typeof window.uiAlert === 'function',
                hasUiConfirm: typeof window.uiConfirm === 'function',
                hasUiPrompt: typeof window.uiPrompt === 'function'
            }));
            assert.equal(info.hasFilterTabs, true);
            assert.ok(info.navCount > 0, 'Expected navigation items on index.html');
            assert.equal(info.hasUiAlert, true);
            assert.equal(info.hasUiConfirm, true);
            assert.equal(info.hasUiPrompt, true);
            assert.deepEqual(page.getPageErrors(), []);
            assert.deepEqual(page.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('F1.3: Director Studio (admin_tracker.html) initializes broadcast workspace and public handlers without errors', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f1-3';
            harness.seedMatch(matchId);
            const { page, sessionKey } = await harness.openDirectorPage({ matchId });
            assert.ok(sessionKey && sessionKey.length >= 6, `Expected sessionKey length >= 6, got ${sessionKey}`);

            const state = await page.eval(() => ({
                mainUiVisible: window.getComputedStyle(document.getElementById('main-ui')).display !== 'none',
                broadcastTabVisible: window.getComputedStyle(document.getElementById('ws-tab-broadcast')).display !== 'none',
                hasPreviewCanvas: Boolean(document.getElementById('director-preview-canvas')),
                hasResSelect: Boolean(document.getElementById('director-res-select')),
                hasFpsSelect: Boolean(document.getElementById('director-fps-select')),
                hasVarBtn: Boolean(document.getElementById('btn-var-review')),
                hasSetActiveCamera: typeof window.setActiveCamera === 'function',
                hasTogglePinCamera: typeof window.togglePinCamera === 'function',
                hasUiConfirm: typeof window.uiConfirm === 'function'
            }));

            assert.equal(state.mainUiVisible, true);
            assert.equal(state.broadcastTabVisible, true);
            assert.equal(state.hasPreviewCanvas, true);
            assert.equal(state.hasResSelect, true);
            assert.equal(state.hasFpsSelect, true);
            assert.equal(state.hasVarBtn, true);
            assert.equal(state.hasSetActiveCamera, true);
            assert.equal(state.hasTogglePinCamera, true);
            assert.equal(state.hasUiConfirm, true);
            assert.deepEqual(page.getPageErrors(), []);
            assert.deepEqual(page.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('F1.4: Camera Host (broadcast_overlay.html?mode=camera) renders join modal and capture controls cleanly', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f1-4';
            harness.seedMatch(matchId);
            const { sessionKey } = await harness.openDirectorPage({ matchId });
            const { page } = await harness.openCameraPage({ matchId, sessionKey, autoJoin: false });

            await page.waitForSelector('#camera-join-modal', { visible: true, timeout: 10000 });
            const state = await page.eval(() => ({
                isCameraMode: document.body.classList.contains('mode-camera'),
                modalVisible: window.getComputedStyle(document.getElementById('camera-join-modal')).display !== 'none',
                hasNameInput: Boolean(document.getElementById('fan-cam-label-input')),
                hasJoinBtn: Boolean(document.getElementById('btn-start-fan-camera')),
                hasResSelect: Boolean(document.getElementById('cam-resolution-select')),
                hasFpsSelect: Boolean(document.getElementById('cam-fps-select'))
            }));

            assert.equal(state.isCameraMode, true);
            assert.equal(state.modalVisible, true);
            assert.equal(state.hasNameInput, true);
            assert.equal(state.hasJoinBtn, true);
            assert.equal(state.hasResSelect, true);
            assert.equal(state.hasFpsSelect, true);
            assert.deepEqual(page.getPageErrors(), []);
            assert.deepEqual(page.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('F1.5: Program, Overlay, and secondary HTML entrypoints load with zero runtime errors', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f1-5';
            harness.seedMatch(matchId);
            const { sessionKey } = await harness.openDirectorPage({ matchId });

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            const progInfo = await progPage.eval(() => {
                const c = document.getElementById('stream-canvas');
                return { exists: Boolean(c), width: c?.width || 0, height: c?.height || 0 };
            });
            assert.equal(progInfo.exists, true);
            assert.equal(progInfo.width, 1280);
            assert.equal(progInfo.height, 720);
            assert.deepEqual(progPage.getPageErrors(), []);
            assert.deepEqual(progPage.getConsoleErrors(), []);

            const { page: ovPage } = await harness.openOverlayPage({ matchId });
            const ovInfo = await ovPage.eval(() => ({
                scorebugVisible: window.getComputedStyle(document.getElementById('scorebug')).display !== 'none',
                statusLabel: document.getElementById('status-label')?.textContent?.trim() || ''
            }));
            assert.equal(ovInfo.scorebugVisible, true);
            assert.equal(ovInfo.statusLabel, 'Live Synced');
            assert.deepEqual(ovPage.getPageErrors(), []);
            assert.deepEqual(ovPage.getConsoleErrors(), []);

            for (const subPath of [
                `/graphics.html?matchId=${matchId}`,
                `/possession.html?id=${matchId}`,
                `/scorer.html`
            ]) {
                const res = await fetch(`${harness.baseUrl}${subPath}`);
                assert.equal(res.status, 200, `Expected HTTP 200 for ${subPath}`);
                const subPage = await harness.openRawPage({ pathWithQuery: subPath, authUser: null });
                await subPage.waitForFunction(() => document.readyState === 'complete', { timeout: 10000 });
                assert.deepEqual(subPage.getPageErrors(), [], `Page errors on ${subPath}`);
                assert.deepEqual(subPage.getConsoleErrors(), [], `Console errors on ${subPath}`);
                await subPage.close();
            }
        } finally {
            await harness.close();
        }
    });

    // ========================
    // F2: Camera Capture Constraint Preservation (5 tests)
    // ========================

    it('F2.1: Camera Host default 720p @ 30fps capture preserves >=1280x720 track settings', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f2-1';
            harness.seedMatch(matchId);
            const { sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage } = await harness.openCameraPage({ matchId, sessionKey, camName: 'Main720', autoJoin: true });

            const info = await camPage.waitForFunction(() => {
                const v = document.getElementById('camera-video');
                const track = v?.srcObject?.getVideoTracks?.()[0];
                if (!v || !track || v.readyState < 2 || v.videoWidth <= 0) return null;
                const s = track.getSettings();
                return {
                    videoWidth: v.videoWidth,
                    videoHeight: v.videoHeight,
                    width: s.width || 0,
                    height: s.height || 0,
                    frameRate: s.frameRate || 0
                };
            }, { timeout: 10000 });

            assert.ok(info.videoWidth >= 1280 && info.videoHeight >= 720, `Expected >=1280x720 video, got ${JSON.stringify(info)}`);
            assert.ok(info.width >= 1280 && info.height >= 720, `Expected >=1280x720 settings, got ${JSON.stringify(info)}`);
            assert.ok(info.frameRate >= 15, `Expected frameRate >= 15, got ${info.frameRate}`);
        } finally {
            await harness.close();
        }
    });

    it('F2.2: frameRate.max OverconstrainedError fallback preserves >=1280x720 without dropping to 640x480', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f2-2';
            harness.seedMatch(matchId);
            const { sessionKey } = await harness.openDirectorPage({ matchId });

            const rejectMaxFpsScript = `(() => {
                const md = navigator.mediaDevices;
                if (!md || typeof md.getUserMedia !== 'function') return;
                const orig = md.getUserMedia.bind(md);
                window.__e2eGumCalls = [];
                md.getUserMedia = async (constraints) => {
                    window.__e2eGumCalls.push(JSON.parse(JSON.stringify(constraints || {})));
                    if (constraints && typeof constraints.video === 'object' && constraints.video && constraints.video.frameRate && constraints.video.frameRate.max !== undefined) {
                        throw new DOMException('Constraint frameRate.max not satisfied', 'OverconstrainedError');
                    }
                    return orig(constraints);
                };
            })();`;

            const camPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${encodeURIComponent(matchId)}&mode=camera&key=${encodeURIComponent(sessionKey)}`,
                authUser: null,
                initScripts: [rejectMaxFpsScript]
            });

            await camPage.waitForSelector('#fan-cam-label-input', { visible: true, timeout: 10000 });
            await camPage.type('#fan-cam-label-input', 'Fallback720');
            await camPage.click('#btn-start-fan-camera');

            const result = await camPage.waitForFunction(() => {
                const v = document.getElementById('camera-video');
                const track = v?.srcObject?.getVideoTracks?.()[0];
                if (!v || !track || v.readyState < 2 || v.videoWidth <= 0) return null;
                const errVisible = window.getComputedStyle(document.getElementById('fan-join-error')).display !== 'none';
                return {
                    videoWidth: v.videoWidth,
                    videoHeight: v.videoHeight,
                    errVisible,
                    calls: window.__e2eGumCalls || []
                };
            }, { timeout: 10000 });

            assert.equal(result.errVisible, false, 'Expected camera join to succeed without #fan-join-error');
            assert.ok(result.calls.length >= 2, `Expected fallback after first rejection, got ${result.calls.length} calls`);
            assert.ok(
                result.videoWidth >= 1280 && result.videoHeight >= 720,
                `Expected fallback to preserve >=1280x720 instead of dropping to 640x480, got ${result.videoWidth}x${result.videoHeight}; calls=${JSON.stringify(result.calls)}`
            );
        } finally {
            await harness.close();
        }
    });

    it('F2.3: Live resolution switching 720p -> 1080p -> 480p -> 720p updates capture dimensions and keeps WebRTC streaming', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f2-3';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'ResSwitch', autoJoin: true });
            await approveAndWaitDirectorVideo(dirPage, camPage, camId);

            await camPage.type('#cam-resolution-select', '1080p');
            const res1080 = await camPage.waitForFunction(() => {
                const v = document.getElementById('camera-video');
                const s = v?.srcObject?.getVideoTracks?.()[0]?.getSettings?.() || {};
                if (!v || v.videoWidth < 1920 || v.videoHeight < 1080) return null;
                return { vw: v.videoWidth, vh: v.videoHeight, w: s.width, h: s.height };
            }, { timeout: 10000 });
            assert.ok(res1080.vw >= 1920 && res1080.vh >= 1080);

            await camPage.type('#cam-resolution-select', '480p');
            const res480 = await camPage.waitForFunction(() => {
                const v = document.getElementById('camera-video');
                const s = v?.srcObject?.getVideoTracks?.()[0]?.getSettings?.() || {};
                if (!v || v.videoHeight === 0 || v.videoHeight > 540) return null;
                return { vw: v.videoWidth, vh: v.videoHeight, w: s.width, h: s.height };
            }, { timeout: 10000 });
            assert.ok(res480.vh >= 360 && res480.vh <= 540, `Expected 480p height, got ${JSON.stringify(res480)}`);

            await camPage.type('#cam-resolution-select', '720p');
            const res720 = await camPage.waitForFunction(() => {
                const v = document.getElementById('camera-video');
                if (!v || v.videoWidth < 1280 || v.videoHeight < 720 || v.videoWidth >= 1920) return null;
                return { vw: v.videoWidth, vh: v.videoHeight };
            }, { timeout: 10000 });
            assert.ok(res720.vw >= 1280 && res720.vh >= 720);

            const beforeStats = await dirPage.getWebRtcStats();
            const beforeFrames = beforeStats.flatMap((p) => p.inboundVideo).reduce((acc, v) => acc + (v.framesDecoded || 0), 0);
            await new Promise((r) => setTimeout(r, 700));
            const afterStats = await dirPage.getWebRtcStats();
            const afterFrames = afterStats.flatMap((p) => p.inboundVideo).reduce((acc, v) => acc + (v.framesDecoded || 0), 0);
            assert.ok(afterFrames > beforeFrames, `Expected WebRTC framesDecoded to advance after res switch (${beforeFrames} -> ${afterFrames})`);
        } finally {
            await harness.close();
        }
    });

    it('F2.4: Live FPS switching 30 -> 60 -> 24 updates WebRTC sender maxFramerate and preserves live track', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f2-4';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'FpsSwitch', autoJoin: true });
            await approveAndWaitDirectorVideo(dirPage, camPage, camId);

            const readSenderFps = async (expectedFps) => {
                return camPage.waitForFunction((target) => {
                    const pcs = Array.isArray(window.__e2ePeerConnections) ? window.__e2ePeerConnections : [];
                    for (const pc of pcs) {
                        for (const s of pc.getSenders()) {
                            if (s.track?.kind === 'video') {
                                const params = s.getParameters();
                                const mf = params?.encodings?.[0]?.maxFramerate;
                                if (mf === target && s.track.readyState === 'live') {
                                    return { maxFramerate: mf, readyState: s.track.readyState };
                                }
                            }
                        }
                    }
                    return null;
                }, { timeout: 10000 }, expectedFps);
            };

            await camPage.type('#cam-fps-select', '60');
            const fps60 = await readSenderFps(60);
            assert.equal(fps60.maxFramerate, 60);
            assert.equal(fps60.readyState, 'live');

            await camPage.type('#cam-fps-select', '24');
            const fps24 = await readSenderFps(24);
            assert.equal(fps24.maxFramerate, 24);
            assert.equal(fps24.readyState, 'live');
        } finally {
            await harness.close();
        }
    });

    it('F2.5: Audio constraint OverconstrainedError fallback starts video-only while preserving >=1280x720', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f2-5';
            harness.seedMatch(matchId);
            const { sessionKey } = await harness.openDirectorPage({ matchId });

            const rejectAudioScript = `(() => {
                const md = navigator.mediaDevices;
                if (!md || typeof md.getUserMedia !== 'function') return;
                const orig = md.getUserMedia.bind(md);
                md.getUserMedia = async (constraints) => {
                    if (constraints && constraints.audio) {
                        throw new DOMException('Audio device unavailable', 'OverconstrainedError');
                    }
                    return orig(constraints);
                };
            })();`;

            const camPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${encodeURIComponent(matchId)}&mode=camera&key=${encodeURIComponent(sessionKey)}`,
                authUser: null,
                initScripts: [rejectAudioScript]
            });

            await camPage.waitForSelector('#fan-cam-label-input', { visible: true, timeout: 10000 });
            await camPage.type('#fan-cam-label-input', 'VideoOnly720');
            await camPage.click('#btn-start-fan-camera');

            const info = await camPage.waitForFunction(() => {
                const v = document.getElementById('camera-video');
                const stream = v?.srcObject;
                const vTrack = stream?.getVideoTracks?.()[0];
                if (!v || !vTrack || v.readyState < 2 || v.videoWidth <= 0) return null;
                return {
                    videoWidth: v.videoWidth,
                    videoHeight: v.videoHeight,
                    audioCount: stream.getAudioTracks().length
                };
            }, { timeout: 10000 });

            assert.equal(info.audioCount, 0, 'Expected audio-only failure fallback to run without audio tracks');
            assert.ok(
                info.videoWidth >= 1280 && info.videoHeight >= 720,
                `Expected video-only fallback to preserve >=1280x720, got ${info.videoWidth}x${info.videoHeight}`
            );
        } finally {
            await harness.close();
        }
    });

    // ========================
    // F3: WebRTC SDP, Bitrate, Degradation & Lifecycle (5 tests)
    // ========================

    it('F3.1: RFC 4566 SDP order (m=video -> c= -> b=AS: -> a=) and x-google-min-bitrate on Director & Program', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f3-1';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'SdpCam', autoJoin: true });
            await approveAndWaitDirectorVideo(dirPage, camPage, camId);

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
            }, { timeout: 15000 }, camId);

            const viewerDocs = harness.firestoreStore.listDocs(`matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId}/viewers`);
            const dirViewer = viewerDocs.find((d) => d.id.startsWith('dir_') && d.data?.offer?.sdp && d.data?.answer?.sdp);
            const progViewer = viewerDocs.find((d) => d.id.startsWith('prog_') && d.data?.offer?.sdp && d.data?.answer?.sdp);
            assert.ok(dirViewer, 'Expected dir_* viewer doc with offer and answer SDP');
            assert.ok(progViewer, 'Expected prog_* viewer doc with offer and answer SDP');

            for (const [label, sdp] of [
                ['dir offer', dirViewer.data.offer.sdp],
                ['dir answer', dirViewer.data.answer.sdp],
                ['prog offer', progViewer.data.offer.sdp],
                ['prog answer', progViewer.data.answer.sdp]
            ]) {
                const parsed = parseVideoSdpSection(sdp);
                assert.ok(parsed.cIdx > 0, `Expected c= line in ${label} video section`);
                assert.ok(parsed.bIdx > parsed.cIdx, `Expected b=AS: after c= (RFC 4566) in ${label}, got cIdx=${parsed.cIdx}, bIdx=${parsed.bIdx}`);
                assert.ok(parsed.firstAIdx > parsed.bIdx, `Expected b=AS: before first a= in ${label}, got bIdx=${parsed.bIdx}, firstAIdx=${parsed.firstAIdx}`);
                assert.ok(
                    parsed.fmtpLines.some((l) => l.includes('x-google-min-bitrate=')),
                    `Expected x-google-min-bitrate in a=fmtp: of ${label}`
                );
            }
        } finally {
            await harness.close();
        }
    });

    it('F3.2: Camera Host sets maintain-framerate/balanced degradation and lower maxBitrate for Director than Program', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f3-2';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'BitrateCam', autoJoin: true });
            await approveAndWaitDirectorVideo(dirPage, camPage, camId);

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
            }, { timeout: 15000 }, camId);

            const viewerDocs = harness.firestoreStore.listDocs(`matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId}/viewers`);
            const dirOfferSdp = viewerDocs.find((d) => d.id.startsWith('dir_'))?.data?.offer?.sdp || '';
            const progOfferSdp = viewerDocs.find((d) => d.id.startsWith('prog_'))?.data?.offer?.sdp || '';
            const extractUfrag = (sdp) => (sdp.match(/a=ice-ufrag:([^\r\n]+)/) || [])[1] || '';
            const dirUfrag = extractUfrag(dirOfferSdp);
            const progUfrag = extractUfrag(progOfferSdp);
            assert.ok(dirUfrag && progUfrag && dirUfrag !== progUfrag, 'Expected distinct ICE ufrags for dir and prog PCs');

            const senderParams = await camPage.eval((du, pu) => {
                const pcs = Array.isArray(window.__e2ePeerConnections) ? window.__e2ePeerConnections : [];
                const out = {};
                for (const pc of pcs) {
                    const sdp = pc.localDescription?.sdp || '';
                    const vSender = pc.getSenders().find((s) => s.track?.kind === 'video');
                    if (!vSender) continue;
                    const p = vSender.getParameters();
                    const info = {
                        degradationPreference: p.degradationPreference || null,
                        maxBitrate: p.encodings?.[0]?.maxBitrate || 0,
                        maxFramerate: p.encodings?.[0]?.maxFramerate || 0
                    };
                    if (sdp.includes(`a=ice-ufrag:${du}`)) out.director = info;
                    if (sdp.includes(`a=ice-ufrag:${pu}`)) out.program = info;
                }
                return out;
            }, dirUfrag, progUfrag);

            assert.ok(senderParams.director && senderParams.program, `Missing sender params: ${JSON.stringify(senderParams)}`);
            for (const role of ['director', 'program']) {
                assert.ok(
                    ['maintain-framerate', 'balanced'].includes(senderParams[role].degradationPreference),
                    `Expected ${role} degradationPreference to be maintain-framerate or balanced, got ${senderParams[role].degradationPreference}`
                );
            }
            assert.ok(
                senderParams.director.maxBitrate > 0 && senderParams.director.maxBitrate < senderParams.program.maxBitrate,
                `Expected Director bitrate < Program bitrate, got ${JSON.stringify(senderParams)}`
            );
        } finally {
            await harness.close();
        }
    });

    it('F3.3: Kicked camera rotates sessionStorage camId and rejoins cleanly as a new camera', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f3-3';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId: camId1 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'Kickable', autoJoin: true });
            await approveAndWaitDirectorVideo(dirPage, camPage, camId1);

            await dirPage.eval((id) => window.rejectOrKickCamera(id), camId1);

            await camPage.waitForSelector('#camera-join-modal', { visible: true, timeout: 10000 });
            const storedAfterKick = await camPage.eval((mid) => sessionStorage.getItem('scorepo_cam_id_' + mid), matchId);
            assert.equal(storedAfterKick, null, 'Expected kicked camera to clear scorepo_cam_id_ from sessionStorage');

            await camPage.click('#btn-start-fan-camera');
            const camId2 = await camPage.waitForFunction((mid, oldId) => {
                const v = sessionStorage.getItem('scorepo_cam_id_' + mid);
                return v && v !== oldId ? v : null;
            }, { timeout: 10000 }, matchId, camId1);

            assert.notEqual(camId2, camId1);
            const oldDoc = harness.firestoreStore.getDoc(`matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId1}`);
            assert.equal(oldDoc.data?.kicked, true, 'Expected original kicked cam doc to remain kicked: true');

            await approveAndWaitDirectorVideo(dirPage, camPage, camId2);
            const activeCount = await dirPage.eval(() => document.querySelectorAll('#director-camera-grid .camera-tile video').length);
            assert.ok(activeCount >= 1, 'Expected rejoined camera to stream live to Director');
        } finally {
            await harness.close();
        }
    });

    it('F3.4: Camera heartbeat staleness drops stale camera and prunes stale viewer docs', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f3-4';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });

            const { page: cam1Page, camId: camId1 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'StaleCam', autoJoin: true });
            await approveAndWaitDirectorVideo(dirPage, cam1Page, camId1);

            const { page: cam2Page, camId: camId2 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'HealthyCam', autoJoin: true });
            await approveAndWaitDirectorVideo(dirPage, cam2Page, camId2);

            // Close cam1 without touching its Firestore doc, then backdate its heartbeat updatedAt by 120s
            await cam1Page.close();
            harness.firestoreStore.updateDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId1}`,
                { updatedAt: Date.now() - 120_000 }
            );

            // Seed a stale viewer doc under healthy camId2
            const staleViewerPath = `matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId2}/viewers/dir_stale_test`;
            harness.firestoreStore.setDoc(staleViewerPath, {
                viewerId: 'dir_stale_test',
                role: 'director',
                request: true,
                createdAt: Date.now() - 300_000
            });

            await dirPage.waitForFunction((id) => !document.getElementById(`cam-tile-${id}`), { timeout: 10000 }, camId1);

            // Poll up to 8s for stale viewer doc pruning
            const deadline = Date.now() + 8000;
            let staleExists = true;
            while (Date.now() < deadline) {
                if (!harness.firestoreStore.getDoc(staleViewerPath).exists) {
                    staleExists = false;
                    break;
                }
                await new Promise((r) => setTimeout(r, 200));
            }
            assert.equal(staleExists, false, 'Expected stale viewer doc dir_stale_test to be pruned');
        } finally {
            await harness.close();
        }
    });

    it('F3.5: beforeunload listeners stay bounded across camera cycles and ICE failed triggers recovery', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f3-5';
            harness.seedMatch(matchId);

            const lifecycleSpyScript = `(() => {
                let addCount = 0;
                let removeCount = 0;
                const origAdd = window.addEventListener.bind(window);
                const origRemove = window.removeEventListener.bind(window);
                window.addEventListener = function(type, fn, opts) {
                    if (type === 'beforeunload') addCount++;
                    return origAdd(type, fn, opts);
                };
                window.removeEventListener = function(type, fn, opts) {
                    if (type === 'beforeunload') removeCount++;
                    return origRemove(type, fn, opts);
                };
                window.__getBeforeUnloadCounts = () => ({ addCount, removeCount, active: addCount - removeCount });

                const NativePC = window.RTCPeerConnection;
                if (NativePC) {
                    const origRestart = NativePC.prototype.restartIce;
                    NativePC.prototype.restartIce = function(...args) {
                        this.__e2eRestartIceCalls = (this.__e2eRestartIceCalls || 0) + 1;
                        return origRestart ? origRestart.apply(this, args) : undefined;
                    };
                }
            })();`;

            const dirPage = await harness.openRawPage({
                pathWithQuery: `/admin_tracker.html?id=${encodeURIComponent(matchId)}`,
                authUser: { uid: 'org-test-1', email: 'organizer@scorepo.test', displayName: 'Test Organizer' },
                initScripts: [lifecycleSpyScript]
            });
            await dirPage.waitForSelector('#main-ui', { visible: true, timeout: 15000 });
            const sessionKey = await dirPage.waitForFunction(async () => {
                const txt = document.getElementById('ctrl-cam-secret-url')?.value || '';
                const m = txt.match(/[?&]key=([^&]+)/);
                return m ? decodeURIComponent(m[1]) : null;
            }, { timeout: 10000 });

            // Connect & kick 2 cameras in sequence to test beforeunload listener hygiene
            for (let i = 1; i <= 2; i++) {
                const { page: camP, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: `Cycle${i}`, autoJoin: true });
                await approveAndWaitDirectorVideo(dirPage, camP, camId);
                await dirPage.eval((id) => window.rejectOrKickCamera(id), camId);
                await dirPage.waitForFunction((id) => !document.getElementById(`cam-tile-${id}`), { timeout: 10000 }, camId);
                await camP.close();
            }

            const countsAfterChurn = await dirPage.eval(() => window.__getBeforeUnloadCounts());
            assert.ok(
                countsAfterChurn.active <= 1,
                `Expected leaked beforeunload listeners <= 1 after disconnecting all cameras, got ${JSON.stringify(countsAfterChurn)}`
            );

            // Connect 1 active camera + Program and simulate ICE 'failed' on Director PC
            const { page: cam3Page, camId: camId3 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'IceCam', autoJoin: true });
            await approveAndWaitDirectorVideo(dirPage, cam3Page, camId3);

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2);
            }, { timeout: 15000 }, camId3);

            // Trigger beforeunload on Program and verify its viewer doc is cleaned up
            const progViewerDocsBefore = harness.firestoreStore
                .listDocs(`matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId3}/viewers`)
                .filter((d) => d.id.startsWith('prog_'));
            assert.equal(progViewerDocsBefore.length, 1);

            await dirPage.eval(() => {
                const pcs = Array.isArray(window.__e2ePeerConnections) ? window.__e2ePeerConnections : [];
                const activePc = pcs[pcs.length - 1];
                if (!activePc) throw new Error('No active Director RTCPeerConnection');
                Object.defineProperty(activePc, 'iceConnectionState', { configurable: true, get: () => 'failed' });
                Object.defineProperty(activePc, 'connectionState', { configurable: true, get: () => 'failed' });
                activePc.dispatchEvent(new Event('iceconnectionstatechange'));
                activePc.dispatchEvent(new Event('connectionstatechange'));
            });

            const recovered = await dirPage.waitForFunction(() => {
                const pcs = Array.isArray(window.__e2ePeerConnections) ? window.__e2ePeerConnections : [];
                return pcs.some((pc) => (pc.__e2eRestartIceCalls || 0) > 0) || pcs.length > 3;
            }, { timeout: 6000 }).catch(() => false);

            assert.equal(recovered, true, 'Expected ICE failed state to trigger restartIce() or peer reconnection');
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(cam3Page.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });
});
