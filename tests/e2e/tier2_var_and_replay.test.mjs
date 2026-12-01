import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { launchStudioHarness } from './lib/studio_harness.mjs';

const TARGET = process.env.E2E_TARGET || 'dev';

async function setupApprovedCamera(harness, dirPage, matchId, sessionKey, camName, pin = false) {
    const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName, autoJoin: true });
    await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId);
    await dirPage.eval((id) => window.approvePendingCamera(id), camId);
    await dirPage.waitForFunction((id) => {
        const v = document.getElementById(`webrtc-vid-${id}`);
        return v && v.readyState >= 2 && v.videoWidth > 0;
    }, { timeout: 20000 }, camId);
    if (pin) {
        await dirPage.eval((id) => window.togglePinCamera(id), camId);
    }
    await dirPage.bringToFront();
    return { camPage, camId };
}

async function dispatchCanvasDrag(page, selector, dx, dy) {
    const rect = await page.eval((sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, selector);
    assert.ok(rect, `Expected ${selector} to exist for drag`);
    await page.session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
    await page.session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    await page.session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x + dx, y: rect.y + dy, button: 'left', buttons: 1 });
    await page.session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x + dx, y: rect.y + dy, button: 'left', clickCount: 1 });
}

describe('ScorePo Tier 2 — F5, F6, F7, F8 VAR & Replay Boundary Cases', () => {
    // =========================================================================
    // F5: Pinned-Only VAR Rewind Buffering (6 tests)
    // =========================================================================

    it('[F5-T2-01] Virtual tiles (cam_var_replay, cam_var_review) cannot be pinned via DOM or togglePinCamera()', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f5-virtual';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'RealCam', false);

            await dirPage.eval(() => {
                window.togglePinCamera('cam_var_replay');
                window.togglePinCamera('cam_var_review');
            });

            const state = await dirPage.eval((mid) => {
                const repTile = document.getElementById('cam-tile-cam_var_replay');
                const varTile = document.getElementById('cam-tile-cam_var_review');
                const rawPinned = JSON.parse(localStorage.getItem('scorepo-pinned-cams-' + mid) || '[]');
                return {
                    repPinBtn: Boolean(repTile?.querySelector('.btn-pin')),
                    varPinBtn: Boolean(varTile?.querySelector('.btn-pin')),
                    repPinned: Boolean(repTile?.classList.contains('is-pinned')),
                    varPinned: Boolean(varTile?.classList.contains('is-pinned')),
                    rawPinned
                };
            }, matchId);

            assert.equal(state.repPinBtn, false, 'Expected virtual Instant Replay tile not to expose a .btn-pin button');
            assert.equal(state.varPinBtn, false, 'Expected virtual VAR Review tile not to expose a .btn-pin button');
            assert.equal(state.repPinned, false);
            assert.equal(state.varPinned, false);
            assert.equal(state.rawPinned.includes('cam_var_replay'), false);
            assert.equal(state.rawPinned.includes('cam_var_review'), false);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F5-T2-02] Pinning invalid, empty, null, nonexistent, or pending camId is safely ignored', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f5-invalid-pin';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'Approved1', false);

            const { camId: pendingCamId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'PendingCam', autoJoin: true });
            await dirPage.bringToFront();
            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, pendingCamId);

            await dirPage.eval((pendId) => {
                window.togglePinCamera('');
                window.togglePinCamera(null);
                window.togglePinCamera(undefined);
                window.togglePinCamera('cam_nonexistent_999');
                window.togglePinCamera(pendId);
            }, pendingCamId);

            const pinned = await dirPage.eval((mid) => JSON.parse(localStorage.getItem('scorepo-pinned-cams-' + mid) || '[]'), matchId);
            assert.deepEqual(pinned, []);

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });
            const varEmpty = await dirPage.eval(() => ({
                emptyDisplay: window.getComputedStyle(document.getElementById('var-empty-overlay')).display,
                pillCount: document.querySelectorAll('#var-angle-pills button').length
            }));
            assert.notEqual(varEmpty.emptyDisplay, 'none');
            assert.equal(varEmpty.pillCount, 0);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F5-T2-03] Pinning 0 cameras yields empty VAR Review (unpinned live cameras perform zero VAR buffering)', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f5-zero-pinned';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'UnpinnedA', false);
            const { camId: cam2 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'UnpinnedB', false);

            await dirPage.eval((id) => window.setActiveCamera(id), cam1);
            await new Promise((r) => setTimeout(r, 2000));

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });

            const varState = await dirPage.eval((c1, c2) => {
                const emptyEl = document.getElementById('var-empty-overlay');
                const readout = document.getElementById('var-frame-readout')?.textContent?.trim() || '';
                const pills = Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent || '');
                return {
                    emptyDisplay: emptyEl ? window.getComputedStyle(emptyEl).display : 'none',
                    readout,
                    pills,
                    hasCam1: pills.some((t) => t.includes('UnpinnedA') || t.includes(c1)),
                    hasCam2: pills.some((t) => t.includes('UnpinnedB') || t.includes(c2))
                };
            }, cam1, cam2);

            assert.notEqual(varState.emptyDisplay, 'none', 'Expected #var-empty-overlay visible with 0 pinned cameras');
            assert.equal(varState.readout, '0 / 0');
            assert.equal(varState.pills.length, 0, `Expected 0 VAR angle pills when 0 cameras pinned, got ${JSON.stringify(varState.pills)}`);
            assert.equal(varState.hasCam1, false);
            assert.equal(varState.hasCam2, false);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F5-T2-04] Unpinning a camera mid-session immediately excludes it and releases its VAR buffer', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f5-unpin-mid';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'PinOne', true);
            const { camId: cam2 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'PinTwo', true);

            await dirPage.eval((id) => window.setActiveCamera(id), cam1);
            await new Promise((r) => setTimeout(r, 2200));

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });
            const initialPills = await dirPage.eval(() => Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim()));
            assert.ok(initialPills.some((t) => t.includes('PinOne')), `Expected PinOne in initial pills: ${JSON.stringify(initialPills)}`);
            assert.ok(initialPills.some((t) => t.includes('PinTwo')), `Expected PinTwo in initial pills: ${JSON.stringify(initialPills)}`);

            await dirPage.eval(() => window.closeVarReviewModal());
            await dirPage.eval((id) => window.togglePinCamera(id), cam1);
            await new Promise((r) => setTimeout(r, 300));

            await dirPage.click('#btn-var-review');
            const afterUnpin = await dirPage.eval((c1) => {
                const tile = document.getElementById(`cam-tile-${c1}`);
                const pills = Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim());
                return {
                    tilePinned: Boolean(tile?.classList.contains('is-pinned')),
                    pills
                };
            }, cam1);

            assert.equal(afterUnpin.tilePinned, false);
            assert.equal(afterUnpin.pills.some((t) => t.includes('PinOne')), false, `Expected PinOne excluded after unpin: ${JSON.stringify(afterUnpin.pills)}`);
            assert.equal(afterUnpin.pills.some((t) => t.includes('PinTwo')), true);

            // Re-pinning cam1 starts fresh from 0 (count strictly < cam2's sustained count)
            await dirPage.eval(() => window.closeVarReviewModal());
            await dirPage.eval((id) => window.togglePinCamera(id), cam1);
            await new Promise((r) => setTimeout(r, 450));
            await dirPage.click('#btn-var-review');

            const counts = await dirPage.eval(() => {
                const pills = Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim());
                const parseCount = (label) => {
                    const p = pills.find((t) => t.includes(label)) || '';
                    const m = p.match(/\((\d+)\)/);
                    return m ? Number(m[1]) : -1;
                };
                return { pills, c1: parseCount('PinOne'), c2: parseCount('PinTwo') };
            });
            assert.ok(counts.c1 >= 0 && counts.c2 > counts.c1, `Expected re-pinned PinOne count (${counts.c1}) < sustained PinTwo count (${counts.c2}) in ${JSON.stringify(counts.pills)}`);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F5-T2-05] Pinning 3 cameras and unpinning down to 0 transitions cleanly to empty VAR state', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f5-three-to-zero';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'AngleOne', true);
            const { camId: cam2 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'AngleTwo', true);
            const { camId: cam3 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'AngleThree', true);

            await new Promise((r) => setTimeout(r, 1800));
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });
            const pills3 = await dirPage.eval(() => Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim()));
            assert.ok(pills3.some((t) => t.includes('AngleOne')));
            assert.ok(pills3.some((t) => t.includes('AngleTwo')));
            assert.ok(pills3.some((t) => t.includes('AngleThree')));

            await dirPage.eval(() => window.closeVarReviewModal());
            await dirPage.eval((a, b, c) => {
                window.togglePinCamera(a);
                window.togglePinCamera(b);
                window.togglePinCamera(c);
            }, cam1, cam2, cam3);

            await dirPage.click('#btn-var-review');
            const emptyState = await dirPage.eval(() => ({
                emptyDisplay: window.getComputedStyle(document.getElementById('var-empty-overlay')).display,
                readout: document.getElementById('var-frame-readout')?.textContent?.trim(),
                pillCount: document.querySelectorAll('#var-angle-pills button').length
            }));
            assert.notEqual(emptyState.emptyDisplay, 'none');
            assert.equal(emptyState.readout, '0 / 0');
            assert.equal(emptyState.pillCount, 0);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F5-T2-06] Kicking a pinned camera removes its tile and keeps remaining pinned camera playable in VAR Review', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f5-kick-pinned';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'KickPinnedA', true);
            const { camId: cam2 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'KeepPinnedB', true);

            await new Promise((r) => setTimeout(r, 2000));
            await dirPage.eval((id) => window.rejectOrKickCamera(id), cam1);
            await dirPage.waitForFunction((id) => !document.getElementById(`cam-tile-${id}`), { timeout: 8000 }, cam1);

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });
            const state = await dirPage.eval(() => {
                const pills = Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim());
                return {
                    pills,
                    readout: document.getElementById('var-frame-readout')?.textContent?.trim()
                };
            });
            assert.equal(state.pills.some((t) => t.includes('KickPinnedA')), false);
            assert.equal(state.pills.some((t) => t.includes('KeepPinnedB')), true);
            assert.notEqual(state.readout, '0 / 0');

            await dirPage.eval(() => {
                window.scrubVarFrame(0);
                window.toggleVarPlayback();
                window.jumpVarToEnd();
            });
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    // =========================================================================
    // F6: Off-Hot-Path High-Quality Buffering & Resource Safety (6 tests)
    // =========================================================================

    it('[F6-T2-01] Rapid pin/unpin churn (24 toggles) causes zero blob: URL revocation errors or console errors', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f6-churn';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'ChurnA', true);
            const { camId: cam2 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'ChurnB', true);
            await dirPage.eval((id) => window.setActiveCamera(id), cam1);

            for (let i = 0; i < 24; i++) {
                const target = i % 2 === 0 ? cam1 : cam2;
                await dirPage.eval((id) => window.togglePinCamera(id), target);
                await new Promise((r) => setTimeout(r, 40));
            }
            // Ensure both pinned at end and exercise VAR modal
            await dirPage.eval((a, b) => {
                const p = JSON.parse(localStorage.getItem('scorepo-pinned-cams-' + new URLSearchParams(location.search).get('id')) || '[]');
                if (!p.includes(a)) window.togglePinCamera(a);
                if (!p.includes(b)) window.togglePinCamera(b);
            }, cam1, cam2);
            await new Promise((r) => setTimeout(r, 800));
            await dirPage.click('#btn-var-review');
            await dirPage.eval(() => {
                window.scrubVarFrame(0);
                window.closeVarReviewModal();
            });

            const metrics = await dirPage.getCanvasMetrics('#director-stream-canvas', { sampleMs: 400 });
            assert.equal(metrics.nonBlank, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F6-T2-02] Sustained multi-camera VAR buffering keeps live compositor rAF responsive (maxFrameGapMs < 150)', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f6-raf-smooth';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'Smooth1', true);
            await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'Smooth2', true);
            await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'Smooth3Unpinned', false);
            await dirPage.eval((id) => window.setActiveCamera(id), cam1);
            await dirPage.bringToFront();

            await new Promise((r) => setTimeout(r, 2500));
            const metrics = await dirPage.getCanvasMetrics('#director-stream-canvas', { sampleMs: 1500 });
            assert.equal(metrics.exists, true);
            assert.equal(metrics.nonBlank, true);
            assert.equal(metrics.pixelsChanged, true);
            assert.ok(metrics.rafFps >= 20, `Expected rafFps >= 20 under multi-cam VAR buffering, got ${metrics.rafFps}`);
            assert.ok(metrics.maxFrameGapMs < 150, `Expected maxFrameGapMs < 150ms (no rAF stall), got ${metrics.maxFrameGapMs}ms`);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F6-T2-03] Disabled/paused camera video track does not crash VAR buffering or live compositor', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f6-paused-track';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camPage, camId } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'PauseCam', true);
            await dirPage.eval((id) => window.setActiveCamera(id), camId);
            await new Promise((r) => setTimeout(r, 1000));

            // Disable video track on Camera Host and pause element on Director
            await camPage.eval(() => {
                const v = document.getElementById('camera-video');
                const stream = v?.srcObject;
                if (stream) stream.getVideoTracks().forEach((t) => { t.enabled = false; });
            });
            await dirPage.eval((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                if (v) v.pause();
            }, camId);

            await new Promise((r) => setTimeout(r, 1500));
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });
            await dirPage.eval(() => {
                window.stepVarFrame(-1);
                window.toggleVarPlayback();
                window.closeVarReviewModal();
            });

            const metrics = await dirPage.getCanvasMetrics('#director-stream-canvas', { sampleMs: 400 });
            assert.equal(metrics.exists, true);
            assert.equal(metrics.nonBlank, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F6-T2-04] Empty buffer state before any frames capture handles all VAR modal controls safely', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f6-empty-actions';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage } = await harness.openDirectorPage({ matchId });
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });

            await dirPage.click('#var-play-btn');
            await dirPage.click('#var-review-modal button[onclick="jumpVarSeconds(-10)"]');
            await dirPage.click('#var-review-modal button[onclick="jumpVarSeconds(-5)"]');
            await dirPage.click('#var-review-modal button[onclick="stepVarFrame(-1)"]');
            await dirPage.click('#var-review-modal button[onclick="stepVarFrame(1)"]');
            await dirPage.click('#var-review-modal button[onclick="jumpVarToEnd()"]');
            await dirPage.click('#var-review-modal .var-zoom-btn[data-zoom="2"]');
            await dirPage.click('#var-review-modal .var-zoom-btn[data-zoom="3"]');
            await dirPage.click('#var-review-modal button[onclick="saveVarStillFrame()"]');
            await dirPage.click('#var-live-toggle-btn');

            const state = await dirPage.eval(() => ({
                emptyDisplay: window.getComputedStyle(document.getElementById('var-empty-overlay')).display,
                readout: document.getElementById('var-frame-readout')?.textContent?.trim(),
                liveBtnActive: Boolean(document.getElementById('var-live-toggle-btn')?.classList.contains('is-active')),
                tally: document.getElementById('program-tally-label')?.textContent?.trim()
            }));

            assert.notEqual(state.emptyDisplay, 'none');
            assert.equal(state.readout, '0 / 0');
            assert.equal(state.liveBtnActive, false);
            assert.equal(state.tally, 'STANDBY');
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F6-T2-05] Session rotation clears VAR buffers and closing Director cleans up all Firestore subscriptions', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f6-teardown';
        harness.seedMatch(matchId);
        try {
            const baselineSubs = harness.firestoreStore._subs.size;
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'TeardownCam', true);
            await new Promise((r) => setTimeout(r, 2000));

            await dirPage.click('#ws-tab-links');
            await dirPage.click('#pane-links button[onclick="rotateMatchCameraLink()"]');
            await dirPage.waitForSelector('#scorepo-ui-dialog .uid-btn-confirm', { visible: true, timeout: 6000 });
            await dirPage.click('#scorepo-ui-dialog .uid-btn-confirm');
            await new Promise((r) => setTimeout(r, 300));

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });
            const readoutAfterRotate = await dirPage.eval(() => document.getElementById('var-frame-readout')?.textContent?.trim());
            assert.equal(readoutAfterRotate, '0 / 0', 'Expected VAR buffer cleared on session rotation');

            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getConsoleErrors(), []);

            await camPage.close();
            await dirPage.close();
            assert.equal(harness.firestoreStore._subs.size, baselineSubs, 'Expected all Firestore subscriptions cleaned up on close');
        } finally {
            await harness.close();
        }
    });

    it('[F6-T2-06] Bounded JS heap under sustained multi-camera VAR buffering (< 64 MB growth)', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f6-heap';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'HeapA', true);
            await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'HeapB', true);
            await dirPage.eval((id) => window.setActiveCamera(id), cam1);

            await new Promise((r) => setTimeout(r, 2000));
            const heapBefore = await dirPage.getHeapUsage();

            await new Promise((r) => setTimeout(r, 6000));
            const heapAfter = await dirPage.getHeapUsage();

            const growthBytes = heapAfter.usedJSHeapSize - heapBefore.usedJSHeapSize;
            assert.ok(
                growthBytes < 64 * 1024 * 1024,
                `Expected JS heap growth < 64MB under sustained buffering, got ${(growthBytes / (1024 * 1024)).toFixed(2)}MB`
            );
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    // =========================================================================
    // F7: Independent Instant Replay Workflow (6 tests)
    // =========================================================================

    it('[F7-T2-01] Triggering Instant Replay with empty buffer fails gracefully without entering ON AIR', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f7-empty';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            await dirPage.click('#cam-tile-cam_var_replay .btn-take');

            const state = await dirPage.eval(() => ({
                warningToast: Boolean(document.querySelector('#toast-stack .toast.warning')),
                tallyLabel: document.getElementById('program-tally-label')?.textContent?.trim(),
                tileTally: document.querySelector('#cam-tile-cam_var_replay .cam-tally-pill')?.textContent?.trim()
            }));

            assert.equal(state.warningToast, true);
            assert.equal(state.tallyLabel, 'STANDBY');
            assert.notEqual(state.tileTally, 'ON AIR');
            const dirState = harness.firestoreStore.getDoc(`matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`);
            assert.notEqual(dirState.data?.instantReplay?.active, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F7-T2-02] Instant Replay and VAR Review remain completely independent (mutual non-interference)', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f7-indep';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'PinnedForVar', true);
            const { camId: cam2 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'UnpinnedLive', false);

            await dirPage.eval((id) => window.setActiveCamera(id), cam2);
            await new Promise((r) => setTimeout(r, 2200));

            // 1. Open VAR Review: only cam1 (pinned) exists, zoom 2x
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });
            await dirPage.click('#var-review-modal .var-zoom-btn[data-zoom="2"]');
            const pillsBefore = await dirPage.eval(() => Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim()));
            assert.equal(pillsBefore.some((t) => t.includes('PinnedForVar')), true);
            assert.equal(pillsBefore.some((t) => t.includes('UnpinnedLive')), false);
            await dirPage.eval(() => window.closeVarReviewModal());

            // 2. Trigger Instant Replay from live unpinned cam2
            await dirPage.click('#cam-tile-cam_var_replay .btn-take');
            await dirPage.waitForFunction(() => document.querySelector('#cam-tile-cam_var_replay .cam-tally-pill')?.textContent?.trim() === 'ON AIR', { timeout: 5000 });

            // Wait for Instant Replay auto-exit back to cam2
            await dirPage.waitForFunction(() => {
                const tally = document.getElementById('program-tally-label')?.textContent || '';
                const repPill = document.querySelector('#cam-tile-cam_var_replay .cam-tally-pill')?.textContent || '';
                return repPill !== 'ON AIR' && tally.includes('UnpinnedLive');
            }, { timeout: 10000 });

            // 3. VAR Review must still only have pinned cam1 (cam2 unpinned never leaked into VAR)
            await dirPage.click('#btn-var-review');
            const pillsAfter = await dirPage.eval(() => Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim()));
            assert.equal(pillsAfter.some((t) => t.includes('PinnedForVar')), true);
            assert.equal(pillsAfter.some((t) => t.includes('UnpinnedLive')), false);

            // 4. Putting VAR Review ON AIR must NOT activate instantReplay
            await dirPage.click('#var-live-toggle-btn');
            await dirPage.waitForFunction(() => document.getElementById('var-live-toggle-btn')?.classList.contains('is-active'), { timeout: 5000 });
            const dirState = harness.firestoreStore.getDoc(`matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`);
            assert.notEqual(dirState.data?.instantReplay?.active, true);
            assert.notEqual(dirState.data?.activeCamId, 'cam_var_replay');

            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F7-T2-03] Director auto-exits Instant Replay cleanly when returnCamId camera is kicked mid-replay', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f7-kick-return';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'SoloCam', false);
            await dirPage.eval((id) => window.setActiveCamera(id), cam1);
            await new Promise((r) => setTimeout(r, 2200));

            await dirPage.click('#cam-tile-cam_var_replay .btn-take');
            await dirPage.waitForFunction(() => document.querySelector('#cam-tile-cam_var_replay .cam-tally-pill')?.textContent?.trim() === 'ON AIR', { timeout: 5000 });

            await new Promise((r) => setTimeout(r, 400));
            await dirPage.eval((id) => window.rejectOrKickCamera(id), cam1);

            await dirPage.waitForFunction(() => {
                const repPill = document.querySelector('#cam-tile-cam_var_replay .cam-tally-pill')?.textContent?.trim() || '';
                const tally = document.getElementById('program-tally-label')?.textContent?.trim() || '';
                return repPill !== 'ON AIR' && tally === 'STANDBY';
            }, { timeout: 10000 });

            const metrics = await dirPage.getCanvasMetrics('#director-stream-canvas', { sampleMs: 400 });
            assert.equal(metrics.nonBlank, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F7-T2-04] Program View joining mid-replay falls back cleanly to Standby when returnCamId goes offline', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f7-midjoin';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'MidJoinCam', false);
            await dirPage.eval((id) => window.setActiveCamera(id), cam1);
            await new Promise((r) => setTimeout(r, 2400));

            await dirPage.click('#cam-tile-cam_var_replay .btn-take');
            await dirPage.waitForFunction(() => document.querySelector('#cam-tile-cam_var_replay .cam-tally-pill')?.textContent?.trim() === 'ON AIR', { timeout: 5000 });

            // Program joins mid-replay, and returnCamId is kicked before auto-exit
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await dirPage.eval((id) => window.rejectOrKickCamera(id), cam1);

            await dirPage.waitForFunction(() => {
                const repPill = document.querySelector('#cam-tile-cam_var_replay .cam-tally-pill')?.textContent?.trim() || '';
                return repPill !== 'ON AIR';
            }, { timeout: 10000 });

            // Program must not be stuck on frozen replay; renders clean non-blank Standby
            await new Promise((r) => setTimeout(r, 300));
            await progPage.bringToFront();
            const progMetrics = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 400 });
            assert.equal(progMetrics.exists, true);
            assert.equal(progMetrics.nonBlank, true);
            assert.deepEqual(progPage.getPageErrors(), []);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F7-T2-05] Immediate manual cancel (RETURN LIVE) and rapid double-trigger restore live camera cleanly', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f7-cancel-dbl';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'CancelCam', false);
            await dirPage.eval((id) => window.setActiveCamera(id), cam1);
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2;
            }, { timeout: 20000 }, cam1);
            await dirPage.bringToFront();
            await new Promise((r) => setTimeout(r, 2200));

            // 1. Trigger and cancel immediately mid-stinger
            await dirPage.click('#cam-tile-cam_var_replay .btn-take');
            await new Promise((r) => setTimeout(r, 150));
            await dirPage.click('#cam-tile-cam_var_replay .btn-take');

            await dirPage.waitForFunction(() => {
                const tally = document.getElementById('program-tally-label')?.textContent || '';
                const repPill = document.querySelector('#cam-tile-cam_var_replay .cam-tally-pill')?.textContent || '';
                return repPill !== 'ON AIR' && tally.includes('CancelCam');
            }, { timeout: 5000 });

            // 2. Rapid double-trigger
            await new Promise((r) => setTimeout(r, 400));
            await dirPage.eval(() => {
                window.setActiveCamera('cam_var_replay', true);
                window.setActiveCamera('cam_var_replay', true);
            });
            await dirPage.waitForFunction(() => {
                const tally = document.getElementById('program-tally-label')?.textContent || '';
                const repPill = document.querySelector('#cam-tile-cam_var_replay .cam-tally-pill')?.textContent || '';
                return repPill !== 'ON AIR' && tally.includes('CancelCam');
            }, { timeout: 10000 });

            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(progPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F7-T2-06] Instant Replay after live switch restores latest returnCamId (cam2), not stale cam1', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f7-latest-return';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage1, camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'AngleAlpha', false);
            const { page: camPage2, camId: cam2 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'AngleBeta', false);

            await dirPage.eval((id) => window.setActiveCamera(id), cam1);
            await new Promise((r) => setTimeout(r, 1800));
            await dirPage.eval((id) => window.setActiveCamera(id), cam2);
            await new Promise((r) => setTimeout(r, 800));

            await dirPage.click('#cam-tile-cam_var_replay .btn-take');
            await dirPage.waitForFunction(() => document.querySelector('#cam-tile-cam_var_replay .cam-tally-pill')?.textContent?.trim() === 'ON AIR', { timeout: 5000 });

            await dirPage.waitForFunction(() => {
                const repPill = document.querySelector('#cam-tile-cam_var_replay .cam-tally-pill')?.textContent || '';
                const activeName = document.getElementById('program-active-name')?.textContent || '';
                return repPill !== 'ON AIR' && activeName.includes('AngleBeta');
            }, { timeout: 10000 });

            await camPage2.waitForFunction(() => document.getElementById('operator-tally-bar')?.classList.contains('is-on-air'), { timeout: 5000 });
            const cam1OnAir = await camPage1.eval(() => Boolean(document.getElementById('operator-tally-bar')?.classList.contains('is-on-air')));
            assert.equal(cam1OnAir, false);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    // =========================================================================
    // F8: Premier League Synced Multi-Cam VAR Review & Playback (6 tests)
    // =========================================================================

    it('[F8-T2-01] Timeline scrubbing and stepping clamp strictly at earliest buffered ts and Live Edge', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f8-clamp';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'ClampCam', true);
            await dirPage.eval((id) => window.setActiveCamera(id), cam1);
            await new Promise((r) => setTimeout(r, 2500));

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });

            // Lower bound clamp
            await dirPage.eval(() => {
                window.jumpVarSeconds(-10);
                window.jumpVarSeconds(-10);
                window.stepVarFrame(-1);
                window.scrubVarFrame(-10);
            });
            const low = await dirPage.eval(() => {
                const sc = document.getElementById('var-scrubber');
                return {
                    val: sc?.value,
                    max: Number(sc?.max || 0),
                    readout: document.getElementById('var-frame-readout')?.textContent?.trim() || ''
                };
            });
            assert.equal(low.val, '0');
            assert.ok(low.max >= 1, `Expected buffered frames > 1, got max=${low.max}`);
            assert.match(low.readout, /^1 \/ \d+$/);

            // Upper bound clamp
            await dirPage.eval(() => {
                window.jumpVarToEnd();
                window.stepVarFrame(1);
                window.scrubVarFrame(999999);
            });
            const high = await dirPage.eval(() => {
                const sc = document.getElementById('var-scrubber');
                const readout = document.getElementById('var-frame-readout')?.textContent?.trim() || '';
                return { val: sc?.value, max: sc?.max, readout };
            });
            assert.equal(high.val, high.max);
            const n = Number(high.max) + 1;
            assert.equal(high.readout, `${n} / ${n}`);

            const varCanvas = await dirPage.getCanvasMetrics('#var-replay-canvas', { sampleMs: 200 });
            assert.equal(varCanvas.nonBlank, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F8-T2-02] Merged multi-cam layout boundaries: 0 pinned vs 1 pinned vs 3 pinned (4th unpinned excluded)', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f8-multicam';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'CamOne', false);
            const { camId: cam2 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'CamTwo', false);
            const { camId: cam3 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'CamThree', false);
            await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'CamFourUnpinned', false);

            // 1. 0 pinned -> empty overlay & cannot go on air
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });
            await dirPage.click('#var-live-toggle-btn');
            const zeroState = await dirPage.eval(() => ({
                emptyDisplay: window.getComputedStyle(document.getElementById('var-empty-overlay')).display,
                liveBtnActive: Boolean(document.getElementById('var-live-toggle-btn')?.classList.contains('is-active'))
            }));
            assert.notEqual(zeroState.emptyDisplay, 'none');
            assert.equal(zeroState.liveBtnActive, false);
            await dirPage.eval(() => window.closeVarReviewModal());

            // 2. 1 pinned -> single-angle layout
            await dirPage.eval((id) => window.togglePinCamera(id), cam1);
            await new Promise((r) => setTimeout(r, 1800));
            await dirPage.click('#btn-var-review');
            const oneCanvas = await dirPage.getCanvasMetrics('#var-replay-canvas', { sampleMs: 250 });
            assert.equal(oneCanvas.nonBlank, true);
            assert.equal(oneCanvas.nonUniform, true);
            await dirPage.eval(() => window.closeVarReviewModal());

            // 3. 3 pinned (4th unpinned) -> all 3 pinned on #var-angle-pills, CamFourUnpinned excluded
            await dirPage.eval((a, b) => {
                window.togglePinCamera(a);
                window.togglePinCamera(b);
            }, cam2, cam3);
            await new Promise((r) => setTimeout(r, 2000));
            await dirPage.click('#btn-var-review');
            const pills3 = await dirPage.eval(() => Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim()));
            assert.equal(pills3.some((t) => t.includes('CamOne')), true);
            assert.equal(pills3.some((t) => t.includes('CamTwo')), true);
            assert.equal(pills3.some((t) => t.includes('CamThree')), true);
            assert.equal(pills3.some((t) => t.includes('CamFourUnpinned')), false);

            // Click-to-focus/swap angle
            await dirPage.click('#var-angle-pills button:nth-child(2)');
            const focusedCanvas = await dirPage.getCanvasMetrics('#var-replay-canvas', { sampleMs: 250 });
            assert.equal(focusedCanvas.nonBlank, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F8-T2-03] Zoom (1x -> 2x -> 3x), out-of-range pointer pan clamping, and 1x reset', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f8-zoom-pan';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'ZoomCam', true);
            await new Promise((r) => setTimeout(r, 2000));

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });

            // 1x drag must not corrupt or leave 1x
            await dispatchCanvasDrag(dirPage, '#var-replay-canvas', 200, 200);
            const hud1x = await dirPage.eval(() => document.getElementById('var-hud-pill')?.textContent || '');
            assert.match(hud1x, /1x/);

            // 3x extreme drag -> pan clamped so canvas stays nonBlank
            await dirPage.click('#var-review-modal .var-zoom-btn[data-zoom="3"]');
            await dispatchCanvasDrag(dirPage, '#var-replay-canvas', 5000, 5000);
            const hud3x = await dirPage.eval(() => document.getElementById('var-hud-pill')?.textContent || '');
            assert.match(hud3x, /3x/);
            const zoomedCanvas = await dirPage.getCanvasMetrics('#var-replay-canvas', { sampleMs: 200 });
            assert.equal(zoomedCanvas.nonBlank, true, 'Expected 3x zoom after extreme drag to clamp pan inside image bounds');

            // Reset to 1x
            await dirPage.click('#var-review-modal .var-zoom-btn[data-zoom="1"]');
            const hudReset = await dirPage.eval(() => document.getElementById('var-hud-pill')?.textContent || '');
            assert.match(hudReset, /1x/);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F8-T2-04] Angle name badges safely escape XSS payloads and fall back cleanly on empty camera name', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f8-xss-names';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const xssName = '<img src=x onerror=window.__vx=1>';
            const { camId: camXss } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, xssName, true);
            const { camId: camEmpty } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'TempName', true);

            // Clear camEmpty name in Firestore
            harness.firestoreStore.updateDoc(`matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camEmpty}`, { name: '' });
            await dirPage.bringToFront();
            await new Promise((r) => setTimeout(r, 2000));

            await dirPage.eval(() => document.getElementById('btn-var-review')?.click());
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });
            await dirPage.click('#var-live-toggle-btn');

            const check = await dirPage.eval((cEmpty) => {
                const pillsBox = document.getElementById('var-angle-pills');
                return {
                    xssGlobal: window.__vx,
                    injectedImgs: pillsBox ? pillsBox.querySelectorAll('img,svg,script').length : 0,
                    pillTexts: pillsBox ? Array.from(pillsBox.querySelectorAll('button')).map((b) => b.textContent.trim()) : [],
                    hasFallbackId: pillsBox ? pillsBox.textContent.includes(cEmpty) || pillsBox.textContent.includes('Cam') : false
                };
            }, camEmpty);

            assert.equal(check.xssGlobal, undefined);
            assert.equal(check.injectedImgs, 0);
            assert.ok(check.pillTexts.some((t) => t.includes('<img')), `Expected escaped literal payload text in angle pills, got ${JSON.stringify(check.pillTexts)}`);
            assert.equal(check.hasFallbackId, true);
            assert.ok(camXss);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F8-T2-05] Rapid timeline scrubbing & stepping do NOT trigger a Firestore write storm', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f8-no-storm';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'StormA', true);
            await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'StormB', true);
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await dirPage.bringToFront();
            await new Promise((r) => setTimeout(r, 2500));

            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });
            await dirPage.click('#var-live-toggle-btn');
            await dirPage.waitForFunction(() => document.getElementById('var-live-toggle-btn')?.classList.contains('is-active'), { timeout: 5000 });

            const stateDocPath = `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`;
            harness.firestoreStore.resetWriteCounts();

            await dirPage.eval(async () => {
                const maxIdx = Number(document.getElementById('var-scrubber')?.max || 10);
                for (let i = 0; i < 25; i++) {
                    const target = Math.min(maxIdx, i % Math.max(1, maxIdx + 1));
                    window.scrubVarFrame(target);
                    window.stepVarFrame(-1);
                    await new Promise((r) => setTimeout(r, 20));
                }
            });
            await new Promise((r) => setTimeout(r, 350));

            const writes = harness.firestoreStore.getWriteCount(stateDocPath);
            assert.ok(writes <= 8, `Expected <= 8 Firestore director_state writes during rapid scrub (no write storm), got ${writes}`);

            await progPage.bringToFront();
            const progCanvas = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 300 });
            assert.equal(progCanvas.nonBlank, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(progPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F8-T2-06] Cancelling on-air VAR Review restores live camera and handles kicked source camera cleanly', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f8-cancel-kick';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'VarLiveA', true);
            const { camId: cam2 } = await setupApprovedCamera(harness, dirPage, matchId, sessionKey, 'VarStandbyB', true);
            await dirPage.eval((id) => window.setActiveCamera(id), cam1);

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await progPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2;
            }, { timeout: 20000 }, cam1);
            await dirPage.bringToFront();
            await new Promise((r) => setTimeout(r, 2200));

            // 1. Enter on-air VAR Review, then exit -> restores cam1
            await dirPage.click('#btn-var-review');
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });
            await dirPage.click('#var-live-toggle-btn');
            await dirPage.waitForFunction(() => document.getElementById('program-tally-label')?.textContent?.includes('VAR'), { timeout: 5000 });

            await dirPage.click('#var-live-toggle-btn');
            await dirPage.waitForFunction(() => document.getElementById('program-active-name')?.textContent?.includes('VarLiveA'), { timeout: 5000 });

            // 2. Re-enter on-air VAR Review, kick cam1, then exit -> falls back to VarStandbyB (cam2)
            await dirPage.click('#var-live-toggle-btn');
            await dirPage.waitForFunction(() => document.getElementById('program-tally-label')?.textContent?.includes('VAR'), { timeout: 5000 });
            await dirPage.eval((id) => window.rejectOrKickCamera(id), cam1);
            await dirPage.waitForFunction((id) => !document.getElementById(`cam-tile-${id}`), { timeout: 6000 }, cam1);

            await dirPage.click('#var-live-toggle-btn');
            await dirPage.waitForFunction(() => {
                const name = document.getElementById('program-active-name')?.textContent || '';
                const tally = document.getElementById('program-tally-label')?.textContent || '';
                return !tally.includes('VAR') && (name.includes('VarStandbyB') || tally === 'STANDBY');
            }, { timeout: 6000 });

            await progPage.bringToFront();
            const progCanvas = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 400 });
            assert.equal(progCanvas.nonBlank, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(progPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });
});
