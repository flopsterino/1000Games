// Pure game logic — no DOM, no Firebase. Everything about a running game is
// derived from its turn log, so undo/edit is just "change the log".

export const END_RULES = {
    immediate: 'Ends as soon as someone reaches the target',
    finishRound: 'Finish the current round, then the best score wins',
    holdLead: 'Everyone else gets one more turn; the leader must hold the lead',
};

export const CONDITIONS = {
    highest: 'Highest score wins',
    lowest: 'Lowest score wins',
    bestOf: 'Best of (tickets)',
};

// Normalises a game document (including old-format documents) into the
// settings a match needs.
export function gameSettings(game) {
    return {
        gameId: game.id,
        name: game.name || 'Untitled game',
        winningScore: Number(game.winningScore) || 0,
        condition: CONDITIONS[game.condition] ? game.condition : 'highest',
        endRule: END_RULES[game.endRule] ? game.endRule : (game.finalRoundMode ? 'holdLead' : 'finishRound'),
        ruleset: game.ruleset === 'bommen' ? 'bommen' : 'generic',
        floorZero: !!game.floorZero,
    };
}

export const BOMMEN_PRESET = {
    name: '1000 Bommen & Granaten',
    description: 'Push-your-luck dice game with pirate cards. First to 6000; everyone else gets one more turn, and the leader must hold the lead for a full round.',
    winningScore: 6000,
    condition: 'highest',
    endRule: 'holdLead',
    ruleset: 'bommen',
    floorZero: true,
    imageUrl: '',
};

function isBetter(a, b, condition) {
    return condition === 'lowest' ? a < b : a > b;
}

function uniqueLeader(scores, ids, condition) {
    let best = null;
    let leaders = [];
    for (const id of ids) {
        const s = scores[id];
        if (best === null || isBetter(s, best, condition)) { best = s; leaders = [id]; }
        else if (s === best) leaders.push(id);
    }
    return leaders.length === 1 ? leaders[0] : null;
}

// Derives the full state of a match from its settings and turn log.
export function deriveGame(match) {
    const ids = match.playerIds || [];
    const n = ids.length;
    const turns = match.turns || [];
    const condition = match.condition;
    const target = match.winningScore;
    const scores = Object.fromEntries(ids.map(id => [id, 0]));
    // rounds[r][playerId] = { pts, fx, turnIndex }
    const rounds = [];
    const bestTurn = Object.fromEntries(ids.map(id => [id, null]));

    let finished = false;
    let finishedAtTurn = null;
    let finalPhase = false;
    let leader = null;
    let othersSinceLead = new Set();

    const reached = () => ids.some(id => scores[id] >= target);

    turns.forEach((t, i) => {
        if (finished) return;
        const r = condition === 'bestOf' ? i : Math.floor(i / n);
        rounds[r] ||= {};
        const cell = (rounds[r][t.p] ||= { pts: 0, fx: 0, turnIndex: null });
        cell.pts += t.pts;
        cell.turnIndex = i;
        scores[t.p] += t.pts;
        if (bestTurn[t.p] === null || t.pts > bestTurn[t.p]) bestTurn[t.p] = t.pts;
        for (const [id, delta] of Object.entries(t.fx || {})) {
            if (!(id in scores)) continue;
            scores[id] += delta;
            const c = (rounds[r][id] ||= { pts: 0, fx: 0, turnIndex: null });
            c.fx += delta;
        }
        if (match.floorZero) for (const id of ids) scores[id] = Math.max(0, scores[id]);

        if (condition === 'bestOf') {
            const total = ids.reduce((s, id) => s + scores[id], 0);
            if (total >= target) { finished = true; finishedAtTurn = i; }
            return;
        }

        if (!finalPhase && reached()) finalPhase = true;
        if (!finalPhase) return;

        if (match.endRule === 'immediate') {
            finished = true;
        } else if (match.endRule === 'finishRound') {
            if ((i + 1) % n === 0) finished = true;
        } else {
            const current = uniqueLeader(scores, ids, condition);
            if (current !== leader) {
                leader = current;
                othersSinceLead = new Set();
            } else if (leader && t.p !== leader) {
                othersSinceLead.add(t.p);
            }
            if (leader && othersSinceLead.size >= n - 1) finished = true;
        }
        if (finished) finishedAtTurn = i;
    });

    if (match.forcedEnd) finished = true;

    const turnCount = finishedAtTurn !== null ? finishedAtTurn + 1 : turns.length;
    const activePlayerId = condition === 'bestOf' || finished || n === 0 ? null : ids[turnCount % n];
    const round = condition === 'bestOf' ? turnCount + 1 : Math.floor(turnCount / n) + 1;

    const ranking = [...ids].sort((a, b) => condition === 'lowest' ? scores[a] - scores[b] : scores[b] - scores[a]);
    const top = ranking.length ? scores[ranking[0]] : 0;
    const winnerIds = finished ? ranking.filter(id => scores[id] === top) : [];

    // Who has to hold the lead, and how many others still get a turn.
    let status = null;
    if (!finished && finalPhase && condition !== 'bestOf') {
        if (match.endRule === 'holdLead') {
            status = leader
                ? { type: 'holding', leaderId: leader, turnsLeft: n - 1 - othersSinceLead.size }
                : { type: 'tied' };
        } else if (match.endRule === 'finishRound') {
            status = { type: 'lastRound', turnsLeft: n - (turnCount % n) };
        }
    }

    return { scores, rounds, round, activePlayerId, finished, winnerIds, ranking, finalPhase, status, bestTurn, turnCount };
}

// ---------- 1000 Bommen & Granaten turn calculator ----------
// Standard edition rules (8 dice: skull, parrot, monkey, sword, coin, diamond).

export const BOMMEN_CARDS = {
    none: { label: 'No card / Sorceress', short: '' },
    chest: { label: 'Treasure chest', short: 'Chest' },
    pirate: { label: 'Pirate (double points)', short: 'x2' },
    coin: { label: 'Gold coin', short: '+Coin' },
    diamond: { label: 'Diamond', short: '+Diamond' },
    animals: { label: 'Monkey & Parrot (count together)', short: 'Animals' },
    skull1: { label: '1 Skull', short: '1☠' },
    skull2: { label: '2 Skulls', short: '2☠' },
    ship2: { label: 'Pirate ship: 2 swords (300)', short: 'Ship 2', swords: 2, bonus: 300 },
    ship3: { label: 'Pirate ship: 3 swords (500)', short: 'Ship 3', swords: 3, bonus: 500 },
    ship4: { label: 'Pirate ship: 4 swords (1000)', short: 'Ship 4', swords: 4, bonus: 1000 },
};

export const DICE = ['skull', 'parrot', 'monkey', 'sword', 'coin', 'diamond'];

const SET_POINTS = [0, 0, 0, 100, 200, 500, 1000, 2000, 4000, 4000];

export function bommenScore(cardKey, dice, { skullIsland = false } = {}) {
    const card = BOMMEN_CARDS[cardKey] || BOMMEN_CARDS.none;
    const d = Object.fromEntries(DICE.map(k => [k, Math.max(0, Number(dice[k]) || 0)]));
    const cardSkulls = cardKey === 'skull1' ? 1 : cardKey === 'skull2' ? 2 : 0;
    const skulls = d.skull + cardSkulls;
    const multiplier = cardKey === 'pirate' ? 2 : 1;

    if (skullIsland) {
        if (card.swords) return { pts: -card.bonus, penaltyOthers: 0, lines: [`Pirate ship lost: −${card.bonus}`] };
        const penalty = 100 * skulls * multiplier;
        return { pts: 0, penaltyOthers: penalty, lines: [`Skull Island: ${skulls} skulls${multiplier > 1 ? ' ×2' : ''}`, `Every other player −${penalty}`] };
    }

    const dead = skulls >= 3;
    if (dead && card.swords) return { pts: -card.bonus, penaltyOthers: 0, lines: ['3 skulls — pirate ship lost', `−${card.bonus}`], dead };
    if (dead && cardKey !== 'chest') return { pts: 0, penaltyOthers: 0, lines: ['3 skulls — turn over, 0 points'], dead };

    const counts = { ...d };
    if (cardKey === 'coin') counts.coin += 1;
    if (cardKey === 'diamond') counts.diamond += 1;
    const groups = { parrot: counts.parrot, monkey: counts.monkey, sword: counts.sword, coin: counts.coin, diamond: counts.diamond };
    if (cardKey === 'animals') { groups.parrot += groups.monkey; groups.monkey = 0; }

    const lines = [];
    let total = 0;
    for (const [sym, c] of Object.entries(groups)) {
        if (c >= 3) { total += SET_POINTS[Math.min(c, 9)]; lines.push(`${c}× ${sym}: ${SET_POINTS[Math.min(c, 9)]}`); }
    }
    const loose = (counts.coin + counts.diamond) * 100;
    if (loose) { total += loose; lines.push(`Coins & diamonds: ${loose}`); }

    if (card.swords) {
        if (d.sword >= card.swords) { total += card.bonus; lines.push(`Pirate ship won: +${card.bonus}`); }
        else return { pts: -card.bonus, penaltyOthers: 0, lines: [`Only ${d.sword}/${card.swords} swords — pirate ship lost`, `−${card.bonus}`] };
    }

    // Full chest: all 8 dice contribute and no skulls at all.
    const diceTotal = DICE.reduce((s, k) => s + d[k], 0);
    if (!dead && diceTotal === 8 && skulls === 0) {
        let useless = 0;
        for (const sym of ['parrot', 'monkey', 'sword']) {
            const scores = groups[sym] >= 3 || (sym === 'sword' && card.swords && d.sword >= card.swords);
            if (!scores) useless += groups[sym];
        }
        if (useless === 0) { total += 500; lines.push('Full chest: +500'); }
    }

    if (dead) lines.unshift('3 skulls — only the chest counts');
    if (multiplier > 1) { total *= 2; lines.push('Pirate: ×2'); }
    return { pts: total, penaltyOthers: 0, lines, dead };
}
