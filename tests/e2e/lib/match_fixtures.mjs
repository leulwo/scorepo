import { launchStudioHarness } from './studio_harness.mjs';

let matchSeq = 0;

const POSITIONS = ['GK', 'DEF', 'DEF', 'MID', 'FWD', 'MID', 'DEF', 'FWD', 'MID', 'DEF', 'FWD'];

function isPlainObject(val) {
    return Boolean(val) && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date);
}

function deepMerge(target, source) {
    if (!isPlainObject(source)) return source;
    const out = isPlainObject(target) ? { ...target } : {};
    for (const [k, v] of Object.entries(source)) {
        if (Array.isArray(v)) {
            out[k] = v.map((item) => (isPlainObject(item) ? deepMerge({}, item) : item));
        } else if (isPlainObject(v)) {
            out[k] = deepMerge(out[k], v);
        } else {
            out[k] = v;
        }
    }
    return out;
}

export function uniqueMatchId(prefix = 'm-e2e') {
    matchSeq += 1;
    return `${prefix}-${Date.now().toString(36)}-${matchSeq}`;
}

export function buildRichSquad(teamPrefix = 'Team', count = 11) {
    const safeCount = Math.max(5, Number(count) || 11);
    const players = [];
    for (let i = 0; i < safeCount; i++) {
        players.push({
            name: `${teamPrefix} Player ${i + 1}`,
            pos: POSITIONS[i % POSITIONS.length],
            number: i + 1,
            isCap: i === 0,
            starter: i < 5
        });
    }
    return players;
}

export function buildMatchFixture(preset = 'standard', overrides = {}) {
    const squadA = buildRichSquad('Red', 8);
    const squadB = buildRichSquad('Blue', 8);

    const baseLineupA = {
        starters: squadA.slice(0, 5).map((p) => ({ ...p, starter: true })),
        subs: squadA.slice(5).map((p) => ({ ...p, starter: false })),
        formation: '1-2-1',
        confirmed: true
    };
    const baseLineupB = {
        starters: squadB.slice(0, 5).map((p) => ({ ...p, starter: true })),
        subs: squadB.slice(5).map((p) => ({ ...p, starter: false })),
        formation: '1-2-1',
        confirmed: true
    };

    const baseStats = {
        A: {
            scorers: [],
            goals: [],
            yellows: [],
            reds: [],
            shots: 0,
            shotsOnTarget: 0,
            possession: 50,
            fouls: 0,
            corners: 0
        },
        B: {
            scorers: [],
            goals: [],
            yellows: [],
            reds: [],
            shots: 0,
            shotsOnTarget: 0,
            possession: 50,
            fouls: 0,
            corners: 0
        }
    };

    const common = {
        playersPerTeam: 5,
        tournamentTypeKey: 'knockout',
        status: '1H',
        rawSeconds: 0,
        clockStartedAt: null,
        scoreA: 0,
        scoreB: 0,
        penalties: { A: 0, B: 0 },
        penaltyEvents: { A: [], B: [] },
        penaltyOrder: {
            A: squadA.slice(0, 5).map((p) => p.name),
            B: squadB.slice(0, 5).map((p) => p.name)
        },
        addedTime: { firstHalf: 0, secondHalf: 0, etFirstHalf: 0, etSecondHalf: 0 },
        subsEvents: { A: [], B: [] },
        commentary: [],
        settingsSnapshot: { halfDuration: 45, extraTime: true, penalties: true },
        squadA,
        squadB,
        lineupA: baseLineupA,
        lineupB: baseLineupB,
        stats: baseStats
    };

    let presetData = {};
    switch (preset) {
        case 'standard':
            presetData = {
                status: '1H',
                rawSeconds: 0,
                clockStartedAt: new Date()
            };
            break;
        case 'nearEnd1H':
            presetData = {
                status: '1H',
                rawSeconds: 45 * 60 + 5,
                clockStartedAt: null,
                addedTime: { firstHalf: 0, secondHalf: 0, etFirstHalf: 0, etSecondHalf: 0 }
            };
            break;
        case 'nearEnd2H':
            presetData = {
                tournamentTypeKey: 'knockout',
                status: '2H',
                rawSeconds: 90 * 60 + 5,
                clockStartedAt: null,
                scoreA: 1,
                scoreB: 1,
                settingsSnapshot: { halfDuration: 45, extraTime: true, penalties: true }
            };
            break;
        case 'nearEndET2':
            presetData = {
                tournamentTypeKey: 'knockout',
                status: 'ET2',
                rawSeconds: 120 * 60 + 5,
                clockStartedAt: null,
                scoreA: 2,
                scoreB: 2,
                settingsSnapshot: { halfDuration: 45, extraTime: true, penalties: true }
            };
            break;
        case 'withEvents':
            presetData = {
                status: '2H',
                rawSeconds: 65 * 60,
                clockStartedAt: null,
                scoreA: 2,
                scoreB: 1,
                stats: {
                    A: {
                        scorers: [
                            { name: squadA[3].name, minute: '12', assist: squadA[2].name },
                            { name: squadA[4].name, minute: '51', assist: 'None' }
                        ],
                        goals: [
                            { name: squadA[3].name, minute: '12', assist: squadA[2].name },
                            { name: squadA[4].name, minute: '51', assist: 'None' }
                        ],
                        yellows: [{ name: squadA[1].name, minute: '33' }],
                        reds: [{ name: squadA[2].name, minute: '58' }],
                        shots: 8,
                        shotsOnTarget: 4,
                        possession: 54,
                        fouls: 6,
                        corners: 3
                    },
                    B: {
                        scorers: [{ name: squadB[4].name, minute: '24', assist: 'None' }],
                        goals: [{ name: squadB[4].name, minute: '24', assist: 'None' }],
                        yellows: [{ name: squadB[2].name, minute: '41' }],
                        reds: [],
                        shots: 5,
                        shotsOnTarget: 2,
                        possession: 46,
                        fouls: 7,
                        corners: 2
                    }
                },
                subsEvents: {
                    A: [{ out: squadA[4].name, in: squadA[5].name, minute: '60' }],
                    B: []
                },
                commentary: [{ minute: 12, text: `Goal by ${squadA[3].name}!` }]
            };
            break;
        default:
            throw new Error(`Unknown match fixture preset: "${preset}"`);
    }

    return deepMerge(deepMerge(common, presetData), overrides);
}

export function seedDirectorState(store, matchId, sessionKey, statePatch = {}) {
    if (!store || !matchId || !sessionKey) {
        throw new Error('seedDirectorState requires (store, matchId, sessionKey, statePatch)');
    }
    const docPath = `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`;
    store.setDoc(docPath, {
        updatedAt: Date.now(),
        ...statePatch
    }, { merge: true });
    return store.getDoc(docPath).data;
}

export async function openCustomCameraPage(harness, {
    matchId,
    sessionKey,
    camName = 'Midfield',
    initScripts = [],
    autoJoin = true
} = {}) {
    if (!sessionKey) {
        throw new Error('openCustomCameraPage requires sessionKey');
    }
    const page = await harness.openRawPage({
        pathWithQuery: `/broadcast_overlay.html?id=${encodeURIComponent(matchId)}&mode=camera&key=${encodeURIComponent(sessionKey)}`,
        authUser: null,
        initScripts
    });

    if (!autoJoin) {
        return { page, camId: null };
    }

    await page.waitForSelector('#fan-cam-label-input', { visible: true, timeout: 15000 });
    await page.type('#fan-cam-label-input', camName);
    await page.click('#btn-start-fan-camera');

    const camId = await page.waitForFunction((mid) => {
        return sessionStorage.getItem('scorepo_cam_id_' + mid) || null;
    }, { timeout: 15000 }, matchId);

    const deadline = Date.now() + 15000;
    while (Date.now() <= deadline) {
        const snap = harness.firestoreStore.getDoc(
            `matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId}`
        );
        if (snap.exists) break;
        await new Promise((r) => setTimeout(r, 75));
    }

    return { page, camId };
}

export async function setupBroadcastStudio(harness, {
    matchId = uniqueMatchId('m-studio'),
    preset = 'standard',
    overrides = {},
    cameras = ['Cam 1', 'Cam 2'],
    openProgram = true,
    openOverlay = true,
    overlayPos = 'top-left',
    overlayHud = true,
    pinIndices = [],
    activeIndex = 0,
    view,
    user
} = {}) {
    harness.seedMatch(matchId, buildMatchFixture(preset, overrides));

    const directorOpts = { matchId };
    if (user !== undefined) directorOpts.user = user;
    if (view !== undefined) directorOpts.view = view;
    const { page: directorPage, sessionKey } = await harness.openDirectorPage(directorOpts);

    const cameraEntries = [];
    for (let i = 0; i < cameras.length; i++) {
        const spec = typeof cameras[i] === 'string'
            ? { name: cameras[i], initScripts: null }
            : { name: cameras[i]?.name || `Cam ${i + 1}`, initScripts: cameras[i]?.initScripts || null };

        const cam = spec.initScripts
            ? await openCustomCameraPage(harness, {
                matchId,
                sessionKey,
                camName: spec.name,
                initScripts: spec.initScripts,
                autoJoin: true
            })
            : await harness.openCameraPage({
                matchId,
                sessionKey,
                camName: spec.name,
                autoJoin: true
            });

        await cam.page.waitForFunction(() => {
            const v = document.getElementById('camera-video');
            if (!v || v.readyState < 2 || v.videoWidth <= 0) return null;
            return { readyState: v.readyState, videoWidth: v.videoWidth, videoHeight: v.videoHeight };
        }, { timeout: 20000 });

        await directorPage.waitForFunction((id) => {
            const list = document.getElementById('pending-cameras-list');
            return Boolean(list && list.innerHTML.includes(id));
        }, { timeout: 15000 }, cam.camId);

        await directorPage.eval((id) => window.approvePendingCamera(id), cam.camId);

        await cam.page.waitForFunction(() => {
            const el = document.getElementById('operator-tally-text');
            return Boolean(el && el.textContent && el.textContent.includes('APPROVED'));
        }, { timeout: 15000 });

        await directorPage.waitForFunction((id) => {
            const v = document.getElementById(`webrtc-vid-${id}`);
            return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
        }, { timeout: 20000 }, cam.camId);

        cameraEntries.push({
            camId: cam.camId,
            camName: spec.name,
            page: cam.page
        });
    }

    for (const idx of pinIndices) {
        const entry = cameraEntries[idx];
        if (!entry) continue;
        await directorPage.eval((id) => window.togglePinCamera(id), entry.camId);
        await directorPage.waitForFunction((id) => {
            const tile = document.getElementById(`cam-tile-${id}`);
            return Boolean(tile && tile.classList.contains('is-pinned'));
        }, { timeout: 10000 }, entry.camId);
    }

    let activeCamId = '';
    if (activeIndex !== null && activeIndex !== undefined && cameraEntries[activeIndex]) {
        const activeEntry = cameraEntries[activeIndex];
        activeCamId = activeEntry.camId;
        await directorPage.eval((id) => window.setActiveCamera(id, true), activeCamId);
        await activeEntry.page.waitForFunction(() => {
            const bar = document.getElementById('operator-tally-bar');
            return Boolean(bar && bar.classList.contains('is-on-air'));
        }, { timeout: 15000 });
    }

    let programPage = null;
    if (openProgram) {
        const prog = await harness.openProgramPage({ matchId, sessionKey });
        programPage = prog.page;
        if (activeCamId) {
            await programPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
            }, { timeout: 20000 }, activeCamId);
        }
    }

    let overlayPage = null;
    if (openOverlay) {
        const ov = await harness.openOverlayPage({ matchId, pos: overlayPos, hud: overlayHud });
        overlayPage = ov.page;
    }

    return {
        matchId,
        sessionKey,
        directorPage,
        cameras: cameraEntries,
        programPage,
        overlayPage
    };
}

export async function confirmUiDialog(page, { inputText, cancel = false, timeout = 8000 } = {}) {
    await page.waitForSelector('#scorepo-ui-dialog.open', { visible: true, timeout });
    if (inputText !== undefined) {
        await page.waitForSelector('#scorepo-ui-dialog .uid-input', { visible: true, timeout });
        await page.type('#scorepo-ui-dialog .uid-input', String(inputText));
    }
    const btnSel = cancel ? '#scorepo-ui-dialog .uid-btn-cancel' : '#scorepo-ui-dialog .uid-btn-confirm';
    await page.click(btnSel, { timeout });
    await page.waitForFunction(() => {
        const dlg = document.getElementById('scorepo-ui-dialog');
        return !dlg || !dlg.classList.contains('open');
    }, { timeout });
}

export async function cleanupOrphanPopups(harness) {
    if (!harness?.browser?._pages) return;
    for (const p of [...harness.browser._pages]) {
        try {
            await p.close();
        } catch (_) {}
    }
}

export async function withStudioHarness(t, optsOrFn, maybeFn) {
    const opts = typeof optsOrFn === 'function' ? {} : (optsOrFn || {});
    const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
    if (typeof fn !== 'function') {
        throw new Error('withStudioHarness requires a test callback function');
    }

    let harness = null;
    t.after(async () => {
        if (harness) {
            await harness.close().catch(() => {});
            harness = null;
        }
    });

    try {
        harness = await launchStudioHarness(opts);
        return await fn(harness);
    } finally {
        if (harness) {
            await harness.close().catch(() => {});
            harness = null;
        }
    }
}
