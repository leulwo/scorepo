import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    buildMatchFixture,
    confirmUiDialog,
    openCustomCameraPage,
    setupBroadcastStudio,
    uniqueMatchId,
    withStudioHarness
} from './lib/match_fixtures.mjs';
import {
    assertCanvasHealthy,
    assertNoRuntimeErrors,
    createBroadcastObserver,
    measureCanvasPacing,
    measureFirestoreWrites,
    measureWebRtcDelta,
    sampleCanvasSignature,
    waitForWebRtcFlow
} from './lib/telemetry.mjs';

const TARGET = process.env.E2E_TARGET || 'dev';

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('ScorePo E2E Tier 3 — Cross-Feature Pairwise Matrix (P1–P12)', () => {
    it('P1: Pinning (F5) × Live Switching (F3/F4) × Instant Replay (F7)', { timeout: 90000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                cameras: ['Cam A', 'Cam B'],
                pinIndices: [0],
                activeIndex: 0,
                openProgram: true,
                openOverlay: false
            });
            const { matchId, sessionKey, directorPage, cameras, programPage } = studio;
            const [camA, camB] = cameras;

            // Virtual tiles must NOT be pinnable
            await directorPage.eval(() => {
                window.togglePinCamera('cam_var_replay');
                window.togglePinCamera('cam_var_review');
            });
            const virtualPinState = await directorPage.eval((mid) => {
                const replayPinned = document.getElementById('cam-tile-cam_var_replay')?.classList.contains('is-pinned') || false;
                const varPinned = document.getElementById('cam-tile-cam_var_review')?.classList.contains('is-pinned') || false;
                let saved = [];
                try {
                    saved = JSON.parse(localStorage.getItem('scorepo-pinned-cams-' + mid) || '[]');
                } catch (_) {}
                return { replayPinned, varPinned, saved };
            }, matchId);
            assert.equal(virtualPinState.replayPinned, false, 'Virtual Instant Replay tile must not be pinnable');
            assert.equal(virtualPinState.varPinned, false, 'Virtual VAR Review tile must not be pinnable');
            assert.equal(virtualPinState.saved.includes('cam_var_replay'), false, 'cam_var_replay must not persist in pinned list');
            assert.equal(virtualPinState.saved.includes('cam_var_review'), false, 'cam_var_review must not persist in pinned list');

            // Switch live Cam A -> Cam B and let stream run >= 3s for buffering
            await directorPage.eval((id) => window.setActiveCamera(id, true), camB.camId);
            await camB.page.waitForFunction(() => {
                return Boolean(document.getElementById('operator-tally-bar')?.classList.contains('is-on-air'));
            }, { timeout: 10000 });
            await delay(3200);

            // Open VAR Review Modal: only pinned Cam A (not unpinned Cam B) may be buffered as camera VAR source
            await directorPage.click('#btn-var-review');
            await directorPage.waitForSelector('#var-review-modal', { visible: true, timeout: 10000 });
            const pillsInfo = await directorPage.waitForFunction(() => {
                const box = document.getElementById('var-angle-pills');
                if (!box) return null;
                const buttons = Array.from(box.querySelectorAll('button')).map((b) => ({
                    text: b.textContent.trim(),
                    onclick: b.getAttribute('onclick') || ''
                }));
                return buttons.length > 0 ? buttons : null;
            }, { timeout: 10000 });

            const hasCamA = pillsInfo.some((b) => b.onclick.includes(camA.camId) || b.text.includes('Cam A'));
            const hasCamB = pillsInfo.some((b) => b.onclick.includes(camB.camId) || b.text.includes('Cam B'));
            assert.equal(hasCamA, true, `Expected pinned Cam A in VAR angle pills, got ${JSON.stringify(pillsInfo)}`);
            assert.equal(hasCamB, false, `Expected unpinned Cam B to be excluded from VAR buffering, got ${JSON.stringify(pillsInfo)}`);
            await directorPage.eval(() => window.closeVarReviewModal());

            // Trigger Instant Replay and verify auto-exit back to Cam B (no freeze)
            await directorPage.eval(() => window.setActiveCamera('cam_var_replay'));
            await directorPage.waitForFunction(() => {
                const tally = document.getElementById('program-tally-label')?.textContent || '';
                return tally.includes('REPLAY');
            }, { timeout: 8000 });

            // Wait up to 20s for Instant Replay auto-exit back to Cam B
            await directorPage.waitForFunction((expectedName) => {
                const activeLbl = document.getElementById('program-active-name')?.textContent || '';
                const tally = document.getElementById('program-tally-label')?.textContent || '';
                return activeLbl.includes(expectedName) && tally.includes('ON AIR') && !tally.includes('REPLAY');
            }, { timeout: 20000, interval: 200 }, 'Cam B');

            const dirStateAfter = harness.firestoreStore.getDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`
            );
            assert.equal(dirStateAfter.exists, true);
            assert.equal(dirStateAfter.data.activeCamId, camB.camId, 'Expected director_state.activeCamId to return to Cam B after Instant Replay');

            assertNoRuntimeErrors({ director: directorPage, camA: camA.page, camB: camB.page, program: programPage });
        });
    });

    it('P2: Pinned Multi-Cam VAR (F8) × Scorebug/Alert Parity (F9)', { timeout: 90000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                cameras: ['Cam A', 'Cam B'],
                pinIndices: [0, 1],
                activeIndex: 0,
                openProgram: true,
                openOverlay: true
            });
            const { matchId, sessionKey, directorPage, cameras, programPage, overlayPage } = studio;

            await delay(3500);

            // Cycle scorebug position -> top-center and check Overlay + director_state parity
            await directorPage.eval(() => window.cycleScorebugPosition());
            await overlayPage.waitForFunction(() => {
                return Boolean(document.getElementById('scorebug')?.classList.contains('pos-top-center'));
            }, { timeout: 10000 });

            const dirStatePos = harness.firestoreStore.getDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`
            );
            assert.ok(
                dirStatePos.data?.scorebugPos === 'top-center' || dirStatePos.data?.scorebugPos === 1,
                `Expected synced scorebugPos in director_state, got ${JSON.stringify(dirStatePos.data)}`
            );

            // Open VAR Review modal and verify merged multi-cam angles for both pinned cameras
            await directorPage.click('#btn-var-review');
            await directorPage.waitForSelector('#var-review-modal', { visible: true, timeout: 10000 });
            const modalAngles = await directorPage.waitForFunction(() => {
                const pills = Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => b.textContent.trim());
                return pills.length >= 2 ? pills : null;
            }, { timeout: 10000 });
            assert.ok(modalAngles.some((t) => t.includes('Cam A')), `Missing Cam A in VAR modal angles: ${JSON.stringify(modalAngles)}`);
            assert.ok(modalAngles.some((t) => t.includes('Cam B')), `Missing Cam B in VAR modal angles: ${JSON.stringify(modalAngles)}`);

            // Toggle Broadcast VAR Live and confirm Program View receives VAR feed cleanly
            await directorPage.click('#var-live-toggle-btn');
            await directorPage.waitForFunction(() => {
                const btn = document.getElementById('var-live-toggle-btn');
                return Boolean(btn && btn.textContent.includes('VAR ON AIR'));
            }, { timeout: 8000 });

            await assertCanvasHealthy(programPage, '#stream-canvas', {
                sampleMs: 1000,
                minFps: 15,
                maxFrameGapMs: 200
            });

            // Broadcast VAR Check Alert and verify Overlay + Program receive single alert without clobbering scorebugPos
            await directorPage.eval(() => window.broadcastVarCheckAlert());
            await confirmUiDialog(directorPage, { inputText: 'VAR CHECK: OFFSIDE' });

            await overlayPage.waitForFunction(() => {
                const banners = document.querySelectorAll('#event-alerts .event-banner');
                return Array.from(banners).some((b) => b.textContent.includes('VAR CHECK: OFFSIDE'));
            }, { timeout: 10000 });

            const progAlertCount = await programPage.eval(() => {
                return Array.from(document.querySelectorAll('#event-alerts .event-banner'))
                    .filter((b) => b.textContent.includes('VAR CHECK: OFFSIDE')).length;
            });
            assert.equal(progAlertCount, 1, `Expected exactly 1 VAR Check alert in Program, got ${progAlertCount}`);

            const stateAfterAlert = harness.firestoreStore.getDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`
            );
            assert.ok(
                stateAfterAlert.data?.scorebugPos === 'top-center' || stateAfterAlert.data?.scorebugPos === 1,
                'Scorebug position must remain synced after VAR alert'
            );

            await directorPage.eval(() => window.closeVarReviewModal());
            assertNoRuntimeErrors({
                director: directorPage,
                camA: cameras[0].page,
                camB: cameras[1].page,
                program: programPage,
                overlay: overlayPage
            });
        });
    });

    it('P3: Tab Switch (#pane-scoring) (F4) × Recording (F4/F6) × VAR Scrubbing (F8)', { timeout: 90000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                cameras: ['Cam A'],
                pinIndices: [0],
                activeIndex: 0,
                view: 'broadcast',
                openProgram: false,
                openOverlay: false
            });
            const { directorPage, cameras } = studio;
            const camA = cameras[0];

            await waitForWebRtcFlow(directorPage, { direction: 'inbound', minPeers: 1, minFrames: 5 });

            // Prevent headless Chrome OS file-save dialog from blocking MediaRecorder start
            await directorPage.eval(() => {
                window.showSaveFilePicker = async () => {
                    throw new DOMException('Headless E2E fallback to Blob recording', 'NotAllowedError');
                };
            });

            // Start recording
            await directorPage.click('#btn-director-record');
            await directorPage.waitForFunction(() => {
                return Boolean(document.getElementById('btn-director-record')?.classList.contains('is-recording'));
            }, { timeout: 8000 });

            // Switch to Scoring tab so #pane-broadcast gets display:none in broadcast-tab mode
            await directorPage.click('#ws-tab-scoring');
            await directorPage.waitForFunction(() => {
                return document.getElementById('control-workspace')?.getAttribute('data-active-view') === 'scoring';
            }, { timeout: 5000 });

            const sigBefore = await sampleCanvasSignature(directorPage, '#director-stream-canvas');
            const deltaWhileHidden = await measureWebRtcDelta(directorPage, { direction: 'inbound', sampleMs: 2000 });
            const sigAfter = await sampleCanvasSignature(directorPage, '#director-stream-canvas');

            assert.ok(
                deltaWhileHidden.streams.length >= 1 && deltaWhileHidden.streams[0].deltaFrames >= 10,
                `Expected #webrtc-vid-${camA.camId} to keep decoding while #pane-broadcast is hidden, got ${JSON.stringify(deltaWhileHidden)}`
            );
            assert.equal(sigBefore.nonBlank, true, 'Expected #director-stream-canvas non-blank on Scoring tab');
            assert.equal(sigAfter.nonBlank, true, 'Expected #director-stream-canvas still non-blank after 2s on Scoring tab');
            assert.notEqual(sigBefore.sig, sigAfter.sig, 'Expected #director-stream-canvas pixels to advance while #pane-broadcast is hidden');

            // Open VAR Review modal while on Scoring tab, scrub, step, zoom 2x
            await directorPage.eval(() => window.openVarReviewModal(false));
            await directorPage.waitForSelector('#var-review-modal', { visible: true, timeout: 10000 });
            const scrubMax = await directorPage.waitForFunction(() => {
                const s = document.getElementById('var-scrubber');
                return s && Number(s.max) >= 2 ? Number(s.max) : null;
            }, { timeout: 10000 });

            await directorPage.eval((midIdx) => {
                const s = document.getElementById('var-scrubber');
                s.value = String(midIdx);
                window.scrubVarFrame(midIdx);
                window.stepVarFrame(-1);
                window.stepVarFrame(1);
                window.setVarZoom(2);
            }, Math.floor(scrubMax / 2));

            const hudText = await directorPage.eval(() => document.getElementById('var-hud-pill')?.textContent || '');
            assert.match(hudText, /Zoom 2x/);
            await directorPage.eval(() => window.closeVarReviewModal());

            // Switch back to Broadcast tab & stop recording cleanly
            await directorPage.click('#ws-tab-broadcast');
            await directorPage.waitForFunction(() => {
                return Boolean(document.getElementById('btn-director-record')?.textContent.includes('Stop REC'));
            }, { timeout: 8000 });
            await directorPage.click('#btn-director-record');
            await directorPage.waitForFunction(() => {
                return !document.getElementById('btn-director-record')?.classList.contains('is-recording');
            }, { timeout: 8000 });

            assertNoRuntimeErrors({ director: directorPage, camA: camA.page });
        });
    });

    it('P4: Resolution/FPS (1080p/60fps) (F2/F9) × Transition (FADE) (F9) × Audio Mode (mix) (F9)', { timeout: 90000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                cameras: ['Cam A', 'Cam B'],
                pinIndices: [0],
                activeIndex: 0,
                openProgram: true,
                openOverlay: false
            });
            const { matchId, sessionKey, directorPage, cameras, programPage } = studio;
            const [camA, camB] = cameras;

            await directorPage.type('#director-res-select', '1080p');
            await directorPage.type('#director-fps-select', '60');
            await directorPage.click('#btn-trans-fade');
            await directorPage.click('#audio-mode-mix');
            await directorPage.eval(() => {
                const c = document.getElementById('mix-cam-vol');
                const m = document.getElementById('mix-mic-vol');
                if (c) { c.value = '60'; c.dispatchEvent(new Event('input', { bubbles: true })); }
                if (m) { m.value = '80'; m.dispatchEvent(new Event('input', { bubbles: true })); }
            });

            // Switch live Cam A -> Cam B
            await directorPage.eval((id) => window.setActiveCamera(id, true), camB.camId);

            // Wait for Program canvas resize to 1920x1080 and director_state sync
            await programPage.waitForFunction(() => {
                const c = document.getElementById('stream-canvas');
                return Boolean(c && c.width === 1920 && c.height === 1080);
            }, { timeout: 12000 });

            const dirState = harness.firestoreStore.getDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`
            );
            assert.equal(dirState.exists, true);
            assert.equal(dirState.data.resolution, '1080p', `Expected director_state.resolution === '1080p', got ${JSON.stringify(dirState.data)}`);
            assert.equal(Number(dirState.data.fps), 60, `Expected director_state.fps === 60, got ${JSON.stringify(dirState.data)}`);
            assert.ok(
                dirState.data.transitionMode === 'fade' || dirState.data.transitionMode === 'dissolve',
                `Expected synced transitionMode ('fade'|'dissolve'), got ${dirState.data.transitionMode}`
            );
            assert.equal(dirState.data.audio?.mode, 'mix', `Expected synced audio.mode === 'mix', got ${JSON.stringify(dirState.data.audio)}`);

            await assertCanvasHealthy(programPage, '#stream-canvas', {
                sampleMs: 1200,
                minFps: 18,
                maxFrameGapMs: 180
            });

            assertNoRuntimeErrors({ director: directorPage, camA: camA.page, camB: camB.page, program: programPage });
        });
    });

    it('P5: Match Phase (ET1/ET2/PEN) (F10) × Added Time (F9/F10) × Program/Overlay Sync (F9)', { timeout: 90000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                preset: 'nearEnd2H',
                cameras: [],
                openProgram: true,
                openOverlay: true
            });
            const { matchId, directorPage, programPage, overlayPage } = studio;

            await directorPage.bringToFront();
            await directorPage.click('#ws-tab-events');
            await directorPage.waitForSelector('#added-et1', { visible: true, timeout: 8000 });
            await directorPage.type('#added-et1', '2');
            await directorPage.type('#added-et2', '1');
            await directorPage.eval(() => window.saveAddedTime());

            // 2H -> FT
            await directorPage.click('#phase-btn');
            await confirmUiDialog(directorPage);
            await directorPage.waitForFunction(() => {
                return document.getElementById('match-phase-badge')?.textContent.trim() === 'FULL TIME';
            }, { timeout: 8000 });

            // FT -> ET1
            await directorPage.click('#phase-btn');
            await directorPage.waitForFunction(() => {
                return document.getElementById('match-phase-badge')?.textContent.trim() === 'ET 1ST HALF';
            }, { timeout: 8000 });

            await overlayPage.waitForFunction(() => {
                const added = document.getElementById('sb-added-time');
                const phase = document.getElementById('sb-phase-text');
                return Boolean(added && added.textContent.trim() === "+2'" && phase && phase.textContent.includes('ET'));
            }, { timeout: 10000 });

            // ET1 -> ET HT -> ET2
            await directorPage.click('#phase-btn');
            await directorPage.waitForFunction(() => {
                return document.getElementById('match-phase-badge')?.textContent.trim() === 'ET HALF TIME';
            }, { timeout: 8000 });
            await directorPage.click('#phase-btn');
            await directorPage.waitForFunction(() => {
                return document.getElementById('match-phase-badge')?.textContent.trim() === 'ET 2ND HALF';
            }, { timeout: 8000 });

            await overlayPage.waitForFunction(() => {
                const added = document.getElementById('sb-added-time');
                return Boolean(added && added.textContent.trim() === "+1'");
            }, { timeout: 10000 });

            // ET2 -> PEN (must preserve 120m = 7200s clock, NOT reset to 90m = 5400s!)
            await directorPage.click('#phase-btn');
            await confirmUiDialog(directorPage);
            await directorPage.waitForFunction(() => {
                return document.getElementById('match-phase-badge')?.textContent.trim() === 'PENALTIES';
            }, { timeout: 8000 });

            const matchDocAtPen = harness.firestoreStore.getDoc(`matches/${matchId}`);
            assert.equal(matchDocAtPen.data.status, 'PEN');
            assert.equal(
                matchDocAtPen.data.rawSeconds,
                7200,
                `Expected startPenaltyShootout() after ET2 to preserve 120m (7200s), got ${matchDocAtPen.data.rawSeconds}`
            );

            // Record shootout penalties and confirm Overlay & Program sync
            await directorPage.eval(async () => {
                await window.recordPenalty('A', 'scored');
                await window.recordPenalty('B', 'missed');
            });

            await overlayPage.waitForFunction(() => {
                const pen = document.getElementById('sb-penalties');
                const phase = document.getElementById('sb-phase-text');
                return Boolean(pen && pen.textContent.includes('1 - 0') && phase && phase.textContent.includes('PEN'));
            }, { timeout: 10000 });

            assertNoRuntimeErrors({ director: directorPage, program: programPage, overlay: overlayPage });
        });
    });

    it('P6: Camera Capture Constraints (F2) × Resolution/FPS Selector (F2/F3) × WebRTC Bitrate/Degradation (F3)', { timeout: 90000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const matchId = uniqueMatchId('m-p6');
            harness.seedMatch(matchId, buildMatchFixture('standard'));
            const { page: directorPage, sessionKey } = await harness.openDirectorPage({ matchId });

            // Simulate mobile/Safari browser that rejects frameRate.max on constrained gUM calls
            const gumRejectInitScript = `
                (() => {
                    window.__e2eGumCalls = [];
                    const origGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
                    navigator.mediaDevices.getUserMedia = async (constraints) => {
                        window.__e2eGumCalls.push(JSON.parse(JSON.stringify(constraints || {})));
                        if (constraints && typeof constraints.video === 'object' && constraints.video.frameRate && constraints.video.frameRate.max !== undefined) {
                            const err = new DOMException('Overconstrained frameRate.max', 'OverconstrainedError');
                            err.constraint = 'frameRate';
                            throw err;
                        }
                        return origGum(constraints);
                    };
                })();
            `;

            const cam = await openCustomCameraPage(harness, {
                matchId,
                sessionKey,
                camName: 'FallbackHD',
                initScripts: [gumRejectInitScript],
                autoJoin: true
            });

            const camVideoInfo = await cam.page.waitForFunction(() => {
                const v = document.getElementById('camera-video');
                if (!v || v.readyState < 2 || v.videoWidth <= 0) return null;
                return { width: v.videoWidth, height: v.videoHeight, calls: window.__e2eGumCalls || [] };
            }, { timeout: 20000 });

            assert.ok(
                camVideoInfo.width >= 1280 && camVideoInfo.height >= 720,
                `Expected camera capture fallback to preserve >= 1280x720 HD resolution instead of dropping to 640x480, got ${camVideoInfo.width}x${camVideoInfo.height} (calls: ${JSON.stringify(camVideoInfo.calls)})`
            );

            await directorPage.waitForFunction((id) => {
                return Boolean(document.getElementById('pending-cameras-list')?.innerHTML.includes(id));
            }, { timeout: 15000 }, cam.camId);
            await directorPage.eval((id) => window.approvePendingCamera(id), cam.camId);
            await directorPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
            }, { timeout: 20000 }, cam.camId);
            await directorPage.eval((id) => window.setActiveCamera(id, true), cam.camId);

            const { page: programPage } = await harness.openProgramPage({ matchId, sessionKey });
            await programPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
            }, { timeout: 20000 }, cam.camId);

            await waitForWebRtcFlow(directorPage, { direction: 'inbound', minPeers: 1, minFrames: 5 });
            await waitForWebRtcFlow(programPage, { direction: 'inbound', minPeers: 1, minFrames: 5 });

            // Inspect RFC 4566 b=AS: placement in SDP and degradationPreference on Camera Host
            const rtcInspection = await cam.page.eval(async () => {
                const pcs = (window.__e2ePeerConnections || []).filter((p) => p.connectionState === 'connected');
                const results = [];
                for (const pc of pcs) {
                    const sdp = pc.localDescription?.sdp || '';
                    const videoIdx = sdp.indexOf('m=video ');
                    const nextMediaIdx = videoIdx >= 0 ? sdp.indexOf('\r\nm=', videoIdx + 8) : -1;
                    const videoSection = videoIdx >= 0
                        ? sdp.slice(videoIdx, nextMediaIdx > 0 ? nextMediaIdx : undefined)
                        : '';
                    const lines = videoSection.split('\r\n');
                    const cIdx = lines.findIndex((l) => l.startsWith('c='));
                    const bIdx = lines.findIndex((l) => l.startsWith('b=AS:'));

                    const videoSender = pc.getSenders().find((s) => s.track?.kind === 'video');
                    const params = videoSender?.getParameters ? videoSender.getParameters() : {};
                    results.push({
                        cIdx,
                        bIdx,
                        degradationPreference: params.degradationPreference || ''
                    });
                }
                return results;
            });
            assert.ok(rtcInspection.length >= 1, 'Expected connected RTCPeerConnection on Camera Host');
            for (const item of rtcInspection) {
                if (item.bIdx !== -1 && item.cIdx !== -1) {
                    assert.ok(
                        item.bIdx > item.cIdx,
                        `Expected RFC 4566 b=AS: line (${item.bIdx}) after c=IN line (${item.cIdx})`
                    );
                }
                assert.ok(
                    item.degradationPreference === 'maintain-framerate' || item.degradationPreference === 'balanced',
                    `Expected degradationPreference 'maintain-framerate' or 'balanced', got '${item.degradationPreference}'`
                );
            }

            const progDelta = await measureWebRtcDelta(programPage, { direction: 'inbound', sampleMs: 1500 });
            assert.ok(
                progDelta.streams.some((s) => s.frameWidth >= 1280),
                `Expected Program inbound WebRTC frameWidth >= 1280, got ${JSON.stringify(progDelta.streams)}`
            );

            assertNoRuntimeErrors({ director: directorPage, cam: cam.page, program: programPage });
        });
    });

    it('P7: Camera Kick/Rejoin (F3) × Audio Lock (F9) × Unpin Cleanup (F5)', { timeout: 90000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                cameras: ['Cam A', 'Cam B'],
                pinIndices: [0, 1],
                activeIndex: 1,
                openProgram: false,
                openOverlay: false
            });
            const { matchId, sessionKey, directorPage, cameras } = studio;
            const [camA, camB] = cameras;

            // Lock audio to Cam A
            await directorPage.waitForFunction((id) => {
                const sel = document.getElementById('audio-lock-select');
                return Boolean(sel && Array.from(sel.options).some((o) => o.value === id));
            }, { timeout: 10000 }, camA.camId);
            await directorPage.type('#audio-lock-select', camA.camId);

            // Kick Cam A
            await directorPage.eval((id) => window.rejectOrKickCamera(id), camA.camId);

            await camA.page.waitForFunction(() => {
                const modal = document.getElementById('camera-join-modal');
                return Boolean(modal && window.getComputedStyle(modal).display !== 'none');
            }, { timeout: 15000 });

            // Audio lock must clear kicked Cam A
            const lockAfterKick = await directorPage.eval(() => document.getElementById('audio-lock-select')?.value || '');
            assert.notEqual(lockAfterKick, camA.camId, 'Audio lock must release kicked camera');

            // Rejoin from the SAME Cam A tab (tests sessionStorage lockout fix!)
            await camA.page.type('#fan-cam-label-input', 'Cam A Rejoined');
            await camA.page.click('#btn-start-fan-camera');

            const rejoinedCamId = await camA.page.waitForFunction((mid, oldId) => {
                const cur = sessionStorage.getItem('scorepo_cam_id_' + mid);
                const modalHidden = window.getComputedStyle(document.getElementById('camera-join-modal')).display === 'none';
                return modalHidden && cur && cur !== oldId ? cur : null;
            }, { timeout: 15000 }, matchId, camA.camId);

            const rejoinedDoc = harness.firestoreStore.getDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${rejoinedCamId}`
            );
            assert.equal(rejoinedDoc.exists, true, 'Rejoined camera doc must exist in Firestore');
            assert.equal(rejoinedDoc.data.kicked, false, 'Rejoined camera must not be marked kicked');
            assert.equal(rejoinedDoc.data.approvalStatus, 'pending');

            await directorPage.waitForFunction((id) => {
                return Boolean(document.getElementById('pending-cameras-list')?.innerHTML.includes(id));
            }, { timeout: 15000 }, rejoinedCamId);
            await directorPage.eval((id) => window.approvePendingCamera(id), rejoinedCamId);
            await directorPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
            }, { timeout: 20000 }, rejoinedCamId);

            // Unpin Cam B and verify immediate removal from VAR buffers / pills
            await delay(1800);
            await directorPage.eval((id) => window.togglePinCamera(id), camB.camId);
            await directorPage.waitForFunction((id) => {
                return !document.getElementById(`cam-tile-${id}`)?.classList.contains('is-pinned');
            }, { timeout: 8000 }, camB.camId);

            await directorPage.click('#btn-var-review');
            await directorPage.waitForSelector('#var-review-modal', { visible: true, timeout: 8000 });
            const pillsAfterUnpin = await directorPage.eval(() => {
                return Array.from(document.querySelectorAll('#var-angle-pills button')).map((b) => ({
                    text: b.textContent.trim(),
                    onclick: b.getAttribute('onclick') || ''
                }));
            });
            assert.equal(
                pillsAfterUnpin.some((p) => p.onclick.includes(camB.camId) || p.text.includes('Cam B')),
                false,
                `Expected unpinned Cam B to be immediately purged from VAR sources, got ${JSON.stringify(pillsAfterUnpin)}`
            );
            await directorPage.eval(() => window.closeVarReviewModal());

            assertNoRuntimeErrors({ director: directorPage, camA: camA.page, camB: camB.page });
        });
    });

    it('P8: Mid-Replay Program Join (F7) × Instant Replay Auto-Exit (F7) × Live Alert Deduplication (F9)', { timeout: 90000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                cameras: ['Cam A', 'Cam B'],
                pinIndices: [0],
                activeIndex: 0,
                openProgram: false,
                openOverlay: true
            });
            const { matchId, sessionKey, directorPage, cameras, overlayPage } = studio;
            const [camA, camB] = cameras;

            await delay(3000);

            // Start Instant Replay while Program is NOT open yet
            await directorPage.eval(() => window.setActiveCamera('cam_var_replay'));
            await directorPage.waitForFunction(() => {
                return (document.getElementById('program-tally-label')?.textContent || '').includes('REPLAY');
            }, { timeout: 8000 });

            // Open Program View MID-REPLAY
            const { page: programPage } = await harness.openProgramPage({ matchId, sessionKey });

            // Score a Goal via Quick-Mark while Program & Overlay are listening
            await directorPage.eval(() => {
                const toggle = document.getElementById('quick-stats-toggle');
                if (toggle && !toggle.checked) {
                    toggle.checked = true;
                    toggle.dispatchEvent(new Event('change', { bubbles: true }));
                }
                return window.changeStat('A', 'goals', 1);
            });

            await overlayPage.waitForFunction(() => {
                return document.getElementById('sb-score-a')?.textContent.trim() === '1' &&
                    document.querySelectorAll('#event-alerts .event-banner.event-goal').length >= 1;
            }, { timeout: 10000 });

            const goalCounts = await Promise.all([
                programPage.eval(() => document.querySelectorAll('#event-alerts .event-banner.event-goal').length),
                overlayPage.eval(() => document.querySelectorAll('#event-alerts .event-banner.event-goal').length)
            ]);
            assert.equal(goalCounts[0], 1, `Expected deduplicated Goal alert (count === 1) in Program View, got ${goalCounts[0]}`);
            assert.equal(goalCounts[1], 1, `Expected Goal alert (count === 1) in Overlay View, got ${goalCounts[1]}`);

            // Wait for Instant Replay auto-exit and verify BOTH Director & Program return live to Cam A (not Standby!)
            await directorPage.waitForFunction(() => {
                const activeLbl = document.getElementById('program-active-name')?.textContent || '';
                const tally = document.getElementById('program-tally-label')?.textContent || '';
                return activeLbl.includes('Cam A') && !tally.includes('REPLAY');
            }, { timeout: 20000, interval: 200 });

            await programPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
            }, { timeout: 15000 }, camA.camId);

            const dirStateFinal = harness.firestoreStore.getDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`
            );
            assert.equal(dirStateFinal.data.activeCamId, camA.camId, 'Program/Director must auto-return to Cam A rather than Standby');
            await assertCanvasHealthy(programPage, '#stream-canvas', { sampleMs: 800, minFps: 15, maxFrameGapMs: 200 });

            assertNoRuntimeErrors({ director: directorPage, camA: camA.page, camB: camB.page, program: programPage, overlay: overlayPage });
        });
    });

    it('P9: VAR Multi-Cam Zoom/Pan (F8) × Write-Storm Rate Limit (F6/F8) × Program Sync (F8/F9)', { timeout: 90000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                cameras: ['Cam A', 'Cam B'],
                pinIndices: [0, 1],
                activeIndex: 0,
                openProgram: true,
                openOverlay: false
            });
            const { matchId, sessionKey, directorPage, cameras, programPage } = studio;

            await delay(4000);
            const bcObserver = await createBroadcastObserver(harness, matchId);

            try {
                await directorPage.bringToFront();
                await directorPage.click('#btn-var-review');
                await directorPage.waitForSelector('#var-review-modal', { visible: true, timeout: 10000 });
                const scrubMax = await directorPage.waitForFunction(() => {
                    const s = document.getElementById('var-scrubber');
                    return s && Number(s.max) >= 5 ? Number(s.max) : null;
                }, { timeout: 10000 });

                await directorPage.click('#var-live-toggle-btn');
                await directorPage.waitForFunction(() => {
                    return (document.getElementById('var-live-toggle-btn')?.textContent || '').includes('VAR ON AIR');
                }, { timeout: 8000 });
                await directorPage.click('.var-zoom-btn[data-zoom="3"]');

                // Perform pointer drag pan across #var-replay-canvas
                const canvasCenter = await directorPage.eval(() => {
                    const rect = document.getElementById('var-replay-canvas').getBoundingClientRect();
                    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
                });
                await directorPage.session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: canvasCenter.x, y: canvasCenter.y });
                await directorPage.session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: canvasCenter.x, y: canvasCenter.y, button: 'left', clickCount: 1 });
                await directorPage.session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: canvasCenter.x + 60, y: canvasCenter.y - 30 });
                await directorPage.session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: canvasCenter.x + 60, y: canvasCenter.y - 30, button: 'left', clickCount: 1 });

                await bcObserver.clear();

                const dirStatePrefix = `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`;
                const writeStats = await measureFirestoreWrites(
                    harness.firestoreStore,
                    { docPrefix: dirStatePrefix, resetBefore: true },
                    async () => {
                        for (let i = 0; i < 15; i++) {
                            const targetVal = Math.min(scrubMax, Math.floor((i / 14) * scrubMax));
                            await directorPage.eval((val) => {
                                const s = document.getElementById('var-scrubber');
                                if (s) s.value = String(val);
                                window.scrubVarFrame(val);
                            }, targetVal);
                            await delay(90);
                        }
                    }
                );

                const bcMessages = await bcObserver.getMessages();
                assert.ok(bcMessages.length >= 5, `Expected BroadcastChannel VAR updates during scrub, got ${bcMessages.length}`);
                assert.ok(
                    writeStats.prefixWrites <= 15,
                    `Expected Firestore director_state writes during rapid 1.5s scrub to be throttled (<= 15), got ${writeStats.prefixWrites}`
                );

                const progSig = await sampleCanvasSignature(programPage, '#stream-canvas');
                assert.equal(progSig.nonBlank, true, 'Program canvas must remain non-blank during zoomed/panned VAR');
                assert.equal(progSig.nonUniform, true, 'Program canvas must remain non-uniform during zoomed/panned VAR');

                await directorPage.eval(() => window.closeVarReviewModal());
                assertNoRuntimeErrors({
                    director: directorPage,
                    camA: cameras[0].page,
                    camB: cameras[1].page,
                    program: programPage
                });
            } finally {
                await bcObserver.close();
            }
        });
    });

    it('P10: Overlay Hotkey Guards (F10) × Input Focus × Modal Contrast & Escape (F10)', { timeout: 90000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                preset: 'withEvents',
                cameras: [],
                openProgram: false,
                openOverlay: true
            });
            const { matchId, sessionKey, directorPage, overlayPage } = studio;

            // Open Camera Join page (same broadcast_overlay.html keydown handler) to test focused input guard
            const camJoin = await harness.openCameraPage({ matchId, sessionKey, autoJoin: false });
            await camJoin.page.waitForSelector('#fan-cam-label-input', { visible: true, timeout: 10000 });
            await camJoin.page.eval(() => {
                const inp = document.getElementById('fan-cam-label-input');
                inp.value = '';
                inp.focus();
            });
            await camJoin.page.pressKey('h');
            await camJoin.page.pressKey('f');

            const camInputState = await camJoin.page.eval(() => ({
                value: document.getElementById('fan-cam-label-input')?.value || '',
                hudDisplay: document.getElementById('operator-hud')?.style.display || '',
                isFs: Boolean(document.fullscreenElement)
            }));
            assert.equal(camInputState.value, 'hf', 'Focused input must receive h and f characters');
            assert.notEqual(camInputState.hudDisplay, 'flex', 'Pressing h inside focused input must not toggle #operator-hud');
            assert.equal(camInputState.isFs, false, 'Pressing f inside focused input must not trigger fullscreen');

            // Also verify pressing 'h' on Overlay body DOES toggle #operator-hud
            await overlayPage.eval(() => {
                if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
                document.body.focus();
            });
            await overlayPage.pressKey('h');
            const hudHiddenAfterH = await overlayPage.eval(() => {
                return window.getComputedStyle(document.getElementById('operator-hud')).display === 'none';
            });
            assert.equal(hudHiddenAfterH, true, 'Pressing h on unfocused Overlay body must hide #operator-hud');
            await overlayPage.pressKey('h');

            // Verify Recall modal dark-mode contrast + Escape close
            await directorPage.eval(() => {
                const q = document.getElementById('quick-stats-toggle');
                if (q && q.checked) { q.checked = false; q.dispatchEvent(new Event('change', { bubbles: true })); }
                return window.changeStat('A', 'goals', -1);
            });
            await directorPage.waitForSelector('#recall-modal', { visible: true, timeout: 8000 });
            const recallContrast = await directorPage.eval(() => {
                const item = document.querySelector('#recall-events-list label');
                if (!item) return null;
                const cs = window.getComputedStyle(item);
                const span = item.querySelector('span');
                const textCs = span ? window.getComputedStyle(span) : cs;
                return { bg: cs.backgroundColor, color: textCs.color };
            });
            assert.ok(recallContrast, 'Expected recall event row in #recall-events-list');
            assert.notEqual(
                recallContrast.bg,
                'rgb(249, 249, 249)',
                `Expected dark-mode contrast in #recall-events-list instead of hardcoded #f9f9f9 (${JSON.stringify(recallContrast)})`
            );

            await directorPage.pressKey('Escape');
            await directorPage.waitForFunction(() => {
                return window.getComputedStyle(document.getElementById('recall-modal')).display === 'none';
            }, { timeout: 5000 });

            // Verify Edit Events modal dark-mode contrast + Escape close
            await directorPage.eval(() => window.openEditEventsModal());
            await directorPage.waitForSelector('#edit-events-modal', { visible: true, timeout: 8000 });
            const editContrast = await directorPage.eval(() => {
                const heading = document.querySelector('#edit-events-container h4');
                const card = document.querySelector('#edit-events-container > div');
                return {
                    headingColor: heading ? window.getComputedStyle(heading).color : '',
                    cardBg: card ? window.getComputedStyle(card).backgroundColor : ''
                };
            });
            assert.notEqual(
                editContrast.cardBg,
                'rgb(249, 249, 249)',
                `Expected dark-mode card background in #edit-events-container instead of #f9f9f9 (${JSON.stringify(editContrast)})`
            );
            assert.notEqual(
                editContrast.headingColor,
                'rgb(44, 62, 80)',
                `Expected legible heading color in #edit-events-container instead of dark #2c3e50 (${JSON.stringify(editContrast)})`
            );

            await directorPage.pressKey('Escape');
            await directorPage.waitForFunction(() => {
                return window.getComputedStyle(document.getElementById('edit-events-modal')).display === 'none';
            }, { timeout: 5000 });

            assertNoRuntimeErrors({ director: directorPage, overlay: overlayPage, camJoin: camJoin.page });
        });
    });

    it('P11: XSS Escaping (F10) × Live Alerts & Match Sync (F9) × Penalty/Edit Modals (F10)', { timeout: 90000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const xssPayload = '<img src=x onerror="window.__xss=(window.__xss||0)+1">';
            const studio = await setupBroadcastStudio(harness, {
                preset: 'withEvents',
                overrides: {
                    tournamentName: `Cup ${xssPayload}`,
                    teamA: { id: 'team-xss-a', name: `Alpha ${xssPayload}`, shortName: 'ALX', logo: '' },
                    stats: {
                        A: {
                            scorers: [{ name: `Striker ${xssPayload}`, minute: '10', assist: 'None' }],
                            goals: [{ name: `Striker ${xssPayload}`, minute: '10', assist: 'None' }]
                        }
                    },
                    penaltyOrder: {
                        A: [`Taker ${xssPayload}`],
                        B: ['Blue Player 1']
                    }
                },
                cameras: [],
                openProgram: true,
                openOverlay: true
            });
            const { directorPage, programPage, overlayPage } = studio;

            // Open Edit Events, Recall, and Penalty Order modals on Director
            await directorPage.eval(() => window.openEditEventsModal());
            await directorPage.waitForSelector('#edit-events-modal', { visible: true, timeout: 8000 });
            await directorPage.eval(() => { document.getElementById('edit-events-modal').style.display = 'none'; });

            await directorPage.eval(() => {
                const q = document.getElementById('quick-stats-toggle');
                if (q && q.checked) { q.checked = false; q.dispatchEvent(new Event('change', { bubbles: true })); }
                return window.changeStat('A', 'goals', -1);
            });
            await directorPage.waitForSelector('#recall-modal', { visible: true, timeout: 8000 });
            const recallText = await directorPage.eval(() => document.getElementById('recall-events-list')?.textContent || '');
            assert.ok(recallText.includes('<img'), 'Expected XSS payload to render safely as literal text in recall modal');
            await directorPage.eval(() => { document.getElementById('recall-modal').style.display = 'none'; });

            // Trigger custom alert containing XSS payload
            await directorPage.eval(() => window.sendCustomAlert());
            await confirmUiDialog(directorPage, { inputText: `Alert ${xssPayload}` });
            await overlayPage.waitForFunction(() => {
                return document.querySelectorAll('#event-alerts .event-banner').length >= 1;
            }, { timeout: 8000 });

            // Open raw match picker (no ?id=) to test showMatchPicker() escaping
            const pickerPage = await harness.openRawPage({ pathWithQuery: '/broadcast_overlay.html?mode=overlay', authUser: null });
            await pickerPage.waitForFunction(() => {
                return document.querySelectorAll('#picker-matches-list .modal-item').length >= 1;
            }, { timeout: 10000 });

            for (const [label, page] of [
                ['director', directorPage],
                ['program', programPage],
                ['overlay', overlayPage],
                ['picker', pickerPage]
            ]) {
                const xssCount = await page.eval(() => window.__xss || 0);
                assert.equal(xssCount, 0, `XSS payload executed on ${label}! window.__xss=${xssCount}`);
            }

            assertNoRuntimeErrors({ director: directorPage, program: programPage, overlay: overlayPage, picker: pickerPage });
        });
    });

    it('P12: QR/Links Pane Stability (F10) × Live Match Snapshot Updates (F9) × Session Rotation (F3)', { timeout: 90000 }, async (t) => {
        await withStudioHarness(t, { target: TARGET }, async (harness) => {
            const studio = await setupBroadcastStudio(harness, {
                cameras: ['Cam 1'],
                pinIndices: [],
                activeIndex: 0,
                view: 'links',
                openProgram: false,
                openOverlay: false
            });
            const { matchId, sessionKey, directorPage, cameras } = studio;
            const cam1 = cameras[0];

            await directorPage.waitForSelector('#ctrl-cam-secret-url', { visible: true, timeout: 10000 });
            const initialUrl = await directorPage.waitForFunction(() => {
                const inp = document.getElementById('ctrl-cam-secret-url');
                const qr = document.getElementById('ctrl-cam-qr-box');
                return inp && inp.value.includes('key=') && qr && qr.children.length > 0 ? inp.value : null;
            }, { timeout: 10000 });

            // Tag current QR child node identity & focus secret URL input
            await directorPage.eval(() => {
                const qrChild = document.getElementById('ctrl-cam-qr-box')?.firstElementChild;
                if (qrChild) qrChild.__e2eQrNodeStable = true;
                const inp = document.getElementById('ctrl-cam-secret-url');
                if (inp) {
                    inp.focus();
                    inp.setSelectionRange(0, 8);
                }
            });

            // Trigger 3 rapid match snapshot updates via Firestore
            harness.firestoreStore.updateDoc(`matches/${matchId}`, { scoreA: 1 });
            harness.firestoreStore.updateDoc(`matches/${matchId}`, { scoreA: 2 });
            harness.firestoreStore.updateDoc(`matches/${matchId}`, { 'stats.A.shots': 5 });

            await directorPage.waitForFunction(() => {
                return document.getElementById('scoreA')?.textContent.trim() === '2';
            }, { timeout: 8000 });

            const stability = await directorPage.eval(() => {
                const qrChild = document.getElementById('ctrl-cam-qr-box')?.firstElementChild;
                const inp = document.getElementById('ctrl-cam-secret-url');
                return {
                    qrPreserved: Boolean(qrChild && qrChild.__e2eQrNodeStable),
                    urlFocused: document.activeElement === inp,
                    selStart: inp?.selectionStart ?? -1,
                    selEnd: inp?.selectionEnd ?? -1
                };
            });
            assert.equal(stability.qrPreserved, true, 'Normal match snapshot updates must NOT wipe/rebuild #ctrl-cam-qr-box DOM');
            assert.equal(stability.urlFocused, true, 'Normal match snapshot updates must NOT steal focus from #ctrl-cam-secret-url');

            // Rotate session link and confirm old camera disconnects cleanly
            await directorPage.eval(() => window.rotateMatchCameraLink());
            await confirmUiDialog(directorPage);

            const rotatedUrl = await directorPage.waitForFunction((prev) => {
                const inp = document.getElementById('ctrl-cam-secret-url');
                return inp && inp.value.includes('key=') && inp.value !== prev ? inp.value : null;
            }, { timeout: 10000 }, initialUrl);

            const privDoc = harness.firestoreStore.getDoc(`matches/${matchId}/private/broadcast`);
            assert.notEqual(privDoc.data.cameraKey, sessionKey, 'Expected private/broadcast.cameraKey to rotate');
            assert.ok(rotatedUrl.includes(privDoc.data.cameraKey), 'Rotated camera URL must contain new sessionKey');

            assertNoRuntimeErrors({ director: directorPage, cam1: cam1.page });
        });
    });
});
