export const ALL_POSITION_OPTIONS = [
    'GK', 'LB', 'LCB', 'CB', 'RCB', 'RB', 'LWB', 'RWB',
    'LDM', 'CDM', 'RDM', 'LM', 'LCM', 'CM', 'RCM', 'RM',
    'LAM', 'CAM', 'RAM', 'LW', 'LF', 'CF', 'RF', 'RW',
    'LS', 'ST', 'RS'
];

export const POSITION_COORDS = {
    'GK': { x: 50, y: 92 },
    'LB': { x: 15, y: 75 }, 'LCB': { x: 35, y: 80 }, 'CB': { x: 50, y: 80 }, 'RCB': { x: 65, y: 80 }, 'RB': { x: 85, y: 75 },
    'LWB': { x: 10, y: 65 }, 'RWB': { x: 90, y: 65 },
    'LDM': { x: 35, y: 65 }, 'CDM': { x: 50, y: 65 }, 'RDM': { x: 65, y: 65 },
    'LM': { x: 15, y: 50 }, 'LCM': { x: 35, y: 55 }, 'CM': { x: 50, y: 55 }, 'RCM': { x: 65, y: 55 }, 'RM': { x: 85, y: 50 },
    'LAM': { x: 35, y: 40 }, 'CAM': { x: 50, y: 40 }, 'RAM': { x: 65, y: 40 },
    'LW': { x: 15, y: 25 }, 'LF': { x: 35, y: 25 }, 'CF': { x: 50, y: 25 }, 'RF': { x: 65, y: 25 }, 'RW': { x: 85, y: 25 },
    'LS': { x: 35, y: 12 }, 'ST': { x: 50, y: 12 }, 'RS': { x: 65, y: 12 }
};

export const FORMATION_PRESETS = {
    11: {
        '4-3-3': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LCM', 'CM', 'RCM', 'LW', 'ST', 'RW'],
        '4-4-2': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LM', 'LCM', 'RCM', 'RM', 'LS', 'RS'],
        '4-2-3-1': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LDM', 'RDM', 'LAM', 'CAM', 'RAM', 'ST'],
        '4-1-4-1': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'CDM', 'LM', 'LCM', 'RCM', 'RM', 'ST'],
        '4-3-1-2': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LCM', 'CDM', 'RCM', 'CAM', 'LS', 'RS'],
        '3-5-2': ['GK', 'LCB', 'CB', 'RCB', 'LWB', 'LCM', 'CDM', 'RCM', 'RWB', 'LS', 'RS'],
        '3-4-3': ['GK', 'LCB', 'CB', 'RCB', 'LM', 'LCM', 'RCM', 'RM', 'LW', 'ST', 'RW'],
        '3-4-1-2': ['GK', 'LCB', 'CB', 'RCB', 'LM', 'LCM', 'RCM', 'RM', 'CAM', 'LS', 'RS'],
        '5-3-2': ['GK', 'LWB', 'LCB', 'CB', 'RCB', 'RWB', 'LCM', 'CDM', 'RCM', 'LS', 'RS'],
        '5-4-1': ['GK', 'LWB', 'LCB', 'CB', 'RCB', 'RWB', 'LM', 'LCM', 'RCM', 'RM', 'ST'],
        '4-1-2-1-2': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'CDM', 'LCM', 'RCM', 'CAM', 'LS', 'RS'],
        '4-2-2-2': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LDM', 'RDM', 'LAM', 'RAM', 'LS', 'RS'],
        '4-3-2-1': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LCM', 'CM', 'RCM', 'LAM', 'RAM', 'ST'],
        '4-2-4': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LCM', 'RCM', 'LW', 'LS', 'RS', 'RW'],
        '3-2-4-1': ['GK', 'LCB', 'CB', 'RCB', 'LDM', 'RDM', 'LM', 'LAM', 'RAM', 'RM', 'ST'],
        '3-1-4-2': ['GK', 'LCB', 'CB', 'RCB', 'CDM', 'LM', 'LCM', 'RCM', 'RM', 'LS', 'RS'],
        '3-4-2-1': ['GK', 'LCB', 'CB', 'RCB', 'LM', 'LCM', 'RCM', 'RM', 'LAM', 'RAM', 'ST'],
        '4-5-1': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LM', 'LCM', 'CM', 'RCM', 'RM', 'ST'],
        '4-4-1-1': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LM', 'LCM', 'RCM', 'RM', 'CAM', 'ST']
    },
    10: {
        '3-3-3': ['GK', 'LCB', 'CB', 'RCB', 'LCM', 'CM', 'RCM', 'LW', 'ST', 'RW'],
        '4-3-2': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LCM', 'CM', 'RCM', 'LS', 'RS'],
        '3-4-2': ['GK', 'LCB', 'CB', 'RCB', 'LM', 'LCM', 'RCM', 'RM', 'LS', 'RS'],
        '4-4-1': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LM', 'LCM', 'RCM', 'RM', 'ST'],
        '3-2-4': ['GK', 'LCB', 'CB', 'RCB', 'LCM', 'RCM', 'LW', 'LAM', 'RAM', 'ST'],
        '2-4-3': ['GK', 'LCB', 'RCB', 'LM', 'LCM', 'RCM', 'RM', 'LW', 'ST', 'RW']
    },
    9: {
        '3-2-3': ['GK', 'LCB', 'CB', 'RCB', 'LCM', 'RCM', 'LW', 'ST', 'RW'],
        '3-3-2': ['GK', 'LCB', 'CB', 'RCB', 'LCM', 'CM', 'RCM', 'LS', 'RS'],
        '2-3-3': ['GK', 'LCB', 'RCB', 'LCM', 'CM', 'RCM', 'LW', 'ST', 'RW'],
        '3-4-1': ['GK', 'LCB', 'CB', 'RCB', 'LM', 'LCM', 'RCM', 'RM', 'ST'],
        '2-4-2': ['GK', 'LCB', 'RCB', 'LM', 'LCM', 'RCM', 'RM', 'LS', 'RS'],
        '2-2-4': ['GK', 'LCB', 'RCB', 'LCM', 'RCM', 'LW', 'LS', 'RS', 'RW'],
        '3-1-3-1': ['GK', 'LCB', 'CB', 'RCB', 'CDM', 'LM', 'CM', 'RM', 'ST'],
        '3-3-1-1': ['GK', 'LCB', 'CB', 'RCB', 'LCM', 'CM', 'RCM', 'CAM', 'ST'],
        '2-3-2-1': ['GK', 'LCB', 'RCB', 'LCM', 'CM', 'RCM', 'LAM', 'RAM', 'ST'],
        '4-3-1': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LCM', 'CM', 'RCM', 'ST'],
        '4-2-2': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LCM', 'RCM', 'LS', 'RS'],
        '4-2-1-1': ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LCM', 'RCM', 'CAM', 'ST'],
        '3-1-2-2': ['GK', 'LCB', 'CB', 'RCB', 'CDM', 'LCM', 'RCM', 'LS', 'RS'],
        '2-2-3-1': ['GK', 'LCB', 'RCB', 'LCM', 'RCM', 'LW', 'CAM', 'RW', 'ST'],
        '2-1-4-1': ['GK', 'LCB', 'RCB', 'CDM', 'LM', 'LCM', 'RCM', 'RM', 'ST'],
        '2-2-1-2': ['GK', 'LCB', 'RCB', 'LCM', 'RCM', 'CAM', 'LS', 'RS', 'ST']
    },
    8: {
        '3-2-2': ['GK', 'LCB', 'CB', 'RCB', 'LCM', 'RCM', 'LS', 'RS'],
        '2-3-2': ['GK', 'LCB', 'RCB', 'LCM', 'CM', 'RCM', 'LS', 'RS'],
        '2-2-3': ['GK', 'LCB', 'RCB', 'LCM', 'RCM', 'LW', 'ST', 'RW'],
        '3-3-1': ['GK', 'LCB', 'CB', 'RCB', 'LCM', 'CM', 'RCM', 'ST'],
        '2-4-1': ['GK', 'LCB', 'RCB', 'LM', 'LCM', 'RCM', 'RM', 'ST']
    },
    7: {
        '2-3-1': ['GK', 'LCB', 'RCB', 'LCM', 'CM', 'RCM', 'ST'],
        '3-2-1': ['GK', 'LCB', 'CB', 'RCB', 'LCM', 'RCM', 'ST'],
        '2-2-2': ['GK', 'LCB', 'RCB', 'LCM', 'RCM', 'LS', 'RS'],
        '2-1-2-1': ['GK', 'LCB', 'RCB', 'CDM', 'LAM', 'RAM', 'ST'],
        '3-1-2': ['GK', 'LCB', 'CB', 'RCB', 'CDM', 'LS', 'RS'],
        '1-3-2': ['GK', 'CB', 'LM', 'CM', 'RM', 'LS', 'RS'],
        '1-4-1': ['GK', 'CB', 'LM', 'LCM', 'RCM', 'RM', 'ST']
    },
    6: {
        '2-2-1': ['GK', 'LCB', 'RCB', 'LCM', 'RCM', 'ST'],
        '2-1-2': ['GK', 'LCB', 'RCB', 'CM', 'LS', 'RS'],
        '1-3-1': ['GK', 'CB', 'LM', 'CM', 'RM', 'ST'],
        '1-2-2': ['GK', 'CB', 'LCM', 'RCM', 'LS', 'RS'],
        '3-1-1': ['GK', 'LCB', 'CB', 'RCB', 'CM', 'ST']
    },
    5: {
        '2-1-1': ['GK', 'LCB', 'RCB', 'CM', 'ST'],
        '1-2-1': ['GK', 'CB', 'LCM', 'RCM', 'ST'],
        '1-1-2': ['GK', 'CB', 'CM', 'LS', 'RS'],
        '2-2': ['GK', 'LCB', 'RCB', 'LS', 'RS']
    }
};

function escapePitchHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[m]));
}

export function clampPitchCoord(val) {
    const num = Number(val);
    return Math.max(6, Math.min(94, Number.isFinite(num) ? num : 50));
}

export function inferPositionFromCoords(x, y) {
    const px = clampPitchCoord(x);
    const py = clampPitchCoord(y);
    if (py >= 86 && Math.abs(px - 50) <= 22) return 'GK';
    let bestPos = 'CM';
    let bestDist = Infinity;
    for (const [pos, pt] of Object.entries(POSITION_COORDS)) {
        if (pos === 'GK' && py < 85) continue;
        const dist = Math.hypot((px - pt.x) * 0.9, (py - pt.y) * 1.15);
        if (dist < bestDist) {
            bestDist = dist;
            bestPos = pos;
        }
    }
    return bestPos;
}

export function solveMinCostAssignment(costMatrix) {
    const n = costMatrix.length;
    const m = n ? costMatrix[0].length : 0;
    if (n === 0 || m === 0) return [];
    const u = Array(n + 1).fill(0);
    const v = Array(m + 1).fill(0);
    const p = Array(m + 1).fill(0);
    const way = Array(m + 1).fill(0);
    for (let i = 1; i <= n; i++) {
        p[0] = i;
        let j0 = 0;
        const minv = Array(m + 1).fill(Infinity);
        const used = Array(m + 1).fill(false);
        do {
            used[j0] = true;
            const i0 = p[j0];
            let delta = Infinity;
            let j1 = 0;
            for (let j = 1; j <= m; j++) {
                if (used[j]) continue;
                const cur = costMatrix[i0 - 1][j - 1] - u[i0] - v[j];
                if (cur < minv[j]) {
                    minv[j] = cur;
                    way[j] = j0;
                }
                if (minv[j] < delta) {
                    delta = minv[j];
                    j1 = j;
                }
            }
            for (let j = 0; j <= m; j++) {
                if (used[j]) {
                    u[p[j]] += delta;
                    v[j] -= delta;
                } else {
                    minv[j] -= delta;
                }
            }
            j0 = j1;
        } while (p[j0] !== 0);
        do {
            const j1 = way[j0];
            p[j0] = p[j1];
            j0 = j1;
        } while (j0 !== 0);
    }
    const assignment = Array(n).fill(-1);
    for (let j = 1; j <= m; j++) {
        if (p[j] > 0) assignment[p[j] - 1] = j - 1;
    }
    return assignment;
}

export function getPresetsForCount(ppt) {
    const count = Number(ppt) || 9;
    return FORMATION_PRESETS[count] || FORMATION_PRESETS[11] || FORMATION_PRESETS[9] || {};
}

export function getFormationSlotList(ppt, formation = '') {
    const presets = getPresetsForCount(ppt);
    const fallbackName = Object.keys(presets)[0];
    return presets[formation] || presets[fallbackName] || ['GK', 'LB', 'CB', 'RB', 'LM', 'CM', 'RM', 'LW', 'ST'];
}

export function populateFormationSelect(selectEl, ppt, activeFormation = '') {
    if (!selectEl) return;
    const presets = getPresetsForCount(ppt);
    const opts = Object.keys(presets);
    selectEl.innerHTML = ['<option value="">Custom Formation</option>', ...opts.map((f) => `<option value="${escapePitchHtml(f)}">${escapePitchHtml(f)}</option>`)].join('');
    selectEl.value = activeFormation && presets[activeFormation] ? activeFormation : '';
}

export function assignStartersToPresetSlots(starters, config, cloneFn = (p) => ({ ...p })) {
    const slots = config.map((pos) => ({
        pos,
        x: POSITION_COORDS[pos]?.x ?? 50,
        y: POSITION_COORDS[pos]?.y ?? 50
    }));
    const count = Math.min(starters.length, slots.length);
    if (count === 0) return { cost: 0, mapped: [] };
    const subset = starters.slice(0, count);
    const costMatrix = subset.map((s) => {
        const sx = (s.x !== null && s.x !== undefined && Number.isFinite(Number(s.x))) ? Number(s.x) : (POSITION_COORDS[s.pos]?.x ?? 50);
        const sy = (s.y !== null && s.y !== undefined && Number.isFinite(Number(s.y))) ? Number(s.y) : (POSITION_COORDS[s.pos]?.y ?? 50);
        return slots.map((slot) => Math.pow(sx - slot.x, 2) + Math.pow(sy - slot.y, 2));
    });
    const match = solveMinCostAssignment(costMatrix);
    let totalCost = 0;
    const mapped = starters.map((s, idx) => {
        const slotIdx = idx < count ? match[idx] : -1;
        if (slotIdx !== -1 && slots[slotIdx]) {
            totalCost += costMatrix[idx][slotIdx];
            const targetSlot = slots[slotIdx];
            return { ...cloneFn(s), pos: targetSlot.pos, x: targetSlot.x, y: targetSlot.y };
        }
        const fx = clampPitchCoord(s.x ?? 50);
        const fy = clampPitchCoord(s.y ?? 50);
        return { ...cloneFn(s), pos: inferPositionFromCoords(fx, fy), x: fx, y: fy };
    });
    return { cost: totalCost, mapped };
}

export function findBestFormationName(starters, ppt) {
    const presets = getPresetsForCount(ppt);
    const presetNames = Object.keys(presets);
    if (!presetNames.length) return '';
    if (!Array.isArray(starters) || starters.length === 0) return presetNames[0];
    let bestName = presetNames[0];
    let bestCost = Infinity;
    for (const name of presetNames) {
        const res = assignStartersToPresetSlots(starters, presets[name]);
        if (res.cost < bestCost) {
            bestCost = res.cost;
            bestName = name;
        }
    }
    return bestName;
}

function findNonOverlappingCoords(baseX, baseY, existing = []) {
    const offsets = [
        [0, 0],
        [7, 0], [-7, 0], [0, -6], [0, 6],
        [7, -6], [-7, -6], [7, 6], [-7, 6],
        [13, 0], [-13, 0], [0, -11], [0, 11],
        [13, -6], [-13, -6], [13, 6], [-13, 6],
        [18, 0], [-18, 0], [0, -16], [0, 16]
    ];
    for (const [dx, dy] of offsets) {
        const cx = clampPitchCoord(baseX + dx);
        const cy = clampPitchCoord(baseY + dy);
        const collides = existing.some((p) => {
            const px = Number.isFinite(Number(p.x)) ? Number(p.x) : (POSITION_COORDS[p.pos]?.x ?? 50);
            const py = Number.isFinite(Number(p.y)) ? Number(p.y) : (POSITION_COORDS[p.pos]?.y ?? 50);
            return Math.hypot(px - cx, py - cy) < 6.5;
        });
        if (!collides) return { x: cx, y: cy };
    }
    return { x: clampPitchCoord(baseX), y: clampPitchCoord(baseY) };
}

export function seedDefaultStartersFromSquad(squad, ppt, formation = '', cloneFn = (p) => ({ ...p }), options = {}) {
    const list = Array.isArray(squad) ? squad : [];
    const limit = Math.max(1, Number(ppt) || 9);
    const allowUnlimited = Boolean(options?.allowUnlimited);
    const withCoords = list.filter((p) => (p.starter === true || (p.x !== null && p.x !== undefined && p.y !== null && p.y !== undefined && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))));
    if (withCoords.length > 0) {
        const selected = allowUnlimited ? withCoords : withCoords.slice(0, limit);
        return selected.map((p) => {
            const hasXY = p.x !== null && p.x !== undefined && p.y !== null && p.y !== undefined && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y));
            const fallbackPt = POSITION_COORDS[p.pos] || { x: 50, y: 50 };
            const x = clampPitchCoord(hasXY ? p.x : fallbackPt.x);
            const y = clampPitchCoord(hasXY ? p.y : fallbackPt.y);
            const pos = p.pos && p.pos !== 'SUB' && p.pos !== 'POS' ? p.pos : inferPositionFromCoords(x, y);
            return { ...cloneFn(p), pos, x, y };
        });
    }

    // Legacy teams without coordinates: spread positional players cleanly on formation slots
    const legacyPositioned = list.filter((p) => p.pos && p.pos !== 'SUB' && p.pos !== 'POS' && POSITION_COORDS[p.pos]);
    if (legacyPositioned.length === 0) return [];
    const subset = (allowUnlimited ? legacyPositioned : legacyPositioned.slice(0, limit)).map((p) => {
        const pt = POSITION_COORDS[p.pos];
        return { ...cloneFn(p), x: pt.x, y: pt.y };
    });
    const targetFormation = formation && getPresetsForCount(limit)[formation]
        ? formation
        : findBestFormationName(subset, limit);
    const slots = getFormationSlotList(limit, targetFormation);
    const { mapped } = assignStartersToPresetSlots(subset, slots, cloneFn);
    if (!allowUnlimited || mapped.length <= limit) return mapped;
    // Spread any extra positioned players slightly so none stack identically
    const placed = mapped.slice(0, limit);
    for (let i = limit; i < mapped.length; i++) {
        const extra = mapped[i];
        const base = POSITION_COORDS[extra.pos] || { x: extra.x ?? 50, y: extra.y ?? 50 };
        const freePt = findNonOverlappingCoords(base.x, base.y, placed);
        placed.push({ ...extra, x: freePt.x, y: freePt.y, pos: extra.pos || inferPositionFromCoords(freePt.x, freePt.y) });
    }
    return placed;
}

export function findNearestTokenTarget(pitchRect, clientX, clientY, starters = [], ignoreIdx = -1) {
    const x = ((clientX - pitchRect.left) / pitchRect.width) * 100;
    const y = ((clientY - pitchRect.top) / pitchRect.height) * 100;
    let bestIdx = -1;
    let bestDist = 11;
    starters.forEach((s, idx) => {
        if (idx === ignoreIdx) return;
        const sx = s.x ?? POSITION_COORDS[s.pos]?.x ?? 50;
        const sy = s.y ?? POSITION_COORDS[s.pos]?.y ?? 50;
        const dist = Math.hypot(sx - x, sy - y);
        if (dist < bestDist) {
            bestDist = dist;
            bestIdx = idx;
        }
    });
    return { x: clampPitchCoord(x), y: clampPitchCoord(y), targetIdx: bestIdx };
}

export function autoFillLineup({ starters = [], fullSquad = [], ppt = 9, formation = '', getKey = (p) => p.name, cloneFn = (p) => ({ ...p }), allowUnlimited = false }) {
    const nextStarters = starters.map(cloneFn);
    const starterKeys = new Set(nextStarters.map(getKey));
    const remaining = fullSquad.filter((p) => !starterKeys.has(getKey(p)));
    const slots = getFormationSlotList(ppt, formation);

    while ((allowUnlimited || nextStarters.length < ppt) && remaining.length > 0) {
        const occupied = new Set(nextStarters.map((s) => s.pos));
        const openSlot = slots.find((pos) => !occupied.has(pos));
        let chosen;
        let targetPos;
        if (openSlot) {
            targetPos = openSlot;
            let pickIdx = remaining.findIndex((p) => p.pos === targetPos);
            if (pickIdx === -1) pickIdx = 0;
            chosen = remaining.splice(pickIdx, 1)[0];
        } else {
            chosen = remaining.splice(0, 1)[0];
            const preferred = chosen.pos && chosen.pos !== 'SUB' && chosen.pos !== 'POS' && POSITION_COORDS[chosen.pos] ? chosen.pos : null;
            targetPos = preferred || slots[nextStarters.length % slots.length] || 'CM';
        }
        const baseCoords = POSITION_COORDS[targetPos] || { x: 50, y: 50 };
        const coords = allowUnlimited
            ? findNonOverlappingCoords(baseCoords.x, baseCoords.y, nextStarters)
            : baseCoords;
        nextStarters.push({ ...cloneFn(chosen), pos: targetPos, x: coords.x, y: coords.y });
    }
    return { starters: nextStarters, subs: remaining.map(cloneFn) };
}

export function applyFormationToLineup({ starters = [], fullSquad = [], ppt = 9, formation = '', getKey = (p) => p.name, cloneFn = (p) => ({ ...p }), allowUnlimited = false }) {
    const presets = getPresetsForCount(ppt);
    const config = presets[formation];
    if (!config) return null;

    if (starters.length > 0) {
        const { mapped } = assignStartersToPresetSlots(starters, config, cloneFn);
        const mappedKeys = new Set(mapped.map(getKey));
        const subs = fullSquad.filter((p) => !mappedKeys.has(getKey(p))).map(cloneFn);
        return { starters: mapped, subs, formation };
    }

    const newStarters = [];
    const remaining = [...fullSquad];
    config.forEach((pos) => {
        let pIdx = remaining.findIndex((p) => p.pos === pos);
        if (pIdx === -1) pIdx = 0;
        if (remaining[pIdx]) {
            const coords = POSITION_COORDS[pos] || { x: 50, y: 50 };
            newStarters.push({ ...cloneFn(remaining[pIdx]), pos, x: coords.x, y: coords.y });
            remaining.splice(pIdx, 1);
        }
    });
    if (allowUnlimited && remaining.length > 0) {
        while (remaining.length > 0) {
            const chosen = remaining.shift();
            const preferred = chosen.pos && chosen.pos !== 'SUB' && chosen.pos !== 'POS' && POSITION_COORDS[chosen.pos] ? chosen.pos : null;
            const targetPos = preferred || config[newStarters.length % config.length] || 'CM';
            const baseCoords = POSITION_COORDS[targetPos] || { x: 50, y: 50 };
            const coords = findNonOverlappingCoords(baseCoords.x, baseCoords.y, newStarters);
            newStarters.push({ ...cloneFn(chosen), pos: targetPos, x: coords.x, y: coords.y });
        }
    }
    return { starters: newStarters, subs: remaining.map(cloneFn), formation };
}

export function renderInteractivePitch({
    pitchEl,
    layerEl,
    trayEl,
    starters = [],
    fullSquad = [],
    ppt = 9,
    formation = '',
    allowUnlimited = false,
    getKey = (p) => p.name,
    cloneFn = (p) => ({ ...p }),
    tokenClass = '',
    getTokenStyle = null,
    showAvatar = false,
    starterCountEl = null,
    onChange,
    onWarn
}) {
    if (!pitchEl || !layerEl || !trayEl) return;

    layerEl.innerHTML = '';
    trayEl.innerHTML = '';

    if (starterCountEl) {
        if (allowUnlimited) {
            const total = fullSquad.length;
            starterCountEl.innerText = `${starters.length} / ${total} Positioned`;
            starterCountEl.className = 'ctrl-role-pill ' + (total > 0 && starters.length === total ? 'is-organizer' : '');
        } else {
            starterCountEl.innerText = `${starters.length} / ${ppt} Starters`;
            starterCountEl.className = 'ctrl-role-pill ' + (starters.length === ppt ? 'is-organizer' : '');
        }
    }

    const starterKeys = new Set(starters.map(getKey));

    const commit = (nextStarters) => {
        const keys = new Set(nextStarters.map(getKey));
        const nextSubs = fullSquad.filter((p) => !keys.has(getKey(p))).map(cloneFn);
        onChange({ starters: nextStarters, subs: nextSubs });
    };

    const placePlayer = (player, dropCoords = null, swapIdx = -1) => {
        const pKey = getKey(player);
        const nextStarters = starters.map(cloneFn);
        if (nextStarters.some((s) => getKey(s) === pKey)) return;

        if (!allowUnlimited && swapIdx >= 0 && nextStarters[swapIdx]) {
            const outgoing = nextStarters[swapIdx];
            const x = clampPitchCoord(outgoing.x ?? dropCoords?.x ?? POSITION_COORDS[outgoing.pos]?.x ?? 50);
            const y = clampPitchCoord(outgoing.y ?? dropCoords?.y ?? POSITION_COORDS[outgoing.pos]?.y ?? 50);
            const pos = inferPositionFromCoords(x, y);
            nextStarters[swapIdx] = { ...cloneFn(player), pos, x, y };
            commit(nextStarters);
            return;
        }

        if (!allowUnlimited && nextStarters.length >= ppt) {
            if (onWarn) onWarn(`Pitch already has ${ppt} starters. Drag onto a starter to swap or tap × to remove one.`);
            return;
        }

        if (dropCoords) {
            const x = clampPitchCoord(dropCoords.x);
            const y = clampPitchCoord(dropCoords.y);
            const targetPos = inferPositionFromCoords(x, y);
            nextStarters.push({ ...cloneFn(player), pos: targetPos, x, y });
        } else {
            const slots = getFormationSlotList(ppt, formation);
            const occupied = new Set(nextStarters.map((s) => s.pos));
            const openSlot = slots.find((pos) => !occupied.has(pos));
            const preferred = player.pos && player.pos !== 'SUB' && player.pos !== 'POS' && POSITION_COORDS[player.pos] ? player.pos : null;
            const targetPos = openSlot || preferred || slots[nextStarters.length % slots.length] || 'CM';
            const presetCoords = POSITION_COORDS[targetPos] || { x: 50, y: 50 };
            const coords = allowUnlimited
                ? findNonOverlappingCoords(presetCoords.x, presetCoords.y, nextStarters)
                : { x: clampPitchCoord(presetCoords.x), y: clampPitchCoord(presetCoords.y) };
            nextStarters.push({
                ...cloneFn(player),
                pos: targetPos,
                x: coords.x,
                y: coords.y
            });
        }
        commit(nextStarters);
    };

    starters.forEach((p, idx) => {
        const token = document.createElement('div');
        const hasPhoto = Boolean(showAvatar && p.image);
        token.className = `player-token ${tokenClass} ${hasPhoto ? 'has-avatar' : ''}`.trim();
        if (typeof getTokenStyle === 'function') {
            const style = getTokenStyle(p);
            if (style?.borderColor) token.style.borderColor = style.borderColor;
            if (style?.background) token.style.background = style.background;
            if (style?.color) token.style.color = style.color;
        }

        const safeName = escapePitchHtml(p.name || 'Player');
        const initials = String(p.name || 'P').trim().split(/\s+/).map((n) => n[0]).join('').slice(0, 2).toUpperCase();
        const centerHtml = (showAvatar && p.image)
            ? `<img src="${escapePitchHtml(p.image)}" alt="" class="token-avatar-img">`
            : `<span class="token-initials">${escapePitchHtml(initials)}</span>`;
        const capHtml = p.isCap ? `<span class="token-cap-badge" title="Captain">C</span>` : '';

        token.innerHTML = `
            <button type="button" class="token-remove-btn" title="${allowUnlimited ? 'Remove from pitch' : 'Move to bench'}">×</button>
            ${capHtml}
            ${centerHtml}
            <span class="token-pos-pill">${escapePitchHtml(p.pos || '')}</span>
            <div class="token-label">${safeName}</div>
        `;

        const coords = (p.x !== null && p.x !== undefined && Number.isFinite(Number(p.x)))
            ? { x: Number(p.x), y: Number(p.y) }
            : (POSITION_COORDS[p.pos] || { x: 50, y: 50 });
        token.style.left = `${coords.x}%`;
        token.style.top = `${coords.y}%`;

        token.querySelector('.token-remove-btn').addEventListener('pointerdown', (ev) => {
            ev.stopPropagation();
        });
        token.querySelector('.token-remove-btn').addEventListener('click', (ev) => {
            ev.stopPropagation();
            const nextStarters = starters.map(cloneFn);
            nextStarters.splice(idx, 1);
            commit(nextStarters);
        });

        token.addEventListener('pointerdown', (e) => {
            if (e.button && e.button !== 0) return;
            e.preventDefault();
            try { token.setPointerCapture(e.pointerId); } catch (_) {}
            token.classList.add('is-dragging');
            const pitchRect = pitchEl.getBoundingClientRect();
            let swapTargetIdx = -1;
            const posPill = token.querySelector('.token-pos-pill');

            const onMove = (mv) => {
                const res = findNearestTokenTarget(pitchRect, mv.clientX, mv.clientY, starters, idx);
                token.style.left = `${res.x}%`;
                token.style.top = `${res.y}%`;
                swapTargetIdx = allowUnlimited ? -1 : res.targetIdx;
                if (posPill) {
                    if (swapTargetIdx !== -1 && starters[swapTargetIdx]) {
                        const tx = starters[swapTargetIdx].x ?? 50;
                        const ty = starters[swapTargetIdx].y ?? 50;
                        posPill.innerText = inferPositionFromCoords(tx, ty);
                    } else {
                        posPill.innerText = inferPositionFromCoords(res.x, res.y);
                    }
                }
                layerEl.querySelectorAll('.player-token').forEach((el, tIdx) => {
                    el.classList.toggle('is-swap-target', !allowUnlimited && tIdx === swapTargetIdx);
                });
            };

            const onUp = (up) => {
                token.classList.remove('is-dragging');
                token.removeEventListener('pointermove', onMove);
                token.removeEventListener('pointerup', onUp);
                token.removeEventListener('pointercancel', onUp);
                layerEl.querySelectorAll('.player-token').forEach((el) => el.classList.remove('is-swap-target'));

                const insidePitch = up.clientX >= pitchRect.left && up.clientX <= pitchRect.right && up.clientY >= pitchRect.top && up.clientY <= pitchRect.bottom;
                const nextStarters = starters.map(cloneFn);
                if (!insidePitch) {
                    nextStarters.splice(idx, 1);
                    commit(nextStarters);
                    return;
                }

                const finalRes = findNearestTokenTarget(pitchRect, up.clientX, up.clientY, starters, idx);
                if (!allowUnlimited && finalRes.targetIdx !== -1 && nextStarters[finalRes.targetIdx]) {
                    const other = nextStarters[finalRes.targetIdx];
                    const oldX = coords.x;
                    const oldY = coords.y;
                    const targetX = other.x ?? 50;
                    const targetY = other.y ?? 50;
                    nextStarters[idx].x = targetX;
                    nextStarters[idx].y = targetY;
                    nextStarters[idx].pos = inferPositionFromCoords(targetX, targetY);
                    other.x = oldX;
                    other.y = oldY;
                    other.pos = inferPositionFromCoords(oldX, oldY);
                } else {
                    nextStarters[idx].x = finalRes.x;
                    nextStarters[idx].y = finalRes.y;
                    nextStarters[idx].pos = inferPositionFromCoords(finalRes.x, finalRes.y);
                }
                commit(nextStarters);
            };

            token.addEventListener('pointermove', onMove);
            token.addEventListener('pointerup', onUp);
            token.addEventListener('pointercancel', onUp);
        });

        layerEl.appendChild(token);
    });

    fullSquad.forEach((p) => {
        const isStarter = starterKeys.has(getKey(p));
        const el = document.createElement('div');
        el.className = `tray-player ${isStarter ? 'on-pitch' : ''}`;
        const posText = p.pos && p.pos !== 'SUB' && p.pos !== 'POS' ? escapePitchHtml(p.pos) : '';
        el.innerHTML = `<span>${escapePitchHtml(p.name)}</span>${p.isCap ? '<span class="tray-player-cap">C</span>' : ''}${posText ? `<span class="tray-player-pos">${posText}</span>` : ''}`;

        if (!isStarter) {
            el.addEventListener('pointerdown', (e) => {
                if (e.button && e.button !== 0) return;
                e.preventDefault();
                try { el.setPointerCapture(e.pointerId); } catch (_) {}
                const startX = e.clientX;
                const startY = e.clientY;
                let dragging = false;
                let ghost = null;

                const onMove = (mv) => {
                    if (!dragging && Math.hypot(mv.clientX - startX, mv.clientY - startY) >= 6) {
                        dragging = true;
                        ghost = document.createElement('div');
                        ghost.className = 'pitch-drag-ghost';
                        ghost.innerText = p.name;
                        document.body.appendChild(ghost);
                    }
                    if (!dragging || !ghost) return;
                    ghost.style.left = `${mv.clientX}px`;
                    ghost.style.top = `${mv.clientY}px`;
                    const pitchRect = pitchEl.getBoundingClientRect();
                    const res = findNearestTokenTarget(pitchRect, mv.clientX, mv.clientY, starters, -1);
                    const overPitch = mv.clientX >= pitchRect.left && mv.clientX <= pitchRect.right && mv.clientY >= pitchRect.top && mv.clientY <= pitchRect.bottom;
                    if (overPitch) {
                        const zonePos = (!allowUnlimited && res.targetIdx !== -1 && starters[res.targetIdx])
                            ? inferPositionFromCoords(starters[res.targetIdx].x ?? 50, starters[res.targetIdx].y ?? 50)
                            : inferPositionFromCoords(res.x, res.y);
                        ghost.innerText = `${p.name} (${zonePos})`;
                    } else {
                        ghost.innerText = p.name;
                    }
                    layerEl.querySelectorAll('.player-token').forEach((tok, tIdx) => {
                        tok.classList.toggle('is-swap-target', !allowUnlimited && overPitch && tIdx === res.targetIdx);
                    });
                };

                const onUp = (up) => {
                    el.removeEventListener('pointermove', onMove);
                    el.removeEventListener('pointerup', onUp);
                    el.removeEventListener('pointercancel', onUp);
                    if (ghost) ghost.remove();
                    layerEl.querySelectorAll('.player-token').forEach((tok) => tok.classList.remove('is-swap-target'));

                    if (!dragging) {
                        placePlayer(p);
                        return;
                    }

                    const pitchRect = pitchEl.getBoundingClientRect();
                    const overPitch = up.clientX >= pitchRect.left && up.clientX <= pitchRect.right && up.clientY >= pitchRect.top && up.clientY <= pitchRect.bottom;
                    if (overPitch) {
                        const res = findNearestTokenTarget(pitchRect, up.clientX, up.clientY, starters, -1);
                        placePlayer(p, { x: res.x, y: res.y }, allowUnlimited ? -1 : res.targetIdx);
                    }
                };

                el.addEventListener('pointermove', onMove);
                el.addEventListener('pointerup', onUp);
                el.addEventListener('pointercancel', onUp);
            });
        }
        trayEl.appendChild(el);
    });
}
