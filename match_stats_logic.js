export const DEFAULT_STAT_KEYS = ['goals', 'shots', 'shotsOnTarget', 'saves', 'fouls', 'corners', 'yellows', 'reds'];
export const EXTENDED_STAT_KEYS = ['offsides', 'chances', 'bigChances', 'touchesBox', 'passes', 'tackles', 'blocks', 'throws'];

const NUMERIC_STAT_KEYS = new Set(['shots', 'shotsOnTarget', 'corners', 'throws']);

function getPositionGroup(pos = '') {
    const p = String(pos || '').trim().toUpperCase();
    if (p === 'GK') return 'GK';
    if (['CB', 'LCB', 'RCB', 'LB', 'RB', 'LWB', 'RWB', 'DEF', 'SW'].includes(p)) return 'DEF';
    if (['ST', 'CF', 'LS', 'RS', 'LW', 'RW', 'FWD', 'SS'].includes(p)) return 'FWD';
    return 'MID';
}

export function getRatingColor(rating, isTopRated = false) {
    if (rating === null || rating === undefined || Number.isNaN(Number(rating))) return '#94a3b8';
    if (isTopRated) return '#2563eb';
    const r = Number(rating);
    if (r >= 7.0) return '#10b981';
    if (r >= 6.0) return '#f59e0b';
    return '#ef4444';
}

/**
 * Event-weighted 0-10 football player rating engine (FotMob / SofaScore style)
 * consistent with every match stat tracked by ScorePo, blended smoothly with fan votes.
 * Returns a number in [3.0, 10.0] (1 decimal) or null if player did not participate / match pending or forfeited.
 */
export function computePlayerMatchRating(match, playerName, side, playerPos = '') {
    if (!match || !playerName) return null;
    if (!match.status || match.status === 'Pending' || match.forfeitedBy) return null;

    const target = normName(playerName);
    if (!target || target === 'anonymous' || target === 'unknown' || target === 'goal') return null;

    const oppSide = side === 'A' ? 'B' : 'A';
    const teamStats = match.stats?.[side] || {};
    const oppStats = match.stats?.[oppSide] || {};
    const lineup = match[`lineup${side}`] || {};
    const starters = Array.isArray(lineup.starters) ? lineup.starters : [];
    const subs = Array.isArray(lineup.subs) ? lineup.subs : [];
    const subsEvents = Array.isArray(match.subsEvents?.[side]) ? match.subsEvents[side] : [];

    const starterObj = starters.find((p) => normName(p?.name) === target);
    const subObj = subs.find((p) => normName(p?.name) === target);
    const subbedOn = subsEvents.some((ev) => normName(ev?.in || ev?.playerIn || '') === target);

    const scorers = Array.isArray(teamStats.scorers) ? teamStats.scorers : [];
    const oppScorers = Array.isArray(oppStats.scorers) ? oppStats.scorers : [];

    let goals = 0;
    let assists = 0;
    scorers.forEach((ev) => {
        if (!isOwnGoalEvent(ev) && normName(getEventName(ev)) === target) goals++;
        if (!isOwnGoalEvent(ev) && ev?.assist && ev.assist !== 'None' && normName(ev.assist) === target) assists++;
    });

    let ownGoals = 0;
    oppScorers.forEach((ev) => {
        if (isOwnGoalEvent(ev)) {
            const baseName = getEventName(ev).replace(/\s*\(OG\)\s*$/i, '');
            if (normName(baseName) === target) ownGoals++;
        }
    });

    const yellows = countNamedPlayer(Array.isArray(teamStats.yellows) ? teamStats.yellows : [], playerName);
    const reds = countNamedPlayer(Array.isArray(teamStats.reds) ? teamStats.reds : [], playerName);
    const saves = Array.isArray(teamStats.saves) ? countNamedPlayer(teamStats.saves, playerName) : 0;
    const shotEvents = Array.isArray(teamStats.shotEvents) ? teamStats.shotEvents : [];
    let shotsOnTargetByPlayer = 0;
    let shotsOffTargetByPlayer = 0;
    shotEvents.forEach((ev) => {
        if (normName(getEventName(ev)) === target) {
            if (ev?.onTarget) shotsOnTargetByPlayer++;
            else shotsOffTargetByPlayer++;
        }
    });
    const fouls = Array.isArray(teamStats.fouls) ? countNamedPlayer(teamStats.fouls, playerName) : 0;
    const offsides = Array.isArray(teamStats.offsides) ? countNamedPlayer(teamStats.offsides, playerName) : 0;
    const chances = Array.isArray(teamStats.chances) ? countNamedPlayer(teamStats.chances, playerName) : 0;
    const bigChances = Array.isArray(teamStats.bigChances) ? countNamedPlayer(teamStats.bigChances, playerName) : 0;
    const touchesBox = Array.isArray(teamStats.touchesBox) ? countNamedPlayer(teamStats.touchesBox, playerName) : 0;
    const passes = Array.isArray(teamStats.passes) ? countNamedPlayer(teamStats.passes, playerName) : 0;
    const tackles = Array.isArray(teamStats.tackles) ? countNamedPlayer(teamStats.tackles, playerName) : 0;
    const blocks = Array.isArray(teamStats.blocks) ? countNamedPlayer(teamStats.blocks, playerName) : 0;

    // Look up fan votes (match both exact and case-insensitive key)
    let ratingObj = match.ratings?.[playerName] || null;
    if (!ratingObj && match.ratings && typeof match.ratings === 'object') {
        const hitKey = Object.keys(match.ratings).find((k) => normName(k) === target);
        if (hitKey) ratingObj = match.ratings[hitKey];
    }
    const fanVotes = Number(ratingObj?.votes) || 0;
    const fanSum = Number(ratingObj?.sum) || 0;
    const isMotm = normName(match.motm || match.stats?.motm?.name || '') === target;

    const hasAnyEvent = (goals + assists + ownGoals + saves + shotsOnTargetByPlayer + shotsOffTargetByPlayer + yellows + reds + fouls + offsides + chances + bigChances + touchesBox + passes + tackles + blocks) > 0;
    const participated = Boolean(starterObj || subbedOn || hasAnyEvent || fanVotes > 0 || isMotm);
    if (!participated) return null;

    const pos = playerPos || starterObj?.pos || subObj?.pos || '';
    const posGroup = getPositionGroup(pos);
    const posUpper = String(pos || '').trim().toUpperCase();
    const isFullback = ['LB', 'RB', 'LWB', 'RWB'].includes(posUpper);

    let score = starterObj ? 6.3 : 6.1;

    // 1. Goals with diminishing returns (defenders & GKs get highest credit for scoring)
    const goalBase = posGroup === 'FWD' ? 1.05 : (posGroup === 'MID' ? 1.15 : 1.40);
    for (let i = 0; i < goals; i++) {
        score += goalBase * Math.pow(0.78, i);
    }

    // 2. Assists with diminishing returns (extra credit for overlapping/ball-playing defenders)
    const assistBase = posGroup === 'DEF' ? 0.80 : (posGroup === 'GK' ? 0.90 : 0.65);
    for (let i = 0; i < assists; i++) {
        score += assistBase * Math.pow(0.80, i);
    }

    // 3. Goalkeeper & goal-line saves (serious GK shot-stopping evaluation)
    if (saves > 0) {
        const saveBase = posGroup === 'GK' ? 0.36 : 0.45;
        for (let i = 0; i < saves; i++) {
            score += saveBase * Math.pow(0.90, i);
        }
    }

    // 4. Shots & shots on target (non-goal testing of keeper / attacking threat)
    if (shotsOnTargetByPlayer > 0) score += Math.min(0.75, shotsOnTargetByPlayer * 0.15);
    if (shotsOffTargetByPlayer > 0) score += Math.min(0.25, shotsOffTargetByPlayer * 0.05);

    // 5. Penalty shootout events
    const penEvents = Array.isArray(match.penaltyEvents?.[side]) ? match.penaltyEvents[side] : [];
    penEvents.forEach((ev) => {
        if (normName(ev?.taker || '') === target) {
            if (ev.outcome === 'scored') score += 0.25;
            else if (ev.outcome === 'missed') score -= 0.25;
        }
    });

    // 6. Discipline & errors
    score -= ownGoals * 1.0;
    score -= yellows * 0.40;
    score -= reds * 1.60;
    score -= Math.min(0.50, fouls * 0.08);
    score -= Math.min(0.30, offsides * 0.08);

    // 7. Extended individual positive actions (position-weighted so defenders get real credit)
    const chanceWeight = posGroup === 'DEF' ? 0.24 : 0.20;
    const bigChanceWeight = posGroup === 'DEF' ? 0.34 : 0.30;
    score += Math.min(1.05, bigChances * bigChanceWeight);
    score += Math.min(0.85, chances * chanceWeight);

    const tackleBase = posGroup === 'DEF' ? 0.24 : (posGroup === 'MID' ? 0.20 : 0.15);
    const tackleCap = posGroup === 'DEF' ? 1.30 : (posGroup === 'MID' ? 1.00 : 0.65);
    let tackleGain = 0;
    for (let i = 0; i < tackles; i++) tackleGain += tackleBase * Math.pow(0.92, i);
    score += Math.min(tackleCap, tackleGain);

    const blockBase = posGroup === 'DEF' ? 0.28 : (posGroup === 'MID' ? 0.22 : 0.16);
    const blockCap = posGroup === 'DEF' ? 1.40 : (posGroup === 'MID' ? 1.00 : 0.65);
    let blockGain = 0;
    for (let i = 0; i < blocks; i++) blockGain += blockBase * Math.pow(0.92, i);
    score += Math.min(blockCap, blockGain);

    score += Math.min(0.45, touchesBox * 0.05);
    const passWeight = (posGroup === 'MID' || posGroup === 'DEF') ? 0.03 : 0.02;
    score += Math.min(0.65, passes * passWeight);

    // 8. Team-wide connected stats (possession, shots, SOT, corners, offsides, throws, big chances, result)
    const myScore = Number(match[`score${side}`]) || 0;
    const oppScore = Number(match[`score${oppSide}`]) || 0;
    const isFinished = ['FINISHED', 'FT'].includes(match.status);
    const myPoss = Number(teamStats.possession ?? match[`possession${side}`] ?? 50);
    const myShots = Math.max(0, Number(teamStats.shots) || 0);
    const mySot = Math.max(0, Number(teamStats.shotsOnTarget) || 0);
    const myCorners = Math.max(0, Number(teamStats.corners) || 0);
    const myThrows = Array.isArray(teamStats.throws) ? teamStats.throws.length : Math.max(0, Number(teamStats.throws) || 0);
    const oppShots = Math.max(0, Number(oppStats.shots) || 0);
    const oppSot = Math.max(0, Number(oppStats.shotsOnTarget) || 0);
    const oppCorners = Math.max(0, Number(oppStats.corners) || 0);
    const oppOffsides = Array.isArray(oppStats.offsides) ? oppStats.offsides.length : Math.max(0, Number(oppStats.offsides) || 0);
    const oppBigChances = Array.isArray(oppStats.bigChances) ? oppStats.bigChances.length : Math.max(0, Number(oppStats.bigChances) || 0);

    if (starterObj || subbedOn) {
        // 8a. Clean sheets & conceded goals
        if (isFinished && oppScore === 0) {
            if (posGroup === 'GK') score += 0.70;
            else if (posGroup === 'DEF') score += 0.65;
            else if (posGroup === 'MID') score += 0.20;
            else score += 0.08;
        } else if (oppScore >= 1) {
            if (posGroup === 'GK') {
                const concededPenalty = 0.10 + Math.max(0, oppScore - 1) * 0.22;
                score -= Math.min(1.0, concededPenalty);
            } else if (posGroup === 'DEF' && oppScore >= 2) {
                // Soften conceded penalty if the defender personally worked hard (tackles + blocks >= 3)
                const personalEffortRelief = (tackles + blocks) >= 3 ? 0.12 : 0;
                const defPenalty = Math.max(0, Math.min(0.55, (oppScore - 1) * 0.12) - personalEffortRelief);
                score -= defPenalty;
            }
        }

        // 8b. Comprehensive Defender & GK defensive unit credits (capped so passive team bonuses stay realistic)
        let unitDefBonus = 0;
        if (posGroup === 'DEF') {
            // Implied defensive stops: opponent SOT that were neither goals, GK saves, nor logged blocks
            const oppNonOgGoals = countNonOgGoals(oppStats);
            const teamTotalSaves = Array.isArray(teamStats.saves)
                ? teamStats.saves.length
                : Math.max(0, parseInt(teamStats.saves, 10) || 0);
            const teamTotalBlocks = Array.isArray(teamStats.blocks) ? teamStats.blocks.length : 0;
            const impliedDefStops = Math.max(0, oppSot - oppNonOgGoals - teamTotalSaves - teamTotalBlocks);
            if (impliedDefStops > 0) {
                let defBoost = 0;
                for (let i = 0; i < impliedDefStops; i++) {
                    defBoost += 0.10 * Math.pow(0.88, i);
                }
                unitDefBonus += Math.min(0.45, defBoost);
            }

            // Defensive shutdown bonus when the backline starves the opponent of chances
            if (isFinished) {
                if (oppSot === 0) unitDefBonus += 0.30;
                else if (oppSot <= 2 && oppScore === 0) unitDefBonus += 0.20;
                if (oppShots <= 5) unitDefBonus += 0.12;
            }

            // Offside trap discipline (defensive line catching opponents offside)
            if (oppOffsides > 0) {
                unitDefBonus += Math.min(0.20, oppOffsides * 0.05);
            }

            // Clean disciplined defending (0 fouls, 0 cards, <= 1 goal conceded)
            if (isFinished && fouls === 0 && yellows === 0 && reds === 0 && oppScore <= 1) {
                unitDefBonus += 0.12;
            }

            // Fullback active flank involvement via throw-ins
            if (isFullback && myThrows >= 8) {
                unitDefBonus += 0.06;
            }
        }

        // 8c. Shared DEF & GK resilience under heavy pressure (set pieces, low possession, big chances survived)
        if (posGroup === 'DEF' || posGroup === 'GK') {
            if (oppCorners >= 4 && oppScore <= 1) {
                unitDefBonus += (oppScore === 0 ? 0.20 : 0.12);
            }
            if (isFinished && myPoss <= 42 && oppScore <= 1) {
                unitDefBonus += 0.18;
            }
            if (isFinished && oppBigChances >= 2 && oppScore === 0) {
                unitDefBonus += 0.18;
            }
            score += Math.min(0.75, unitDefBonus);
        }

        // 8d. GK Save-Percentage bonus when facing >= 3 shots on target
        if (posGroup === 'GK' && saves > 0) {
            const facedSot = Math.max(oppSot, oppScore + saves);
            if (facedSot >= 3) {
                const savePct = saves / facedSot;
                if (savePct >= 0.80) score += 0.35;
                else if (savePct >= 0.65) score += 0.15;
            }
        }

        // 8e. Possession control & attacking pressure bonuses
        if (myPoss >= 58) {
            if (posGroup === 'MID') score += 0.15;
            else if (posGroup === 'DEF') score += 0.10;
        }
        if ((posGroup === 'FWD' || posGroup === 'MID') && (mySot >= 6 || myCorners >= 5 || myShots >= 12)) {
            score += 0.10;
        }

        // 8f. Result & goal-margin impact
        if (isFinished) {
            const gd = myScore - oppScore;
            if (gd > 0) score += (gd >= 3 && oppScore === 0) ? 0.28 : 0.20;
            else if (gd < 0) score -= (gd <= -3) ? 0.22 : 0.15;
        }
    }

    if (isMotm) score += 0.30;

    // Smooth blend with fan votes when fans have voted (capped at 8.0/10 for 5-star fan votes)
    if (fanVotes > 0) {
        const fanAvg = Math.max(1.0, Math.min(8.0, fanSum / fanVotes));
        const fanWeight = Math.min(0.35, fanVotes * 0.08);
        score = score * (1 - fanWeight) + fanAvg * fanWeight;
    }

    return Math.round(Math.max(3.0, Math.min(10.0, score)) * 10) / 10;
}

function normName(name) {
    return String(name || '').trim().toLowerCase();
}

export function isOwnGoalEvent(ev) {
    if (!ev) return false;
    if (typeof ev === 'object' && ev.isOg === true) return true;
    const name = typeof ev === 'string' ? ev : ev.name;
    return String(name || '').includes('(OG)');
}

export function getEventName(ev) {
    return typeof ev === 'string' ? ev : String(ev?.name || '');
}

export function ensureTeamStatsShape(matchData, team) {
    matchData.stats = matchData.stats || { A: {}, B: {} };
    matchData.stats[team] = matchData.stats[team] || {};
    const s = matchData.stats[team];

    s.scorers = Array.isArray(s.scorers) ? s.scorers : [];
    s.goals = s.scorers;
    s.shots = Math.max(0, parseInt(s.shots, 10) || 0);
    s.shotsOnTarget = Math.max(0, parseInt(s.shotsOnTarget, 10) || 0);
    if (!Array.isArray(s.shotEvents)) s.shotEvents = [];
    if (!Array.isArray(s.saves)) {
        const sc = Math.max(0, parseInt(s.saves, 10) || 0);
        s.saves = Array.from({ length: sc }, () => ({ name: 'Goalkeeper', minute: 1 }));
    }
    s.corners = Math.max(0, parseInt(s.corners, 10) || 0);
    s.yellows = Array.isArray(s.yellows) ? s.yellows : [];
    s.reds = Array.isArray(s.reds) ? s.reds : [];

    if (!Array.isArray(s.fouls)) {
        const count = Math.max(0, parseInt(s.fouls, 10) || 0);
        s.fouls = Array.from({ length: count }, () => ({ name: 'Anonymous', minute: 1 }));
    }

    if (Array.isArray(s.throws)) {
        s.throws = s.throws.length;
    } else {
        s.throws = Math.max(0, parseInt(s.throws, 10) || 0);
    }

    for (const k of EXTENDED_STAT_KEYS) {
        if (k === 'throws') continue;
        if (!Array.isArray(s[k])) s[k] = [];
    }

    return s;
}

export function countNonOgGoals(teamStats) {
    const scorers = Array.isArray(teamStats?.scorers) ? teamStats.scorers : [];
    return scorers.filter((ev) => !isOwnGoalEvent(ev)).length;
}

function calcGoalRatingDelta(ratings, playerName, isAssist = false) {
    const obj = ratings?.[playerName] || { sum: 0, votes: 0, modifier: 0 };
    const current = (obj.votes > 0 ? (obj.sum / obj.votes) : 6.0) + (obj.modifier || 0);
    if (isAssist) {
        return current < 7 ? 0.5 : (current < 8 ? 0.25 : (current < 9 ? 0.125 : 0.05));
    }
    return current < 7 ? 1.0 : (current < 8 ? 0.5 : (current < 9 ? 0.25 : 0.1));
}

function hasNamedPlayer(arr, playerName) {
    const target = normName(playerName);
    if (!target || target === 'anonymous' || target === 'unknown') return false;
    return arr.some((ev) => normName(getEventName(ev)) === target);
}

function countNamedPlayer(arr, playerName) {
    const target = normName(playerName);
    if (!target || target === 'anonymous' || target === 'unknown') return 0;
    return arr.filter((ev) => normName(getEventName(ev)) === target).length;
}

function removeLastMatching(arr, predicate) {
    for (let i = arr.length - 1; i >= 0; i--) {
        if (predicate(arr[i])) {
            return arr.splice(i, 1)[0];
        }
    }
    return null;
}

export function applyStatIncrement(matchData, team, key, opts = {}) {
    const s = ensureTeamStatsShape(matchData, team);
    const playerName = String(opts.playerName || '').trim();
    const minute = opts.minute ?? '';
    const isOg = Boolean(opts.isOg);
    const rawAssist = isOg ? 'None' : (String(opts.assist || 'None').trim() || 'None');
    const assist = (rawAssist !== 'None' && playerName && normName(rawAssist) === normName(playerName)) ? 'None' : rawAssist;
    const extendedEnabled = Boolean(opts.extendedEnabled);
    const ratings = opts.ratings || matchData.ratings || {};
    const isNamed = Boolean(playerName && normName(playerName) !== 'anonymous' && normName(playerName) !== 'unknown' && normName(playerName) !== 'goal');

    const cascaded = [];
    const ratingDeltas = [];
    let secondYellowRed = false;

    if (key === 'goals') {
        const displayName = playerName || 'Goal';
        const finalName = isOg ? `${displayName} (OG)` : displayName;
        const autoChance = Boolean(!isOg && extendedEnabled && assist && assist !== 'None');
        let scorerRatingDelta = 0;
        let assistRatingDelta = 0;
        if (!isOg && isNamed) {
            scorerRatingDelta = calcGoalRatingDelta(ratings, playerName, false);
            if (assist && assist !== 'None') {
                assistRatingDelta = calcGoalRatingDelta(ratings, assist, true);
            }
        } else if (isOg && isNamed) {
            scorerRatingDelta = -1.0;
        }
        s.scorers.push({
            name: finalName,
            minute,
            assist,
            isOg,
            autoShots: !isOg,
            autoChance,
            ...(scorerRatingDelta ? { ratingDelta: scorerRatingDelta } : {}),
            ...(assistRatingDelta ? { assistRatingDelta } : {})
        });
        s.goals = s.scorers;
        matchData[`score${team}`] = s.scorers.length;

        if (!isOg) {
            s.shotsOnTarget += 1;
            s.shots = Math.max(s.shots + 1, s.shotsOnTarget);
            cascaded.push('+1 Shot on Target', '+1 Shot');

            if (autoChance) {
                s.chances.push({ name: assist, minute, autoFrom: 'goalAssist' });
                cascaded.push(`+1 Chance (${assist})`);
            }
            if (scorerRatingDelta) {
                ratingDeltas.push({ player: playerName, delta: scorerRatingDelta });
            }
            if (assistRatingDelta && assist && assist !== 'None') {
                ratingDeltas.push({ player: assist, delta: assistRatingDelta });
            }
        } else if (scorerRatingDelta) {
            ratingDeltas.push({ player: playerName, delta: scorerRatingDelta });
        }

        return { ok: true, cascaded, ratingDeltas, secondYellowRed };
    }

    if (key === 'shotsOnTarget') {
        s.shotsOnTarget += 1;
        s.shots = Math.max(s.shots + 1, s.shotsOnTarget);
        if (isNamed) {
            s.shotEvents.push({ name: playerName, minute, onTarget: true });
            ratingDeltas.push({ player: playerName, delta: 0.15 });
        }
        cascaded.push('+1 Shot');
        return { ok: true, cascaded, ratingDeltas, secondYellowRed };
    }

    if (key === 'shots') {
        s.shots += 1;
        if (isNamed) {
            s.shotEvents.push({ name: playerName, minute, onTarget: false });
            ratingDeltas.push({ player: playerName, delta: 0.05 });
        }
        return { ok: true, cascaded, ratingDeltas, secondYellowRed };
    }

    if (key === 'saves') {
        const oppTeam = team === 'A' ? 'B' : 'A';
        const opp = ensureTeamStatsShape(matchData, oppTeam);
        const gkName = playerName || 'Goalkeeper';
        s.saves.push({ name: gkName, minute });
        opp.shotsOnTarget += 1;
        opp.shots = Math.max(opp.shots + 1, opp.shotsOnTarget);
        cascaded.push(`+1 Opp Shot on Target`, `+1 Opp Shot`);
        if (isNamed) ratingDeltas.push({ player: playerName, delta: 0.35 });
        return { ok: true, cascaded, ratingDeltas, secondYellowRed, touchedOpp: true };
    }

    if (key === 'yellows') {
        if (isNamed && hasNamedPlayer(s.reds, playerName)) {
            return { ok: false, warning: `${playerName} has already been sent off.`, cascaded, ratingDeltas, secondYellowRed };
        }
        const prevYellows = isNamed ? countNamedPlayer(s.yellows, playerName) : 0;
        const isSecond = isNamed && prevYellows >= 1;
        s.yellows.push({
            name: playerName || 'Anonymous',
            minute,
            ...(isSecond ? { secondYellow: true } : {})
        });
        if (isNamed) ratingDeltas.push({ player: playerName, delta: -0.5 });

        if (isSecond) {
            s.reds.push({
                name: playerName,
                minute,
                reason: '2nd Yellow',
                autoFromYellow: true
            });
            ratingDeltas.push({ player: playerName, delta: -1.5 });
            secondYellowRed = true;
            cascaded.push('2nd Yellow → Red Card');
        }
        return { ok: true, cascaded, ratingDeltas, secondYellowRed };
    }

    if (key === 'reds') {
        if (isNamed && hasNamedPlayer(s.reds, playerName)) {
            return { ok: false, warning: `${playerName} already has a red card.`, cascaded, ratingDeltas, secondYellowRed };
        }
        s.reds.push({ name: playerName || 'Anonymous', minute });
        if (isNamed) ratingDeltas.push({ player: playerName, delta: -1.5 });
        return { ok: true, cascaded, ratingDeltas, secondYellowRed };
    }

    if (key === 'bigChances') {
        const who = playerName || 'Anonymous';
        s.bigChances.push({ name: who, minute });
        s.chances.push({ name: who, minute, autoFrom: 'bigChances' });
        cascaded.push('+1 Chance');
        if (isNamed) ratingDeltas.push({ player: playerName, delta: 0.1 });
        return { ok: true, cascaded, ratingDeltas, secondYellowRed };
    }

    if (NUMERIC_STAT_KEYS.has(key)) {
        s[key] = (parseInt(s[key], 10) || 0) + 1;
        return { ok: true, cascaded, ratingDeltas, secondYellowRed };
    }

    // Remaining array stats (fouls, offsides, chances, touchesBox, passes, tackles, blocks)
    if (!Array.isArray(s[key])) s[key] = [];
    s[key].push({ name: playerName || 'Anonymous', minute });
    if (isNamed) {
        if (key === 'fouls' || key === 'offsides') ratingDeltas.push({ player: playerName, delta: -0.1 });
        else if (EXTENDED_STAT_KEYS.includes(key)) ratingDeltas.push({ player: playerName, delta: 0.1 });
    }
    return { ok: true, cascaded, ratingDeltas, secondYellowRed };
}

export function applyStatDecrementOrRecall(matchData, team, key, opts = {}) {
    const s = ensureTeamStatsShape(matchData, team);
    const ratings = opts.ratings || matchData.ratings || {};
    const cascaded = [];
    const ratingDeltas = [];

    if (key === 'goals') {
        if (s.scorers.length === 0) return { ok: false, warning: 'No goals to remove.', cascaded, ratingDeltas };
        const idx = (opts.idx !== undefined && opts.idx >= 0 && opts.idx < s.scorers.length) ? opts.idx : (s.scorers.length - 1);
        const removed = s.scorers.splice(idx, 1)[0];
        s.goals = s.scorers;
        matchData[`score${team}`] = s.scorers.length;

        const isOg = isOwnGoalEvent(removed);
        const rawName = getEventName(removed);
        const baseName = isOg ? rawName.replace(/\s*\(OG\)\s*$/i, '').trim() : rawName.trim();
        const isNamed = Boolean(baseName && normName(baseName) !== 'goal' && normName(baseName) !== 'anonymous' && normName(baseName) !== 'unknown');

        if (!isOg) {
            const minSot = countNonOgGoals(s);
            if (s.shotsOnTarget > minSot) {
                s.shotsOnTarget -= 1;
                cascaded.push('-1 Shot on Target');
            }
            if (s.shots > s.shotsOnTarget) {
                s.shots -= 1;
                cascaded.push('-1 Shot');
            }
            if (removed?.autoChance && removed.assist && removed.assist !== 'None') {
                const removedChance = removeLastMatching(
                    s.chances,
                    (c) => c?.autoFrom === 'goalAssist' && normName(getEventName(c)) === normName(removed.assist)
                );
                if (removedChance) cascaded.push('-1 Chance');
            }
            if (isNamed) {
                const storedDelta = typeof removed?.ratingDelta === 'number' ? removed.ratingDelta : calcGoalRatingDelta(ratings, baseName, false);
                ratingDeltas.push({ player: baseName, delta: -storedDelta });
                if (removed?.assist && removed.assist !== 'None') {
                    const storedAssistDelta = typeof removed?.assistRatingDelta === 'number' ? removed.assistRatingDelta : calcGoalRatingDelta(ratings, removed.assist, true);
                    ratingDeltas.push({ player: removed.assist, delta: -storedAssistDelta });
                }
            }
        } else if (isNamed) {
            const storedOgDelta = typeof removed?.ratingDelta === 'number' ? removed.ratingDelta : -1.0;
            ratingDeltas.push({ player: baseName, delta: -storedOgDelta });
        }

        return { ok: true, removed, cascaded, ratingDeltas };
    }

    if (key === 'saves') {
        if (!Array.isArray(s.saves) || s.saves.length === 0) {
            return { ok: false, warning: 'No saves to remove.', cascaded, ratingDeltas };
        }
        const idx = (opts.idx !== undefined && opts.idx >= 0 && opts.idx < s.saves.length) ? opts.idx : (s.saves.length - 1);
        const removed = s.saves.splice(idx, 1)[0];
        const oppTeam = team === 'A' ? 'B' : 'A';
        const opp = ensureTeamStatsShape(matchData, oppTeam);
        const minOppSot = countNonOgGoals(opp) + s.saves.length;
        if (opp.shotsOnTarget > minOppSot) {
            opp.shotsOnTarget -= 1;
            cascaded.push('-1 Opp Shot on Target');
        }
        if (opp.shots > opp.shotsOnTarget) {
            opp.shots -= 1;
            cascaded.push('-1 Opp Shot');
        }
        const baseName = getEventName(removed).trim();
        if (baseName && normName(baseName) !== 'goalkeeper' && normName(baseName) !== 'anonymous') {
            ratingDeltas.push({ player: baseName, delta: -0.35 });
        }
        return { ok: true, removed, cascaded, ratingDeltas, touchedOpp: true };
    }

    if (key === 'shotsOnTarget') {
        const minSot = countNonOgGoals(s);
        if (s.shotsOnTarget <= 0) return { ok: true, cascaded, ratingDeltas };
        if (s.shotsOnTarget <= minSot) {
            return {
                ok: false,
                warning: `Shots on target cannot be lower than non-OG goals (${minSot}). Recall a goal instead.`,
                cascaded,
                ratingDeltas
            };
        }
        s.shotsOnTarget -= 1;
        const removedSot = removeLastMatching(s.shotEvents, (ev) => ev?.onTarget === true);
        if (removedSot) {
            const pName = getEventName(removedSot).trim();
            if (pName && normName(pName) !== 'anonymous') ratingDeltas.push({ player: pName, delta: -0.15 });
        }
        if (s.shots > s.shotsOnTarget) {
            s.shots -= 1;
            cascaded.push('-1 Shot');
        }
        return { ok: true, cascaded, ratingDeltas };
    }

    if (key === 'shots') {
        if (s.shots <= 0) return { ok: true, cascaded, ratingDeltas };
        if (s.shots <= s.shotsOnTarget) {
            return {
                ok: false,
                warning: `Total shots cannot be lower than shots on target (${s.shotsOnTarget}).`,
                cascaded,
                ratingDeltas
            };
        }
        s.shots -= 1;
        const removedShot = removeLastMatching(s.shotEvents, (ev) => ev?.onTarget === false);
        if (removedShot) {
            const pName = getEventName(removedShot).trim();
            if (pName && normName(pName) !== 'anonymous') ratingDeltas.push({ player: pName, delta: -0.05 });
        }
        return { ok: true, cascaded, ratingDeltas };
    }

    if (key === 'yellows') {
        if (s.yellows.length === 0) return { ok: false, warning: 'No yellows to remove.', cascaded, ratingDeltas };
        const idx = (opts.idx !== undefined && opts.idx >= 0 && opts.idx < s.yellows.length) ? opts.idx : (s.yellows.length - 1);
        const removed = s.yellows.splice(idx, 1)[0];
        const playerName = getEventName(removed).trim();
        const isNamed = Boolean(playerName && normName(playerName) !== 'anonymous' && normName(playerName) !== 'unknown');
        if (isNamed) ratingDeltas.push({ player: playerName, delta: 0.5 });

        if (isNamed && countNamedPlayer(s.yellows, playerName) < 2) {
            const linkedRed = removeLastMatching(
                s.reds,
                (r) => r?.autoFromYellow && normName(getEventName(r)) === normName(playerName)
            );
            if (linkedRed) {
                ratingDeltas.push({ player: playerName, delta: 1.5 });
                cascaded.push('Auto Red Card removed');
            }
        }
        return { ok: true, removed, cascaded, ratingDeltas };
    }

    if (key === 'reds') {
        if (s.reds.length === 0) return { ok: false, warning: 'No reds to remove.', cascaded, ratingDeltas };
        const idx = (opts.idx !== undefined && opts.idx >= 0 && opts.idx < s.reds.length) ? opts.idx : (s.reds.length - 1);
        const removed = s.reds.splice(idx, 1)[0];
        const playerName = getEventName(removed).trim();
        if (playerName && normName(playerName) !== 'anonymous') {
            ratingDeltas.push({ player: playerName, delta: 1.5 });
        }
        return { ok: true, removed, cascaded, ratingDeltas };
    }

    if (key === 'bigChances') {
        if (s.bigChances.length === 0) return { ok: false, warning: 'No big chances to remove.', cascaded, ratingDeltas };
        const idx = (opts.idx !== undefined && opts.idx >= 0 && opts.idx < s.bigChances.length) ? opts.idx : (s.bigChances.length - 1);
        const removed = s.bigChances.splice(idx, 1)[0];
        const playerName = getEventName(removed).trim();
        if (playerName && normName(playerName) !== 'anonymous') {
            ratingDeltas.push({ player: playerName, delta: -0.1 });
        }
        const linkedChance = removeLastMatching(
            s.chances,
            (c) => c?.autoFrom === 'bigChances' && normName(getEventName(c)) === normName(playerName)
        ) || removeLastMatching(
            s.chances,
            (c) => c?.autoFrom !== 'goalAssist' && normName(getEventName(c)) === normName(playerName)
        ) || (s.chances.length > s.bigChances.length
            ? removeLastMatching(s.chances, (c) => c?.autoFrom !== 'goalAssist')
            : null);
        if (linkedChance) cascaded.push('-1 Chance');
        return { ok: true, removed, cascaded, ratingDeltas };
    }

    if (key === 'chances') {
        if (s.chances.length === 0) return { ok: false, warning: 'No chances to remove.', cascaded, ratingDeltas };
        if (s.chances.length <= s.bigChances.length) {
            return {
                ok: false,
                warning: `Chances cannot be lower than Big Chances (${s.bigChances.length}). Recall a Big Chance instead.`,
                cascaded,
                ratingDeltas
            };
        }
        const idx = (opts.idx !== undefined && opts.idx >= 0 && opts.idx < s.chances.length) ? opts.idx : (s.chances.length - 1);
        const removed = s.chances.splice(idx, 1)[0];
        const playerName = getEventName(removed).trim();
        if (playerName && normName(playerName) !== 'anonymous') {
            ratingDeltas.push({ player: playerName, delta: -0.1 });
        }
        return { ok: true, removed, cascaded, ratingDeltas };
    }

    if (NUMERIC_STAT_KEYS.has(key)) {
        if ((parseInt(s[key], 10) || 0) > 0) s[key] = (parseInt(s[key], 10) || 0) - 1;
        return { ok: true, cascaded, ratingDeltas };
    }

    if (Array.isArray(s[key]) && s[key].length > 0) {
        const idx = (opts.idx !== undefined && opts.idx >= 0 && opts.idx < s[key].length) ? opts.idx : (s[key].length - 1);
        const removed = s[key].splice(idx, 1)[0];
        const playerName = getEventName(removed).trim();
        if (playerName && normName(playerName) !== 'anonymous') {
            if (key === 'fouls' || key === 'offsides') ratingDeltas.push({ player: playerName, delta: 0.1 });
            else if (EXTENDED_STAT_KEYS.includes(key)) ratingDeltas.push({ player: playerName, delta: -0.1 });
        }
        return { ok: true, removed, cascaded, ratingDeltas };
    }

    return { ok: true, cascaded, ratingDeltas };
}
