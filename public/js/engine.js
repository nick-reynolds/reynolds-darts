// X01 rules. Pure functions shared by the browser and the server.
//
// A match is a config plus an ordered list of visits (turns). Everything else
// (scores, legs, winner) is worked out by replaying those visits, so undo is
// simply "drop the last visit".
//
// Visit input, one of:
//   { d: [[segment, multiplier], ...] }   dart by dart; a miss is [0, 0]
//   { t: total, u: dartsUsed, a: dartsAtDouble|null, b: bust }   turn total

export const START_SCORES = [101, 170, 201, 301, 401, 501, 601, 701, 801, 901, 1001];
export const MODES = { single: 'Straight', double: 'Double', master: 'Master' };
export const MAX_PLAYERS = 8;

export const MISS = [0, 0];
export const ALL_DARTS = [MISS];
for (let m = 1; m <= 3; m++) for (let s = 1; s <= 20; s++) ALL_DARTS.push([s, m]);
ALL_DARTS.push([25, 1], [25, 2]);

export const dartScore = ([s, m]) => s * m;
export const isDart = (d) =>
  Array.isArray(d) && d.length === 2 && ALL_DARTS.some(([s, m]) => s === d[0] && m === d[1]);

export function dartLabel([s, m]) {
  if (!m) return 'Miss';
  if (s === 25) return m === 2 ? 'Bull' : '25';
  return (m === 3 ? 'T' : m === 2 ? 'D' : '') + s;
}

const opens = (mode, m) => mode === 'single' ? m > 0 : mode === 'double' ? m === 2 : m >= 2;
const closes = opens;

export function legsToWin(cfg) {
  return cfg.format === 'best' ? Math.floor(cfg.legs / 2) + 1 : cfg.legs;
}

export function checkConfig(cfg, playerCount) {
  if (!Number.isInteger(cfg.start) || cfg.start < 2 || cfg.start > 10001) return 'Pick a starting score from 2 to 10001.';
  if (!MODES[cfg.in] || !MODES[cfg.out]) return 'Pick how players start and finish.';
  if (!['first', 'best'].includes(cfg.format)) return 'Pick first to or best of.';
  if (!Number.isInteger(cfg.legs) || cfg.legs < 1 || cfg.legs > 99) return 'Pick from 1 to 99 legs.';
  if (cfg.format === 'best' && cfg.legs % 2 === 0) return 'Best of needs an odd number of legs.';
  if (cfg.format === 'best' && playerCount !== 2) return 'Best of is for two players. Use first to.';
  if (playerCount < 1 || playerCount > MAX_PLAYERS) return `Pick 1 to ${MAX_PLAYERS} players.`;
  return null;
}

/** Was this dart thrown at a finishing double? (Double-out games only.)
 *  40 and below, even: yes. 50: only with the last dart, or if it hit the bull,
 *  because with darts in hand most players set up a double instead. */
export function atDouble(cfg, remaining, isIn, index, dart) {
  if (cfg.out !== 'double' || !isIn) return false;
  if (remaining === 50) return index === 2 || dart[0] === 25;
  return remaining >= 2 && remaining <= 40 && remaining % 2 === 0;
}

/** Play one dart. Returns the new position plus how the turn stands. */
function throwDart(cfg, pos, dart) {
  let { remaining, isIn } = pos;
  if (!isIn) {
    if (!opens(cfg.in, dart[1])) return { remaining, isIn, points: 0 };
    isIn = true;
  }
  const points = dartScore(dart);
  const next = remaining - points;
  if (next === 0 && closes(cfg.out, dart[1])) return { remaining: 0, isIn, points, checkout: true };
  if (next <= 0 || (next === 1 && cfg.out !== 'single')) return { remaining: next, isIn, points, bust: true };
  return { remaining: next, isIn, points };
}

/** Play a turn dart by dart. `over` says the turn has ended. */
export function playDarts(cfg, start, darts) {
  let pos = { remaining: start.remaining, isIn: start.isIn };
  let attempts = 0;
  const detail = [];
  for (let i = 0; i < darts.length; i++) {
    if (i > 2 || pos.bust || pos.checkout) throw new Error('Too many darts in this turn.');
    const aimed = atDouble(cfg, pos.remaining, pos.isIn, i, darts[i]);
    if (aimed) attempts++;
    const target = aimed ? pos.remaining / 2 : null;
    pos = throwDart(cfg, pos, darts[i]);
    detail.push({ segment: darts[i][0], multiplier: darts[i][1], points: pos.points, target, hit: aimed && !!pos.checkout });
  }
  const bust = !!pos.bust, checkout = !!pos.checkout;
  return {
    bust, checkout, detail,
    over: bust || checkout || darts.length === 3,
    remaining: bust ? start.remaining : pos.remaining,
    isIn: bust ? start.isIn : pos.isIn,
    scored: bust ? 0 : start.remaining - pos.remaining,
    darts: bust ? 3 : darts.length, // a bust turn counts as three darts thrown
    atDouble: cfg.out === 'double' ? attempts : null,
  };
}

// --- Turn totals -----------------------------------------------------------

const reachCache = new Map();
/** Totals possible with up to n darts. With `out`, only totals ending on a valid finish. */
function reachable(n, isIn, inMode, out) {
  const key = `${n}|${isIn ? 'in' : inMode}|${out || ''}`;
  if (reachCache.has(key)) return reachCache.get(key);
  let states = new Set([isIn ? '0,1' : '0,0']);
  const totals = new Set(out ? [] : [0]);
  for (let i = 0; i < n; i++) {
    const next = new Set();
    for (const st of states) {
      const [sum, open] = st.split(',').map(Number);
      for (const d of ALL_DARTS) {
        const nowOpen = open || opens(inMode, d[1]);
        const total = nowOpen ? sum + dartScore(d) : 0;
        next.add(`${total},${nowOpen ? 1 : 0}`);
        if (!out || (nowOpen && closes(out, d[1]))) totals.add(total);
      }
    }
    states = next;
  }
  reachCache.set(key, totals);
  return totals;
}

/** Fewest darts that can finish from here, or 0 if three cannot. */
export function minDartsToFinish(cfg, pos) {
  if (pos.remaining > 180) return 0;
  for (let n = 1; n <= 3; n++) if (reachable(n, pos.isIn, cfg.in, cfg.out).has(pos.remaining)) return n;
  return 0;
}

/** What a typed total means from this position. */
export function readTotal(cfg, pos, total) {
  if (!Number.isInteger(total) || total < 0 || total > 180) return { error: 'Enter a score from 0 to 180.' };
  if (!reachable(3, pos.isIn, cfg.in).has(total)) {
    return { error: pos.isIn || total > 170 ? `${total} isn't possible with three darts.` : `${total} isn't possible before a ${cfg.in} to start.` };
  }
  const left = pos.remaining - total;
  if (left === 0) {
    const min = minDartsToFinish(cfg, pos);
    return min ? { checkout: true, minDarts: min } : { bust: true };
  }
  if (left < 0 || (left === 1 && cfg.out !== 'single')) return { bust: true };
  return { score: total };
}

/** Every possible count of darts at a double that fits this turn result. */
export function attemptOptions(cfg, pos, { total = 0, bust = false, checkout = false, used = 3 }) {
  if (cfg.out !== 'double') return [];
  if (pos.remaining > 170) return [0];
  const found = new Set();
  let level = new Map([['s', { remaining: pos.remaining, isIn: pos.isIn, n: 0 }]]);
  for (let i = 0; i < 3; i++) {
    const next = new Map();
    for (const st of level.values()) {
      for (const d of ALL_DARTS) {
        const n = st.n + (atDouble(cfg, st.remaining, st.isIn, i, d) ? 1 : 0);
        const r = throwDart(cfg, st, d);
        if (r.bust) { if (bust) found.add(n); continue; }
        if (r.checkout) { if (checkout && i + 1 === used) found.add(n); continue; }
        if (i === 2) { if (!bust && !checkout && pos.remaining - r.remaining === total) found.add(n); continue; }
        next.set(`${r.remaining},${r.isIn},${n}`, { remaining: r.remaining, isIn: r.isIn, n });
      }
    }
    level = next;
  }
  return [...found].sort();
}

function playTotal(cfg, start, v) {
  const read = v.b ? { bust: true } : readTotal(cfg, start, v.t);
  if (read.error) throw new Error(read.error);
  const checkout = !!read.checkout, bust = !!read.bust;
  const used = checkout ? v.u : 3;
  if (checkout && !(Number.isInteger(used) && used >= read.minDarts && used <= 3)) throw new Error('Say how many darts the finish took.');
  let attempts = null;
  if (cfg.out === 'double' && v.a != null) {
    if (!attemptOptions(cfg, start, { total: v.t, bust, checkout, used }).includes(v.a)) throw new Error('That number of darts at a double is not possible.');
    attempts = v.a;
  }
  const scored = bust ? 0 : v.t;
  return {
    bust, checkout, detail: null, over: true, scored, darts: used, atDouble: attempts,
    remaining: start.remaining - scored,
    isIn: start.isIn || scored > 0,
  };
}

// --- Whole match -----------------------------------------------------------

/** Replay a match. Throws if any visit breaks the rules. */
export function replay(match) {
  const { config: cfg, players, visits } = match;
  const count = players.length;
  const problem = checkConfig(cfg, count);
  if (problem) throw new Error(problem);
  const target = legsToWin(cfg);
  const fresh = () => ({ remaining: cfg.start, isIn: cfg.in === 'single', turns: 0, legDarts: 0 });
  const side = players.map(() => ({ ...fresh(), legs: 0 }));
  const state = { side, leg: 1, starter: 0, current: 0, target, winner: null, log: [], legWinners: [] };

  for (const v of visits) {
    if (state.winner !== null) throw new Error('The match is already over.');
    const p = state.current, me = side[p];
    const start = { remaining: me.remaining, isIn: me.isIn };
    let r;
    if (v.d) {
      if (!Array.isArray(v.d) || !v.d.length || !v.d.every(isDart)) throw new Error('That is not a valid dart.');
      r = playDarts(cfg, start, v.d);
      if (!r.over) throw new Error('This turn is not finished.');
    } else r = playTotal(cfg, start, v);

    me.turns++;
    me.legDarts += r.darts;
    state.log.push({
      p, leg: state.leg, turn: me.turns, start: start.remaining, after: r.remaining, scored: r.scored, darts: r.darts,
      bust: r.bust, checkout: r.checkout, atDouble: r.atDouble, detail: r.detail, legDarts: me.legDarts, at: v.at ?? null,
    });
    me.remaining = r.remaining;
    me.isIn = r.isIn;

    if (r.checkout) {
      me.legs++;
      state.legWinners.push(p);
      if (me.legs === target) { state.winner = p; continue; }
      state.leg++;
      state.starter = (state.starter + 1) % count;
      state.current = state.starter;
      side.forEach((s) => Object.assign(s, fresh()));
    } else state.current = (p + 1) % count;
  }
  return state;
}

// --- Checkout suggestions --------------------------------------------------

const DOUBLE_COST = { 20: 3, 16: 3, 18: 3.3, 8: 3.3, 12: 3.4, 10: 3.4, 14: 3.7, 4: 3.8, 6: 3.9, 2: 4.4, 25: 7 };
function cost([s, m], last) {
  if (m === 1) return s === 25 ? 2.5 : 1 + (20 - s) * 0.01;
  if (m === 3) return s >= 17 ? 3 + (20 - s) * 0.2 : 4 + (20 - s) * 0.05;
  return last ? (DOUBLE_COST[s] ?? 5) : 8;
}
const routeCache = new Map();

/** The recommended way to finish, as a list of darts, or null. */
export function suggest(cfg, pos, dartsLeft = 3) {
  if (!pos.isIn || pos.remaining > 180 || pos.remaining < 1) return null;
  const key = `${cfg.out}|${pos.remaining}|${dartsLeft}`;
  if (!routeCache.has(key)) {
    const path = route(cfg.out, pos.remaining, dartsLeft)?.path;
    // Biggest scoring dart first, finishing dart last, the way players throw them.
    routeCache.set(key, path ? [...path.slice(0, -1).sort((a, b) => dartScore(b) - dartScore(a)), path.at(-1)] : null);
  }
  return routeCache.get(key);
}
function route(out, remaining, n) {
  let best = null;
  for (const d of ALL_DARTS) {
    if (!d[1]) continue;
    const left = remaining - dartScore(d);
    if (left < 0) continue;
    if (left === 0) {
      if (!closes(out, d[1])) continue;
      const c = 2 + cost(d, true);
      if (!best || c < best.c) best = { c, path: [d] };
    } else if (n > 1 && left <= (n - 1) * 60) {
      const base = 2 + cost(d, false);
      if (best && base >= best.c) continue;
      const rest = route(out, left, n - 1);
      if (rest && (!best || base + rest.c < best.c)) best = { c: base + rest.c, path: [d, ...rest.path] };
    }
  }
  return best;
}
