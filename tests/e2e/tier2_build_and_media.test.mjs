import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { DEFAULT_ORGANIZER, launchStudioHarness } from './lib/studio_harness.mjs';

const TARGET = process.env.E2E_TARGET || 'dev';

function sendRawHttp(baseUrl, rawPath) {
    return new Promise((resolve, reject) => {
        const u = new URL(baseUrl);
        const req = http.request(
            {
                hostname: u.hostname,
                port: u.port,
                path: rawPath,
                method: 'GET'
            },
            (res) => {
                let body = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => { body += chunk; });
                res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
            }
        );
        req.on('error', reject);
        req.setTimeout(5000, () => req.destroy(new Error('HTTP request timeout')));
        req.end();
    });
}

function parseVideoSdpSection(sdp) {
    const lines = String(sdp || '').split(/\r?\n/);
    const startIdx = lines.findIndex((l) => l.startsWith('m=video '));
    if (startIdx === -1) return null;
    const section = [];
    for (let i = startIdx; i < lines.length; i++) {
        if (i > startIdx && lines[i].startsWith('m=')) break;
        if (lines[i]) section.push(lines[i]);
    }
    return section;
}

describe('ScorePo Tier 2 — F1, F2, F3 Boundary & Error Cases', () => {
    // =========================================================================
    // F1: Multi-Page Build & Page Load Integrity (7 tests)
    // =========================================================================

    it('[F1-T2-01] Server HTTP error boundaries return 404, 400, and block path traversal', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const notFound = await fetch(`${harness.baseUrl}/nonexistent-scorepo-page.html`);
            assert.equal(notFound.status, 404);

            const badUri = await sendRawHttp(harness.baseUrl, '/%E0%A4%A');
            assert.equal(badUri.statusCode, 400);

            const traversal1 = await sendRawHttp(harness.baseUrl, '/../../package.json');
            assert.ok(traversal1.statusCode === 403 || traversal1.statusCode === 404, `Expected 403/404, got ${traversal1.statusCode}`);
            assert.equal(traversal1.body.includes('"devDependencies"'), false);

            const traversal2 = await sendRawHttp(harness.baseUrl, '/%2e%2e/package.json');
            assert.ok(traversal2.statusCode === 403 || traversal2.statusCode === 404, `Expected 403/404, got ${traversal2.statusCode}`);
            assert.equal(traversal2.body.includes('"devDependencies"'), false);
        } finally {
            await harness.close();
        }
    });

    it('[F1-T2-02] broadcast_overlay.html missing ?id= with empty matches collection shows empty picker cleanly', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const page = await harness.openRawPage({ pathWithQuery: '/broadcast_overlay.html?mode=overlay' });
            await page.waitForSelector('#match-picker-modal', { visible: true, timeout: 10000 });
            const listText = await page.waitForFunction(() => {
                const el = document.getElementById('picker-matches-list');
                const txt = el?.textContent?.trim() || '';
                return txt.includes('No matches found yet.') ? txt : null;
            }, { timeout: 10000 });
            assert.match(listText, /No matches found yet\./);
            assert.deepEqual(page.getPageErrors(), []);
            assert.deepEqual(page.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F1-T2-03] broadcast_overlay.html with non-existent ?id= displays Match Not Found without errors', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const page = await harness.openRawPage({ pathWithQuery: '/broadcast_overlay.html?id=missing-match-404&mode=overlay' });
            const state = await page.waitForFunction(() => {
                const pill = document.getElementById('connection-status');
                const label = document.getElementById('status-label');
                if (!pill || !label) return null;
                if (!pill.classList.contains('error') || label.textContent.trim() !== 'Match Not Found') return null;
                return { classes: pill.className, label: label.textContent.trim() };
            }, { timeout: 10000 });
            assert.equal(state.label, 'Match Not Found');
            assert.deepEqual(page.getPageErrors(), []);
            assert.deepEqual(page.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F1-T2-04] broadcast_overlay.html handles invalid/boundary query params (pos, hud, clean, empty mode)', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f1-params';
        harness.seedMatch(matchId);
        try {
            const p1 = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=&pos=invalid-corner&hud=0`
            });
            await p1.waitForFunction(() => {
                const el = document.getElementById('status-label');
                return el && el.textContent.trim() === 'Live Synced';
            }, { timeout: 10000 });

            const check1 = await p1.eval(() => {
                const hud = document.getElementById('operator-hud');
                const sb = document.getElementById('scorebug');
                return {
                    isOverlay: document.body.classList.contains('mode-overlay'),
                    isHudHidden: document.body.classList.contains('hud-hidden'),
                    hudDisplay: hud ? window.getComputedStyle(hud).display : null,
                    sbHasCenter: sb ? sb.classList.contains('pos-top-center') : null,
                    sbHasBottom: sb ? sb.classList.contains('pos-bottom') : null
                };
            });
            assert.equal(check1.isOverlay, true);
            assert.equal(check1.isHudHidden, true);
            assert.equal(check1.hudDisplay, 'none');
            assert.equal(check1.sbHasCenter, false);
            assert.equal(check1.sbHasBottom, false);
            assert.deepEqual(p1.getPageErrors(), []);
            assert.deepEqual(p1.getConsoleErrors(), []);

            const p2 = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=overlay&pos=bottom&clean=1`
            });
            await p2.waitForFunction(() => {
                const el = document.getElementById('status-label');
                return el && el.textContent.trim() === 'Live Synced';
            }, { timeout: 10000 });

            const check2 = await p2.eval(() => {
                const hud = document.getElementById('operator-hud');
                const sb = document.getElementById('scorebug');
                return {
                    sbHasBottom: sb ? sb.classList.contains('pos-bottom') : false,
                    hudDisplay: hud ? window.getComputedStyle(hud).display : null
                };
            });
            assert.equal(check2.sbHasBottom, true);
            assert.equal(check2.hudDisplay, 'none');
            assert.deepEqual(p2.getPageErrors(), []);
            assert.deepEqual(p2.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F1-T2-05] Missing ?key= shows actionable error in mode=camera and Standby in mode=program', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f1-nokey';
        harness.seedMatch(matchId);
        try {
            const camPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=camera`
            });
            await camPage.waitForSelector('#camera-join-modal', { visible: true, timeout: 10000 });
            const camState = await camPage.eval(() => {
                const err = document.getElementById('fan-join-error');
                const btn = document.getElementById('btn-start-fan-camera');
                return {
                    errDisplay: err ? window.getComputedStyle(err).display : '',
                    errText: err?.textContent || '',
                    btnDisabled: Boolean(btn?.disabled)
                };
            });
            assert.equal(camState.errDisplay, 'block');
            assert.match(camState.errText, /key/i);
            assert.equal(camState.btnDisabled, true);
            assert.deepEqual(camPage.getPageErrors(), []);

            const progPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=program`
            });
            await progPage.waitForSelector('#stream-canvas', { visible: true, timeout: 10000 });
            await progPage.waitForFunction(() => {
                const toast = document.getElementById('broadcast-toast');
                return Boolean(toast && toast.classList.contains('show'));
            }, { timeout: 6000 });
            const canvasMetrics = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 400 });
            assert.equal(canvasMetrics.exists, true);
            assert.equal(canvasMetrics.nonBlank, true);
            assert.deepEqual(progPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F1-T2-06] ?mode=director redirects cleanly and admin_tracker.html handles missing/invalid ?id=', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f1-dir';
        harness.seedMatch(matchId);
        try {
            const dirRedirect = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=director`,
                authUser: DEFAULT_ORGANIZER
            });
            const redirUrl = await dirRedirect.waitForFunction(() => {
                return location.pathname.endsWith('admin_tracker.html') ? location.href : null;
            }, { timeout: 10000 });
            assert.match(redirUrl, new RegExp(`id=${matchId}`));
            assert.match(redirUrl, /view=broadcast/);
            await dirRedirect.waitForSelector('#main-ui', { visible: true, timeout: 15000 });
            assert.deepEqual(dirRedirect.getPageErrors(), []);

            const noIdRedirect = await harness.openRawPage({
                pathWithQuery: '/broadcast_overlay.html?mode=director',
                authUser: DEFAULT_ORGANIZER
            });
            const indexUrl = await noIdRedirect.waitForFunction(() => {
                return location.pathname.endsWith('index.html') || location.pathname === '/' ? location.href : null;
            }, { timeout: 10000 });
            assert.ok(indexUrl);
            assert.deepEqual(noIdRedirect.getPageErrors(), []);

            const missingMatchAdmin = await harness.openRawPage({
                pathWithQuery: '/admin_tracker.html?id=does-not-exist-999',
                authUser: DEFAULT_ORGANIZER
            });
            const missingState = await missingMatchAdmin.waitForFunction(() => {
                const ls = document.getElementById('loading-screen');
                const main = document.getElementById('main-ui');
                if (!ls || !ls.textContent.includes('Match Not Found')) return null;
                return {
                    loadingText: ls.textContent.trim(),
                    mainDisplay: main ? window.getComputedStyle(main).display : ''
                };
            }, { timeout: 10000 });
            assert.match(missingState.loadingText, /Match Not Found/);
            assert.equal(missingState.mainDisplay, 'none');
            assert.deepEqual(missingMatchAdmin.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F1-T2-07] All 9 Vite MPA HTML entrypoints + runtime assets load cleanly with ui_dialogs globals', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f1-mpa';
        harness.seedMatch(matchId);
        try {
            const paths = [
                '/index.html',
                '/admin_tracker.html',
                '/broadcast_overlay.html',
                '/graphics.html',
                '/possession.html',
                '/weather.html',
                '/photo.html',
                '/predictor.html',
                '/scorer.html',
                '/qrcode.min.js',
                '/firebase-applet-config.json',
                '/logo.png',
                '/icon.png'
            ];
            for (const p of paths) {
                const res = await fetch(`${harness.baseUrl}${p}`);
                assert.equal(res.status, 200, `Expected HTTP 200 for ${p}, got ${res.status}`);
                const buf = await res.arrayBuffer();
                assert.ok(buf.byteLength > 0, `Expected non-empty body for ${p}`);
            }

            const idxPage = await harness.openRawPage({ pathWithQuery: '/index.html' });
            const idxGlobals = await idxPage.eval(() => ({
                uiAlert: typeof window.uiAlert,
                uiConfirm: typeof window.uiConfirm,
                uiPrompt: typeof window.uiPrompt
            }));
            assert.deepEqual(idxGlobals, { uiAlert: 'function', uiConfirm: 'function', uiPrompt: 'function' });
            assert.deepEqual(idxPage.getPageErrors(), []);
            assert.deepEqual(idxPage.getConsoleErrors(), []);

            const ovPage = await harness.openRawPage({ pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=overlay` });
            await ovPage.waitForFunction(() => document.getElementById('status-label')?.textContent.trim() === 'Live Synced', { timeout: 10000 });
            const ovGlobals = await ovPage.eval(() => ({
                uiAlert: typeof window.uiAlert,
                uiConfirm: typeof window.uiConfirm,
                uiPrompt: typeof window.uiPrompt
            }));
            assert.deepEqual(ovGlobals, { uiAlert: 'function', uiConfirm: 'function', uiPrompt: 'function' });
            assert.deepEqual(ovPage.getPageErrors(), []);
            assert.deepEqual(ovPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    // =========================================================================
    // F2: Camera Capture Constraint Preservation (6 tests)
    // =========================================================================

    it('[F2-T2-01] OverconstrainedError on frameRate.max preserves target HD resolution without dropping to 640x480', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f2-overcon';
        harness.seedMatch(matchId);
        try {
            const { sessionKey } = await harness.openDirectorPage({ matchId });
            const initScript = `(() => {
                window.__gumCalls = [];
                const md = navigator.mediaDevices;
                const origGum = md.getUserMedia.bind(md);
                md.getUserMedia = async (constraints) => {
                    window.__gumCalls.push(JSON.parse(JSON.stringify(constraints || {})));
                    const v = constraints && typeof constraints.video === 'object' ? constraints.video : null;
                    const fr = v && v.frameRate;
                    if (fr && (fr.max !== undefined || fr.exact !== undefined)) {
                        throw new DOMException('frameRate constraint not satisfied', 'OverconstrainedError');
                    }
                    return origGum(constraints);
                };
            })();`;

            const camPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=camera&key=${encodeURIComponent(sessionKey)}`,
                initScripts: [initScript]
            });

            await camPage.waitForSelector('#fan-cam-label-input', { visible: true, timeout: 15000 });
            await camPage.type('#fan-cam-label-input', 'GoalCam');
            await camPage.click('#btn-start-fan-camera');

            await camPage.waitForFunction(() => {
                const modal = document.getElementById('camera-join-modal');
                const v = document.getElementById('camera-video');
                return modal && window.getComputedStyle(modal).display === 'none' && v && v.readyState >= 2 && v.videoWidth > 0;
            }, { timeout: 15000 });

            const result = await camPage.eval(() => {
                const v = document.getElementById('camera-video');
                const calls = window.__gumCalls || [];
                const winning = calls[calls.length - 1] || {};
                const wIdeal = winning?.video?.width?.ideal || winning?.video?.width || 0;
                const hIdeal = winning?.video?.height?.ideal || winning?.video?.height || 0;
                return {
                    callCount: calls.length,
                    wIdeal,
                    hIdeal,
                    videoWidth: v?.videoWidth || 0,
                    videoHeight: v?.videoHeight || 0
                };
            });

            assert.ok(result.callCount >= 2, `Expected >= 2 getUserMedia attempts, got ${result.callCount}`);
            assert.ok(result.wIdeal >= 1280, `Expected fallback constraints to preserve width >= 1280, got ${result.wIdeal}`);
            assert.ok(result.hIdeal >= 720, `Expected fallback constraints to preserve height >= 720, got ${result.hIdeal}`);
            assert.ok(result.videoWidth >= 1280, `Expected actual videoWidth >= 1280 (not 640x480 fallback), got ${result.videoWidth}x${result.videoHeight}`);
            assert.deepEqual(camPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F2-T2-02] NotAllowedError permission denial aborts fallback ladder immediately on first attempt', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f2-denied';
        harness.seedMatch(matchId);
        try {
            const { sessionKey } = await harness.openDirectorPage({ matchId });
            const initScript = `(() => {
                window.__gumCalls = [];
                navigator.mediaDevices.getUserMedia = async (constraints) => {
                    window.__gumCalls.push(constraints);
                    throw new DOMException('Permission denied', 'NotAllowedError');
                };
            })();`;

            const camPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=camera&key=${encodeURIComponent(sessionKey)}`,
                initScripts: [initScript]
            });
            await camPage.waitForSelector('#btn-start-fan-camera', { visible: true, timeout: 15000 });
            await camPage.click('#btn-start-fan-camera');

            const state = await camPage.waitForFunction(() => {
                const err = document.getElementById('fan-join-error');
                const btn = document.getElementById('btn-start-fan-camera');
                const status = document.getElementById('cam-status-text');
                if (!err || window.getComputedStyle(err).display !== 'block' || !btn || btn.disabled) return null;
                return {
                    callCount: (window.__gumCalls || []).length,
                    errText: err.textContent || '',
                    statusText: status?.textContent || '',
                    btnDisabled: btn.disabled
                };
            }, { timeout: 8000 });

            assert.equal(state.callCount, 1);
            assert.equal(state.statusText, 'Camera Error');
            assert.match(state.errText, /permission/i);
            assert.equal(state.btnDisabled, false);
            assert.deepEqual(camPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F2-T2-03] Missing microphone (NotFoundError on audio) falls back to video-only while preserving target resolution', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f2-nomic';
        harness.seedMatch(matchId);
        try {
            const { sessionKey } = await harness.openDirectorPage({ matchId });
            const initScript = `(() => {
                const md = navigator.mediaDevices;
                const origGum = md.getUserMedia.bind(md);
                md.getUserMedia = async (constraints) => {
                    if (constraints && constraints.audio) {
                        throw new DOMException('Audio device not found', 'NotFoundError');
                    }
                    return origGum(constraints);
                };
            })();`;

            const camPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=camera&key=${encodeURIComponent(sessionKey)}`,
                initScripts: [initScript]
            });
            await camPage.waitForSelector('#fan-cam-label-input', { visible: true, timeout: 15000 });
            await camPage.type('#fan-cam-label-input', 'VideoOnlyCam');
            await camPage.click('#btn-start-fan-camera');

            const vid = await camPage.waitForFunction((mid) => {
                const v = document.getElementById('camera-video');
                const cid = sessionStorage.getItem('scorepo_cam_id_' + mid);
                if (!v || v.readyState < 2 || v.videoWidth <= 0 || !cid) return null;
                return { cid, videoWidth: v.videoWidth, videoHeight: v.videoHeight };
            }, { timeout: 15000 }, matchId);

            assert.ok(vid.videoWidth >= 1280, `Expected videoWidth >= 1280 on video-only fallback, got ${vid.videoWidth}x${vid.videoHeight}`);
            const camDoc = harness.firestoreStore.getDoc(`matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${vid.cid}`);
            assert.equal(camDoc.exists, true);
            assert.deepEqual(camPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F2-T2-04] Total camera hardware failure (NotFoundError on all attempts) recovers join UI cleanly', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f2-nocam';
        harness.seedMatch(matchId);
        try {
            const { sessionKey } = await harness.openDirectorPage({ matchId });
            const initScript = `(() => {
                navigator.mediaDevices.getUserMedia = async () => {
                    throw new DOMException('Requested device not found', 'NotFoundError');
                };
            })();`;

            const camPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=camera&key=${encodeURIComponent(sessionKey)}`,
                initScripts: [initScript]
            });
            await camPage.waitForSelector('#btn-start-fan-camera', { visible: true, timeout: 15000 });
            await camPage.click('#btn-start-fan-camera');

            const state = await camPage.waitForFunction(() => {
                const err = document.getElementById('fan-join-error');
                const btn = document.getElementById('btn-start-fan-camera');
                const modal = document.getElementById('camera-join-modal');
                if (!err || window.getComputedStyle(err).display !== 'block' || !btn || btn.disabled) return null;
                return {
                    modalDisplay: modal ? window.getComputedStyle(modal).display : '',
                    btnDisabled: btn.disabled,
                    errText: err.textContent || ''
                };
            }, { timeout: 8000 });

            assert.equal(state.modalDisplay, 'flex');
            assert.equal(state.btnDisabled, false);
            assert.ok(state.errText.length > 0);
            const cams = harness.firestoreStore.listDocs(`matches/${matchId}/broadcast_sessions/${sessionKey}/cams`);
            assert.equal(cams.length, 0);
            assert.deepEqual(camPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F2-T2-05] Invalid resolution/FPS inputs normalize safely and unsupported torch handles cleanly', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f2-invalid-opts';
        harness.seedMatch(matchId);
        try {
            const { sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage } = await harness.openCameraPage({ matchId, sessionKey, camName: 'Side', autoJoin: true });

            await camPage.waitForFunction(() => {
                const v = document.getElementById('camera-video');
                return v && v.readyState >= 2 && v.videoWidth > 0;
            }, { timeout: 15000 });

            await camPage.eval(async () => {
                await window.changeResolution('8k');
                await window.changeFrameRate(0);
                await window.changeFrameRate(-10);
                await window.changeFrameRate('NaN');
                await window.toggleTorch();
            });

            const state = await camPage.eval(() => {
                const v = document.getElementById('camera-video');
                const status = document.getElementById('cam-status-text')?.textContent || '';
                const torchBtn = document.getElementById('btn-torch');
                const toast = document.getElementById('broadcast-toast')?.textContent || '';
                return {
                    status,
                    readyState: v?.readyState || 0,
                    videoWidth: v?.videoWidth || 0,
                    torchActive: Boolean(torchBtn && torchBtn.classList.contains('btn-active')),
                    toast
                };
            });

            assert.equal(state.status, '720p • 30fps');
            assert.ok(state.readyState >= 2 && state.videoWidth > 0);
            assert.equal(state.torchActive, false);
            assert.match(state.toast, /Flashlight not supported/i);
            assert.deepEqual(camPage.getPageErrors(), []);
            assert.deepEqual(camPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F2-T2-06] Missing navigator.mediaDevices (insecure origin) shows HTTPS guidance without throwing', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f2-nomd';
        harness.seedMatch(matchId);
        try {
            const { sessionKey } = await harness.openDirectorPage({ matchId });
            const initScript = `(() => {
                Object.defineProperty(navigator, 'mediaDevices', {
                    configurable: true,
                    get: () => undefined
                });
            })();`;

            const camPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=camera&key=${encodeURIComponent(sessionKey)}`,
                initScripts: [initScript]
            });
            await camPage.waitForSelector('#btn-start-fan-camera', { visible: true, timeout: 15000 });
            await camPage.click('#btn-start-fan-camera');

            const state = await camPage.waitForFunction(() => {
                const err = document.getElementById('fan-join-error');
                const status = document.getElementById('cam-status-text');
                const btn = document.getElementById('btn-start-fan-camera');
                if (!err || window.getComputedStyle(err).display !== 'block' || !btn || btn.disabled) return null;
                return {
                    errText: err.textContent || '',
                    statusText: status?.textContent || '',
                    btnDisabled: btn.disabled
                };
            }, { timeout: 8000 });

            assert.match(state.errText, /HTTPS/i);
            assert.equal(state.statusText, 'HTTPS Required');
            assert.equal(state.btnDisabled, false);
            assert.deepEqual(camPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    // =========================================================================
    // F3: WebRTC SDP, Bitrate, Degradation & Lifecycle (7 tests)
    // =========================================================================

    it('[F3-T2-01] RFC 4566 b=AS: SDP line order & Director vs Program bitrate differentiation', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f3-sdp';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'MainCam', autoJoin: true });
            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId);
            await dirPage.eval((id) => window.approvePendingCamera(id), camId);
            await dirPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2 && v.videoWidth > 0;
            }, { timeout: 20000 }, camId);

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2 && v.videoWidth > 0;
            }, { timeout: 20000 }, camId);

            // Wait for Camera Host to have 2 connected RTCPeerConnections (dir_* + prog_*)
            await camPage.waitForFunction(() => {
                const pcs = window.__e2ePeerConnections || [];
                return pcs.filter((p) => p.connectionState === 'connected').length >= 2;
            }, { timeout: 15000 });

            const dirSdp = await dirPage.eval(() => {
                return (window.__e2ePeerConnections || []).map((p) => p.localDescription?.sdp || '');
            });
            const progSdp = await progPage.eval(() => {
                return (window.__e2ePeerConnections || []).map((p) => p.localDescription?.sdp || '');
            });
            const camInspect = await camPage.eval(() => {
                return (window.__e2ePeerConnections || []).map((pc) => {
                    const sdp = pc.localDescription?.sdp || '';
                    const vSender = pc.getSenders().find((s) => s.track && s.track.kind === 'video');
                    const params = vSender ? vSender.getParameters() : null;
                    return {
                        sdp,
                        maxBitrate: params?.encodings?.[0]?.maxBitrate || 0
                    };
                });
            });

            // Check RFC 4566 b=AS placement (after c= and before first a=) on every video m-section with b=
            for (const sdp of [...dirSdp, ...progSdp, ...camInspect.map((c) => c.sdp)]) {
                const sec = parseVideoSdpSection(sdp);
                assert.ok(sec && sec.length > 0, 'Expected m=video section in SDP');
                const cIdx = sec.findIndex((l) => l.startsWith('c='));
                const bIdx = sec.findIndex((l) => l.startsWith('b=AS:'));
                const firstAIdx = sec.findIndex((l) => l.startsWith('a='));
                assert.ok(bIdx !== -1, `Expected b=AS: line in video SDP section:\n${sec.join('\n')}`);
                assert.ok(cIdx !== -1 && bIdx > cIdx, `RFC 4566 violation: b=AS: (idx ${bIdx}) appeared before c= (idx ${cIdx})`);
                assert.ok(firstAIdx === -1 || bIdx < firstAIdx, `RFC 4566 violation: b=AS: (idx ${bIdx}) appeared after a= (idx ${firstAIdx})`);
            }

            // Camera Host offer SDP must include x-google-min-bitrate & x-google-start-bitrate
            for (const entry of camInspect) {
                const sec = parseVideoSdpSection(entry.sdp).join('\n');
                assert.match(sec, /x-google-min-bitrate=\d+/);
                assert.match(sec, /x-google-start-bitrate=\d+/);
            }

            // Director preview bitrate vs Program bitrate must be differentiated (Program > Director)
            const extractBAs = (sdp) => {
                const m = parseVideoSdpSection(sdp).join('\n').match(/^b=AS:(\d+)/m);
                return m ? Number(m[1]) : 0;
            };
            const dirAs = extractBAs(dirSdp[0]);
            const progAs = extractBAs(progSdp[0]);
            const camSenderBitrates = camInspect.map((c) => c.maxBitrate).sort((a, b) => a - b);
            assert.ok(
                progAs > dirAs || (camSenderBitrates.length >= 2 && camSenderBitrates[camSenderBitrates.length - 1] > camSenderBitrates[0]),
                `Expected Program bitrate > Director preview bitrate (dir b=AS=${dirAs}, prog b=AS=${progAs}, camSenders=${JSON.stringify(camSenderBitrates)})`
            );

            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(camPage.getPageErrors(), []);
            assert.deepEqual(progPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F3-T2-02] Video sender uses maintain-framerate/balanced degradationPreference and scales maxFramerate & maxBitrate at 60fps', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f3-degrad';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'FPSCam', autoJoin: true });
            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId);
            await dirPage.eval((id) => window.approvePendingCamera(id), camId);

            await camPage.waitForFunction(() => {
                const pcs = window.__e2ePeerConnections || [];
                return pcs.some((p) => p.connectionState === 'connected');
            }, { timeout: 20000 });

            const params30 = await camPage.eval(() => {
                const pc = (window.__e2ePeerConnections || []).find((p) => p.connectionState === 'connected');
                const sender = pc?.getSenders().find((s) => s.track && s.track.kind === 'video');
                const p = sender ? sender.getParameters() : null;
                return {
                    degradationPreference: p?.degradationPreference,
                    maxBitrate: p?.encodings?.[0]?.maxBitrate || 0,
                    maxFramerate: p?.encodings?.[0]?.maxFramerate || 0
                };
            });

            assert.ok(
                ['maintain-framerate', 'balanced'].includes(params30.degradationPreference),
                `Expected maintain-framerate or balanced, got ${params30.degradationPreference}`
            );
            assert.ok(params30.maxBitrate > 0, `Expected maxBitrate > 0, got ${params30.maxBitrate}`);
            assert.equal(params30.maxFramerate, 30);

            await camPage.type('#cam-fps-select', '60');
            const params60 = await camPage.waitForFunction((prevBr) => {
                const pc = (window.__e2ePeerConnections || []).find((p) => p.connectionState === 'connected');
                const sender = pc?.getSenders().find((s) => s.track && s.track.kind === 'video');
                const p = sender ? sender.getParameters() : null;
                const fr = p?.encodings?.[0]?.maxFramerate || 0;
                const br = p?.encodings?.[0]?.maxBitrate || 0;
                if (fr !== 60) return null;
                return { degradationPreference: p?.degradationPreference, maxBitrate: br, maxFramerate: fr };
            }, { timeout: 8000 }, params30.maxBitrate);

            assert.equal(params60.maxFramerate, 60);
            assert.ok(params60.maxBitrate > params30.maxBitrate, `Expected 60fps maxBitrate (${params60.maxBitrate}) > 30fps (${params30.maxBitrate})`);
            assert.deepEqual(camPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F3-T2-03] Kicked camera clears/rotates sessionStorage camId and rejoins cleanly with new approval flow', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f3-kick';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId: camId1 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'KickTest', autoJoin: true });

            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId1);
            await dirPage.eval((id) => window.approvePendingCamera(id), camId1);
            await dirPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2;
            }, { timeout: 20000 }, camId1);

            await dirPage.eval((id) => window.rejectOrKickCamera(id), camId1);

            const kickedState = await camPage.waitForFunction((mid, oldId) => {
                const modal = document.getElementById('camera-join-modal');
                const err = document.getElementById('fan-join-error');
                if (!modal || window.getComputedStyle(modal).display !== 'flex') return null;
                if (!err || window.getComputedStyle(err).display !== 'block') return null;
                return { storedId: sessionStorage.getItem('scorepo_cam_id_' + mid), oldId };
            }, { timeout: 8000 }, matchId, camId1);

            assert.notEqual(kickedState.storedId, camId1, 'Expected sessionStorage camId to be cleared or rotated after kick');

            // Rejoin via UI button
            await camPage.click('#btn-start-fan-camera');
            const camId2 = await camPage.waitForFunction((mid, oldId) => {
                const modal = document.getElementById('camera-join-modal');
                const id = sessionStorage.getItem('scorepo_cam_id_' + mid);
                if (!modal || window.getComputedStyle(modal).display !== 'none') return null;
                if (!id || id === oldId) return null;
                return id;
            }, { timeout: 15000 }, matchId, camId1);

            assert.notEqual(camId2, camId1);
            const cam2Doc = harness.firestoreStore.getDoc(`matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId2}`);
            assert.equal(cam2Doc.exists, true);
            assert.equal(cam2Doc.data.approvalStatus, 'pending');
            assert.equal(cam2Doc.data.kicked, false);

            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId2);
            await dirPage.eval((id) => window.approvePendingCamera(id), camId2);
            await dirPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2 && v.videoWidth > 0;
            }, { timeout: 20000 }, camId2);

            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(camPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F3-T2-04] Stale viewer docs under cams/{camId}/viewers/{viewerId} are pruned without disrupting active viewers', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f3-stale-viewer';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'PruneCam', autoJoin: true });
            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId);
            await dirPage.eval((id) => window.approvePendingCamera(id), camId);
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2;
            }, { timeout: 20000 }, camId);

            const stalePath = `matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId}/viewers/prog_stale_ghost`;
            harness.firestoreStore.setDoc(stalePath, {
                viewerId: 'prog_stale_ghost',
                role: 'program',
                request: true,
                createdAt: Date.now() - 300000,
                updatedAt: Date.now() - 300000
            });

            // Poll until Camera Host or Director prunes the stale viewer doc
            const deadline = Date.now() + 8000;
            let pruned = false;
            while (Date.now() <= deadline) {
                if (!harness.firestoreStore.getDoc(stalePath).exists) {
                    pruned = true;
                    break;
                }
                await new Promise((r) => setTimeout(r, 150));
            }
            assert.equal(pruned, true, 'Expected stale viewer doc prog_stale_ghost to be pruned');

            // Active dir_* and prog_* viewer docs remain intact
            const remainingViewers = harness.firestoreStore.listDocs(`matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId}/viewers`);
            assert.ok(remainingViewers.some((d) => d.id.startsWith('dir_')), 'Expected active dir_* viewer doc preserved');
            assert.ok(remainingViewers.some((d) => d.id.startsWith('prog_')), 'Expected active prog_* viewer doc preserved');
            assert.deepEqual(camPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F3-T2-05] Stale camera heartbeat is detected and removed while healthy cameras stay online', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f3-stale-cam';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: camId1 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'HealthyCam', autoJoin: true });

            // Open cam2 with initScript that skips beforeunload cleanup so abrupt close simulates network drop
            const suppressUnload = `(() => {
                const origAdd = window.addEventListener.bind(window);
                window.addEventListener = function(type, fn, opts) {
                    if (type === 'beforeunload') return;
                    return origAdd(type, fn, opts);
                };
            })();`;
            const cam2Page = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=camera&key=${encodeURIComponent(sessionKey)}`,
                initScripts: [suppressUnload]
            });
            await cam2Page.waitForSelector('#fan-cam-label-input', { visible: true, timeout: 15000 });
            await cam2Page.type('#fan-cam-label-input', 'GhostCam');
            await cam2Page.click('#btn-start-fan-camera');
            const camId2 = await cam2Page.waitForFunction((mid) => sessionStorage.getItem('scorepo_cam_id_' + mid) || null, { timeout: 15000 }, matchId);

            await dirPage.waitForFunction((a, b) => {
                const html = document.getElementById('pending-cameras-list')?.innerHTML || '';
                return html.includes(a) && html.includes(b);
            }, { timeout: 15000 }, camId1, camId2);

            await dirPage.eval((a, b) => {
                window.approvePendingCamera(a);
                window.approvePendingCamera(b);
            }, camId1, camId2);

            await dirPage.waitForFunction((a, b) => {
                return Boolean(document.getElementById(`cam-tile-${a}`) && document.getElementById(`cam-tile-${b}`));
            }, { timeout: 15000 }, camId1, camId2);

            await cam2Page.close();
            // Backdate camId2 heartbeat
            harness.firestoreStore.updateDoc(`matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId2}`, {
                updatedAt: Date.now() - 300000
            });

            await dirPage.waitForFunction((id2) => {
                const tile = document.getElementById(`cam-tile-${id2}`);
                return !tile || tile.classList.contains('is-offline');
            }, { timeout: 8000 }, camId2);

            const cam1StillThere = await dirPage.eval((id1) => Boolean(document.getElementById(`cam-tile-${id1}`)), camId1);
            assert.equal(cam1StillThere, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F3-T2-06] ICE failure / disconnect recovers WebRTC stream without uncaught errors', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f3-ice-recover';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const iceSpyScript = `(() => {
                window.__triggerIceFailure = () => {
                    const pcs = window.__e2ePeerConnections || [];
                    const target = pcs.find((p) => p.connectionState === 'connected' || p.iceConnectionState === 'connected');
                    if (!target) return false;
                    const protoIceDesc = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'iceConnectionState');
                    const protoConnDesc = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'connectionState');
                    const origRestart = target.restartIce ? target.restartIce.bind(target) : null;
                    let forcedFailed = true;
                    Object.defineProperty(target, 'iceConnectionState', {
                        configurable: true,
                        get: () => forcedFailed ? 'failed' : (protoIceDesc?.get ? protoIceDesc.get.call(target) : 'connected')
                    });
                    Object.defineProperty(target, 'connectionState', {
                        configurable: true,
                        get: () => forcedFailed ? 'failed' : (protoConnDesc?.get ? protoConnDesc.get.call(target) : 'connected')
                    });
                    if (origRestart) {
                        target.restartIce = () => {
                            forcedFailed = false;
                            origRestart();
                            setTimeout(() => {
                                target.dispatchEvent(new Event('iceconnectionstatechange'));
                                target.dispatchEvent(new Event('connectionstatechange'));
                            }, 50);
                        };
                    }
                    target.dispatchEvent(new Event('iceconnectionstatechange'));
                    target.dispatchEvent(new Event('connectionstatechange'));
                    return true;
                };
            })();`;

            const camPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=camera&key=${encodeURIComponent(sessionKey)}`,
                initScripts: [iceSpyScript]
            });
            await camPage.waitForSelector('#btn-start-fan-camera', { visible: true, timeout: 15000 });
            await camPage.click('#btn-start-fan-camera');
            const camId = await camPage.waitForFunction((mid) => sessionStorage.getItem('scorepo_cam_id_' + mid) || null, { timeout: 15000 }, matchId);

            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId);
            await dirPage.eval((id) => window.approvePendingCamera(id), camId);
            await dirPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2;
            }, { timeout: 20000 }, camId);

            const beforeStats = await dirPage.getWebRtcStats();
            const framesBefore = beforeStats.flatMap((p) => p.inboundVideo).reduce((a, v) => a + (v.framesDecoded || 0), 0);

            const triggered = await camPage.eval(() => window.__triggerIceFailure());
            assert.equal(triggered, true);

            // Must recover to a connected state (either via restartIce or fresh PeerConnection) and advance decoded frames
            await camPage.waitForFunction(() => {
                const pcs = window.__e2ePeerConnections || [];
                return pcs.some((p) => p.iceConnectionState === 'connected' || p.iceConnectionState === 'completed');
            }, { timeout: 8000 });

            const framesAfter = await dirPage.waitForFunction(async (prev) => {
                const pcs = window.__e2ePeerConnections || [];
                let total = 0;
                for (const pc of pcs) {
                    if (pc.connectionState !== 'connected') continue;
                    const rep = await pc.getStats();
                    for (const s of rep.values()) {
                        if (s.type === 'inbound-rtp' && (s.kind === 'video' || s.mediaType === 'video')) {
                            total += s.framesDecoded || 0;
                        }
                    }
                }
                return total > prev ? total : null;
            }, { timeout: 8000 }, framesBefore);

            assert.ok(framesAfter > framesBefore);
            assert.deepEqual(camPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F3-T2-07] Program beforeunload deletes viewer doc and rotating camera key disconnects old camera cleanly', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f3-rotate';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey: oldKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey: oldKey, camName: 'RotateCam', autoJoin: true });
            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId);
            await dirPage.eval((id) => window.approvePendingCamera(id), camId);

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey: oldKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2;
            }, { timeout: 20000 }, camId);

            const progViewerDocsBefore = harness.firestoreStore
                .listDocs(`matches/${matchId}/broadcast_sessions/${oldKey}/cams/${camId}/viewers`)
                .filter((d) => d.id.startsWith('prog_'));
            assert.equal(progViewerDocsBefore.length, 1);

            await progPage.close();
            // Poll for beforeunload deleteDoc propagation
            const deadline = Date.now() + 5000;
            let progViewerRemoved = false;
            while (Date.now() <= deadline) {
                const left = harness.firestoreStore
                    .listDocs(`matches/${matchId}/broadcast_sessions/${oldKey}/cams/${camId}/viewers`)
                    .filter((d) => d.id.startsWith('prog_'));
                if (left.length === 0) {
                    progViewerRemoved = true;
                    break;
                }
                await new Promise((r) => setTimeout(r, 75));
            }
            assert.equal(progViewerRemoved, true, 'Expected Program beforeunload to delete prog_* viewer doc');

            // Rotate camera link via UI & confirm dialog
            await dirPage.click('#ws-tab-links');
            await dirPage.waitForSelector('#pane-links button[onclick="rotateMatchCameraLink()"]', { visible: true, timeout: 6000 });
            await dirPage.click('#pane-links button[onclick="rotateMatchCameraLink()"]');
            await dirPage.waitForSelector('#scorepo-ui-dialog .uid-btn-confirm', { visible: true, timeout: 6000 });
            await dirPage.click('#scorepo-ui-dialog .uid-btn-confirm');

            const newKey = await dirPage.waitForFunction((prev) => {
                const val = document.getElementById('ctrl-cam-secret-url')?.value || '';
                const m = val.match(/[?&]key=([^&]+)/);
                const k = m ? decodeURIComponent(m[1]) : '';
                return k && k !== prev ? k : null;
            }, { timeout: 8000 }, oldKey);
            assert.notEqual(newKey, oldKey);

            const privDoc = harness.firestoreStore.getDoc(`matches/${matchId}/private/broadcast`);
            assert.equal(privDoc.data.cameraKey, newKey);

            // Old camera must disconnect cleanly without uncaught errors
            await camPage.waitForFunction(() => {
                const modal = document.getElementById('camera-join-modal');
                return modal && window.getComputedStyle(modal).display === 'flex';
            }, { timeout: 8000 });
            assert.deepEqual(camPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });
});
