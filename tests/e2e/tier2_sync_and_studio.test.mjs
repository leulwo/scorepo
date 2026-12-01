import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_ORGANIZER, launchStudioHarness } from './lib/studio_harness.mjs';

const TARGET = process.env.E2E_TARGET || 'dev';

describe('ScorePo Tier 2 — F9 & F10 Sync, Audio, Match Logic & Studio Audit Cases', () => {
    // =========================================================================
    // F9: Cross-View Studio <-> Program/Overlay Sync & Audio (7 tests)
    // =========================================================================

    it('[F9-T2-01] Director -> Program/Overlay syncs scorebugPos, transitionMode, resolution, fps & rejects invalid payloads', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f9-sync-vals';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            const { page: ovPage } = await harness.openOverlayPage({ matchId, pos: 'top-left', hud: true });

            await dirPage.eval(() => {
                window.cycleScorebugPosition();
                window.setTransitionMode('dissolve');
                window.setDirectorResolution('1080p');
                window.setDirectorFrameRate(24);
            });

            // Verify Overlay synced scorebug position (top-left -> top-center)
            await ovPage.waitForFunction(() => document.getElementById('scorebug')?.classList.contains('pos-top-center'), { timeout: 6000 });

            // Verify Program synced resolution (1920x1080)
            await progPage.waitForFunction(() => {
                const c = document.getElementById('stream-canvas');
                return c && c.width === 1920 && c.height === 1080;
            }, { timeout: 6000 });

            // Verify director_state reflects canonical synced fields
            const stateDoc = harness.firestoreStore.getDoc(`matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`);
            assert.equal(stateDoc.exists, true);
            assert.ok(stateDoc.data.scorebugPos === 1 || stateDoc.data.scorebugPos === 'top-center');
            assert.equal(stateDoc.data.transitionMode, 'dissolve');
            assert.equal(stateDoc.data.resolution, '1080p');
            assert.equal(stateDoc.data.fps, 24);

            // Inject out-of-range / invalid payloads into director_state
            harness.firestoreStore.setDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`,
                { scorebugPos: 99, transitionMode: 'wipe', resolution: '8k', fps: 0, updatedAt: Date.now() },
                { merge: true }
            );
            await new Promise((r) => setTimeout(r, 300));
            harness.firestoreStore.setDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`,
                { scorebugPos: -5, transitionMode: 'invalid', resolution: '144p', fps: -10, updatedAt: Date.now() + 1 },
                { merge: true }
            );
            await new Promise((r) => setTimeout(r, 300));

            await progPage.bringToFront();
            const progCanvas = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 400 });
            assert.ok(progCanvas.width >= 854 && progCanvas.height >= 480);
            assert.equal(progCanvas.nonBlank, true);
            assert.ok(progCanvas.rafFps > 0);

            const ovValid = await ovPage.eval(() => {
                const sb = document.getElementById('scorebug');
                return sb && window.getComputedStyle(sb).display !== 'none';
            });
            assert.equal(ovValid, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(progPage.getPageErrors(), []);
            assert.deepEqual(ovPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F9-T2-02] Audio mode sync (lock/mix/mute), kicked lockedCamId fallback & mix gain clamping', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f9-audio';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { camId: cam1 } = await harness.openCameraPage({ matchId, sessionKey, camName: 'AudioCam', autoJoin: true });
            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, cam1);
            await dirPage.eval((id) => window.approvePendingCamera(id), cam1);
            await dirPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return v && v.readyState >= 2;
            }, { timeout: 20000 }, cam1);

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            await dirPage.bringToFront();
            await dirPage.eval((id) => window.setActiveCamera(id), cam1);
            await dirPage.eval((id) => window.lockAudioToCamera(id), cam1);

            const statePath = `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`;
            await dirPage.waitForFunction(() => true, { timeout: 500 });
            await new Promise((r) => setTimeout(r, 250));
            const lockedDoc = harness.firestoreStore.getDoc(statePath);
            assert.ok(
                lockedDoc.data?.audio?.mode === 'lock' || lockedDoc.data?.audio?.mode === 'locked',
                `Expected director_state.audio.mode to be lock/locked, got ${JSON.stringify(lockedDoc.data?.audio)}`
            );
            assert.equal(lockedDoc.data?.audio?.lockedCamId, cam1);

            // Kick locked camera -> #audio-lock-select drops cam1 cleanly
            await dirPage.eval((id) => window.rejectOrKickCamera(id), cam1);
            await dirPage.waitForFunction((id) => {
                const opts = Array.from(document.getElementById('audio-lock-select')?.options || []).map((o) => o.value);
                return !opts.includes(id);
            }, { timeout: 6000 }, cam1);

            // Mix mode with out-of-range slider values -> gains clamped [0, 1]
            await dirPage.eval(() => {
                window.setAudioMode('mix');
                const camInp = document.getElementById('mix-cam-vol');
                const micInp = document.getElementById('mix-mic-vol');
                const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                // Bypass range min/max via attribute removal to simulate out-of-range input
                camInp.removeAttribute('min');
                camInp.removeAttribute('max');
                micInp.removeAttribute('min');
                micInp.removeAttribute('max');
                setVal.call(camInp, '-20');
                setVal.call(micInp, '250');
                window.updateAudioMixVolumes();
            });
            await new Promise((r) => setTimeout(r, 250));

            const mixDoc = harness.firestoreStore.getDoc(statePath);
            assert.equal(mixDoc.data?.audio?.mode, 'mix');
            assert.ok(mixDoc.data?.audio?.camMixGain >= 0 && mixDoc.data?.audio?.camMixGain <= 1, `camMixGain out of [0,1]: ${mixDoc.data?.audio?.camMixGain}`);
            assert.ok(mixDoc.data?.audio?.micGain >= 0 && mixDoc.data?.audio?.micGain <= 1, `micGain out of [0,1]: ${mixDoc.data?.audio?.micGain}`);

            // Mute mode sync
            await dirPage.eval(() => window.setAudioMode('mute'));
            await new Promise((r) => setTimeout(r, 250));
            const muteDoc = harness.firestoreStore.getDoc(statePath);
            assert.equal(muteDoc.data?.audio?.mode, 'mute');

            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(progPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F9-T2-03] Local cam_screenshare track.onended cleans up tile/state and Program handles local source gracefully', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f9-screenshare';
        harness.seedMatch(matchId);
        try {
            const screenShareMock = `(() => {
                if (!navigator.mediaDevices) navigator.mediaDevices = {};
                navigator.mediaDevices.getDisplayMedia = async () => {
                    const c = document.createElement('canvas');
                    c.width = 640; c.height = 360;
                    const ctx = c.getContext('2d');
                    ctx.fillStyle = '#0ea5e9';
                    ctx.fillRect(0, 0, 640, 360);
                    const stream = c.captureStream(30);
                    window.__stopMockScreenShare = () => {
                        stream.getTracks().forEach((t) => {
                            t.stop();
                            t.dispatchEvent(new Event('ended'));
                        });
                    };
                    return stream;
                };
            })();`;

            const dirPage = await harness.openRawPage({
                pathWithQuery: `/admin_tracker.html?id=${matchId}`,
                authUser: DEFAULT_ORGANIZER,
                initScripts: [screenShareMock]
            });
            await dirPage.waitForSelector('#main-ui', { visible: true, timeout: 20000 });
            const sessionKey = await dirPage.waitForFunction(() => {
                const inp = document.getElementById('ctrl-cam-secret-url')?.value || '';
                const m = inp.match(/[?&]key=([^&]+)/);
                return m ? decodeURIComponent(m[1]) : null;
            }, { timeout: 15000 });

            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });

            await dirPage.bringToFront();
            await dirPage.eval(() => window.addLocalScreenShare());
            await dirPage.waitForSelector('#cam-tile-cam_screenshare', { timeout: 6000 });
            await dirPage.eval(() => window.setActiveCamera('cam_screenshare', true));
            await new Promise((r) => setTimeout(r, 400));

            await progPage.bringToFront();
            const progCanvas = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 300 });
            assert.equal(progCanvas.nonBlank, true);

            // End screen share track -> tile must auto-remove and activeCamId clear cleanly
            await dirPage.eval(() => window.__stopMockScreenShare());
            await dirPage.waitForFunction(() => {
                const tile = document.getElementById('cam-tile-cam_screenshare');
                const tally = document.getElementById('program-tally-label')?.textContent?.trim();
                return !tile && tally === 'STANDBY';
            }, { timeout: 6000 });

            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(progPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F9-T2-04] Goal alert deduplication in mode=program & live alert delivery to mode=overlay', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f9-alerts-dedup';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            const { page: ovPage } = await harness.openOverlayPage({ matchId });

            await dirPage.eval(() => {
                const t = document.getElementById('quick-stats-toggle');
                if (t && !t.checked) t.click();
            });

            // Trigger Goal via Quick-Mark Stats (updates scoreA + emits director_state.liveAlert)
            await dirPage.eval(() => window.changeStat('A', 'goals', 1));

            await ovPage.waitForFunction(() => document.querySelectorAll('#event-alerts .event-banner.event-goal').length >= 1, { timeout: 6000 });
            await new Promise((r) => setTimeout(r, 600));

            const ovGoalCount = await ovPage.eval(() => document.querySelectorAll('#event-alerts .event-banner.event-goal').length);
            const progGoalCount = await progPage.eval(() => document.querySelectorAll('#event-alerts .event-banner.event-goal').length);
            assert.equal(ovGoalCount, 1, `Expected exactly 1 Goal alert on Overlay (no duplicate), got ${ovGoalCount}`);
            assert.equal(progGoalCount, 1, `Expected exactly 1 Goal alert on Program (no duplicate), got ${progGoalCount}`);

            // Custom liveAlert pushed via director_state must deliver to mode=overlay too
            harness.firestoreStore.setDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`,
                {
                    liveAlert: {
                        id: 'al_var_check_custom_1',
                        type: 'custom',
                        teamName: 'Premier Cup',
                        detail: 'VAR CHECK',
                        minute: "12'"
                    },
                    updatedAt: Date.now()
                },
                { merge: true }
            );

            const customText = await ovPage.waitForFunction(() => {
                const el = document.querySelector('#event-alerts .event-banner.event-custom');
                return el ? el.textContent : null;
            }, { timeout: 6000 });
            assert.match(customText, /VAR CHECK/);

            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(progPage.getPageErrors(), []);
            assert.deepEqual(ovPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F9-T2-05] Alert text length boundaries (200-char detail & 120-char teamName) do not overflow Overlay or Program canvas', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f9-alert-bounds';
        harness.seedMatch(matchId);
        try {
            const { sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            const { page: ovPage } = await harness.openOverlayPage({ matchId });

            const longDetail = 'A'.repeat(200);
            const longTeam = 'B'.repeat(120);
            harness.firestoreStore.setDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`,
                {
                    liveAlert: {
                        id: 'al_long_boundary_1',
                        type: 'custom',
                        teamName: longTeam,
                        detail: longDetail,
                        minute: "88'"
                    },
                    updatedAt: Date.now()
                },
                { merge: true }
            );

            await ovPage.waitForSelector('#event-alerts .event-banner.event-custom', { visible: true, timeout: 6000 });
            const ovLayout = await ovPage.eval(() => {
                const banner = document.querySelector('#event-alerts .event-banner.event-custom');
                return {
                    bannerWidth: banner ? banner.getBoundingClientRect().width : 0,
                    scrollWidth: document.documentElement.scrollWidth,
                    innerWidth: window.innerWidth
                };
            });
            assert.ok(ovLayout.bannerWidth <= 520, `Expected Overlay alert banner width <= 520px, got ${ovLayout.bannerWidth}`);
            assert.ok(ovLayout.scrollWidth <= ovLayout.innerWidth, `Expected no horizontal overflow (${ovLayout.scrollWidth} > ${ovLayout.innerWidth})`);

            // On Program 1280x720 canvas, alert box ends at virtual x=520 -> scaled x=347px. Sample x=375..580 at alert y=645..678.
            await new Promise((r) => setTimeout(r, 500));
            const progLeakPixels = await progPage.eval(() => {
                const c = document.getElementById('stream-canvas');
                const ctx = c?.getContext('2d');
                if (!ctx) return -1;
                const d = ctx.getImageData(375, 645, 200, 34).data;
                let bright = 0;
                for (let i = 0; i < d.length; i += 4) {
                    if (d[i] > 100 || d[i + 1] > 100 || d[i + 2] > 100) bright++;
                }
                return bright;
            });
            assert.equal(progLeakPixels, 0, `Expected zero alert text pixel overflow past alert box on Program canvas, found ${progLeakPixels} bright pixels`);
            assert.deepEqual(progPage.getPageErrors(), []);
            assert.deepEqual(ovPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F9-T2-06] Red-card pips boundary (0, 1, 2, 4 red cards) sync to Overlay DOM and Program canvas scorebug', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f9-red-pips';
        harness.seedMatch(matchId, {
            stats: {
                A: { scorers: [], goals: 0, yellows: [], reds: [], shots: 0, shotsOnTarget: 0, possession: 50, fouls: 0, corners: 0 },
                B: { scorers: [], goals: 0, yellows: [], reds: [], shots: 0, shotsOnTarget: 0, possession: 50, fouls: 0, corners: 0 }
            }
        });
        try {
            const { sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            const { page: ovPage } = await harness.openOverlayPage({ matchId });

            const countOvReds = () => ovPage.eval(() => document.querySelectorAll('#sb-reds-a .sb-red-card').length);
            const countProgRedPixels = () => progPage.eval(() => {
                const c = document.getElementById('stream-canvas');
                const ctx = c?.getContext('2d');
                if (!ctx) return 0;
                // Sample scorebug top-left region (scaled 1280x720) for red-card pip color
                const d = ctx.getImageData(45, 36, 175, 48).data;
                let reds = 0;
                for (let i = 0; i < d.length; i += 4) {
                    if (d[i] > 180 && d[i + 1] < 80 && d[i + 2] < 80) reds++;
                }
                return reds;
            });

            assert.equal(await countOvReds(), 0);
            const redPx0 = await countProgRedPixels();

            harness.firestoreStore.updateDoc(`matches/${matchId}`, {
                'stats.A.reds': [{ name: 'P1', minute: 10 }]
            });
            await ovPage.waitForFunction(() => document.querySelectorAll('#sb-reds-a .sb-red-card').length === 1, { timeout: 5000 });

            harness.firestoreStore.updateDoc(`matches/${matchId}`, {
                'stats.A.reds': [{ name: 'P1', minute: 10 }, { name: 'P2', minute: 22 }]
            });
            await ovPage.waitForFunction(() => document.querySelectorAll('#sb-reds-a .sb-red-card').length === 2, { timeout: 5000 });
            await new Promise((r) => setTimeout(r, 250));
            const redPx2 = await countProgRedPixels();
            assert.ok(redPx2 > redPx0 + 20, `Expected Program scorebug canvas to render red-card pips (0 cards: ${redPx0} red px, 2 cards: ${redPx2} red px)`);

            harness.firestoreStore.updateDoc(`matches/${matchId}`, {
                'stats.A.reds': [
                    { name: 'P1', minute: 10 },
                    { name: 'P2', minute: 22 },
                    { name: 'P3', minute: 35 },
                    { name: 'P4', minute: 44 }
                ]
            });
            await ovPage.waitForFunction(() => document.querySelectorAll('#sb-reds-a .sb-red-card').length >= 3, { timeout: 5000 });

            assert.deepEqual(progPage.getPageErrors(), []);
            assert.deepEqual(ovPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F9-T2-07] ET1, ET2, ET HT, PEN phase labels & added time edge values render accurately on Overlay & Program', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f9-et-pen';
        harness.seedMatch(matchId, {
            tournamentTypeKey: 'knockout',
            settingsSnapshot: { halfDuration: 45, extraTime: true, penalties: true },
            status: 'ET1',
            rawSeconds: 5700,
            addedTime: { firstHalf: 1, secondHalf: 2, etFirstHalf: 3, etSecondHalf: 0 }
        });
        try {
            const { sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            const { page: ovPage } = await harness.openOverlayPage({ matchId });

            // ET1 with +3' added time
            const et1State = await ovPage.waitForFunction(() => {
                const add = document.getElementById('sb-added-time');
                const phase = document.getElementById('sb-phase-text');
                if (!add || window.getComputedStyle(add).display === 'none') return null;
                return { added: add.textContent.trim(), phase: phase?.textContent?.trim() || '' };
            }, { timeout: 5000 });
            assert.equal(et1State.added, "+3'");
            assert.match(et1State.phase, /ET/i);

            // ET HT -> badge must distinguish ET HT from regular HT, added time hidden
            harness.firestoreStore.updateDoc(`matches/${matchId}`, { status: 'ET HT' });
            const etHtState = await ovPage.waitForFunction(() => {
                const badge = document.getElementById('sb-live-badge')?.textContent?.trim() || '';
                const addDisp = window.getComputedStyle(document.getElementById('sb-added-time')).display;
                return badge.includes('ET') && addDisp === 'none' ? { badge, addDisp } : null;
            }, { timeout: 5000 });
            assert.match(etHtState.badge, /ET/i);
            assert.equal(etHtState.addDisp, 'none');

            // ET2 with 0 -> hidden, then +2' -> visible
            harness.firestoreStore.updateDoc(`matches/${matchId}`, { status: 'ET2' });
            await new Promise((r) => setTimeout(r, 200));
            const et2Zero = await ovPage.eval(() => window.getComputedStyle(document.getElementById('sb-added-time')).display);
            assert.equal(et2Zero, 'none');

            harness.firestoreStore.updateDoc(`matches/${matchId}`, { 'addedTime.etSecondHalf': 2 });
            const et2Plus = await ovPage.waitForFunction(() => {
                const el = document.getElementById('sb-added-time');
                return el && window.getComputedStyle(el).display !== 'none' ? el.textContent.trim() : null;
            }, { timeout: 5000 });
            assert.equal(et2Plus, "+2'");

            // PEN phase with penalty score 4-3
            harness.firestoreStore.updateDoc(`matches/${matchId}`, { status: 'PEN', penalties: { A: 4, B: 3 } });
            const penState = await ovPage.waitForFunction(() => {
                const pen = document.getElementById('sb-penalties');
                const phase = document.getElementById('sb-phase-text')?.textContent?.trim() || '';
                const badge = document.getElementById('sb-live-badge')?.textContent?.trim() || '';
                if (!pen || window.getComputedStyle(pen).display === 'none') return null;
                return { penText: pen.textContent.trim(), combined: `${badge} ${phase}` };
            }, { timeout: 5000 });
            assert.match(penState.penText, /4\s*-\s*3/);
            assert.match(penState.combined, /PEN/i);

            await progPage.bringToFront();
            const progCanvas = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 300 });
            assert.equal(progCanvas.nonBlank, true);
            assert.deepEqual(progPage.getPageErrors(), []);
            assert.deepEqual(ovPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    // =========================================================================
    // F10: Studio UI, Match Logic & Security Audit Fixes (7 tests)
    // =========================================================================

    it('[F10-T2-01] startPenaltyShootout() ET2->PEN preserves 120:00 clock & checkAddedTimePrompt() triggers on 1H boundary', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchIdA = 'm-f10-pen-clock';
        harness.seedMatch(matchIdA, {
            tournamentTypeKey: 'knockout',
            settingsSnapshot: { halfDuration: 45, extraTime: true, penalties: true },
            status: 'ET2',
            scoreA: 1,
            scoreB: 1,
            rawSeconds: 5400, // Exact 90:00 boundary (would catch post-status overwrite)
            penaltyOrder: {
                A: ['M. Salah', 'D. Nunez', 'V. Virgil', 'T. Trent', 'A. Alisson'],
                B: ['B. Saka', 'K. Havertz', 'M. Odegaard', 'W. Saliba', 'D. Raya']
            }
        });

        const matchIdB = 'm-f10-added-prompt';
        harness.seedMatch(matchIdB, {
            status: '1H',
            rawSeconds: 2700,
            clockStartedAt: new Date().toISOString(),
            addedTime: { firstHalf: 0, secondHalf: 0, etFirstHalf: 0, etSecondHalf: 0 }
        });

        try {
            // Part A: ET2 -> PEN clock boundary
            const { page: dirA } = await harness.openDirectorPage({ matchId: matchIdA });
            await dirA.click('#phase-btn');
            await dirA.waitForSelector('#scorepo-ui-dialog.open .uid-btn-confirm', { visible: true, timeout: 6000 });
            await dirA.click('#scorepo-ui-dialog .uid-btn-confirm');

            await dirA.waitForFunction(() => document.getElementById('match-clock-display')?.textContent?.trim() === 'PEN', { timeout: 6000 });
            const docA = harness.firestoreStore.getDoc(`matches/${matchIdA}`);
            assert.equal(docA.data.status, 'PEN');
            assert.equal(docA.data.rawSeconds, 7200, `Expected ET2->PEN rawSeconds=7200 (120:00), got ${docA.data.rawSeconds}`);
            assert.deepEqual(dirA.getPageErrors(), []);

            // Part B: 1H addedTime prompt when addedTime.firstHalf defaults to 0
            const { page: dirB } = await harness.openDirectorPage({ matchId: matchIdB });
            const dialogMsg = await dirB.waitForFunction(() => {
                const dlg = document.getElementById('scorepo-ui-dialog');
                if (!dlg || !dlg.classList.contains('open')) return null;
                return dlg.querySelector('.uid-message')?.textContent || '';
            }, { timeout: 6000 });
            assert.match(dialogMsg, /1st Half/i);

            await dirB.pressKey('Escape');
            await dirB.waitForFunction(() => !document.getElementById('scorepo-ui-dialog')?.classList.contains('open'), { timeout: 5000 });

            // Must NOT reopen in an infinite loop
            await new Promise((r) => setTimeout(r, 1400));
            const reopened = await dirB.eval(() => Boolean(document.getElementById('scorepo-ui-dialog')?.classList.contains('open')));
            assert.equal(reopened, false, 'Expected added time prompt not to reopen endlessly after dismissal');
            assert.deepEqual(dirB.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F10-T2-02] Dark-mode Recall & Edit Events modals maintain WCAG >= 4.5 text contrast', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f10-contrast';
        harness.seedMatch(matchId, {
            scoreA: 1,
            stats: {
                A: {
                    scorers: [{ name: 'M. Salah', minute: 12, assist: 'T. Trent' }],
                    goals: [{ name: 'M. Salah', minute: 12, assist: 'T. Trent' }],
                    yellows: [{ name: 'V. Virgil', minute: 30 }],
                    reds: [],
                    shots: 1,
                    shotsOnTarget: 1,
                    possession: 50,
                    fouls: 0,
                    corners: 0
                },
                B: { scorers: [], goals: 0, yellows: [], reds: [], shots: 0, shotsOnTarget: 0, possession: 50, fouls: 0, corners: 0 }
            }
        });
        try {
            const { page: dirPage } = await harness.openDirectorPage({ matchId });

            const measureContrast = (selector) => dirPage.eval((sel) => {
                const parseRgb = (str) => {
                    const m = String(str || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
                    if (!m) return null;
                    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
                };
                const effectiveBg = (el) => {
                    let cur = el;
                    while (cur && cur.nodeType === 1) {
                        const c = parseRgb(window.getComputedStyle(cur).backgroundColor);
                        if (c && c.a > 0.1) return c;
                        cur = cur.parentElement;
                    }
                    return { r: 15, g: 23, b: 42, a: 1 };
                };
                const lum = ({ r, g, b }) => {
                    const f = (v) => {
                        const s = v / 255;
                        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                    };
                    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
                };
                const el = document.querySelector(sel);
                if (!el) return null;
                const fg = parseRgb(window.getComputedStyle(el).color);
                const bg = effectiveBg(el);
                if (!fg || !bg) return null;
                const l1 = lum(fg);
                const l2 = lum(bg);
                const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                return { ratio: Number(ratio.toFixed(2)), fg, bg };
            }, selector);

            await dirPage.eval(() => window.changeStat('A', 'goals', -1));
            await dirPage.waitForSelector('#recall-modal', { visible: true, timeout: 6000 });
            const recallContrast = await measureContrast('#recall-events-list label');
            assert.ok(recallContrast && recallContrast.ratio >= 4.5, `Expected Recall modal contrast >= 4.5, got ${JSON.stringify(recallContrast)}`);
            await dirPage.eval(() => { document.getElementById('recall-modal').style.display = 'none'; });

            await dirPage.eval(() => window.openEditEventsModal());
            await dirPage.waitForSelector('#edit-events-modal', { visible: true, timeout: 6000 });
            for (const sel of ['#edit-events-container h4', '#edit-events-container > div', '#edit-events-container input']) {
                const c = await measureContrast(sel);
                assert.ok(c && c.ratio >= 4.5, `Expected Edit Events modal (${sel}) contrast >= 4.5, got ${JSON.stringify(c)}`);
            }
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F10-T2-03] syncLinksPaneValues() / renderCameraQrCodes() avoids QR teardown thrash and preserves active view & focused input', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f10-links-thrash';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage } = await harness.openDirectorPage({ matchId, view: 'links' });
            await dirPage.waitForFunction(() => {
                const box = document.getElementById('ctrl-cam-qr-box');
                return Boolean(box && box.querySelector('canvas, img'));
            }, { timeout: 10000 });

            await dirPage.eval(() => {
                const box = document.getElementById('ctrl-cam-qr-box');
                window.__e2eQrChild = box.firstElementChild;
                const inp = document.getElementById('ctrl-scorekeeper-email');
                inp.focus();
                inp.value = 'pending-edit@scorepo.test';
            });

            // Trigger Firestore match snapshot
            harness.firestoreStore.updateDoc(`matches/${matchId}`, { scoreA: 2 });
            await dirPage.waitForFunction(() => document.getElementById('scoreA')?.textContent?.trim() === '2', { timeout: 6000 });

            const preserved = await dirPage.eval(() => ({
                activeView: document.getElementById('control-workspace')?.getAttribute('data-active-view'),
                qrSameNode: document.getElementById('ctrl-cam-qr-box')?.firstElementChild === window.__e2eQrChild,
                skValue: document.getElementById('ctrl-scorekeeper-email')?.value
            }));

            assert.equal(preserved.activeView, 'links');
            assert.equal(preserved.qrSameNode, true, 'Expected QR DOM node not to be torn down and redrawn when URL is unchanged');
            assert.equal(preserved.skValue, 'pending-edit@scorepo.test');
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F10-T2-04] Hotkeys h and f are guarded inside input, textarea, and contentEditable, but work when blurred', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f10-hotkeys';
        harness.seedMatch(matchId);
        try {
            const { page: ovPage } = await harness.openOverlayPage({ matchId, hud: true });
            const initHud = await ovPage.eval(() => window.getComputedStyle(document.getElementById('operator-hud')).display);
            assert.equal(initHud, 'flex');

            // 1. <input>
            await ovPage.eval(() => {
                const inp = document.createElement('input');
                inp.id = 'e2e-hk-input';
                document.body.appendChild(inp);
                inp.focus();
            });
            await ovPage.pressKey('h');
            await ovPage.pressKey('f');
            const inpRes = await ovPage.eval(() => ({
                val: document.getElementById('e2e-hk-input')?.value,
                hud: window.getComputedStyle(document.getElementById('operator-hud')).display,
                fs: document.fullscreenElement
            }));
            assert.equal(inpRes.val, 'hf');
            assert.equal(inpRes.hud, 'flex');
            assert.equal(inpRes.fs, null);

            // 2. <textarea>
            await ovPage.eval(() => {
                const ta = document.createElement('textarea');
                ta.id = 'e2e-hk-ta';
                document.body.appendChild(ta);
                ta.focus();
            });
            await ovPage.pressKey('h');
            await ovPage.pressKey('f');
            const taRes = await ovPage.eval(() => ({
                val: document.getElementById('e2e-hk-ta')?.value,
                hud: window.getComputedStyle(document.getElementById('operator-hud')).display
            }));
            assert.equal(taRes.val, 'hf');
            assert.equal(taRes.hud, 'flex');

            // 3. contentEditable
            await ovPage.eval(() => {
                const ce = document.createElement('div');
                ce.id = 'e2e-hk-ce';
                ce.setAttribute('contenteditable', 'true');
                document.body.appendChild(ce);
                ce.focus();
            });
            await ovPage.pressKey('h');
            await ovPage.pressKey('f');
            const ceRes = await ovPage.eval(() => ({
                text: document.getElementById('e2e-hk-ce')?.textContent,
                hud: window.getComputedStyle(document.getElementById('operator-hud')).display
            }));
            assert.equal(ceRes.text, 'hf');
            assert.equal(ceRes.hud, 'flex');

            // 4. Blurred -> 'h' toggles HUD off
            await ovPage.eval(() => document.activeElement?.blur());
            await ovPage.pressKey('h');
            const afterBlurHud = await ovPage.eval(() => window.getComputedStyle(document.getElementById('operator-hud')).display);
            assert.equal(afterBlurHud, 'none');
            assert.deepEqual(ovPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F10-T2-05] XSS payloads in team, player, tournament & camera names are safely escaped across all UI sinks', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f10-xss';
        const xssA = '<img src=x onerror="window.__xss=1">Red';
        const xssB = '<svg onload="window.__xss=2">Blue';
        const xssP = '"<img src=x onerror="window.__xss=3">';
        const xssT = '<script>window.__xss=4</script>Cup';
        harness.seedMatch(matchId, {
            tournamentName: xssT,
            teamA: { id: 'ta-xss', name: xssA, shortName: 'RED', logo: '' },
            teamB: { id: 'tb-xss', name: xssB, shortName: 'BLU', logo: '' },
            squadA: [{ name: xssP, number: 9, pos: 'FWD' }],
            lineupA: { starters: [{ name: xssP, pos: 'FWD' }], subs: [], formation: '4-3-3', confirmed: true },
            scoreA: 1,
            stats: {
                A: {
                    scorers: [{ name: xssP, minute: 10, assist: 'None' }],
                    goals: [{ name: xssP, minute: 10, assist: 'None' }],
                    yellows: [],
                    reds: [],
                    shots: 1,
                    shotsOnTarget: 1,
                    possession: 50,
                    fouls: 0,
                    corners: 0
                },
                B: { scorers: [], goals: 0, yellows: [], reds: [], shots: 0, shotsOnTarget: 0, possession: 50, fouls: 0, corners: 0 }
            }
        });
        try {
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });

            // Check scoreboard headers, Recall modal, and Edit Events modal
            await dirPage.eval(() => window.changeStat('A', 'goals', -1));
            await dirPage.waitForSelector('#recall-modal', { visible: true, timeout: 6000 });
            const recallInjected = await dirPage.eval(() => document.querySelectorAll('#recall-events-list img, #recall-events-list svg, #recall-events-list script').length);
            assert.equal(recallInjected, 0);
            await dirPage.eval(() => { document.getElementById('recall-modal').style.display = 'none'; });

            await dirPage.eval(() => window.openEditEventsModal());
            await dirPage.waitForSelector('#edit-events-modal', { visible: true, timeout: 6000 });
            const editInjected = await dirPage.eval(() => document.querySelectorAll('#edit-events-container img, #edit-events-container svg, #edit-events-container script').length);
            assert.equal(editInjected, 0);
            await dirPage.eval(() => { document.getElementById('edit-events-modal').style.display = 'none'; });

            const scoreNamesInjected = await dirPage.eval(() => {
                const a = document.getElementById('scoreA-name');
                const b = document.getElementById('scoreB-name');
                return (a?.querySelectorAll('img,svg,script').length || 0) + (b?.querySelectorAll('img,svg,script').length || 0);
            });
            assert.equal(scoreNamesInjected, 0);

            // Pending camera lobby XSS check (<= 32 chars so cameraSelfLabel does not truncate payload)
            const { camId } = await harness.openCameraPage({ matchId, sessionKey, camName: '<img src=x onerror=window.__xss=5>', autoJoin: true });
            await dirPage.waitForFunction((id) => document.getElementById('pending-cameras-list')?.innerHTML.includes(id), { timeout: 15000 }, camId);
            const lobbyInjected = await dirPage.eval(() => document.querySelectorAll('#pending-cameras-list img, #pending-cameras-list svg, #pending-cameras-list script').length);
            assert.equal(lobbyInjected, 0);
            assert.equal(await dirPage.eval(() => window.__xss), undefined);

            // Match picker XSS check
            const pickerPage = await harness.openRawPage({ pathWithQuery: '/broadcast_overlay.html?mode=overlay' });
            await pickerPage.waitForFunction(() => (document.getElementById('picker-matches-list')?.children.length || 0) > 0, { timeout: 10000 });
            const pickerCheck = await pickerPage.eval(() => ({
                injected: document.querySelectorAll('#picker-matches-list img, #picker-matches-list svg, #picker-matches-list script').length,
                xss: window.__xss
            }));
            assert.equal(pickerCheck.injected, 0);
            assert.equal(pickerCheck.xss, undefined);

            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(pickerPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F10-T2-06] Modal Escape key dismissal, whitespace commentary guard & #btn-link-program-copy visibility', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f10-modals';
        harness.seedMatch(matchId);
        try {
            const { page: dirPage } = await harness.openDirectorPage({ matchId });

            // 1. Escape closes modals
            await dirPage.eval(() => window.openCameraQrModal());
            await dirPage.waitForSelector('#camera-qr-modal', { visible: true, timeout: 6000 });
            await dirPage.pressKey('Escape');
            await dirPage.waitForFunction(() => window.getComputedStyle(document.getElementById('camera-qr-modal')).display === 'none', { timeout: 5000 });

            await dirPage.eval(() => window.openVarReviewModal());
            await dirPage.waitForSelector('#var-review-modal', { visible: true, timeout: 6000 });
            await dirPage.pressKey('Escape');
            await dirPage.waitForFunction(() => window.getComputedStyle(document.getElementById('var-review-modal')).display === 'none', { timeout: 5000 });

            await dirPage.eval(() => window.openEditEventsModal());
            await dirPage.waitForSelector('#edit-events-modal', { visible: true, timeout: 6000 });
            await dirPage.pressKey('Escape');
            await dirPage.waitForFunction(() => window.getComputedStyle(document.getElementById('edit-events-modal')).display === 'none', { timeout: 5000 });

            // 2. Whitespace-only commentary guard
            await dirPage.type('#comm-input', '   \t  ');
            await dirPage.eval(() => window.postCommentary());
            await new Promise((r) => setTimeout(r, 250));
            const matchDoc = harness.firestoreStore.getDoc(`matches/${matchId}`);
            assert.equal((matchDoc.data.commentary || []).length, 0, 'Expected whitespace-only commentary not to be saved');

            // 3. Links view #btn-link-program-copy visible for Organizer
            await dirPage.click('#ws-tab-links');
            const progBtnVisible = await dirPage.eval(() => {
                const btn = document.getElementById('btn-link-program-copy');
                return btn ? window.getComputedStyle(btn).display !== 'none' : false;
            });
            assert.equal(progBtnVisible, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('[F10-T2-07] Rapid synchronous alerts in same millisecond produce distinct unique DOM IDs', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-f10-alertid';
        harness.seedMatch(matchId);
        try {
            const ovPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${matchId}&mode=overlay`,
                authUser: DEFAULT_ORGANIZER
            });
            await ovPage.waitForSelector('#btn-overlay-test', { visible: true, timeout: 10000 });

            await ovPage.eval(() => {
                ['goal', 'yellow', 'red', 'sub', 'goal'].forEach((t) => window.triggerTestAlert(t));
            });

            const ids = await ovPage.eval(() => {
                return Array.from(document.querySelectorAll('#event-alerts .event-banner')).map((el) => el.id);
            });
            assert.equal(ids.length, 5);
            assert.equal(new Set(ids).size, 5, `Expected 5 unique alert IDs, got ${JSON.stringify(ids)}`);
            assert.deepEqual(ovPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });
});
