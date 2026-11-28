export function shuffleArray(items) {
    const arr = [...(items || [])];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function deduplicateTeams(teams) {
    const seen = new Set();
    const clean = [];
    for (const t of teams || []) {
        if (!t) continue;
        const key = t.id ? String(t.id) : null;
        if (key && seen.has(key)) continue;
        if (key) seen.add(key);
        clean.push(t);
    }
    return clean;
}

export function isMatchStarted(match) {
    if (!match) return false;
    if (match.status && match.status !== 'Pending') return true;
    if (match.clockStartedAt) return true;
    if ((Number(match.rawSeconds) || 0) > 0) return true;
    if ((Number(match.scoreA) || 0) > 0 || (Number(match.scoreB) || 0) > 0) return true;

    const sA = match.stats?.A || {};
    const sB = match.stats?.B || {};
    if ((sA.scorers?.length || 0) > 0 || (sB.scorers?.length || 0) > 0) return true;
    if ((sA.yellows?.length || 0) > 0 || (sB.yellows?.length || 0) > 0) return true;
    if ((sA.reds?.length || 0) > 0 || (sB.reds?.length || 0) > 0) return true;
    if ((match.subsEvents?.A?.length || 0) > 0 || (match.subsEvents?.B?.length || 0) > 0) return true;
    return false;
}

export function isTournamentDrawLocked(matches) {
    const official = (matches || []).filter((m) => m && m.isOfficial !== false);
    return official.some(isMatchStarted);
}

export function computeRoundDate(startDateStr, roundIndex, daysBetweenRounds = 3) {
    const raw = String(startDateStr || '').trim();
    if (!raw) return '';
    const parts = raw.split('-').map((n) => parseInt(n, 10));
    if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return '';
    const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    const gap = Math.max(0, Number(daysBetweenRounds) || 0);
    d.setUTCDate(d.getUTCDate() + Math.max(0, roundIndex) * gap);
    return d.toISOString().slice(0, 10);
}

export function generateRoundRobinRounds(teams, { matchesPerOpponent, doubleRoundRobin = false } = {}) {
    const unique = deduplicateTeams(teams);
    if (unique.length < 2) return [];

    const parsedLegs = parseInt(matchesPerOpponent, 10);
    const legs = Math.max(1, Math.min(4, Number.isFinite(parsedLegs) && parsedLegs > 0 ? parsedLegs : (doubleRoundRobin ? 2 : 1)));

    const list = [...unique];
    if (list.length % 2 === 1) list.push(null);

    const n = list.length;
    const totalRounds = n - 1;
    const half = n / 2;
    const fixed = list[0];
    const rotating = list.slice(1);
    const firstLeg = [];

    for (let r = 0; r < totalRounds; r++) {
        const current = [fixed, ...rotating];
        const pairs = [];
        let byeTeam = null;

        for (let i = 0; i < half; i++) {
            const home = current[i];
            const away = current[n - 1 - i];
            if (!home && !away) continue;
            if (!home || !away) {
                byeTeam = home || away;
                continue;
            }
            const flip = (r % 2 === 1 && i === 0);
            pairs.push({
                teamA: flip ? away : home,
                teamB: flip ? home : away
            });
        }

        firstLeg.push({
            round: r + 1,
            leg: 1,
            pairs,
            byeTeam
        });

        rotating.unshift(rotating.pop());
    }

    const allRounds = [];
    for (let legIdx = 0; legIdx < legs; legIdx++) {
        const swapHomeAway = legIdx % 2 === 1;
        firstLeg.forEach((item, idx) => {
            allRounds.push({
                round: legIdx * totalRounds + idx + 1,
                leg: legIdx + 1,
                pairs: item.pairs.map((p) => (
                    swapHomeAway ? { teamA: p.teamB, teamB: p.teamA } : { teamA: p.teamA, teamB: p.teamB }
                )),
                byeTeam: item.byeTeam
            });
        });
    }

    return allRounds;
}

function getBracketRoundLabel(matchesInRound) {
    if (matchesInRound === 1) return 'Final';
    if (matchesInRound === 2) return 'Semi-Final';
    if (matchesInRound === 4) return 'Quarter-Final';
    return `Round of ${matchesInRound * 2}`;
}

function buildKnockoutSeedOrder(size) {
    // Spreads BYEs evenly across top and bottom halves so BYEs never meet BYEs when n >= size/2 + 1
    let slots = [0, 1];
    while (slots.length < size) {
        const nextSum = slots.length * 2 - 1;
        const expanded = [];
        for (const s of slots) {
            expanded.push(s, nextSum - s);
        }
        slots = expanded;
    }
    return slots;
}

function nextPowerOfTwo(n) {
    return Math.pow(2, Math.ceil(Math.log2(Math.max(2, n))));
}

function roundRobinLabel(matchesPerOpponent) {
    if (matchesPerOpponent === 2) return 'Home & Away (2 legs)';
    if (matchesPerOpponent === 3) return '3 matches per pair';
    if (matchesPerOpponent === 4) return '4 matches per pair';
    return 'Single Round-Robin';
}

export function summarizeDrawMath({ typeKey = 'league', teamCount = 0, settings = {} } = {}) {
    const n = Math.max(0, parseInt(teamCount, 10) || 0);
    const kind = String(typeKey || 'league').toLowerCase();
    const warnings = [];

    if (n < 2) {
        return {
            headline: `Registered teams: ${n} (minimum 2 needed to draw)`,
            detail: 'Register at least 2 teams before generating tournament fixtures.',
            warnings
        };
    }

    if (kind === 'group_stage') {
        const requestedGroups = Math.max(1, parseInt(settings.groupCount, 10) || 2);
        const maxGroups = Math.max(1, Math.min(8, Math.floor(n / 2)));
        const groupCount = Math.max(1, Math.min(maxGroups, requestedGroups));
        const legs = Math.max(1, Math.min(2, parseInt(settings.matchesPerOpponent ?? (settings.doubleRoundRobin ? 2 : 1), 10) || 1));
        const qualifiers = Math.max(1, parseInt(settings.qualifiersPerGroup, 10) || 2);

        if (groupCount < requestedGroups) {
            warnings.push(`Requested ${requestedGroups} groups for ${n} teams; adjusted to ${groupCount} group(s) so every group has at least 2 teams.`);
        }

        const baseSize = Math.floor(n / groupCount);
        const remainder = n % groupCount;
        let totalMatches = 0;
        let maxMatchdays = 0;
        let oddGroups = 0;
        for (let g = 0; g < groupCount; g++) {
            const gSize = baseSize + (g < remainder ? 1 : 0);
            totalMatches += ((gSize * (gSize - 1)) / 2) * legs;
            const gDays = (gSize % 2 === 1 ? gSize : gSize - 1) * legs;
            if (gDays > maxMatchdays) maxMatchdays = gDays;
            if (gSize % 2 === 1) oddGroups++;
            if (qualifiers >= gSize) {
                warnings.push(`Top ${qualifiers} per group meets or exceeds Group ${String.fromCharCode(65 + g)} size (${gSize}).`);
            }
        }

        return {
            headline: `${n} teams • ${groupCount} group${groupCount === 1 ? '' : 's'} • ${totalMatches} fixtures across ${maxMatchdays} matchdays`,
            detail: `${roundRobinLabel(legs)}${oddGroups ? ` • ${oddGroups} odd-sized group(s) include BYEs` : ''}`,
            warnings
        };
    }

    if (kind === 'swiss') {
        const requestedRounds = Math.max(1, parseInt(settings.swissRounds, 10) || 5);
        const maxUniqueRounds = Math.max(1, n - 1);
        const effectiveRounds = Math.min(requestedRounds, maxUniqueRounds);
        const byePts = Number(settings.swissByePoints ?? settings.ptsWin ?? 3);
        const odd = n % 2 === 1;
        if (requestedRounds > maxUniqueRounds) {
            warnings.push(`Swiss rounds capped at ${effectiveRounds} for ${n} teams (max unique rounds without rematches).`);
        }
        return {
            headline: `${n} teams • ${effectiveRounds} Swiss round${effectiveRounds === 1 ? '' : 's'} • ${Math.floor(n / 2)} matches/round`,
            detail: odd ? `Odd team count: 1 team receives a BYE (+${byePts} pts) each round` : 'Even team count: all teams play every round',
            warnings
        };
    }

    if (['knockout', 'playoffs', 'double_elimination'].includes(kind)) {
        const bracketSize = nextPowerOfTwo(n);
        const byeCount = bracketSize - n;
        const r1Matches = n - bracketSize / 2;
        const legs = kind === 'double_elimination'
            ? 1
            : (parseInt(settings.knockoutLegs, 10) === 2 ? 2 : 1);
        const finalSingleLeg = settings.finalSingleLeg !== false;
        const isDirectFinal = bracketSize === 2;
        const r1Fixtures = (isDirectFinal && finalSingleLeg) ? 1 : r1Matches * legs;

        if (kind === 'double_elimination' && n < 4) {
            warnings.push(`Double Elimination works best with 4+ teams; generating a ${bracketSize}-team bracket.`);
        }
        if (kind === 'knockout' && settings.thirdPlace && n < 4) {
            warnings.push('Third-place match requires at least 4 teams.');
        }

        return {
            headline: `${n} teams in ${bracketSize}-slot bracket • ${r1Fixtures} opening fixture${r1Fixtures === 1 ? '' : 's'}${byeCount ? ` • ${byeCount} BYE${byeCount === 1 ? '' : 's'}` : ''}`,
            detail: kind === 'double_elimination'
                ? `Winners & Losers bracket${settings.bracketResetFinal !== false ? ' • Bracket reset enabled' : ' • Single Grand Final'}`
                : `${legs === 2 ? `Two-legged ties${finalSingleLeg ? ' (single-leg Final)' : ' (two-legged Final)'}` : 'Single-elimination ties'} • No BYE collisions`,
            warnings
        };
    }

    // Default: League
    const legs = Math.max(1, Math.min(4, parseInt(settings.matchesPerOpponent ?? (settings.doubleRoundRobin ? 2 : 1), 10) || 1));
    const odd = n % 2 === 1;
    const matchdays = (odd ? n : n - 1) * legs;
    const totalMatches = ((n * (n - 1)) / 2) * legs;
    return {
        headline: `${n} teams • ${totalMatches} League match${totalMatches === 1 ? '' : 'es'} across ${matchdays} matchdays`,
        detail: `${roundRobinLabel(legs)}${odd ? ' • 1 BYE per matchday' : ''}`,
        warnings
    };
}

export function generateTournamentDraw({ tournament, teams, options = {} }) {
    const cleanTeams = deduplicateTeams(teams);
    if (cleanTeams.length < 2) {
        return {
            matches: [],
            groupAssignments: [],
            byes: [],
            byeAdvancements: [],
            bracketSize: 0,
            warnings: [],
            summary: 'Register at least 2 teams before generating a draw.'
        };
    }

    const typeKey = String(tournament?.typeKey || tournament?.type || 'league').toLowerCase();
    const savedSettings = tournament?.settings || {};
    const startDate = String(options.startDate || '').trim();
    const parsedGap = parseInt(options.daysBetweenRounds, 10);
    const daysBetweenRounds = Number.isFinite(parsedGap) && parsedGap >= 0 ? parsedGap : 3;
    const defaultTime = String(options.defaultTime || '').trim() || 'TBD';
    const shuffled = shuffleArray(cleanTeams);
    const warnings = [];

    if (typeKey === 'group_stage') {
        const maxGroups = Math.max(1, Math.min(8, Math.floor(shuffled.length / 2)));
        const requestedGroups = Math.max(1, parseInt(options.groupCount ?? savedSettings.groupCount ?? 2, 10) || 2);
        const groupCount = Math.max(1, Math.min(maxGroups, requestedGroups));
        if (groupCount < requestedGroups) {
            warnings.push(`Requested ${requestedGroups} groups for ${shuffled.length} teams; adjusted to ${groupCount} group(s) so every group has at least 2 teams.`);
        }

        const rawLegs = options.matchesPerOpponent ?? savedSettings.matchesPerOpponent ?? (options.doubleRoundRobin ? 2 : 1);
        const matchesPerOpponent = Math.max(1, Math.min(2, parseInt(rawLegs, 10) || 1));
        const qualifiersPerGroup = Math.max(1, parseInt(options.qualifiersPerGroup ?? savedSettings.qualifiersPerGroup ?? 2, 10) || 2);
        const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

        const buckets = Array.from({ length: groupCount }, (_, i) => ({
            letter: letters[i],
            teams: []
        }));

        shuffled.forEach((team, idx) => {
            buckets[idx % groupCount].teams.push(team);
        });

        const groupAssignments = [];
        const matches = [];
        const byes = [];

        buckets.forEach((bucket) => {
            if (qualifiersPerGroup >= bucket.teams.length) {
                warnings.push(`Top ${qualifiersPerGroup} per group meets or exceeds Group ${bucket.letter} size (${bucket.teams.length}).`);
            }
            bucket.teams.forEach((t) => {
                groupAssignments.push({ teamId: t.id, teamName: t.name, group: bucket.letter });
            });
            const rounds = generateRoundRobinRounds(bucket.teams, { matchesPerOpponent });
            rounds.forEach((r) => {
                const matchDate = computeRoundDate(startDate, r.round - 1, daysBetweenRounds);
                if (r.byeTeam) {
                    byes.push({ round: r.round, group: bucket.letter, team: r.byeTeam });
                }
                r.pairs.forEach((p) => {
                    matches.push({
                        teamA: p.teamA,
                        teamB: p.teamB,
                        bracketNode: `Group-${bucket.letter}`,
                        matchLabel: `Group ${bucket.letter} • Matchday ${r.round}`,
                        round: r.round,
                        matchDate,
                        timeInfo: defaultTime,
                        group: bucket.letter
                    });
                });
            });
        });

        return {
            matches,
            groupAssignments,
            byes,
            byeAdvancements: [],
            bracketSize: 0,
            warnings,
            summary: `${matches.length} fixtures across ${groupCount} group${groupCount === 1 ? '' : 's'} (${roundRobinLabel(matchesPerOpponent)})`
        };
    }

    if (typeKey === 'swiss') {
        const requestedRounds = Math.max(1, parseInt(options.swissRounds ?? savedSettings.swissRounds ?? 5, 10) || 5);
        const maxUniqueRounds = Math.max(1, shuffled.length - 1);
        const effectiveRounds = Math.min(requestedRounds, maxUniqueRounds);
        if (requestedRounds > maxUniqueRounds) {
            warnings.push(`Swiss rounds capped at ${effectiveRounds} for ${shuffled.length} teams (maximum unique rounds without forced rematches).`);
        }
        const swissByePoints = Number(options.swissByePoints ?? savedSettings.swissByePoints ?? savedSettings.ptsWin ?? 3);

        const matchDate = computeRoundDate(startDate, 0, daysBetweenRounds);
        const matches = [];
        const byes = [];
        const pairCount = Math.floor(shuffled.length / 2);

        for (let i = 0; i < pairCount; i++) {
            matches.push({
                teamA: shuffled[i * 2],
                teamB: shuffled[i * 2 + 1],
                bracketNode: `Swiss-1-M${i}`,
                matchLabel: 'Swiss Round 1',
                round: 1,
                matchDate,
                timeInfo: defaultTime,
                group: ''
            });
        }
        if (shuffled.length % 2 === 1) {
            byes.push({ round: 1, team: shuffled[shuffled.length - 1], byePoints: swissByePoints });
        }

        return {
            matches,
            groupAssignments: [],
            byes,
            byeAdvancements: [],
            bracketSize: 0,
            warnings,
            summary: `${matches.length} Round 1 Swiss fixtures • ${effectiveRounds}-round format${byes.length ? ` (${byes[0].team.name} receives Round 1 BYE +${swissByePoints} pts)` : ''}`
        };
    }

    if (['knockout', 'playoffs', 'double_elimination'].includes(typeKey)) {
        const prefix = typeKey === 'double_elimination' ? 'W' : 'R';
        // Clamp strictly to minimum power-of-2 >= teamCount so BYE slots never collide with other BYE slots
        const bracketSize = nextPowerOfTwo(shuffled.length);
        const knockoutLegs = typeKey === 'double_elimination'
            ? 1
            : (parseInt(options.knockoutLegs ?? savedSettings.knockoutLegs ?? 1, 10) === 2 ? 2 : 1);
        const finalSingleLeg = (options.finalSingleLeg ?? savedSettings.finalSingleLeg) !== false;
        const thirdPlace = (options.thirdPlace ?? savedSettings.thirdPlace) === true;

        if (typeKey === 'double_elimination' && shuffled.length < 4) {
            warnings.push(`Double Elimination works best with 4+ teams; generating a ${bracketSize}-team bracket.`);
        }
        if (typeKey === 'knockout' && thirdPlace && shuffled.length < 4) {
            warnings.push('Third-place match requires at least 4 teams.');
        }

        const seedOrder = buildKnockoutSeedOrder(bracketSize);
        const slots = Array(bracketSize).fill(null);
        shuffled.forEach((team, seedIdx) => {
            slots[seedOrder[seedIdx]] = team;
        });

        const round1MatchesCount = bracketSize / 2;
        const isDirectFinal = round1MatchesCount === 1;
        const r1TwoLegs = knockoutLegs === 2 && (!isDirectFinal || !finalSingleLeg);
        const r1Label = typeKey === 'double_elimination'
            ? (isDirectFinal ? 'Winners Final' : 'Winners Round 1')
            : getBracketRoundLabel(round1MatchesCount);
        const r1Date = computeRoundDate(startDate, 0, daysBetweenRounds);
        const r1Leg2Date = computeRoundDate(startDate, 1, daysBetweenRounds);
        const r2Date = computeRoundDate(startDate, r1TwoLegs ? 2 : 1, daysBetweenRounds);

        const matches = [];
        const byes = [];
        const byeAdvancements = [];
        const round2Slots = {};

        for (let m = 0; m < round1MatchesCount; m++) {
            const tA = slots[m * 2];
            const tB = slots[m * 2 + 1];
            if (tA && tB) {
                matches.push({
                    teamA: tA,
                    teamB: tB,
                    bracketNode: `${prefix}0-M${m}`,
                    matchLabel: r1TwoLegs ? `${r1Label} • Leg 1` : r1Label,
                    round: 1,
                    leg: 1,
                    matchDate: r1Date,
                    timeInfo: defaultTime,
                    group: ''
                });
                if (r1TwoLegs) {
                    matches.push({
                        teamA: tB,
                        teamB: tA,
                        bracketNode: `${prefix}0-M${m}-L2`,
                        matchLabel: `${r1Label} • Leg 2`,
                        round: 2,
                        leg: 2,
                        matchDate: r1Leg2Date,
                        timeInfo: defaultTime,
                        group: ''
                    });
                }
            } else if (tA || tB) {
                const winner = tA || tB;
                const nextIdx = Math.floor(m / 2);
                const nextSlot = m % 2 === 0 ? 'teamA' : 'teamB';
                const nextNode = `${prefix}1-M${nextIdx}`;
                byes.push({ round: 1, team: winner, nextNode });
                byeAdvancements.push({ team: winner, nextNode, slot: nextSlot === 'teamA' ? 'A' : 'B' });
                round2Slots[nextNode] = round2Slots[nextNode] || { teamA: null, teamB: null };
                round2Slots[nextNode][nextSlot] = winner;
            }
        }

        if (!isDirectFinal) {
            const r2MatchesCount = round1MatchesCount / 2;
            const r2Label = typeKey === 'double_elimination'
                ? (r2MatchesCount === 1 ? 'Winners Final' : 'Winners Round 2')
                : getBracketRoundLabel(Math.max(1, r2MatchesCount));

            Object.entries(round2Slots).forEach(([nodeId, pair]) => {
                if (!pair.teamA && !pair.teamB) return;
                matches.push({
                    teamA: pair.teamA || { id: 'TBD', name: 'TBD', logo: '', roster: [] },
                    teamB: pair.teamB || { id: 'TBD', name: 'TBD', logo: '', roster: [] },
                    bracketNode: nodeId,
                    matchLabel: knockoutLegs === 2 && (r2MatchesCount > 1 || !finalSingleLeg) ? `${r2Label} • Leg 1` : r2Label,
                    round: r1TwoLegs ? 3 : 2,
                    leg: 1,
                    matchDate: r2Date,
                    timeInfo: defaultTime,
                    group: ''
                });
            });
        }

        const legNote = knockoutLegs === 2
            ? (finalSingleLeg ? ' • 2-leg ties (single-leg Final)' : ' • 2-leg ties')
            : '';
        return {
            matches,
            groupAssignments: [],
            byes,
            byeAdvancements,
            bracketSize,
            warnings,
            summary: `${bracketSize}-team bracket: ${matches.length} initial fixture${matches.length === 1 ? '' : 's'}${byes.length ? `, ${byes.length} Round 1 BYE(s)` : ''}${legNote}`
        };
    }

    // Default: League Round-Robin
    const rawLegs = options.matchesPerOpponent ?? savedSettings.matchesPerOpponent ?? (options.doubleRoundRobin ? 2 : 1);
    const matchesPerOpponent = Math.max(1, Math.min(4, parseInt(rawLegs, 10) || 1));
    const rounds = generateRoundRobinRounds(shuffled, { matchesPerOpponent });
    const matches = [];
    const byes = [];

    rounds.forEach((r) => {
        const matchDate = computeRoundDate(startDate, r.round - 1, daysBetweenRounds);
        if (r.byeTeam) byes.push({ round: r.round, team: r.byeTeam });
        r.pairs.forEach((p, idx) => {
            matches.push({
                teamA: p.teamA,
                teamB: p.teamB,
                bracketNode: `League-R${r.round}-M${idx}`,
                matchLabel: matchesPerOpponent > 1 ? `Matchday ${r.round} (Leg ${r.leg})` : `Matchday ${r.round}`,
                round: r.round,
                leg: r.leg,
                matchDate,
                timeInfo: defaultTime,
                group: ''
            });
        });
    });

    const oddNote = shuffled.length % 2 === 1 ? ' • 1 BYE/matchday' : '';
    return {
        matches,
        groupAssignments: [],
        byes,
        byeAdvancements: [],
        bracketSize: 0,
        warnings,
        summary: `${matches.length} League fixtures across ${rounds.length} Matchdays (${roundRobinLabel(matchesPerOpponent)}${oddNote})`
    };
}
