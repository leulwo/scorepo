import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    confirmUiDialog,
    setupBroadcastStudio,
    withStudioHarness
} from './lib/match_fixtures.mjs';
import {
    assertCanvasHealthy,
    assertHeapBounded,
    assertNoRuntimeErrors,
    assertWebRtcHealthy,
    createBroadcastObserver,
    measureFirestoreWrites,
    measureHeapStability,
    measureWebRtcDelta,
    pollWebRtcFlow,
    sampleCanvasSignature,
    waitForWebRtcFlow
} from './lib/telemetry.mjs';

const TARGET = process.env.E2E_TARGET || 'dev';

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('ScorePo E2E Tier 4 — Full Real-World Production Scenarios (S1–S5)', () => {
    it('S1: Live Match Production Lifecycle (2 Cameras + Director + Program + Overlay)', { timeout: 120000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                preset: 'standard',
                cameras: ['Midfield', 'North Goal'],
                pinIndices: [0, 1],
                activeIndex: 0,
                openProgram: true,
                openOverlay: true
            });
            const { matchId, sessionKey, directorPage, cameras, programPage, overlayPage } = studio;
            const [cam1, cam2] = cameras;

            assertNoRuntimeErrors({
                director: directorPage,
                cam1: cam1.page,
                cam2: cam2.page,
                program: programPage,
                overlay: overlayPage
            });

            const bcObserver = await createBroadcastObserver(harness, matchId);
            try {
                await directorPage.bringToFront();
                // Set FADE transition and switch live Cam 1 -> Cam 2
                await directorPage.click('#btn-trans-fade');
                await directorPage.eval((id) => window.setActiveCamera(id, true), cam2.camId);

                await cam2.page.waitForFunction(() => {
                    return Boolean(document.getElementById('operator-tally-bar')?.classList.contains('is-on-air'));
                }, { timeout: 10000 });
                await cam1.page.waitForFunction(() => {
                    return !document.getElementById('operator-tally-bar')?.classList.contains('is-on-air');
                }, { timeout: 10000 });

                // Verify WebRTC video actively flowing across all 4 media endpoints
                await pollWebRtcFlow(cam1.page, { direction: 'outbound', minPeers: 1, minDeltaFrames: 8, windowMs: 2500 });
                await pollWebRtcFlow(cam2.page, { direction: 'outbound', minPeers: 1, minDeltaFrames: 8, windowMs: 2500 });
                await pollWebRtcFlow(directorPage, { direction: 'inbound', minPeers: 2, minDeltaFrames: 8, windowMs: 2500 });
                await pollWebRtcFlow(programPage, { direction: 'inbound', minPeers: 2, minDeltaFrames: 8, windowMs: 2500 });

                // Record a Goal on Team A (Quick-Mark) and verify 1-0 parity across Director, Overlay, Program
                await directorPage.eval(() => {
                    const toggle = document.getElementById('quick-stats-toggle');
                    if (toggle && !toggle.checked) {
                        toggle.checked = true;
                        toggle.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                    return window.changeStat('A', 'goals', 1);
                });

                await directorPage.waitForFunction(() => document.getElementById('scoreA')?.textContent.trim() === '1', { timeout: 10000 });
                await overlayPage.waitForFunction(() => document.getElementById('sb-score-a')?.textContent.trim() === '1', { timeout: 10000 });
                await assertCanvasHealthy(programPage, '#stream-canvas', { sampleMs: 800, minFps: 15, maxFrameGapMs: 180 });

                // Let VAR buffers accumulate >= 3s, trigger Instant Replay & confirm auto-return to Cam 2
                await delay(1500);
                await directorPage.eval(() => window.setActiveCamera('cam_var_replay'));
                await directorPage.waitForFunction(() => {
                    return (document.getElementById('program-tally-label')?.textContent || '').includes('REPLAY');
                }, { timeout: 8000 });

                await directorPage.waitForFunction(() => {
                    const activeLbl = document.getElementById('program-active-name')?.textContent || '';
                    const tally = document.getElementById('program-tally-label')?.textContent || '';
                    return activeLbl.includes('North Goal') && !tally.includes('REPLAY');
                }, { timeout: 20000, interval: 200 });

                const dirStatePostReplay = harness.firestoreStore.getDoc(
                    `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`
                );
                assert.equal(dirStatePostReplay.data.activeCamId, cam2.camId, 'Director & Program must return live to Cam 2 after Instant Replay');

                // Conduct Premier League Multi-Cam VAR Check & On-Air playback
                await directorPage.bringToFront();
                await directorPage.click('#btn-var-review');
                await directorPage.waitForSelector('#var-review-modal', { visible: true, timeout: 10000 });
                const angles = await directorPage.waitForFunction(() => {
                    const list = Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim());
                    return list.length >= 2 ? list : null;
                }, { timeout: 10000 });
                assert.ok(angles.some((t) => t.includes('Midfield')), `Expected Midfield angle in VAR modal: ${JSON.stringify(angles)}`);
                assert.ok(angles.some((t) => t.includes('North Goal')), `Expected North Goal angle in VAR modal: ${JSON.stringify(angles)}`);

                await directorPage.eval(() => {
                    window.jumpVarSeconds(-5);
                    window.setVarZoom(2);
                });
                await directorPage.click('#var-live-toggle-btn');
                await directorPage.waitForFunction(() => {
                    return (document.getElementById('var-live-toggle-btn')?.textContent || '').includes('VAR ON AIR');
                }, { timeout: 8000 });

                await assertCanvasHealthy(programPage, '#stream-canvas', { sampleMs: 900, minFps: 15, maxFrameGapMs: 180 });

                // Return live from VAR review
                await directorPage.click('#var-live-toggle-btn');
                await directorPage.waitForFunction(() => {
                    return !(document.getElementById('var-live-toggle-btn')?.textContent || '').includes('VAR ON AIR');
                }, { timeout: 8000 });
                await directorPage.eval(() => window.closeVarReviewModal());

                const bcMsgs = await bcObserver.getMessages();
                assert.ok(bcMsgs.length >= 2, 'Expected BroadcastChannel sync messages across camera switch, replay, and VAR');

                assertNoRuntimeErrors({
                    director: directorPage,
                    cam1: cam1.page,
                    cam2: cam2.page,
                    program: programPage,
                    overlay: overlayPage
                });
            } finally {
                await bcObserver.close();
            }
        });
    });

    it('S2: Sustained Multi-Camera Streaming & VAR Buffering Stability', { timeout: 150000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                preset: 'standard',
                cameras: ['Cam 1', 'Cam 2', 'Cam 3'],
                pinIndices: [0, 1],
                activeIndex: 0,
                openProgram: true,
                openOverlay: false
            });
            const { directorPage, cameras, programPage } = studio;
            const [cam1, cam2, cam3] = cameras;

            await waitForWebRtcFlow(directorPage, { direction: 'inbound', minPeers: 3, minFrames: 10 });
            await delay(2000);

            const progHeapBefore = await programPage.getHeapUsage();

            // Sustained 10s multi-cam switching + periodic VAR modal open/scrub/close with GC-normalized heap tracking
            const camCycle = [cam1.camId, cam2.camId, cam3.camId];
            const dirHeapMetrics = await measureHeapStability(directorPage, {
                durationMs: 10000,
                intervalMs: 2000,
                collectGarbage: true,
                stepFn: async (stepIdx) => {
                    const targetCam = camCycle[stepIdx % camCycle.length];
                    await directorPage.eval((id) => window.setActiveCamera(id, true), targetCam);
                    if (stepIdx % 2 === 1) {
                        await directorPage.eval(() => window.openVarReviewModal(false));
                        await directorPage.eval(() => {
                            const s = document.getElementById('var-scrubber');
                            if (s && Number(s.max) > 0) {
                                const mid = Math.floor(Number(s.max) / 2);
                                s.value = String(mid);
                                window.scrubVarFrame(mid);
                            }
                            window.closeVarReviewModal();
                        });
                    }
                }
            });

            await delay(400);
            await programPage.session.send('HeapProfiler.enable').catch(() => {});
            await programPage.session.send('HeapProfiler.collectGarbage').catch(() => {});
            const progHeapAfter = await programPage.getHeapUsage();

            assertHeapBounded(dirHeapMetrics, { maxNetGrowthMB: 45, maxRatio: 1.65, maxSlopeMBPerSec: 1.8 });
            const progGrowthMB = (progHeapAfter.usedJSHeapSize - progHeapBefore.usedJSHeapSize) / (1024 * 1024);
            const progRatio = progHeapAfter.usedJSHeapSize / Math.max(1, progHeapBefore.usedJSHeapSize);
            assert.ok(progGrowthMB <= 45, `Expected Program JS heap growth <= 45MB, got ${progGrowthMB.toFixed(2)}MB`);
            assert.ok(progRatio <= 1.65, `Expected Program JS heap ratio <= 1.65, got ${progRatio.toFixed(3)}`);

            // Compositor FPS & frame gap stability on both Director & Program
            await assertCanvasHealthy(directorPage, '#director-stream-canvas', {
                sampleMs: 1500,
                minFps: 18,
                maxFrameGapMs: 160,
                requirePixelChange: true,
                bringToFront: true
            });
            await assertCanvasHealthy(programPage, '#stream-canvas', {
                sampleMs: 1500,
                minFps: 18,
                maxFrameGapMs: 160,
                requirePixelChange: true,
                bringToFront: true
            });

            // Unpinned Cam 3 must have ZERO VAR buffer allocation
            await directorPage.bringToFront();
            await directorPage.click('#btn-var-review');
            await directorPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });
            const pills = await directorPage.eval(() => {
                return Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => ({
                    text: b.textContent.trim(),
                    onclick: b.getAttribute('onclick') || ''
                }));
            });
            assert.equal(pills.some((p) => p.onclick.includes(cam1.camId) || p.text.includes('Cam 1')), true);
            assert.equal(pills.some((p) => p.onclick.includes(cam2.camId) || p.text.includes('Cam 2')), true);
            assert.equal(
                pills.some((p) => p.onclick.includes(cam3.camId) || p.text.includes('Cam 3')),
                false,
                `Unpinned Cam 3 must have zero VAR buffer allocation, got ${JSON.stringify(pills)}`
            );
            await directorPage.eval(() => window.closeVarReviewModal());

            assertNoRuntimeErrors({
                director: directorPage,
                cam1: cam1.page,
                cam2: cam2.page,
                cam3: cam3.page,
                program: programPage
            });
        });
    });

    it('S3: Network Churn, Camera Kick/Rejoin & Tab-Switch Continuity', { timeout: 150000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET, throttleBackgroundTabs: false }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                preset: 'standard',
                cameras: ['Cam 1', 'Cam 2'],
                pinIndices: [0, 1],
                activeIndex: 0,
                view: 'broadcast',
                openProgram: true,
                openOverlay: false
            });
            const { matchId, sessionKey, directorPage, cameras, programPage } = studio;
            const [cam1, cam2] = cameras;

            await waitForWebRtcFlow(directorPage, { direction: 'inbound', minPeers: 2, minFrames: 5 });

            // Prevent headless Chrome OS file-save dialog from blocking MediaRecorder start
            await directorPage.eval(() => {
                window.showSaveFilePicker = async () => {
                    throw new DOMException('Headless E2E fallback to Blob recording', 'NotAllowedError');
                };
            });

            // 1. Start recording & switch Director away from #pane-broadcast to #pane-scoring
            await directorPage.bringToFront();
            await directorPage.click('#btn-director-record');
            await directorPage.waitForFunction(() => {
                return Boolean(document.getElementById('btn-director-record')?.classList.contains('is-recording'));
            }, { timeout: 8000 });

            await directorPage.click('#ws-tab-scoring');
            await directorPage.waitForFunction(() => {
                return document.getElementById('control-workspace')?.getAttribute('data-active-view') === 'scoring';
            }, { timeout: 5000 });

            const sigBefore = await sampleCanvasSignature(directorPage, '#director-stream-canvas');
            const deltaHidden = await measureWebRtcDelta(directorPage, { direction: 'inbound', sampleMs: 2000 });
            const sigAfter = await sampleCanvasSignature(directorPage, '#director-stream-canvas');

            assert.ok(
                deltaHidden.streams.length >= 2 && deltaHidden.streams.every((s) => s.deltaFrames >= 10),
                `Expected all cameras to keep decoding while #pane-broadcast is inactive, got ${JSON.stringify(deltaHidden)}`
            );
            assert.equal(sigBefore.nonBlank, true);
            assert.equal(sigAfter.nonBlank, true);
            assert.notEqual(sigBefore.sig, sigAfter.sig, 'Expected #director-stream-canvas to keep rendering across tab switch');

            await directorPage.click('#ws-tab-broadcast');
            await directorPage.click('#btn-director-record');
            await directorPage.waitForFunction(() => {
                return !document.getElementById('btn-director-record')?.classList.contains('is-recording');
            }, { timeout: 8000 });

            // 2. Kick Cam 2 and verify rejoin in the same tab succeeds without sessionStorage lockout
            await directorPage.eval((id) => window.rejectOrKickCamera(id), cam2.camId);
            await cam2.page.waitForFunction(() => {
                const modal = document.getElementById('camera-join-modal');
                return Boolean(modal && window.getComputedStyle(modal).display !== 'none');
            }, { timeout: 15000 });

            await cam2.page.type('#fan-cam-label-input', 'Cam 2 Rejoined');
            await cam2.page.click('#btn-start-fan-camera');

            const newCam2Id = await cam2.page.waitForFunction((mid, oldId) => {
                const cur = sessionStorage.getItem('scorepo_cam_id_' + mid);
                const modalHidden = window.getComputedStyle(document.getElementById('camera-join-modal')).display === 'none';
                return modalHidden && cur && cur !== oldId ? cur : null;
            }, { timeout: 15000 }, matchId, cam2.camId);

            await directorPage.waitForFunction((id) => {
                return Boolean(document.getElementById('pending-cameras-list')?.innerHTML.includes(id));
            }, { timeout: 15000 }, newCam2Id);
            await directorPage.eval((id) => window.approvePendingCamera(id), newCam2Id);
            await directorPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
            }, { timeout: 20000 }, newCam2Id);

            await assertWebRtcHealthy(directorPage, { direction: 'inbound', minPeers: 2, sampleMs: 2000, minFps: 5 });

            // 3. Drop old Program viewer & launch fresh Program2; verify stale viewer docs pruned & Program2 healthy
            const viewersColPath = `matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${cam1.camId}/viewers`;
            const { page: programPage2 } = await harness.openProgramPage({ matchId, sessionKey });
            await programPage2.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
            }, { timeout: 20000 }, cam1.camId);

            // Simulate abrupt/clean drop of Program1
            await programPage.close();
            await delay(1000);

            const remainingViewers = harness.firestoreStore.listDocs(viewersColPath);
            assert.ok(
                remainingViewers.length <= 2,
                `Expected stale viewer docs on cams/${cam1.camId}/viewers to be cleaned/pruned (<= 2 active: Director + Program2), got ${remainingViewers.length}`
            );

            await pollWebRtcFlow(programPage2, { direction: 'inbound', minPeers: 2, minDeltaFrames: 8, windowMs: 1500 });

            assertNoRuntimeErrors({
                director: directorPage,
                cam1: cam1.page,
                cam2: cam2.page,
                program2: programPage2
            });
        });
    });

    it('S4: Cross-View Audio Routing & Program/Overlay Parity', { timeout: 120000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                preset: 'standard',
                cameras: ['Cam 1', 'Cam 2'],
                pinIndices: [0, 1],
                activeIndex: 0,
                openProgram: true,
                openOverlay: true
            });
            const { matchId, sessionKey, directorPage, cameras, programPage, overlayPage } = studio;
            const [cam1, cam2] = cameras;
            const dirStatePath = `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`;

            // 1. Audio modes sequence: follow -> lock(cam2) -> mix(60/80) -> mute
            await directorPage.bringToFront();
            await directorPage.click('#audio-mode-follow');
            await delay(200);
            assert.equal(harness.firestoreStore.getDoc(dirStatePath).data?.audio?.mode, 'follow');

            await directorPage.waitForFunction((id) => {
                const sel = document.getElementById('audio-lock-select');
                return Boolean(sel && Array.from(sel.options).some((o) => o.value === id));
            }, { timeout: 10000 }, cam2.camId);
            await directorPage.type('#audio-lock-select', cam2.camId);
            await delay(200);
            const lockState = harness.firestoreStore.getDoc(dirStatePath).data?.audio;
            assert.ok(
                lockState && (lockState.mode === 'lock' || lockState.mode === 'locked') && lockState.lockedCamId === cam2.camId,
                `Expected synced audio lock to cam2 in director_state, got ${JSON.stringify(lockState)}`
            );

            await directorPage.click('#audio-mode-mix');
            await directorPage.eval(() => {
                const c = document.getElementById('mix-cam-vol');
                const m = document.getElementById('mix-mic-vol');
                if (c) { c.value = '60'; c.dispatchEvent(new Event('input', { bubbles: true })); }
                if (m) { m.value = '80'; m.dispatchEvent(new Event('input', { bubbles: true })); }
            });
            await delay(200);
            const mixState = harness.firestoreStore.getDoc(dirStatePath).data?.audio;
            assert.equal(mixState?.mode, 'mix');

            await directorPage.click('#audio-mode-mute');
            await delay(200);
            assert.equal(harness.firestoreStore.getDoc(dirStatePath).data?.audio?.mode, 'mute');

            // 2. Scorebug position, transition mode, resolution & FPS parity
            await directorPage.eval(() => window.cycleScorebugPosition()); // -> top-center
            await overlayPage.waitForFunction(() => document.getElementById('scorebug')?.classList.contains('pos-top-center'), { timeout: 8000 });
            await directorPage.eval(() => window.cycleScorebugPosition()); // -> bottom
            await overlayPage.waitForFunction(() => document.getElementById('scorebug')?.classList.contains('pos-bottom'), { timeout: 8000 });

            await directorPage.click('#btn-trans-fade');
            await directorPage.type('#director-res-select', '480p');
            await programPage.waitForFunction(() => {
                const c = document.getElementById('stream-canvas');
                return Boolean(c && c.width === 854 && c.height === 480);
            }, { timeout: 10000 });

            await directorPage.type('#director-res-select', '1080p');
            await directorPage.type('#director-fps-select', '60');
            await programPage.waitForFunction(() => {
                const c = document.getElementById('stream-canvas');
                return Boolean(c && c.width === 1920 && c.height === 1080);
            }, { timeout: 10000 });

            const syncedState = harness.firestoreStore.getDoc(dirStatePath).data;
            assert.equal(syncedState?.resolution, '1080p');
            assert.equal(Number(syncedState?.fps), 60);
            assert.ok(syncedState?.transitionMode === 'fade' || syncedState?.transitionMode === 'dissolve');

            // 3. Red card pip & deduplicated Goal alert across Program & Overlay
            await directorPage.eval(async () => {
                const toggle = document.getElementById('quick-stats-toggle');
                if (toggle && !toggle.checked) {
                    toggle.checked = true;
                    toggle.dispatchEvent(new Event('change', { bubbles: true }));
                }
                await window.changeStat('A', 'reds', 1);
                await window.changeStat('B', 'goals', 1);
            });

            await overlayPage.waitForFunction(() => {
                return document.querySelectorAll('#sb-reds-a .sb-red-card').length === 1 &&
                    document.getElementById('sb-score-b')?.textContent.trim() === '1' &&
                    document.querySelectorAll('#event-alerts .event-banner.event-goal').length >= 1;
            }, { timeout: 10000 });

            const progGoalAlerts = await programPage.eval(() => {
                return document.querySelectorAll('#event-alerts .event-banner.event-goal').length;
            });
            assert.equal(progGoalAlerts, 1, `Expected deduplicated Goal alert count === 1 in Program, got ${progGoalAlerts}`);

            // 4. VAR Live scrubbing write-storm check (20 scrubs in ~1.5s)
            await delay(2000);
            await directorPage.click('#btn-var-review');
            await directorPage.waitForSelector('#var-review-modal', { visible: true, timeout: 10000 });
            const maxIdx = await directorPage.waitForFunction(() => {
                const s = document.getElementById('var-scrubber');
                return s && Number(s.max) >= 3 ? Number(s.max) : null;
            }, { timeout: 10000 });

            await directorPage.click('#var-live-toggle-btn');
            const writeMetrics = await measureFirestoreWrites(
                harness.firestoreStore,
                { docPrefix: dirStatePath, resetBefore: true },
                async () => {
                    for (let i = 0; i < 20; i++) {
                        const val = Math.min(maxIdx, Math.floor((i / 19) * maxIdx));
                        await directorPage.eval((v) => {
                            const s = document.getElementById('var-scrubber');
                            if (s) s.value = String(v);
                            window.scrubVarFrame(v);
                        }, val);
                        await delay(75);
                    }
                }
            );
            assert.ok(
                writeMetrics.prefixWrites <= 15,
                `Expected meta/director_state writes during 20 rapid VAR scrubs to be throttled (<= 15), got ${writeMetrics.prefixWrites}`
            );
            await directorPage.eval(() => window.closeVarReviewModal());

            assertNoRuntimeErrors({
                director: directorPage,
                cam1: cam1.page,
                cam2: cam2.page,
                program: programPage,
                overlay: overlayPage
            });
        });
    });

    it('S5: Full Match Progression (1H -> Added Time -> HT -> 2H -> ET1 -> ET2 -> PEN -> FT) & Audit Guards', { timeout: 150000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                preset: 'nearEnd1H',
                overrides: {
                    tournamentTypeKey: 'knockout',
                    scoreA: 1,
                    scoreB: 1,
                    stats: {
                        A: { scorers: [{ name: 'Red Player 4', minute: '18', assist: 'None' }], goals: [{ name: 'Red Player 4', minute: '18', assist: 'None' }] },
                        B: { scorers: [{ name: 'Blue Player 5', minute: '37', assist: 'None' }], goals: [{ name: 'Blue Player 5', minute: '37', assist: 'None' }] }
                    }
                },
                cameras: [],
                openProgram: true,
                openOverlay: true
            });
            const { matchId, sessionKey, directorPage, programPage, overlayPage } = studio;

            // 1. Set added time for 1H, 2H, ET1, ET2
            await directorPage.bringToFront();
            await directorPage.click('#ws-tab-events');
            await directorPage.waitForSelector('#added-1h', { visible: true, timeout: 8000 });
            await directorPage.type('#added-1h', '3');
            await directorPage.type('#added-2h', '4');
            await directorPage.type('#added-et1', '2');
            await directorPage.type('#added-et2', '1');
            await directorPage.eval(() => window.saveAddedTime());

            await overlayPage.waitForFunction(() => {
                return document.getElementById('sb-added-time')?.textContent.trim() === "+3'";
            }, { timeout: 10000 });

            // 2. Advance 1H -> HT -> 2H -> FT -> ET1 -> ET HT -> ET2 -> PEN
            await directorPage.click('#phase-btn');
            await confirmUiDialog(directorPage);
            await overlayPage.waitForFunction(() => {
                return document.getElementById('sb-live-badge')?.textContent.trim() === 'HALF TIME';
            }, { timeout: 8000 });

            await directorPage.click('#phase-btn'); // HT -> 2H
            await overlayPage.waitForFunction(() => {
                return document.getElementById('sb-added-time')?.textContent.trim() === "+4'" &&
                    (document.getElementById('sb-phase-text')?.textContent || '').includes('2ND HALF');
            }, { timeout: 10000 });

            await directorPage.click('#phase-btn'); // 2H -> FT
            await confirmUiDialog(directorPage);
            await directorPage.waitForFunction(() => {
                return document.getElementById('match-phase-badge')?.textContent.trim() === 'FULL TIME';
            }, { timeout: 8000 });

            await directorPage.click('#phase-btn'); // FT -> ET1
            await overlayPage.waitForFunction(() => {
                return document.getElementById('sb-added-time')?.textContent.trim() === "+2'" &&
                    (document.getElementById('sb-phase-text')?.textContent || '').includes('ET');
            }, { timeout: 10000 });

            await directorPage.click('#phase-btn'); // ET1 -> ET HT
            await directorPage.waitForFunction(() => {
                return document.getElementById('match-phase-badge')?.textContent.trim() === 'ET HALF TIME';
            }, { timeout: 8000 });

            await directorPage.click('#phase-btn'); // ET HT -> ET2
            await overlayPage.waitForFunction(() => {
                return document.getElementById('sb-added-time')?.textContent.trim() === "+1'" &&
                    (document.getElementById('sb-phase-text')?.textContent || '').includes('ET');
            }, { timeout: 10000 });

            await directorPage.click('#phase-btn'); // ET2 -> PEN
            await confirmUiDialog(directorPage);
            await directorPage.waitForFunction(() => {
                return document.getElementById('match-phase-badge')?.textContent.trim() === 'PENALTIES';
            }, { timeout: 8000 });

            const matchAtPen = harness.firestoreStore.getDoc(`matches/${matchId}`).data;
            assert.equal(matchAtPen.status, 'PEN');
            assert.equal(matchAtPen.rawSeconds, 7200, `Expected 120m (7200s) preserved entering PEN after ET2, got ${matchAtPen.rawSeconds}`);

            // 3. Record penalties
            await directorPage.eval(async () => {
                await window.recordPenalty('A', 'scored');
                await window.recordPenalty('B', 'missed');
            });
            await overlayPage.waitForFunction(() => {
                const pen = document.getElementById('sb-penalties');
                return Boolean(pen && pen.textContent.includes('1 - 0'));
            }, { timeout: 10000 });

            // 4. Edit Events modal dark-mode contrast + XSS guard
            await directorPage.eval(() => window.openEditEventsModal());
            await directorPage.waitForSelector('#edit-events-modal', { visible: true, timeout: 8000 });
            const editCardBg = await directorPage.eval(() => {
                const card = document.querySelector('#edit-events-container > div');
                return card ? window.getComputedStyle(card).backgroundColor : '';
            });
            assert.notEqual(editCardBg, 'rgb(249, 249, 249)', 'Edit Events card must use dark-mode background');

            await directorPage.type('#edit-A-goals-0-name', 'Scorer <img src=x onerror="window.__xss=(window.__xss||0)+1">');
            await directorPage.eval(() => window.saveEditedEvents());

            for (const [lbl, p] of [['director', directorPage], ['program', programPage], ['overlay', overlayPage]]) {
                assert.equal(await p.eval(() => window.__xss || 0), 0, `XSS executed on ${lbl}`);
            }

            // 5. Focused input hotkey guards ('h' / 'f') on Director & Camera join form
            await directorPage.click('#ws-tab-scoring');
            await directorPage.waitForSelector('#comm-input', { visible: true, timeout: 8000 });
            await directorPage.eval(() => {
                const el = document.getElementById('comm-input');
                el.value = '';
                el.focus();
            });
            await directorPage.pressKey('h');
            await directorPage.pressKey('f');
            assert.equal(await directorPage.eval(() => document.getElementById('comm-input')?.value || ''), 'hf');

            const camJoin = await harness.openCameraPage({ matchId, sessionKey, autoJoin: false });
            await camJoin.page.waitForSelector('#fan-cam-label-input', { visible: true, timeout: 8000 });
            await camJoin.page.eval(() => {
                const el = document.getElementById('fan-cam-label-input');
                el.value = '';
                el.focus();
            });
            await camJoin.page.pressKey('h');
            await camJoin.page.pressKey('f');
            const camInputCheck = await camJoin.page.eval(() => ({
                val: document.getElementById('fan-cam-label-input')?.value || '',
                fs: Boolean(document.fullscreenElement),
                hudDisplay: document.getElementById('operator-hud')?.style.display || ''
            }));
            assert.equal(camInputCheck.val, 'hf');
            assert.equal(camInputCheck.fs, false, 'Focused input f keypress must not trigger fullscreen');
            assert.notEqual(camInputCheck.hudDisplay, 'flex', 'Focused input h keypress must not toggle #operator-hud');

            // 6. PEN -> FINISHED via MOTM modal -> FULL TIME across all views
            await directorPage.click('#phase-btn');
            await directorPage.waitForSelector('#motm-modal', { visible: true, timeout: 8000 });
            await directorPage.eval(() => window.confirmMOTM());

            await directorPage.waitForFunction(() => document.getElementById('match-phase-badge')?.textContent.trim() === 'FULL TIME', { timeout: 8000 });
            await overlayPage.waitForFunction(() => document.getElementById('sb-live-badge')?.textContent.trim() === 'FULL TIME', { timeout: 10000 });

            assertNoRuntimeErrors({
                director: directorPage,
                program: programPage,
                overlay: overlayPage,
                camJoin: camJoin.page
            });
        });
    });
});
