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
    await dirPage.waitForFunction((id) => {
        const v = document.getElementById(`webrtc-vid-${id}`);
        return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
    }, { timeout: 15000 }, camId);
}

function getDirectorState(harness, matchId, sessionKey) {
    return harness.firestoreStore.getDoc(`matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`).data || null;
}

describe('Tier 1 — F9 Cross-View Studio Sync & Audio, F10 Studio UI, Match Logic & Security Audit Fixes', () => {
    // ========================
    // F9: Cross-View Studio <-> Program/Overlay Sync & Audio (5 tests)
    // ========================

    it('F9.1: scorebugPos, transitionMode, resolution, and fps sync from Director to Program & Overlay', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f9-1';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            const { page: ovPage } = await harness.openOverlayPage({ matchId, pos: 'top-left' });

            await dirPage.eval(() => window.cycleScorebugPosition());
            await dirPage.click('#btn-trans-fade');
            await dirPage.type('#director-res-select', '1080p');
            await dirPage.type('#director-fps-select', '60');

            await progPage.waitForFunction(() => {
                const c = document.getElementById('stream-canvas');
                return Boolean(c && c.width === 1920 && c.height === 1080);
            }, { timeout: 10000 });

            await ovPage.waitForFunction(() => {
                const sb = document.getElementById('scorebug');
                return Boolean(sb && sb.classList.contains('pos-top-center'));
            }, { timeout: 10000 });

            const dirState = getDirectorState(harness, matchId, sessionKey);
            assert.equal(dirState?.scorebugPos, 1);
            assert.ok(['fade', 'dissolve'].includes(dirState?.transitionMode), `Unexpected transitionMode: ${dirState?.transitionMode}`);
            assert.equal(dirState?.resolution, '1080p');
            assert.equal(dirState?.fps, 60);
        } finally {
            await harness.close();
        }
    });

    it('F9.2: Audio modes (follow, mix with gains, locked, mute) sync to Program cleanly', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f9-2';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: camPage, camId } = await harness.openCameraPage({ matchId, sessionKey, camName: 'AudioCam', autoJoin: true });
            await approveCamera(dirPage, camPage, camId);
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });

            await dirPage.eval(() => window.setAudioMode('mix'));
            await dirPage.eval(() => {
                document.getElementById('mix-cam-vol').value = '65';
                document.getElementById('mix-mic-vol').value = '40';
                window.updateAudioMixVolumes();
            });

            const mixSliderVisible = await dirPage.eval(
                () => window.getComputedStyle(document.getElementById('audio-mix-sliders')).display !== 'none'
            );
            assert.equal(mixSliderVisible, true);

            let dirState = getDirectorState(harness, matchId, sessionKey);
            assert.equal(dirState?.audio?.mode, 'mix');
            assert.ok(Math.abs((dirState?.audio?.camMixGain ?? -1) - 0.65) < 0.02, `Expected camMixGain ~0.65, got ${JSON.stringify(dirState?.audio)}`);
            assert.ok(Math.abs((dirState?.audio?.micGain ?? -1) - 0.4) < 0.02, `Expected micGain ~0.40, got ${JSON.stringify(dirState?.audio)}`);

            await dirPage.eval((id) => window.lockAudioToCamera(id), camId);
            dirState = getDirectorState(harness, matchId, sessionKey);
            assert.ok(['lock', 'locked'].includes(dirState?.audio?.mode));
            assert.equal(dirState?.audio?.lockedCamId, camId);

            await dirPage.eval(() => window.setAudioMode('mute'));
            dirState = getDirectorState(harness, matchId, sessionKey);
            assert.equal(dirState?.audio?.mode, 'mute');

            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(progPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('F9.3: Goal alerts deduplicate on Program View and live alerts deliver to Overlay View', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f9-3';
            harness.seedMatch(matchId, { status: '1H', scoreA: 0, scoreB: 0 });
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId, view: 'scoring' });
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            const { page: ovPage } = await harness.openOverlayPage({ matchId });

            // Enable Quick Stats so clicking + on Goals immediately increments score & triggers auto-alert
            await dirPage.click('#quick-stats-toggle');
            await dirPage.waitForFunction(() => Boolean(document.querySelector('#statsA-container')), { timeout: 8000 });

            // Click the "+" button in the Goals row of statsA-container
            const clickedGoalPlus = await dirPage.eval(() => {
                const rows = Array.from(document.querySelectorAll('#statsA-container .stat-row, #statsA-container > div'));
                const goalRow = rows.find((r) => /goal/i.test(r.textContent || ''));
                const buttons = goalRow ? Array.from(goalRow.querySelectorAll('button')) : [];
                const plusBtn = buttons.find((b) => b.textContent.trim() === '+');
                if (!plusBtn) return false;
                plusBtn.click();
                return true;
            });
            assert.equal(clickedGoalPlus, true, 'Expected Goals + button in #statsA-container');

            // Overlay must receive live alert from Director, and Program must show exactly 1 goal banner (deduped)
            await ovPage.waitForFunction(
                () => document.querySelectorAll('#event-alerts .event-banner.event-goal').length >= 1,
                { timeout: 10000 }
            );
            await progPage.waitForFunction(
                () => document.querySelectorAll('#event-alerts .event-banner.event-goal').length >= 1,
                { timeout: 10000 }
            );
            await new Promise((r) => setTimeout(r, 400));

            const progGoalAlerts = await progPage.eval(
                () => document.querySelectorAll('#event-alerts .event-banner.event-goal').length
            );
            assert.equal(progGoalAlerts, 1, `Expected deduplicated goal alert count === 1 on Program View, got ${progGoalAlerts}`);

            // Also verify a custom/non-goal live alert from Director arrives on Overlay
            await dirPage.click('#ws-tab-broadcast');
            const customPromptPromise = dirPage.eval(() => window.sendCustomAlert());
            await dirPage.waitForSelector('#scorepo-ui-dialog.open .uid-input', { visible: true, timeout: 8000 });
            await dirPage.type('#scorepo-ui-dialog .uid-input', 'VAR CHECK ALERT');
            await dirPage.click('#scorepo-ui-dialog .uid-btn-confirm');
            await customPromptPromise;

            const ovCustom = await ovPage.waitForFunction(() => {
                const banners = Array.from(document.querySelectorAll('#event-alerts .event-banner'));
                return banners.some((b) => b.textContent.includes('VAR CHECK ALERT'));
            }, { timeout: 10000 }).catch(() => false);
            assert.equal(ovCustom, true, 'Expected live custom alert from Director to appear on mode=overlay');
        } finally {
            await harness.close();
        }
    });

    it('F9.4: Match state parity — red-card pips, ET1/ET2 added time, and ET1/ET2/PEN labels render cleanly', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f9-4';
            harness.seedMatch(matchId, {
                status: 'ET1',
                scoreA: 1,
                scoreB: 1,
                addedTime: { firstHalf: 1, secondHalf: 3, etFirstHalf: 2, etSecondHalf: 1 },
                penalties: { A: 3, B: 2 },
                stats: {
                    A: { scorers: [], yellows: [], reds: [{ name: 'P1', minute: 30 }], shots: 0, shotsOnTarget: 0, possession: 50, fouls: 0, corners: 0 },
                    B: { scorers: [], yellows: [], reds: [{ name: 'P2', minute: 40 }, { name: 'P3', minute: 80 }], shots: 0, shotsOnTarget: 0, possession: 50, fouls: 0, corners: 0 }
                }
            });

            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });
            const { page: ovPage } = await harness.openOverlayPage({ matchId });

            const et1State = await ovPage.waitForFunction(() => {
                const redsA = document.querySelectorAll('#sb-reds-a .sb-red-card').length;
                const redsB = document.querySelectorAll('#sb-reds-b .sb-red-card').length;
                const addedEl = document.getElementById('sb-added-time');
                const addedVisible = addedEl && window.getComputedStyle(addedEl).display !== 'none';
                const addedText = addedEl?.textContent?.trim() || '';
                const phaseText = document.getElementById('sb-phase-text')?.textContent?.trim() || '';
                if (!addedVisible || addedText !== "+2'") return null;
                return { redsA, redsB, addedText, phaseText };
            }, { timeout: 10000 });
            assert.equal(et1State.redsA, 1);
            assert.equal(et1State.redsB, 2);
            assert.equal(et1State.addedText, "+2'");
            assert.match(et1State.phaseText, /ET\s*1/i);

            harness.firestoreStore.updateDoc(`matches/${matchId}`, { status: 'ET2' });
            const et2State = await ovPage.waitForFunction(() => {
                const addedText = document.getElementById('sb-added-time')?.textContent?.trim() || '';
                const phaseText = document.getElementById('sb-phase-text')?.textContent?.trim() || '';
                return addedText === "+1'" ? { addedText, phaseText } : null;
            }, { timeout: 10000 });
            assert.match(et2State.phaseText, /ET\s*2/i);

            harness.firestoreStore.updateDoc(`matches/${matchId}`, { status: 'PEN' });
            const penState = await ovPage.waitForFunction(() => {
                const penEl = document.getElementById('sb-penalties');
                const penVisible = penEl && window.getComputedStyle(penEl).display !== 'none';
                const phaseText = document.getElementById('sb-phase-text')?.textContent?.trim() || '';
                return penVisible ? { penText: penEl.textContent.trim(), phaseText } : null;
            }, { timeout: 10000 });
            assert.match(penState.penText, /3\s*-\s*2/);
            assert.match(penState.phaseText, /PEN/i);

            const progCanvas = await progPage.getCanvasMetrics('#stream-canvas', { sampleMs: 400 });
            assert.equal(progCanvas.nonBlank, true);
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(progPage.getPageErrors(), []);
            assert.deepEqual(ovPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    it('F9.5: Local Director source cam_director_pc goes live, Program handles gracefully, and track.onended cleans up tile', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f9-5';
            harness.seedMatch(matchId);
            const { page: dirPage, sessionKey } = await harness.openDirectorPage({ matchId });
            const { page: progPage } = await harness.openProgramPage({ matchId, sessionKey });

            await dirPage.eval(() => window.addLocalDirectorWebcam());
            await dirPage.waitForSelector('#cam-tile-cam_director_pc', { visible: true, timeout: 10000 });

            const dirState = getDirectorState(harness, matchId, sessionKey);
            assert.equal(dirState?.activeCamId, 'cam_director_pc');

            // End the local webcam track and verify track.onended removes #cam-tile-cam_director_pc
            await dirPage.eval(() => {
                const v = document.getElementById('webrtc-vid-cam_director_pc');
                const tracks = v?.srcObject?.getTracks?.() || [];
                tracks.forEach((t) => {
                    t.stop();
                    t.dispatchEvent(new Event('ended'));
                });
            });

            await dirPage.waitForFunction(() => !document.getElementById('cam-tile-cam_director_pc'), { timeout: 8000 });
            assert.deepEqual(dirPage.getPageErrors(), []);
            assert.deepEqual(progPage.getPageErrors(), []);
        } finally {
            await harness.close();
        }
    });

    // ========================
    // F10: Studio UI, Match Logic & Security Audit Fixes (6 tests)
    // ========================

    it('F10.1: startPenaltyShootout() ET check order preserves 120:00 and checkAddedTimePrompt() triggers for 1H', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            // Part A: ET2 -> PEN preserves 120:00 (7200s) instead of 90:00 (5400s)
            const matchIdA = 'm-t1-f10-1a';
            const startersA = Array.from({ length: 5 }, (_, i) => ({ name: `PlayerA${i + 1}`, number: i + 1 }));
            const startersB = Array.from({ length: 5 }, (_, i) => ({ name: `PlayerB${i + 1}`, number: i + 1 }));
            harness.seedMatch(matchIdA, {
                status: 'ET2',
                scoreA: 1,
                scoreB: 1,
                rawSeconds: 5400,
                settingsSnapshot: { halfDuration: 45, extraTime: true, penalties: true },
                lineupA: { confirmed: true, starters: startersA, subs: [] },
                lineupB: { confirmed: true, starters: startersB, subs: [] },
                penaltyOrder: { A: startersA.map((p) => p.name), B: startersB.map((p) => p.name) }
            });

            const { page: dirPageA } = await harness.openDirectorPage({ matchId: matchIdA, view: 'scoring' });
            await dirPageA.click('#phase-btn');
            await dirPageA.waitForSelector('#scorepo-ui-dialog.open .uid-btn-confirm', { visible: true, timeout: 8000 });
            await dirPageA.click('#scorepo-ui-dialog .uid-btn-confirm');

            await dirPageA.waitForFunction(
                () => document.getElementById('match-phase-badge')?.textContent?.trim() === 'PENALTIES',
                { timeout: 8000 }
            );
            const docA = harness.firestoreStore.getDoc(`matches/${matchIdA}`).data;
            assert.equal(docA.status, 'PEN');
            assert.equal(docA.rawSeconds, 7200, `Expected ET2 -> PEN to set rawSeconds === 7200 (120:00), got ${docA.rawSeconds}`);
            await dirPageA.close();

            // Part B: checkAddedTimePrompt() triggers for 1H even when addedTime starts with { firstHalf: 0, secondHalf: 0 }
            const matchIdB = 'm-t1-f10-1b';
            harness.seedMatch(matchIdB, {
                status: '1H',
                rawSeconds: 61,
                settingsSnapshot: { halfDuration: 1, extraTime: false, penalties: false },
                addedTime: { firstHalf: 0, secondHalf: 0 }
            });

            const { page: dirPageB } = await harness.openDirectorPage({ matchId: matchIdB, view: 'scoring' });
            await dirPageB.click('#clock-toggle-btn');

            const promptMsg = await dirPageB.waitForFunction(() => {
                const dlg = document.getElementById('scorepo-ui-dialog');
                if (!dlg || !dlg.classList.contains('open')) return null;
                return dlg.querySelector('.uid-message')?.textContent || '';
            }, { timeout: 8000 });
            assert.match(promptMsg, /1st Half/i);

            await dirPageB.type('#scorepo-ui-dialog .uid-input', '3');
            await dirPageB.click('#scorepo-ui-dialog .uid-btn-confirm');
            await dirPageB.waitForFunction(
                () => !document.getElementById('scorepo-ui-dialog')?.classList.contains('open'),
                { timeout: 8000 }
            );

            const docB = harness.firestoreStore.getDoc(`matches/${matchIdB}`).data;
            assert.equal(docB?.addedTime?.firstHalf, 3, `Expected addedTime.firstHalf === 3, got ${JSON.stringify(docB?.addedTime)}`);
        } finally {
            await harness.close();
        }
    });

    it('F10.2: Dark-mode Recall Event and Edit Events modals avoid light #f9f9f9 backgrounds and maintain readable contrast', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f10-2';
            harness.seedMatch(matchId, {
                status: '1H',
                scoreA: 1,
                stats: {
                    A: { scorers: [{ name: 'M. Salah', minute: 12, assist: 'None' }], yellows: [], reds: [], shots: 1, shotsOnTarget: 1, possession: 50, fouls: 0, corners: 0 },
                    B: { scorers: [], yellows: [], reds: [], shots: 0, shotsOnTarget: 0, possession: 50, fouls: 0, corners: 0 }
                }
            });

            const { page: dirPage } = await harness.openDirectorPage({ matchId, view: 'scoring' });

            // Check Edit Events modal contrast
            await dirPage.eval(() => window.openEditEventsModal());
            await dirPage.waitForSelector('#edit-events-modal', { visible: true, timeout: 8000 });
            const editStyles = await dirPage.eval(() => {
                const card = document.querySelector('#edit-events-container > div');
                const heading = document.querySelector('#edit-events-container h4');
                return {
                    theme: document.documentElement.getAttribute('data-theme') || 'dark',
                    cardBg: card ? window.getComputedStyle(card).backgroundColor : null,
                    headingColor: heading ? window.getComputedStyle(heading).color : null
                };
            });
            assert.notEqual(editStyles.cardBg, 'rgb(249, 249, 249)', 'Edit Events row must not hardcode light #f9f9f9 in dark mode');
            assert.notEqual(editStyles.headingColor, 'rgb(44, 62, 80)', 'Edit Events team heading must not hardcode dark #2c3e50 in dark mode');
            await dirPage.eval(() => { document.getElementById('edit-events-modal').style.display = 'none'; });

            // Open Recall modal by clicking "-" on Team A Goals
            const openedRecall = await dirPage.eval(() => {
                const rows = Array.from(document.querySelectorAll('#statsA-container .stat-row, #statsA-container > div'));
                const goalRow = rows.find((r) => /goal/i.test(r.textContent || ''));
                const minusBtn = goalRow ? Array.from(goalRow.querySelectorAll('button')).find((b) => b.textContent.trim() === '-') : null;
                if (!minusBtn) return false;
                minusBtn.click();
                return true;
            });
            assert.equal(openedRecall, true, 'Expected Goals - button in #statsA-container');
            await dirPage.waitForSelector('#recall-modal', { visible: true, timeout: 8000 });

            const recallBg = await dirPage.eval(() => {
                const lbl = document.querySelector('#recall-events-list label');
                return lbl ? window.getComputedStyle(lbl).backgroundColor : null;
            });
            assert.notEqual(recallBg, 'rgb(249, 249, 249)', 'Recall modal item must not hardcode light #f9f9f9 in dark mode');
        } finally {
            await harness.close();
        }
    });

    it('F10.3: Staff & Links tab avoids QR DOM thrashing and view reset on match snapshots', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f10-3';
            harness.seedMatch(matchId);
            const { page: dirPage } = await harness.openDirectorPage({ matchId });

            await dirPage.click('#ws-tab-links');
            await dirPage.waitForFunction(() => {
                const box = document.getElementById('ctrl-cam-qr-box');
                return Boolean(box && box.firstElementChild);
            }, { timeout: 10000 });

            await dirPage.eval(() => {
                window.__e2eQrChild = document.getElementById('ctrl-cam-qr-box')?.firstElementChild || null;
            });

            // Trigger Firestore match snapshot update
            harness.firestoreStore.updateDoc(`matches/${matchId}`, { scoreA: 1 });
            await dirPage.waitForFunction(() => document.getElementById('scoreA')?.textContent?.trim() === '1', { timeout: 8000 });
            await new Promise((r) => setTimeout(r, 250));

            const afterSnap = await dirPage.eval(() => ({
                activeView: document.getElementById('control-workspace')?.getAttribute('data-active-view'),
                qrPreserved: document.getElementById('ctrl-cam-qr-box')?.firstElementChild === window.__e2eQrChild,
                copyProgVisible: window.getComputedStyle(document.getElementById('btn-link-program-copy')).display !== 'none',
                graphicsVisible: window.getComputedStyle(document.getElementById('btn-link-graphics')).display !== 'none'
            }));

            assert.equal(afterSnap.activeView, 'links', 'Expected active tab to remain links on match snapshot');
            assert.equal(afterSnap.qrPreserved, true, 'Expected QR DOM node not to be destroyed and recreated when URL is unchanged');
            assert.equal(afterSnap.copyProgVisible, true);
            assert.equal(afterSnap.graphicsVisible, true);
        } finally {
            await harness.close();
        }
    });

    it('F10.4: Input hotkey guard prevents h and f from toggling HUD or fullscreen while typing in inputs', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f10-4';
            harness.seedMatch(matchId);
            const { sessionKey } = await harness.openDirectorPage({ matchId });

            // Camera Host join input should accept 'h' and 'f' normally
            const { page: camPage } = await harness.openCameraPage({ matchId, sessionKey, autoJoin: false });
            await camPage.waitForSelector('#fan-cam-label-input', { visible: true, timeout: 10000 });
            await camPage.eval(() => {
                const inp = document.getElementById('fan-cam-label-input');
                inp.value = '';
                inp.focus();
            });
            await camPage.pressKey('h');
            await camPage.pressKey('f');
            const camVal = await camPage.eval(() => document.getElementById('fan-cam-label-input')?.value || '');
            assert.equal(camVal, 'hf');

            // Overlay page with an active focused <input> must NOT toggle #operator-hud when 'h' is pressed
            const { page: ovPage } = await harness.openOverlayPage({ matchId, hud: true });
            const initialHudDisp = await ovPage.eval(() => window.getComputedStyle(document.getElementById('operator-hud')).display);
            assert.notEqual(initialHudDisp, 'none');

            await ovPage.eval(() => {
                const inp = document.createElement('input');
                inp.id = 'e2e-hotkey-probe';
                inp.type = 'text';
                document.body.appendChild(inp);
                inp.focus();
            });
            await ovPage.pressKey('h');
            await ovPage.pressKey('f');

            const afterHudDisp = await ovPage.eval(() => ({
                hudDisplay: window.getComputedStyle(document.getElementById('operator-hud')).display,
                inputVal: document.getElementById('e2e-hotkey-probe')?.value || ''
            }));
            assert.equal(afterHudDisp.inputVal, 'hf');
            assert.notEqual(afterHudDisp.hudDisplay, 'none', 'Pressing h inside a focused input must NOT hide #operator-hud');
        } finally {
            await harness.close();
        }
    });

    it('F10.5: XSS payloads in team names, tournament name, and scorer names are safely escaped', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f10-5';
            harness.seedMatch(matchId, {
                status: '1H',
                scoreA: 1,
                teamA: { name: '<img src=x onerror="window.__e2eXss=1">TeamA', logo: '' },
                teamB: { name: '<img src=x onerror="window.__e2eXss=2">TeamB', logo: '' },
                tournamentName: '<svg onload="window.__e2eXss=3">Cup',
                stats: {
                    A: { scorers: [{ name: '<img src=x onerror="window.__e2eXss=4">', minute: 5, assist: 'None' }], yellows: [], reds: [], shots: 1, shotsOnTarget: 1, possession: 50, fouls: 0, corners: 0 },
                    B: { scorers: [], yellows: [], reds: [], shots: 0, shotsOnTarget: 0, possession: 50, fouls: 0, corners: 0 }
                }
            });

            const { page: dirPage } = await harness.openDirectorPage({ matchId, view: 'scoring' });
            await dirPage.eval(() => window.openEditEventsModal());
            await dirPage.waitForSelector('#edit-events-modal', { visible: true, timeout: 8000 });

            const dirXss = await dirPage.eval(() => ({
                xssVar: window.__e2eXss,
                injectedInScoreName: document.querySelectorAll('#scoreA-name img, #scoreB-name img').length,
                injectedInEdit: document.querySelectorAll('#edit-events-container img, #edit-events-container svg').length
            }));
            assert.equal(dirXss.xssVar, undefined, 'XSS payload must not execute in Director');
            assert.equal(dirXss.injectedInScoreName, 0, 'XSS markup must not be injected into #scoreA-name/#scoreB-name');
            assert.equal(dirXss.injectedInEdit, 0, 'XSS markup must not be injected into #edit-events-container');

            // Also verify Match Picker in broadcast_overlay.html without ?id=
            const pickerPage = await harness.openRawPage({
                pathWithQuery: '/broadcast_overlay.html?mode=overlay',
                authUser: null
            });
            await pickerPage.waitForSelector('#picker-matches-list .modal-item', { visible: true, timeout: 10000 });
            const pickerXss = await pickerPage.eval(() => ({
                xssVar: window.__e2eXss,
                injectedInPicker: document.querySelectorAll('#picker-matches-list img, #picker-matches-list svg').length
            }));
            assert.equal(pickerXss.xssVar, undefined, 'XSS payload must not execute in Match Picker');
            assert.equal(pickerXss.injectedInPicker, 0, 'XSS markup must not be injected into #picker-matches-list');
        } finally {
            await harness.close();
        }
    });

    it('F10.6: Modals close on Escape key and rapid synchronous alerts produce distinct DOM IDs', { timeout: 60000 }, async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        try {
            const matchId = 'm-t1-f10-6';
            harness.seedMatch(matchId);
            const { page: dirPage } = await harness.openDirectorPage({ matchId });

            for (const [openFn, modalSel] of [
                ['openVarReviewModal', '#var-review-modal'],
                ['openCameraQrModal', '#camera-qr-modal'],
                ['openEditEventsModal', '#edit-events-modal']
            ]) {
                await dirPage.eval((fn) => window[fn](), openFn);
                await dirPage.waitForSelector(modalSel, { visible: true, timeout: 8000 });
                await dirPage.pressKey('Escape');
                await dirPage.waitForFunction(
                    (sel) => window.getComputedStyle(document.querySelector(sel)).display === 'none',
                    { timeout: 6000 },
                    modalSel
                );
            }

            // Rapid synchronous alerts in Overlay with organizer auth must create unique alert IDs
            const ovPage = await harness.openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${encodeURIComponent(matchId)}&mode=overlay`,
                authUser: { uid: 'org-test-1', email: 'organizer@scorepo.test', displayName: 'Test Organizer' }
            });
            await ovPage.waitForFunction(
                () => document.getElementById('status-label')?.textContent?.trim() === 'Live Synced',
                { timeout: 10000 }
            );

            await ovPage.eval(() => {
                window.triggerTestAlert('goal');
                window.triggerTestAlert('yellow');
            });

            const alertIds = await ovPage.eval(() =>
                Array.from(document.querySelectorAll('#event-alerts .event-banner')).map((el) => el.id)
            );
            assert.equal(alertIds.length, 2, `Expected 2 rapid alert banners, got ${JSON.stringify(alertIds)}`);
            assert.notEqual(alertIds[0], alertIds[1], `Expected unique alert IDs, got ${JSON.stringify(alertIds)}`);
        } finally {
            await harness.close();
        }
    });
});
