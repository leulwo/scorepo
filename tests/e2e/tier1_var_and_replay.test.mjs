import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { launchStudioHarness } from './lib/studio_harness.mjs';

const TARGET = process.env.E2E_TARGET || 'dev';

async function approveCamera(dirPage, camPage, camId) {
    await dirPage.waitForFunction((id) => {
        const list = document.getElementById('pending-cameras-list');
        return Boolean(list && list.innerHTML.includes(id));
    }, { timeout: 10000 }, camId);

    await dirPage.eval((id) => window.approvePendingCamera(id), camId);
    await camPage.waitForFunction(() => {
        const el = document.getElementById('operator-tally-text');
        return el && el.textContent.includes('APPROVED');
    }, { timeout: 10000 });

    await dirPage.waitForFunction((id) => {
        const v = document.getElementById(`webrtc-vid-${id}`);
        return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
    }, { timeout: 10000 }, camId);
}

async function pinCamera(dirPage, camId) {
    await dirPage.click(`#cam-tile-${camId} .btn-pin`);
    await dirPage.waitForFunction((id) => {
        const tile = document.getElementById(`cam-tile-${id}`);
        return Boolean(tile && tile.classList.contains('is-pinned'));
    }, { timeout: 8000 }, camId);
}

async function setLiveCamera(dirPage, camId) {
    await dirPage.eval((id) => window.setActiveCamera(id), camId);
    await dirPage.waitForFunction((id) => {
        const tile = document.getElementById(`cam-tile-${id}`);
        return Boolean(tile && tile.classList.contains('is-active'));
    }, { timeout: 8000 }, camId);
}

function getDirectorState(harness, matchId, sessionKey) {
    return harness.firestoreStore.getDoc(`matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`).data || null;
}

describe('Tier 1 — F5 Pinned VAR, F6 Off-Hot-Path Buffering, F7 Instant Replay, F8 Synced Multi-Cam VAR', () => {
    // ========================
    // F5: Pinned-Only VAR Rewind Buffering (5 tests)
    // ========================

    it('F5.1: Pinning a real camera updates tile UI, localStorage, director_state.pinnedCamIds, and BroadcastChannel', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f5-1';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'North Goal', autoJoin: true });
            await approveCamera(dirPage, camPage, camId);

            // Listen on BroadcastChannel in a sibling tab inside the same BrowserContext
            const listenerPage = await harness.openRawPage({ pathWithQuery: '/index.html', authUser: null });
            await listenerPage.eval((mid) => {
                window.__e2eBcMsgs = [];
                const ch = new BroadcastChannel('scorepo_broadcast_' + mid);
                ch.onmessage = (ev) => window.__e2eBcMsgs.push(ev.data);
            }, matchId);

            await pinCamera(dirPage, camId);

            const uiAndStorage = await dirPage.eval((id, mid) => {
                const tile = document.getElementById(`cam-tile-${id}`);
                const pinBtn = tile?.querySelector('.btn-pin');
                const badge = tile?.querySelector('.cam-pin-badge');
                const lsRaw = localStorage.getItem(`scorepo-pinned-cams-${mid}`);
                return {
                    tilePinned: Boolean(tile?.classList.contains('is-pinned')),
                    btnPinned: Boolean(pinBtn?.classList.contains('is-pinned')),
                    badgeVisible: Boolean(badge && window.getComputedStyle(badge).display !== 'none'),
                    lsPinned: lsRaw ? JSON.parse(lsRaw) : []
                };
            }, camId, matchId);

            assert.equal(uiAndStorage.tilePinned, true);
            assert.equal(uiAndStorage.btnPinned, true);
            assert.equal(uiAndStorage.badgeVisible, true);
            assert.ok(uiAndStorage.lsPinned.includes(camId), `Expected localStorage to contain ${camId}`);

            // Canonical contract: director_state.pinnedCamIds & BroadcastChannel sync
            const dirState = getDirectorState(harness, matchId, sessionKey);
            assert.ok(
                Array.isArray(dirState?.pinnedCamIds) && dirState.pinnedCamIds.includes(camId),
                `Expected director_state.pinnedCamIds to include ${camId}, got ${JSON.stringify(dirState)}`
            );

            const bcHasPin = await listenerPage.waitForFunction((id) => {
                const msgs = window.__e2eBcMsgs || [];
                return msgs.some((m) => Array.isArray(m?.pinnedCamIds) && m.pinnedCamIds.includes(id));
            }, { timeout: 6000 }).catch(() => false);
            assert.equal(bcHasPin, true, 'Expected BroadcastChannel to publish pinnedCamIds update');
        } finally {
            await harness.close();
        }
    });

    it('F5.2: Pinned camera buffers VAR frames while unpinned camera performs zero VAR buffering', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f5-2';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camAPage, camId: camA } = await harness.openCameraPage({ matchId, sessionKey, camName: 'PinnedCamA', autoJoin: true });
            const { page: camBPage, camId: camB } = await harness.openCameraPage({ matchId, sessionKey, camName: 'UnpinnedCamB', autoJoin: true });

            await approveCamera(dirPage, camAPage, camA);
            await approveCamera(dirPage, camBPage, camB);
            await setLiveCamera(dirPage, camB);
            await pinCamera(dirPage, camA);

            await new Promise((r) => setTimeout(r, 2200));

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });

            const pillInfo = await dirPage.eval(() => {
                const pills = Array.from(document.querySelectorAll('#var-angle-pills button, #var-angle-pills .var-angle-pill'));
                return pills.map((p) => p.textContent.trim());
            });

            assert.ok(
                pillInfo.some((t) => t.includes('PinnedCamA') && /\(\s*[1-9]\d*\s*\)/.test(t)),
                `Expected PinnedCamA with >0 frames in VAR pills, got ${JSON.stringify(pillInfo)}`
            );
            assert.equal(
                pillInfo.some((t) => t.includes('UnpinnedCamB') || t.includes(camB)),
                false,
                `Expected UnpinnedCamB (${camB}) to have ZERO VAR buffering/presence, got ${JSON.stringify(pillInfo)}`
            );

            const varCanvas = await dirPage.getCanvasMetrics('#var-replay-canvas', { sampleMs: 300 });
            assert.equal(varCanvas.nonBlank, true, 'Expected #var-replay-canvas to render buffered pinned camera frame');
        } finally {
            await harness.close();
        }
    });

    it('F5.3: Dynamically pinning a second camera adds it to VAR buffering while third stays excluded', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f5-3';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: pA, camId: camA } = await harness.openCameraPage({ matchId, sessionKey, camName: 'CamAlpha', autoJoin: true });
            const { page: pB, camId: camB } = await harness.openCameraPage({ matchId, sessionKey, camName: 'CamBeta', autoJoin: true });
            const { page: pC, camId: camC } = await harness.openCameraPage({ matchId, sessionKey, camName: 'CamGamma', autoJoin: true });

            await approveCamera(dirPage, pA, camA);
            await approveCamera(dirPage, pB, camB);
            await approveCamera(dirPage, pC, camC);

            await pinCamera(dirPage, camA);
            await new Promise((r) => setTimeout(r, 1000));
            await pinCamera(dirPage, camB);
            await new Promise((r) => setTimeout(r, 2200));

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });

            const pillInfo = await dirPage.eval(() =>
                Array.from(document.querySelectorAll('#var-angle-pills button, #var-angle-pills .var-angle-pill')).map((el) => el.textContent.trim())
            );

            assert.ok(pillInfo.some((t) => t.includes('CamAlpha') && /\(\s*[1-9]\d*\s*\)/.test(t)), `Expected CamAlpha >0 frames: ${JSON.stringify(pillInfo)}`);
            assert.ok(pillInfo.some((t) => t.includes('CamBeta') && /\(\s*[1-9]\d*\s*\)/.test(t)), `Expected CamBeta >0 frames: ${JSON.stringify(pillInfo)}`);
            assert.equal(pillInfo.some((t) => t.includes('CamGamma') || t.includes(camC)), false, `Expected unpinned CamGamma (${camC}) excluded: ${JSON.stringify(pillInfo)}`);
        } finally {
            await harness.close();
        }
    });

    it('F5.4: Unpinning a camera immediately clears its VAR buffer and updates pinnedCamIds', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f5-4';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'TempPin', autoJoin: true });
            await approveCamera(dirPage, camPage, camId);
            await pinCamera(dirPage, camId);

            await new Promise((r) => setTimeout(r, 2000));
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });

            const beforeUnpin = await dirPage.eval(() => ({
                readout: document.getElementById('var-frame-readout')?.textContent?.trim() || '',
                pills: Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim())
            }));
            assert.ok(beforeUnpin.pills.some((t) => t.includes('TempPin')), `Expected TempPin before unpin: ${JSON.stringify(beforeUnpin)}`);
            await dirPage.eval(() => window.closeVarReviewModal());

            // Unpin camera
            await dirPage.click(`#cam-tile-${camId} .btn-pin`);
            await dirPage.waitForFunction((id) => {
                const tile = document.getElementById(`cam-tile-${id}`);
                return Boolean(tile && !tile.classList.contains('is-pinned'));
            }, { timeout: 8000 }, camId);

            const dirState = getDirectorState(harness, matchId, sessionKey);
            assert.deepEqual(dirState?.pinnedCamIds || null, [], 'Expected director_state.pinnedCamIds to be [] after unpin');

            const lsPinned = await dirPage.eval((mid) => JSON.parse(localStorage.getItem(`scorepo-pinned-cams-${mid}`) || '[]'), matchId);
            assert.deepEqual(lsPinned, [], 'Expected localStorage pinned list to be []');

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });
            const afterUnpin = await dirPage.eval(() => ({
                emptyVisible: window.getComputedStyle(document.getElementById('var-empty-overlay')).display !== 'none',
                readout: document.getElementById('var-frame-readout')?.textContent?.trim() || '',
                pills: Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim())
            }));
            assert.equal(afterUnpin.pills.some((t) => t.includes('TempPin') || t.includes(camId)), false, `Expected TempPin (${camId}) buffer cleared: ${JSON.stringify(afterUnpin)}`);
            assert.equal(afterUnpin.emptyVisible, true, 'Expected #var-empty-overlay visible when 0 cameras are pinned');
            assert.equal(afterUnpin.readout, '0 / 0');
        } finally {
            await harness.close();
        }
    });

    it('F5.5: Virtual tiles (cam_var_replay and cam_var_review) cannot be pinned', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f5-5';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });

            await dirPage.eval(() => {
                window.togglePinCamera('cam_var_replay');
                window.togglePinCamera('cam_var_review');
            });

            const state = await dirPage.eval((mid) => {
                const replayTile = document.getElementById('cam-tile-cam_var_replay');
                const varTile = document.getElementById('cam-tile-cam_var_review');
                const ls = JSON.parse(localStorage.getItem(`scorepo-pinned-cams-${mid}`) || '[]');
                return {
                    ls,
                    replayPinned: Boolean(replayTile?.classList.contains('is-pinned')),
                    varPinned: Boolean(varTile?.classList.contains('is-pinned'))
                };
            }, matchId);

            assert.equal(state.replayPinned, false, 'cam_var_replay must not be pinnable');
            assert.equal(state.varPinned, false, 'cam_var_review must not be pinnable');
            assert.equal(state.ls.includes('cam_var_replay'), false, 'localStorage must not include cam_var_replay');
            assert.equal(state.ls.includes('cam_var_review'), false, 'localStorage must not include cam_var_review');

            const dirState = getDirectorState(harness, matchId, sessionKey);
            const pinnedIds = dirState?.pinnedCamIds || [];
            assert.equal(pinnedIds.includes('cam_var_replay'), false);
            assert.equal(pinnedIds.includes('cam_var_review'), false);
        } finally {
            await harness.close();
        }
    });

    // ========================
    // F6: Off-Hot-Path High-Quality Buffering & Safety (5 tests)
    // ========================

    it('F6.1: Live compositor maintains target FPS and low maxFrameGapMs while 2 pinned cameras buffer VAR', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f6-1';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: pA, camId: camA } = await harness.openCameraPage({ matchId, sessionKey, camName: 'BufA', autoJoin: true });
            const { page: pB, camId: camB } = await harness.openCameraPage({ matchId, sessionKey, camName: 'BufB', autoJoin: true });

            await approveCamera(dirPage, pA, camA);
            await approveCamera(dirPage, pB, camB);
            await pinCamera(dirPage, camA);
            await pinCamera(dirPage, camB);
            await setLiveCamera(dirPage, camA);

            await new Promise((r) => setTimeout(r, 800));
            await dirPage.bringToFront();
            const metrics = await dirPage.getCanvasMetrics('#director-stream-canvas', { sampleMs: 2000 });

            assert.equal(metrics.nonBlank, true);
            assert.equal(metrics.nonUniform, true);
            assert.equal(metrics.pixelsChanged, true);
            assert.ok(metrics.rafFps >= 18, `Expected rafFps >= 18 during 2-cam VAR buffering, got ${metrics.rafFps}`);
            assert.ok(metrics.maxFrameGapMs <= 150, `Expected maxFrameGapMs <= 150ms (no rAF capture stalls), got ${metrics.maxFrameGapMs}ms`);
        } finally {
            await harness.close();
        }
    });

    it('F6.2: Zero blob: URL revocation errors or console/page errors during continuous capture + VAR review', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f6-2';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: pA, camId: camA } = await harness.openCameraPage({ matchId, sessionKey, camName: 'BlobA', autoJoin: true });
            const { page: pB, camId: camB } = await harness.openCameraPage({ matchId, sessionKey, camName: 'BlobB', autoJoin: true });

            await approveCamera(dirPage, pA, camA);
            await approveCamera(dirPage, pB, camB);
            await pinCamera(dirPage, camA);
            await pinCamera(dirPage, camB);
            await setLiveCamera(dirPage, camA);

            await new Promise((r) => setTimeout(r, 2500));
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });

            // Scrub, play, and step frames while background rolling eviction continues
            await dirPage.eval(() => {
                const s = document.getElementById('var-scrubber');
                const max = Number(s?.max || 0);
                if (max > 2) window.scrubVarFrame(String(Math.floor(max / 2)));
            });
            await dirPage.click('#var-play-btn');
            await new Promise((r) => setTimeout(r, 900));
            await dirPage.eval(() => {
                window.stepVarFrame(-1);
                window.stepVarFrame(1);
            });

            const varMetrics = await dirPage.getCanvasMetrics('#var-replay-canvas', { sampleMs: 300 });
            assert.equal(varMetrics.nonBlank, true, 'Expected #var-replay-canvas to render non-blank frames');
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('F6.3: Rolling VAR buffer and JS heap remain bounded under sustained pinned capture', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f6-3';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: pA, camId: camA } = await harness.openCameraPage({ matchId, sessionKey, camName: 'HeapA', autoJoin: true });
            const { page: pB, camId: camB } = await harness.openCameraPage({ matchId, sessionKey, camName: 'HeapB', autoJoin: true });

            await approveCamera(dirPage, pA, camA);
            await approveCamera(dirPage, pB, camB);
            await pinCamera(dirPage, camA);
            await pinCamera(dirPage, camB);
            await setLiveCamera(dirPage, camA);

            await new Promise((r) => setTimeout(r, 1500));
            const heap1 = await dirPage.getHeapUsage();
            await new Promise((r) => setTimeout(r, 2000));
            const heap2 = await dirPage.getHeapUsage();
            await new Promise((r) => setTimeout(r, 2000));
            const heap3 = await dirPage.getHeapUsage();

            const deltaBytes = heap3.usedJSHeapSize - heap1.usedJSHeapSize;
            assert.ok(
                deltaBytes < 50 * 1024 * 1024,
                `Expected steady-state JS heap growth < 50MB, got ${(deltaBytes / (1024 * 1024)).toFixed(2)}MB (h1=${heap1.usedJSHeapSize}, h2=${heap2.usedJSHeapSize}, h3=${heap3.usedJSHeapSize})`
            );

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });
            const readout = await dirPage.eval(() => document.getElementById('var-frame-readout')?.textContent?.trim() || '');
            const totalFrames = Number((readout.split('/')[1] || '0').trim());
            assert.ok(totalFrames > 0 && totalFrames <= 250, `Expected bounded VAR frame count in (0, 250], got ${totalFrames} (${readout})`);
        } finally {
            await harness.close();
        }
    });

    it('F6.4: High-quality VAR frame rendering at 1x, 2x, and 3x zoom preserves non-uniform visual detail', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f6-4';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: pA, camId: camA } = await harness.openCameraPage({ matchId, sessionKey, camName: 'QualityCam', autoJoin: true });

            await approveCamera(dirPage, pA, camA);
            await pinCamera(dirPage, camA);
            await setLiveCamera(dirPage, camA);
            await new Promise((r) => setTimeout(r, 2000));

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });

            for (const zoom of [1, 2, 3]) {
                await dirPage.click(`.var-zoom-btn[data-zoom="${zoom}"]`);
                await new Promise((r) => setTimeout(r, 150));
                const m = await dirPage.getCanvasMetrics('#var-replay-canvas', { sampleMs: 250 });
                assert.equal(m.nonBlank, true, `Expected non-blank VAR canvas at ${zoom}x zoom`);
                assert.equal(m.nonUniform, true, `Expected non-uniform VAR canvas at ${zoom}x zoom`);
                assert.ok(m.distinctColors >= 4, `Expected >=4 distinct colors at ${zoom}x zoom, got ${m.distinctColors}`);
            }
        } finally {
            await harness.close();
        }
    });

    it('F6.5: Live camera switching remains smooth and error-free while pinned VAR buffering runs', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f6-5';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: pA, camId: camA } = await harness.openCameraPage({ matchId, sessionKey, camName: 'SwitchA', autoJoin: true });
            const { page: pB, camId: camB } = await harness.openCameraPage({ matchId, sessionKey, camName: 'SwitchB', autoJoin: true });

            await approveCamera(dirPage, pA, camA);
            await approveCamera(dirPage, pB, camB);
            await pinCamera(dirPage, camA);
            await pinCamera(dirPage, camB);

            for (const id of [camA, camB, camA, camB]) {
                await setLiveCamera(dirPage, id);
                await new Promise((r) => setTimeout(r, 450));
            }

            const metrics = await dirPage.getCanvasMetrics('#director-stream-canvas', { sampleMs: 500 });
            assert.equal(metrics.nonBlank, true);
            assert.equal(metrics.pixelsChanged, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    // ========================
    // F7: Independent Instant Replay Workflow (5 tests)
    // ========================

    it('F7.1: Instant Replay works with 0 pinned cameras and publishes instantReplay state decoupled from VAR', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f7-1';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'ReplayOnlyCam', autoJoin: true });
            await approveCamera(dirPage, camPage, camId);
            await setLiveCamera(dirPage, camId);

            // Stream ~2s without pinning any camera
            await new Promise((r) => setTimeout(r, 2000));

            await dirPage.click('#cam-tile-cam_var_replay .btn-take');
            await dirPage.waitForFunction(
                () => document.getElementById('cam-tile-cam_var_replay')?.classList.contains('is-active'),
                { timeout: 8000 }
            );

            const tileState = await dirPage.eval(() => ({
                tally: document.querySelector('#cam-tile-cam_var_replay .cam-tally-pill')?.textContent?.trim() || '',
                btnText: document.querySelector('#cam-tile-cam_var_replay .btn-take')?.textContent?.trim() || ''
            }));
            assert.equal(tileState.tally, 'ON AIR');
            assert.equal(tileState.btnText, 'RETURN LIVE');

            const dirState = getDirectorState(harness, matchId, sessionKey);
            assert.equal(dirState?.activeCamId, 'cam_var_replay');
            assert.equal(dirState?.instantReplay?.active, true, `Expected instantReplay.active === true, got ${JSON.stringify(dirState)}`);
            assert.equal(dirState?.instantReplay?.returnCamId, camId);
            assert.equal(Boolean(dirState?.varSession?.active), false, 'Instant Replay must NOT activate varSession');
        } finally {
            await harness.close();
        }
    });

    it('F7.2: Instant Replay renders on Director & Program View without affecting VAR modal or unpinned exclusion', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f7-2';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'UnpinnedReplay', autoJoin: true });
            await approveCamera(dirPage, camPage, camId);
            await setLiveCamera(dirPage, camId);

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2);
            }, { timeout: 10000 }, camId);

            await new Promise((r) => setTimeout(r, 2000));
            await dirPage.click('#cam-tile-cam_var_replay .btn-take');
            await dirPage.waitForFunction(
                () => document.getElementById('cam-tile-cam_var_replay')?.classList.contains('is-active'),
                { timeout: 8000 }
            );

            const dirCanvas = await dirPage.getCanvasMetrics('#director-stream-canvas', { sampleMs: 400 });
            const progCanvas = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 400 });
            assert.equal(dirCanvas.nonBlank, true);
            assert.equal(progCanvas.nonBlank, true);

            // Opening VAR modal must NOT cancel Instant Replay or display unpinned camera in VAR
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });
            const varPills = await dirPage.eval(() =>
                Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim())
            );
            assert.equal(varPills.some((t) => t.includes('UnpinnedReplay') || t.includes(camId)), false, `Expected unpinned camera (${camId}) excluded from VAR, got ${JSON.stringify(varPills)}`);
            const dirState = getDirectorState(harness, matchId, sessionKey);
            assert.equal(dirState?.activeCamId, 'cam_var_replay');
            assert.equal(dirState?.instantReplay?.active, true, `Expected instantReplay.active === true, got ${JSON.stringify(dirState)}`);
        } finally {
            await harness.close();
        }
    });

    it('F7.3: Director automatically exits Instant Replay back to returnCamId when clip completes', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f7-3';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'AutoExitCam', autoJoin: true });
            await approveCamera(dirPage, camPage, camId);
            await setLiveCamera(dirPage, camId);

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2);
            }, { timeout: 10000 }, camId);

            // Stream ~1.8s so replay clip @ 0.5x finishes in ~3.6s
            await new Promise((r) => setTimeout(r, 1800));
            await dirPage.click('#cam-tile-cam_var_replay .btn-take');
            await dirPage.waitForFunction(
                () => document.getElementById('cam-tile-cam_var_replay')?.classList.contains('is-active'),
                { timeout: 8000 }
            );

            // Wait without clicking RETURN LIVE for auto-exit back to camId
            await dirPage.waitForFunction((id) => {
                const camTile = document.getElementById(`cam-tile-${id}`);
                const repTile = document.getElementById('cam-tile-cam_var_replay');
                return Boolean(camTile?.classList.contains('is-active') && !repTile?.classList.contains('is-active'));
            }, { timeout: 15000 }, camId);

            const dirState = getDirectorState(harness, matchId, sessionKey);
            assert.equal(dirState?.activeCamId, camId);
            assert.equal(dirState?.instantReplay?.active, false);

            const progCanvas = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 400 });
            assert.equal(progCanvas.nonBlank, true);
        } finally {
            await harness.close();
        }
    });

    it('F7.4: Manual RETURN LIVE immediately aborts Instant Replay and restores returnCamId', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f7-4';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'ReturnLiveCam', autoJoin: true });
            await approveCamera(dirPage, camPage, camId);
            await setLiveCamera(dirPage, camId);

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2);
            }, { timeout: 10000 }, camId);

            await new Promise((r) => setTimeout(r, 2000));
            await dirPage.click('#cam-tile-cam_var_replay .btn-take');
            await dirPage.waitForFunction(
                () => document.getElementById('cam-tile-cam_var_replay')?.classList.contains('is-active'),
                { timeout: 8000 }
            );

            await new Promise((r) => setTimeout(r, 400));
            await dirPage.click('#cam-tile-cam_var_replay .btn-take');

            await dirPage.waitForFunction((id) => {
                const camTile = document.getElementById(`cam-tile-${id}`);
                return Boolean(camTile && camTile.classList.contains('is-active'));
            }, { timeout: 8000 }, camId);

            const dirState = getDirectorState(harness, matchId, sessionKey);
            assert.equal(dirState?.activeCamId, camId);
            assert.equal(dirState?.instantReplay?.active, false);

            const progCanvas = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 400 });
            assert.equal(progCanvas.nonBlank, true);
        } finally {
            await harness.close();
        }
    });

    it('F7.5: Program View joining mid-replay falls back to returnCamId live video instead of stranded Standby', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f7-5';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'MidJoinCam', autoJoin: true });
            await approveCamera(dirPage, camPage, camId);
            await setLiveCamera(dirPage, camId);

            await new Promise((r) => setTimeout(r, 3000));
            await dirPage.click('#cam-tile-cam_var_replay .btn-take');
            await dirPage.waitForFunction(
                () => document.getElementById('cam-tile-cam_var_replay')?.classList.contains('is-active'),
                { timeout: 8000 }
            );

            // Open Program View AFTER Instant Replay is already running
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
            }, { timeout: 15000 }, camId);

            const progCanvas = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 650 });
            assert.equal(progCanvas.nonBlank, true);
            assert.ok(
                progCanvas.distinctColors >= 6 && progCanvas.pixelsChanged,
                `Expected Program joining mid-replay to render live returnCamId fallback instead of static Standby card, got ${JSON.stringify(progCanvas)}`
            );
        } finally {
            await harness.close();
        }
    });

    // ========================
    // F8: Premier League Synced Multi-Cam VAR Review & Playback (5 tests)
    // ========================

    it('F8.1: Multi-cam VAR modal displays real camera names, excludes unpinned, and renders synced multi-view', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f8-1';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: p1, camId: cam1 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'Main Wide', autoJoin: true });
            const { page: p2, camId: cam2 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'Goal Line', autoJoin: true });
            const { page: p3, camId: cam3 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'Bench', autoJoin: true });

            await approveCamera(dirPage, p1, cam1);
            await approveCamera(dirPage, p2, cam2);
            await approveCamera(dirPage, p3, cam3);
            await pinCamera(dirPage, cam1);
            await pinCamera(dirPage, cam2);

            await new Promise((r) => setTimeout(r, 2200));
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });

            const pillTexts = await dirPage.eval(() =>
                Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim())
            );

            assert.ok(pillTexts.some((t) => t.includes('Main Wide')), `Expected 'Main Wide' badge, got ${JSON.stringify(pillTexts)}`);
            assert.ok(pillTexts.some((t) => t.includes('Goal Line')), `Expected 'Goal Line' badge, got ${JSON.stringify(pillTexts)}`);
            assert.equal(pillTexts.some((t) => t.includes('Bench') || t.includes(cam3)), false, `Expected unpinned 'Bench' (${cam3}) excluded, got ${JSON.stringify(pillTexts)}`);
            assert.equal(pillTexts.some((t) => t.includes(cam1) || t.includes(cam2)), false, `Expected human names instead of raw cam IDs: ${JSON.stringify(pillTexts)}`);

            const varCanvas = await dirPage.getCanvasMetrics('#var-replay-canvas', { sampleMs: 350 });
            assert.equal(varCanvas.nonBlank, true);
            assert.equal(varCanvas.nonUniform, true);
        } finally {
            await harness.close();
        }
    });

    it('F8.2: Shared timeline -5s jump, frame stepping, scrubbing, and Live Edge align accurately with capture timestamps', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f8-2';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: p1, camId: cam1 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'TimeCam1', autoJoin: true });
            const { page: p2, camId: cam2 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'TimeCam2', autoJoin: true });

            await approveCamera(dirPage, p1, cam1);
            await approveCamera(dirPage, p2, cam2);
            await pinCamera(dirPage, cam1);
            await pinCamera(dirPage, cam2);
            await setLiveCamera(dirPage, cam1);

            // Buffer >5.5s so -5s jump has sufficient history
            await new Promise((r) => setTimeout(r, 5600));
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });

            const parseReadout = (str) => {
                const [cur, tot] = String(str || '').split('/').map((s) => Number(s.trim()));
                return { cur, tot };
            };

            const initial = await dirPage.eval(() => ({
                readout: document.getElementById('var-frame-readout')?.textContent?.trim() || '',
                hud: document.getElementById('var-hud-pill')?.textContent?.trim() || ''
            }));
            const rInit = parseReadout(initial.readout);
            assert.ok(rInit.tot >= 15, `Expected >=15 frames after 5.6s, got ${rInit.tot}`);

            // Click -5s and verify real wall-clock offset is ~-5.0s (NOT -3.3s from 100ms vs 150ms bug)
            await dirPage.eval(() => window.jumpVarSeconds(-5));
            await new Promise((r) => setTimeout(r, 150));
            const afterJump = await dirPage.eval(() => ({
                readout: document.getElementById('var-frame-readout')?.textContent?.trim() || '',
                hud: document.getElementById('var-hud-pill')?.textContent?.trim() || ''
            }));
            const rJump = parseReadout(afterJump.readout);
            assert.ok(rJump.cur < rInit.cur, `Expected -5s jump to decrease frame index (${rInit.cur} -> ${rJump.cur})`);
            const offsetMatch = afterJump.hud.match(/(-\d+(?:\.\d+)?)s/);
            assert.ok(offsetMatch, `Expected negative seconds offset in #var-hud-pill, got "${afterJump.hud}"`);
            const offsetSec = Number(offsetMatch[1]);
            assert.ok(offsetSec <= -4.0 && offsetSec >= -6.0, `Expected -5s jump offset within [-6.0, -4.0], got ${offsetSec}s`);

            // Step -1 and +1 frame
            await dirPage.eval(() => window.stepVarFrame(-1));
            const rBack = parseReadout(await dirPage.eval(() => document.getElementById('var-frame-readout')?.textContent?.trim()));
            assert.equal(rBack.cur, Math.max(1, rJump.cur - 1));

            await dirPage.eval(() => window.stepVarFrame(1));
            const rFwd = parseReadout(await dirPage.eval(() => document.getElementById('var-frame-readout')?.textContent?.trim()));
            assert.equal(rFwd.cur, rJump.cur);

            // Scrub to frame 0 and then jumpVarToEnd
            await dirPage.eval(() => window.scrubVarFrame('0'));
            const rScrub = parseReadout(await dirPage.eval(() => document.getElementById('var-frame-readout')?.textContent?.trim()));
            assert.equal(rScrub.cur, 1);

            await dirPage.eval(() => window.jumpVarToEnd());
            const rEnd = parseReadout(await dirPage.eval(() => document.getElementById('var-frame-readout')?.textContent?.trim()));
            assert.equal(rEnd.cur, rEnd.tot);
        } finally {
            await harness.close();
        }
    });

    it('F8.3: VAR playback speeds (0.25x, 0.5x, 1x) and Play/Pause toggle advance synced timeline', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f8-3';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'SpeedCam', autoJoin: true });
            await approveCamera(dirPage, camPage, camId);
            await pinCamera(dirPage, camId);
            await setLiveCamera(dirPage, camId);

            await new Promise((r) => setTimeout(r, 3000));
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });

            await dirPage.eval(() => window.scrubVarFrame('0'));

            await dirPage.click('.var-speed-btn[data-speed="0.25"]');
            let hud = await dirPage.eval(() => document.getElementById('var-hud-pill')?.textContent || '');
            assert.match(hud, /0\.25x/);

            await dirPage.click('.var-speed-btn[data-speed="1"]');
            hud = await dirPage.eval(() => document.getElementById('var-hud-pill')?.textContent || '');
            assert.match(hud, /1x/);

            await dirPage.click('#var-play-btn');
            const playLabel = await dirPage.eval(() => document.getElementById('var-play-btn')?.textContent?.trim());
            assert.equal(playLabel, 'Pause');

            const idxStart = await dirPage.eval(() => Number((document.getElementById('var-frame-readout')?.textContent || '0').split('/')[0].trim()));
            await new Promise((r) => setTimeout(r, 700));
            const idxPlaying = await dirPage.eval(() => Number((document.getElementById('var-frame-readout')?.textContent || '0').split('/')[0].trim()));
            assert.ok(idxPlaying > idxStart, `Expected VAR playback to advance frame (${idxStart} -> ${idxPlaying})`);

            await dirPage.click('#var-play-btn');
            const pausedLabel = await dirPage.eval(() => document.getElementById('var-play-btn')?.textContent?.trim());
            assert.equal(pausedLabel, 'Play');
            const idxPaused = await dirPage.eval(() => Number((document.getElementById('var-frame-readout')?.textContent || '0').split('/')[0].trim()));
            await new Promise((r) => setTimeout(r, 400));
            const idxLater = await dirPage.eval(() => Number((document.getElementById('var-frame-readout')?.textContent || '0').split('/')[0].trim()));
            assert.equal(idxLater, idxPaused, 'Expected paused VAR playback to stop advancing frames');
        } finally {
            await harness.close();
        }
    });

    it('F8.4: Angle switching/focus and zoom (1x/2x/3x) + pan work cleanly on #var-replay-canvas', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f8-4';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: p1, camId: cam1 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'FocusLeft', autoJoin: true });
            const { page: p2, camId: cam2 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'FocusRight', autoJoin: true });

            await approveCamera(dirPage, p1, cam1);
            await approveCamera(dirPage, p2, cam2);
            await pinCamera(dirPage, cam1);
            await pinCamera(dirPage, cam2);

            await new Promise((r) => setTimeout(r, 2000));
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });

            // Focus second pinned angle via angle pill click
            const clickedSecond = await dirPage.eval(() => {
                const pills = Array.from(document.querySelectorAll('#var-angle-pills button'));
                const target = pills.find((p) => p.textContent.includes('FocusRight'));
                if (!target) return false;
                target.click();
                return true;
            });
            assert.equal(clickedSecond, true, 'Expected FocusRight angle pill in #var-angle-pills');

            const hashCanvas = () => dirPage.eval(() => {
                const c = document.getElementById('var-replay-canvas');
                const ctx = c.getContext('2d', { willReadFrequently: true });
                const d = ctx.getImageData(0, 0, c.width, c.height).data;
                let s = 0;
                for (let i = 0; i < d.length; i += 64) s = (s * 31 + d[i] + d[i + 1] + d[i + 2]) % 1000000007;
                return s;
            });

            const hash1x = await hashCanvas();
            await dirPage.click('.var-zoom-btn[data-zoom="2"]');
            await new Promise((r) => setTimeout(r, 150));
            const hud2x = await dirPage.eval(() => document.getElementById('var-hud-pill')?.textContent || '');
            assert.match(hud2x, /Zoom 2x/);
            const hash2x = await hashCanvas();
            assert.notEqual(hash2x, hash1x, 'Expected 2x zoom to alter #var-replay-canvas pixels');

            // Dispatch pointer drag on #var-replay-canvas
            await dirPage.eval(() => {
                const c = document.getElementById('var-replay-canvas');
                const rect = c.getBoundingClientRect();
                const sx = rect.left + rect.width * 0.5;
                const sy = rect.top + rect.height * 0.5;
                c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: sx, clientY: sy, pointerId: 1 }));
                c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: sx + 80, clientY: sy + 50, pointerId: 1 }));
                c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: sx + 80, clientY: sy + 50, pointerId: 1 }));
            });
            await new Promise((r) => setTimeout(r, 100));
            const hashPan = await hashCanvas();
            assert.notEqual(hashPan, hash2x, 'Expected panning at 2x zoom to alter #var-replay-canvas pixels');

            await dirPage.click('.var-zoom-btn[data-zoom="1"]');
            const hud1x = await dirPage.eval(() => document.getElementById('var-hud-pill')?.textContent || '');
            assert.match(hud1x, /Zoom 1x/);
        } finally {
            await harness.close();
        }
    });

    it('F8.5: On-air VAR syncs to Program View without Firestore write storms and returns cleanly to live camera', { timeout: 90000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f8-5';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'VarLiveCam', autoJoin: true });
            await approveCamera(dirPage, camPage, camId);
            await pinCamera(dirPage, camId);
            await setLiveCamera(dirPage, camId);

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2);
            }, { timeout: 10000 }, camId);

            await new Promise((r) => setTimeout(r, 2200));
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });

            await dirPage.click('#var-live-toggle-btn');
            await dirPage.waitForFunction(
                () => document.getElementById('var-live-toggle-btn')?.classList.contains('is-active'),
                { timeout: 8000 }
            );

            const onAirState = getDirectorState(harness, matchId, sessionKey);
            assert.equal(onAirState?.activeCamId, 'cam_var_review');
            assert.equal(onAirState?.varSession?.active, true, `Expected canonical varSession.active === true, got ${JSON.stringify(onAirState)}`);

            const progCanvas = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 400 });
            assert.equal(progCanvas.nonBlank, true);

            // Scrub & play for 1.5s and verify Firestore director_state writes are throttled/bounded (no 150ms JPEG write storm)
            const directorStateDocPath = `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`;
            harness.firestoreStore.resetWriteCounts();
            await dirPage.eval(() => {
                window.scrubVarFrame('0');
                window.toggleVarPlayback();
            });
            await new Promise((r) => setTimeout(r, 1500));
            const writesDuringScrub = harness.firestoreStore.getWriteCount(directorStateDocPath);
            assert.ok(
                writesDuringScrub <= 12,
                `Expected bounded Firestore writes during 1.5s VAR playback (<=12), got ${writesDuringScrub}`
            );

            // Return Live
            await dirPage.click('#var-live-toggle-btn');
            await dirPage.waitForFunction(
                () => !document.getElementById('var-live-toggle-btn')?.classList.contains('is-active'),
                { timeout: 8000 }
            );
            const afterReturn = getDirectorState(harness, matchId, sessionKey);
            assert.equal(afterReturn?.activeCamId, camId);
            assert.equal(afterReturn?.varSession?.active, false);
        } finally {
            await harness.close();
        }
    });
});
