import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { launchStudioHarness } from './lib/studio_harness.mjs';

const TARGET = process.env.E2E_TARGET || 'dev';

async function setupDirectorWithLiveCamera(harness, matchId, camName = 'MainCam') {
    harness.seedMatch(matchId);
    const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
    const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName, autoJoin: true });

    await dirPage.waitForFunction((id) => {
        const list = document.getElementById('pending-cameras-list');
        return Boolean(list && list.innerHTML.includes(id));
    }, { timeout: 10000 }, camId);

    await dirPage.eval((id) => window.approvePendingCamera(id), camId);
    await dirPage.waitForFunction((id) => {
        const v = document.getElementById(`webrtc-vid-${id}`);
        return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
    }, { timeout: 15000 }, camId);

    await dirPage.eval((id) => window.setActiveCamera(id), camId);
    await dirPage.waitForFunction((id) => {
        const tile = document.getElementById(`cam-tile-${id}`);
        return Boolean(tile && tile.classList.contains('is-active'));
    }, { timeout: 8000 }, camId);

    return { dirPage, camPage, sessionKey, camId };
}

describe('Tier 1 — F4 Tab-Switch Decoder Continuity & Compositor Loop', () => {
    it('F4.1: #webrtc-video-pool and #director-stream-canvas remain non-display:none across all workspace tabs', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f4-1';
            harness.seedMatch(matchId);
            const { page: dirPage } = await harness.openDirectorPage({ matchId });

            const checkVisibility = async (tabLabel) => {
                const res = await dirPage.eval(() => {
                    const inspectChain = (id) => {
                        const el = document.getElementById(id);
                        if (!el) return { exists: false, hiddenAncestor: 'missing' };
                        let cur = el;
                        while (cur && cur.nodeType === 1) {
                            const disp = window.getComputedStyle(cur).display;
                            if (disp === 'none') {
                                return { exists: true, hiddenAncestor: cur.id || cur.className || cur.tagName };
                            }
                            cur = cur.parentElement;
                        }
                        return { exists: true, hiddenAncestor: null };
                    };
                    return {
                        pool: inspectChain('webrtc-video-pool'),
                        streamCanvas: inspectChain('director-stream-canvas')
                    };
                });
                assert.equal(res.pool.exists, true, `[${tabLabel}] Expected #webrtc-video-pool to exist`);
                assert.equal(
                    res.pool.hiddenAncestor,
                    null,
                    `[${tabLabel}] #webrtc-video-pool must not be under display:none (${res.pool.hiddenAncestor})`
                );
                assert.equal(res.streamCanvas.exists, true, `[${tabLabel}] Expected #director-stream-canvas to exist`);
                assert.equal(
                    res.streamCanvas.hiddenAncestor,
                    null,
                    `[${tabLabel}] #director-stream-canvas must not be display:none or under display:none (${res.streamCanvas.hiddenAncestor})`
                );
            };

            await checkVisibility('initial-split');
            for (const tabSel of ['#ws-tab-scoring', '#ws-tab-events', '#ws-tab-links', '#ws-tab-broadcast']) {
                await dirPage.click(tabSel);
                await checkVisibility(tabSel);
            }
        } finally {
            await harness.close();
        }
    });

    it('F4.2: WebRTC decoder and #director-stream-canvas continue advancing while #pane-scoring is active', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const { dirPage } = await setupDirectorWithLiveCamera(harness, 'm-t1-f4-2');
            await dirPage.click('#ws-tab-scoring');
            await dirPage.waitForFunction(
                () => document.getElementById('control-workspace')?.getAttribute('data-active-view') === 'scoring',
                { timeout: 8000 }
            );

            const sampleSigAndFrames = async () => {
                const stats = await dirPage.getWebRtcStats();
                const framesDecoded = stats.flatMap((p) => p.inboundVideo).reduce((sum, v) => sum + (v.framesDecoded || 0), 0);
                const sig = await dirPage.eval(() => {
                    const c = document.getElementById('director-stream-canvas');
                    const ctx = c?.getContext('2d', { willReadFrequently: true });
                    if (!c || !ctx) return '';
                    const data = ctx.getImageData(0, 0, c.width, c.height).data;
                    const parts = [];
                    for (let y = 10; y < c.height; y += Math.max(1, Math.floor(c.height / 8))) {
                        for (let x = 10; x < c.width; x += Math.max(1, Math.floor(c.width / 8))) {
                            const idx = (y * c.width + x) * 4;
                            parts.push(`${data[idx]},${data[idx + 1]},${data[idx + 2]}`);
                        }
                    }
                    return parts.join('|');
                });
                return { framesDecoded, sig };
            };

            const s1 = await sampleSigAndFrames();
            await new Promise((r) => setTimeout(r, 1200));
            const s2 = await sampleSigAndFrames();

            const delta = s2.framesDecoded - s1.framesDecoded;
            assert.ok(delta >= 10, `Expected inbound framesDecoded delta >= 10 while on Scoring tab, got ${delta}`);
            assert.notEqual(s1.sig, s2.sig, 'Expected #director-stream-canvas pixels to advance while on Scoring tab');
        } finally {
            await harness.close();
        }
    });

    it('F4.3: Background-tab compositor pacing continues rendering when Director tab is hidden (throttleBackgroundTabs: true)', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET, throttleBackgroundTabs: true });
        try {
            const { dirPage } = await setupDirectorWithLiveCamera(harness, 'm-t1-f4-3');

            // Start recording so background pacing activity also drives capture stream if active
            await dirPage.click('#btn-director-record');
            await dirPage.waitForFunction(
                () => document.getElementById('btn-director-record')?.classList.contains('is-recording'),
                { timeout: 8000 }
            );

            // Open another tab and bring it to front so Director tab becomes document.hidden === true
            const fgTab = await harness.openRawPage({ pathWithQuery: '/index.html', authUser: null });
            await fgTab.bringToFront();

            const isHidden = await dirPage.waitForFunction(() => document.hidden === true, { timeout: 8000 });
            assert.equal(isHidden, true, 'Expected Director tab to become document.hidden === true');

            const readSig = () => dirPage.eval(() => {
                const c = document.getElementById('director-stream-canvas');
                const ctx = c?.getContext('2d', { willReadFrequently: true });
                if (!c || !ctx) return '';
                const d = ctx.getImageData(0, 0, c.width, c.height).data;
                const pts = [];
                for (let y = 20; y < c.height; y += Math.max(1, Math.floor(c.height / 6))) {
                    for (let x = 20; x < c.width; x += Math.max(1, Math.floor(c.width / 6))) {
                        const i = (y * c.width + x) * 4;
                        pts.push(`${d[i]},${d[i + 1]},${d[i + 2]}`);
                    }
                }
                return pts.join('|');
            });

            const sig1 = await readSig();
            await new Promise((r) => setTimeout(r, 900));
            const sig2 = await readSig();

            assert.notEqual(sig1, sig2, 'Expected #director-stream-canvas pixels to continue updating in background tab');

            await dirPage.bringToFront();
            await dirPage.click('#btn-director-record');
        } finally {
            await harness.close();
        }
    });

    it('F4.4: Scorebug and corner-bug render cleanly and invalidate offscreen caches on position/score/phase changes', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f4-4';
            const { dirPage } = await setupDirectorWithLiveCamera(harness, matchId);

            await dirPage.bringToFront();
            const metrics = await dirPage.getCanvasMetrics('#director-stream-canvas', { sampleMs: 550 });
            assert.equal(metrics.exists, true);
            assert.equal(metrics.nonBlank, true);
            assert.equal(metrics.nonUniform, true);
            assert.ok(metrics.rafFps >= 15, `Expected rafFps >= 15, got ${metrics.rafFps}`);

            // Capture region signature around bottom-center vs top-left/top-center across cycleScorebugPosition()
            const sampleCanvasRegions = () => dirPage.eval(() => {
                const c = document.getElementById('director-stream-canvas');
                const ctx = c.getContext('2d', { willReadFrequently: true });
                const hashBox = (rx, ry, rw, rh) => {
                    const x = Math.floor(rx * c.width);
                    const y = Math.floor(ry * c.height);
                    const w = Math.max(1, Math.floor(rw * c.width));
                    const h = Math.max(1, Math.floor(rh * c.height));
                    const d = ctx.getImageData(x, y, w, h).data;
                    let sum = 0;
                    for (let i = 0; i < d.length; i += 16) sum = (sum + d[i] * 3 + d[i + 1] * 5 + d[i + 2] * 7) % 1000000007;
                    return sum;
                };
                return {
                    topLeft: hashBox(0.02, 0.02, 0.30, 0.14),
                    topCenter: hashBox(0.35, 0.02, 0.30, 0.14),
                    bottomCenter: hashBox(0.30, 0.80, 0.40, 0.16)
                };
            });

            const beforePos = await sampleCanvasRegions();
            await dirPage.eval(() => window.cycleScorebugPosition());
            await new Promise((r) => setTimeout(r, 200));
            const midPos = await sampleCanvasRegions();
            await dirPage.eval(() => window.cycleScorebugPosition());
            await new Promise((r) => setTimeout(r, 200));
            const botPos = await sampleCanvasRegions();

            assert.ok(
                beforePos.topLeft !== midPos.topLeft || midPos.topCenter !== botPos.topCenter || beforePos.bottomCenter !== botPos.bottomCenter,
                'Expected cycleScorebugPosition() to visibly shift rendered scorebug regions'
            );

            // Mutate score and status and verify offscreen scorebug/corner-bug caches invalidate
            const beforeScoreUpdate = await sampleCanvasRegions();
            harness.firestoreStore.updateDoc(`matches/${matchId}`, { scoreA: 3, status: 'HT' });
            await new Promise((r) => setTimeout(r, 350));
            const afterScoreUpdate = await sampleCanvasRegions();
            assert.notDeepEqual(beforeScoreUpdate, afterScoreUpdate, 'Expected scorebug/corner-bug pixel regions to update on score/phase change');
        } finally {
            await harness.close();
        }
    });

    it('F4.5: MediaRecorder start/stop survives tab switches and resets cleanly on stop', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const { dirPage } = await setupDirectorWithLiveCamera(harness, 'm-t1-f4-5');

            await dirPage.eval(() => {
                window.__e2eDownloads = [];
                const origClick = HTMLAnchorElement.prototype.click;
                HTMLAnchorElement.prototype.click = function(...args) {
                    if (this.download) window.__e2eDownloads.push(this.download);
                    return origClick.apply(this, args);
                };
            });

            await dirPage.click('#btn-director-record');
            await dirPage.waitForFunction(() => {
                const btn = document.getElementById('btn-director-record');
                return Boolean(btn && btn.classList.contains('is-recording') && btn.textContent.includes('Stop REC'));
            }, { timeout: 8000 });

            // Switch tabs during recording
            await dirPage.click('#ws-tab-scoring');
            await new Promise((r) => setTimeout(r, 1100));
            await dirPage.click('#ws-tab-broadcast');

            const stillRecording = await dirPage.eval(() => {
                const btn = document.getElementById('btn-director-record');
                return {
                    isRecording: btn?.classList.contains('is-recording'),
                    text: btn?.textContent?.trim() || ''
                };
            });
            assert.equal(stillRecording.isRecording, true);
            assert.match(stillRecording.text, /Stop REC \(00:0[1-9]/);

            await dirPage.click('#btn-director-record');
            await dirPage.waitForFunction(() => {
                const btn = document.getElementById('btn-director-record');
                return Boolean(btn && !btn.classList.contains('is-recording') && btn.textContent.includes('Record Match'));
            }, { timeout: 8000 });

            const downloads = await dirPage.waitForFunction(
                () => (window.__e2eDownloads && window.__e2eDownloads.length > 0 ? window.__e2eDownloads : null),
                { timeout: 8000 }
            );
            assert.ok(downloads[0].startsWith('ScorePo_'), `Expected ScorePo_ recording download, got ${downloads[0]}`);
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('F4.6: Dead #director-studio/directorPreviewCanvas removed safely; mode=director redirects; res/fps selectors resize canvases', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f4-6';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });

            const progCheck = await progPage.eval(() => {
                const hasDeadStudio = Boolean(document.getElementById('director-studio'));
                let setResError = null;
                if (typeof window.setDirectorResolution === 'function') {
                    try {
                        window.setDirectorResolution('1080p');
                    } catch (err) {
                        setResError = err?.message || String(err);
                    }
                }
                return { hasDeadStudio, setResError };
            });
            assert.equal(progCheck.hasDeadStudio, false, 'Expected dead #director-studio markup to be removed from broadcast_overlay.html');
            assert.equal(progCheck.setResError, null, `Expected no ReferenceError on Program setDirectorResolution, got ${progCheck.setResError}`);

            // mode=director redirects to admin_tracker.html
            const redirectPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${encodeURIComponent(matchId)}&mode=director`,
                authUser: { uid: 'org-test-1', email: 'organizer@scorepo.test', displayName: 'Test Organizer' }
            });
            const finalHref = await redirectPage.waitForFunction(
                () => (window.location.pathname.includes('admin_tracker.html') ? window.location.href : null),
                { timeout: 10000 }
            );
            assert.match(finalHref, /admin_tracker\.html/);
            await redirectPage.close();

            // Director resolution & FPS selectors resize #director-stream-canvas and #director-preview-canvas cleanly
            await dirPage.type('#director-res-select', '480p');
            const dims480 = await dirPage.eval(() => ({
                sw: document.getElementById('director-stream-canvas').width,
                sh: document.getElementById('director-stream-canvas').height,
                pw: document.getElementById('director-preview-canvas').width,
                ph: document.getElementById('director-preview-canvas').height
            }));
            assert.deepEqual(dims480, { sw: 854, sh: 480, pw: 854, ph: 480 });

            await dirPage.type('#director-res-select', '1080p');
            await dirPage.type('#director-fps-select', '60');
            const dims1080 = await dirPage.eval(() => ({
                sw: document.getElementById('director-stream-canvas').width,
                sh: document.getElementById('director-stream-canvas').height,
                pw: document.getElementById('director-preview-canvas').width,
                ph: document.getElementById('director-preview-canvas').height
            }));
            assert.deepEqual(dims1080, { sw: 1920, sh: 1080, pw: 1920, ph: 1080 });

            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(progPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });
});
