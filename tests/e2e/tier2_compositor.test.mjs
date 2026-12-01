import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_ORGANIZER, launchStudioHarness } from './lib/studio_harness.mjs';

const TARGET = process.env.E2E_TARGET || 'dev';

describe('ScorePo Tier 2 — F4 Compositor & Tab-Switch Continuity Boundary Cases', () => {
    it('[F4-T2-01] Rapid tab switching across all views never places #webrtc-video-pool or #director-stream-canvas inside display:none', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f4-tabvis';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'TabCam', autoJoin: true });

            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId);
            await dirPage.eval((id) => window.approvePendingCamera(id), camId);
            await dirPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2 && v.videoWidth > 0;
            }, { timeout: 20000 }, camId);

            const tabs = ['#ws-tab-scoring', '#ws-tab-events', '#ws-tab-links', '#ws-tab-broadcast', '#ws-tab-split'];
            for (const tabSel of tabs) {
                await dirPage.click(tabSel);
                const vis = await dirPage.eval((id) => {
                    const hasHiddenDisplayAncestor = (el) => {
                        let cur = el;
                        while (cur && cur.nodeType === 1) {
                            if (window.getComputedStyle(cur).display === 'none') return cur.id || cur.tagName;
                            cur = cur.parentElement;
                        }
                        return null;
                    };
                    const pool = document.getElementById('webrtc-video-pool');
                    const vid = document.getElementById(`webrtc-vid-${id}`);
                    const canvas = document.getElementById('director-stream-canvas');
                    return {
                        activeView: document.getElementById('control-workspace')?.getAttribute('data-active-view'),
                        poolHiddenAt: pool ? hasHiddenDisplayAncestor(pool) : 'MISSING',
                        vidHiddenAt: vid ? hasHiddenDisplayAncestor(vid) : 'MISSING',
                        canvasHiddenAt: canvas ? hasHiddenDisplayAncestor(canvas) : 'MISSING',
                        vidPaused: vid ? vid.paused : true,
                        vidReadyState: vid ? vid.readyState : 0
                    };
                }, camId);

                assert.equal(vis.poolHiddenAt, null, `In view ${vis.activeView}, #webrtc-video-pool hidden at ${vis.poolHiddenAt}`);
                assert.equal(vis.vidHiddenAt, null, `In view ${vis.activeView}, #webrtc-vid-${camId} hidden at ${vis.vidHiddenAt}`);
                assert.equal(vis.canvasHiddenAt, null, `In view ${vis.activeView}, #director-stream-canvas hidden at ${vis.canvasHiddenAt}`);
                assert.equal(vis.vidPaused, false, `In view ${vis.activeView}, video element became paused`);
                assert.ok(vis.vidReadyState >= 2, `In view ${vis.activeView}, readyState dropped to ${vis.vidReadyState}`);
            }

            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F4-T2-02] WebRTC video decoder & compositor keep advancing while Director stays on Events and Links tabs', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f4-decode-bg';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'DecoderCam', autoJoin: true });

            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId);
            await dirPage.eval((id) => window.approvePendingCamera(id), camId);
            await dirPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2 && v.videoWidth > 0;
            }, { timeout: 20000 }, camId);

            await dirPage.eval((id) => window.setActiveCamera(id), camId);
            await dirPage.click('#ws-tab-events');

            const statsBefore = await dirPage.getWebRtcStats();
            const framesBefore = statsBefore.flatMap((p) => p.inboundVideo).reduce((a, v) => a + (v.framesDecoded || 0), 0);

            await new Promise((r) => setTimeout(r, 1500));
            const statsEvents = await dirPage.getWebRtcStats();
            const framesEvents = statsEvents.flatMap((p) => p.inboundVideo).reduce((a, v) => a + (v.framesDecoded || 0), 0);
            assert.ok(framesEvents > framesBefore, `Expected framesDecoded to advance on Events tab (${framesEvents} <= ${framesBefore})`);

            await dirPage.click('#ws-tab-links');
            await new Promise((r) => setTimeout(r, 1000));
            const statsLinks = await dirPage.getWebRtcStats();
            const framesLinks = statsLinks.flatMap((p) => p.inboundVideo).reduce((a, v) => a + (v.framesDecoded || 0), 0);
            assert.ok(framesLinks > framesEvents, `Expected framesDecoded to advance on Links tab (${framesLinks} <= ${framesEvents})`);

            await dirPage.click('#ws-tab-broadcast');
            await dirPage.bringToFront();
            const canvasMetrics = await dirPage.getCanvasMetrics('#director-stream-canvas', { sampleMs: 600 });
            assert.equal(canvasMetrics.exists, true);
            assert.equal(canvasMetrics.nonBlank, true);
            assert.equal(canvasMetrics.nonUniform, true);
            assert.equal(canvasMetrics.pixelsChanged, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F4-T2-03] Background-tab throttling does not stall Director compositor or MediaRecorder output', async () => {
        const harness = await launchStudioHarness({ target: TARGET, throttleBackgroundTabs: true });
        const matchId = 'm-f4-throttle';
        harness.seedMatch(matchId);
        try {
            const disableFilePicker = `(() => {
                try { delete window.showSaveFilePicker; } catch (_) {}
                Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, get: () => undefined });
            })();`;
            const dirPage = await harness.openRawPage({
                pathWithQuery: `/admin_tracker.html?id=${matchId}`,
                authUser: DEFAULT_ORGANIZER,
                initScripts: [disableFilePicker]
            });
            await dirPage.waitForSelector('#main-ui', { visible: true, timeout: 20000 });
            await dirPage.waitForSelector('#ws-tab-broadcast', { visible: true, timeout: 20000 });
            const sessionKey = await dirPage.waitForFunction(() => {
                const inp = document.getElementById('ctrl-cam-secret-url')?.value || '';
                const m = inp.match(/[?&]key=([^&]+)/);
                return m ? decodeURIComponent(m[1]) : null;
            }, { timeout: 15000 });
            // Spy on recorded Blob size when recording stops
            await dirPage.eval(() => {
                window.__e2eRecordedBlobs = [];
                const origCreate = URL.createObjectURL.bind(URL);
                URL.createObjectURL = (obj) => {
                    if (obj && typeof obj.size === 'number' && obj.type && obj.type.includes('video')) {
                        window.__e2eRecordedBlobs.push({ size: obj.size, type: obj.type });
                    }
                    return origCreate(obj);
                };
            });

            const { camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'BgCam', autoJoin: true });
            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId);
            await dirPage.eval((id) => window.approvePendingCamera(id), camId);
            await dirPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2 && v.videoWidth > 0;
            }, { timeout: 20000 }, camId);
            await dirPage.eval((id) => window.setActiveCamera(id), camId);

            await dirPage.bringToFront();
            await dirPage.click('#btn-director-record');
            await dirPage.waitForFunction(() => document.getElementById('btn-director-record')?.classList.contains('is-recording'), { timeout: 5000 });

            const secondaryPage = await harness.openRawPage({ pathWithQuery: '/index.html' });
            await secondaryPage.bringToFront();

            await dirPage.waitForFunction(() => document.visibilityState === 'hidden', { timeout: 5000 });

            // Sample full-frame canvas grid pixel signature twice while hidden to verify background timer/Worker compositor keeps drawing
            const sampleCanvasGrid = () => dirPage.eval(() => {
                const c = document.getElementById('director-stream-canvas');
                const ctx = c?.getContext('2d', { willReadFrequently: true }) || c?.getContext('2d');
                if (!ctx || !c.width || !c.height) return '';
                const d = ctx.getImageData(0, 0, c.width, c.height).data;
                const cols = 16;
                const rows = 9;
                const parts = [];
                for (let r = 0; r < rows; r++) {
                    const py = Math.min(c.height - 1, Math.floor(((r + 0.5) / rows) * c.height));
                    for (let col = 0; col < cols; col++) {
                        const px = Math.min(c.width - 1, Math.floor(((col + 0.5) / cols) * c.width));
                        const idx = (py * c.width + px) * 4;
                        parts.push(`${d[idx]},${d[idx + 1]},${d[idx + 2]}`);
                    }
                }
                return parts.join('|');
            });
            const sigAtStart = await sampleCanvasGrid();
            await new Promise((r) => setTimeout(r, 2000));
            const sigLater = await sampleCanvasGrid();

            await dirPage.bringToFront();
            await dirPage.click('#btn-director-record');
            const blobs = await dirPage.waitForFunction(() => {
                return (window.__e2eRecordedBlobs || []).length > 0 ? window.__e2eRecordedBlobs : null;
            }, { timeout: 6000 });

            assert.notEqual(sigLater, sigAtStart, 'Expected compositor canvas pixels to update while tab was backgrounded');
            assert.ok(blobs[0].size > 1024, `Expected non-trivial recorded video blob size, got ${blobs[0].size}`);

            const fgMetrics = await dirPage.getCanvasMetrics('#director-stream-canvas', { sampleMs: 600 });
            assert.ok(fgMetrics.rafFps >= 20, `Expected foreground recovery rafFps >= 20, got ${fgMetrics.rafFps}`);
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F4-T2-04] Recording lifecycle boundaries: 0-camera Standby, mid-tab-switch, and rapid double toggle', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f4-rec-bound';
        harness.seedMatch(matchId);
        try {
            const disableFilePicker = `(() => {
                try { delete window.showSaveFilePicker; } catch (_) {}
                Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, get: () => undefined });
            })();`;
            const dirPage = await harness.openRawPage({
                pathWithQuery: `/admin_tracker.html?id=${matchId}`,
                authUser: DEFAULT_ORGANIZER,
                initScripts: [disableFilePicker]
            });
            await dirPage.waitForSelector('#main-ui', { visible: true, timeout: 20000 });
            await dirPage.waitForSelector('#ws-tab-broadcast', { visible: true, timeout: 20000 });

            // 1. Record on 0 cameras (Standby) across tab switches
            await dirPage.click('#btn-director-record');
            await dirPage.waitForFunction(() => {
                const b = document.getElementById('btn-director-record');
                return b && b.classList.contains('is-recording') && b.textContent.includes('Stop REC');
            }, { timeout: 5000 });

            await dirPage.click('#ws-tab-scoring');
            await dirPage.click('#ws-tab-links');
            await new Promise((r) => setTimeout(r, 1100));
            await dirPage.click('#ws-tab-broadcast');
            await dirPage.click('#btn-director-record');

            await dirPage.waitForFunction(() => {
                const b = document.getElementById('btn-director-record');
                return b && !b.classList.contains('is-recording') && b.textContent.trim() === 'Record Match';
            }, { timeout: 5000 });

            // 2. Rapid double start/stop within 150ms
            await dirPage.click('#btn-director-record');
            await new Promise((r) => setTimeout(r, 100));
            await dirPage.click('#btn-director-record');
            await new Promise((r) => setTimeout(r, 350));

            const btnState = await dirPage.eval(() => {
                const b = document.getElementById('btn-director-record');
                return {
                    isRecording: Boolean(b?.classList.contains('is-recording')),
                    text: b?.textContent?.trim() || ''
                };
            });
            assert.equal(btnState.isRecording, false);
            assert.equal(btnState.text, 'Record Match');
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F4-T2-05] Extreme canvas resolution & FPS switching (480p <-> 1080p, 24/30/60) and invalid input normalization', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f4-resfps';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'ResCam', autoJoin: true });
            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId);
            await dirPage.eval((id) => window.approvePendingCamera(id), camId);
            await dirPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2;
            }, { timeout: 20000 }, camId);
            await dirPage.eval((id) => window.setActiveCamera(id), camId);

            await dirPage.type('#director-res-select', '480p');
            let dims = await dirPage.eval(() => {
                const c = document.getElementById('director-stream-canvas');
                return { w: c?.width, h: c?.height };
            });
            assert.deepEqual(dims, { w: 854, h: 480 });

            await dirPage.type('#director-res-select', '1080p');
            dims = await dirPage.eval(() => {
                const c = document.getElementById('director-stream-canvas');
                return { w: c?.width, h: c?.height };
            });
            assert.deepEqual(dims, { w: 1920, h: 1080 });

            await dirPage.type('#director-fps-select', '24');
            await dirPage.type('#director-fps-select', '60');
            await dirPage.eval(() => {
                window.setDirectorResolution('invalid_res');
                window.setDirectorFrameRate('0');
                window.setDirectorFrameRate('NaN');
            });

            dims = await dirPage.eval(() => {
                const c = document.getElementById('director-stream-canvas');
                return { w: c?.width, h: c?.height };
            });
            assert.deepEqual(dims, { w: 1280, h: 720 });

            await dirPage.bringToFront();
            const metrics = await dirPage.getCanvasMetrics('#director-stream-canvas', { sampleMs: 500 });
            assert.equal(metrics.nonBlank, true);
            assert.equal(metrics.nonUniform, true);
            assert.ok(metrics.rafFps > 0);
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F4-T2-06] Dead mode=director redirect & VU meter zero-audio/mute boundary produce zero ReferenceErrors', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f4-dead';
        harness.seedMatch(matchId);
        try {
            const redirPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=director`,
                authUser: DEFAULT_ORGANIZER
            });
            await redirPage.waitForFunction(() => location.pathname.endsWith('admin_tracker.html'), { timeout: 10000 });
            await redirPage.waitForSelector('#main-ui', { visible: true, timeout: 15000 });

            // Check VU meter with 0 audio sources attached
            const zeroVu = await redirPage.eval(() => {
                const bars = document.querySelectorAll('#audio-vu-meter .vu-bar');
                const lit = document.querySelectorAll('#audio-vu-meter .vu-bar.lit');
                return { total: bars.length, lit: lit.length };
            });
            assert.equal(zeroVu.total, 8);
            assert.equal(zeroVu.lit, 0);

            // Switch to mute mode and verify VU remains unlit and zero dead-element ReferenceErrors occur
            await redirPage.eval(() => window.setAudioMode('mute'));
            await new Promise((r) => setTimeout(r, 400));
            const muteVu = await redirPage.eval(() => document.querySelectorAll('#audio-vu-meter .vu-bar.lit').length);
            assert.equal(muteVu, 0);

            assert.deepEqual(redirPage.getPageErrors(), []);
            assert.deepEqual(redirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });
});
