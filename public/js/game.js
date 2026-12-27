import { h, ask, confirmBox, segmented, toast, fmt, describe } from './dom.js';
import { replay, playDarts, readTotal, attemptOptions, suggest, dartLabel, legsToWin, MISS } from './engine.js';
import { summarise } from './stats.js';
import { loadMatch, saveMatch, savePartial, settings, syncProblem, unsent } from './store.js';
import { resultTable } from './records.js';
import { say, hush } from './voice.js';
import { throwOff } from './setup.js';

const QUICK = [[26, 41, 45, 60], [85, 100, 140, 180]];

let lock = null;
async function stayAwake(on) {
  try {
    if (on && !lock && navigator.wakeLock) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); }
    if (!on && lock) await lock.release();
  } catch { /* not available, or battery saver is on */ }
}
export async function gameView(root, go, id) {
  const match = await loadMatch(id);
  match.partial ??= [];
  const cfg = match.config, names = match.players.map((p) => p.name);
  let state = replay(match), mult = 1, typed = '', asking = false;

  const commit = (visit) => {
    const p = state.current;
    match.visits.push({ ...visit, at: Date.now() });
    match.partial = [];
    mult = 1;
    typed = '';
    state = replay(match);
    match.status = state.winner !== null ? 'finished' : 'active';
    saveMatch(match);
    const v = state.log.at(-1);
    if (v.checkout) {
      const over = state.winner !== null;
      toast(over ? `Game shot, ${names[p]}!` : `${names[p]} wins the leg in ${v.legDarts} darts`, over ? 1800 : 3500);
      say(over ? 'Game shot, and the match!' : 'Game shot!', names[p]);
    } else {
      if (v.bust) toast(`Bust. ${names[p]} stays on ${v.start}`);
      const next = state.side[state.current];
      const call = v.bust ? 'Bust' : v.scored ? String(v.scored) : 'No score';
      say(call, ...(suggest(cfg, next) ? [`${names[state.current]}, you require ${next.remaining}`] : []));
    }
    draw();
  };

  const throwDart = (segment) => {
    const dart = segment === 0 ? MISS : segment === 50 ? [25, 2] : segment === 25 ? [25, 1] : [segment, mult];
    match.partial.push(dart);
    mult = 1;
    if (playDarts(cfg, state.side[state.current], match.partial).over) return commit({ d: match.partial });
    savePartial(match);
    draw();
  };
  const missRest = () => {
    while (!playDarts(cfg, state.side[state.current], match.partial).over) match.partial.push(MISS);
    commit({ d: match.partial });
  };

  async function submitTotal(total, bust = false) {
    if (asking) return;
    const pos = state.side[state.current];
    const read = bust ? { bust: true } : readTotal(cfg, pos, total);
    typed = '';
    if (read.error) { toast(read.error); return draw(); }
    const result = { total, bust: !!read.bust, checkout: !!read.checkout, used: 3 };
    const possible = (used) => attemptOptions(cfg, pos, { ...result, used });
    asking = true;
    try {
      if (result.checkout) {
        const counts = [1, 2, 3].filter((n) => n >= read.minDarts && (cfg.out !== 'double' || possible(n).length));
        result.used = counts.length === 1 ? counts[0] : await ask('Checkout! How many darts did it take?', counts.map((n) => ({ label: n, value: n })));
        if (!result.used) return draw();
      }
      const options = possible(result.used);
      let attempts = options.length === 1 ? options[0] : null;
      if (options.length > 1 && settings.askDoubles) {
        attempts = await ask('How many darts at a double?', [...options.map((n) => ({ label: n, value: n })), { label: 'Not sure', value: null }], { note: 'Used for checkout percentage. You can turn this off in Settings.' });
        if (attempts === undefined) return draw();
      }
      commit({ t: total, u: result.used, a: attempts, b: result.bust });
    } finally { asking = false; }
  }

  function undo() {
    if (typed) typed = '';
    else if (match.partial.length) { match.partial.pop(); savePartial(match); } else if (match.visits.length) {
      const last = match.visits.pop();
      // Reopen a dart-by-dart turn with just its final dart removed.
      match.partial = last.d && settings.entry === 'darts' ? last.d.slice(0, -1) : [];
      state = replay(match);
      match.status = 'active';
      saveMatch(match);
    } else return toast('Nothing to undo.');
    draw();
  }

  async function menu() {
    const choice = await ask('Match', [
      { label: 'Save and leave', value: 'leave' },
      { label: 'End match early', value: 'end', class: 'danger' },
    ], { wide: true, note: 'Saved matches wait on the Play screen until you resume them.' });
    if (choice === 'leave') go('play');
    if (choice === 'end' && await confirmBox('End this match early?', 'Scores so far still count towards averages. Nobody gets the win.', 'End match')) {
      match.status = 'abandoned';
      match.partial = [];
      saveMatch(match);
      go('play');
    }
  }

  function card(player, i) {
    const me = state.side[i], live = i === state.current;
    const turn = live && match.partial.length ? playDarts(cfg, me, match.partial) : null;
    const mine = state.log.filter((v) => v.p === i), last = mine.at(-1);
    return h('section.card', { class: live ? 'live' : '', 'aria-current': live ? 'true' : null, 'aria-label': player.name },
      h('div.who', h('span.name', player.name), state.starter === i && match.players.length > 1 && h('span.first', { title: 'Threw first this leg' }, '1st'),
        h('span.legcount', h('small', 'Legs '), me.legs)),
      h('div.left', h('b', turn ? turn.remaining : me.remaining)),
      h('div.facts', h('span', 'Avg ', h('b', fmt(summarise(mine).average))), h('span', 'Last ', h('b', last ? (last.bust ? 'Bust' : last.scored) : '–')), h('span', 'Darts ', h('b', me.legDarts))));
  }

  function strip() {
    const me = state.side[state.current], turn = playDarts(cfg, me, match.partial);
    const route = suggest(cfg, turn, 3 - match.partial.length);
    const scored = me.remaining - turn.remaining;
    return h('div.strip',
      settings.entry === 'darts' && h('div.slots', [0, 1, 2].map((i) => h('span', { class: match.partial[i] ? 'on' : '' }, match.partial[i] ? dartLabel(match.partial[i]) : '')), h('b', scored)),
      h('div.route', { 'aria-live': 'polite' }, !turn.isIn ? `Needs a ${cfg.in === 'double' ? 'double' : 'double or treble'} to start`
        : route ? ['Finish ', ...route.map((d) => h('b', dartLabel(d)))] : turn.remaining <= 180 && !match.partial.length ? 'No three-dart finish' : `${names[state.current]} to throw`));
  }

  const key = (label, onclick, cls = '', extra = {}) => h('button', { type: 'button', class: cls, onclick, ...extra }, label);
  function dartPad() {
    return h('div.pad.darts',
      h('div.mods', { role: 'group', 'aria-label': 'Single, double or treble' }, [[1, 'Single'], [2, 'Double'], [3, 'Treble']].map(([m, text]) =>
        key(text, () => { mult = m; draw(); }, `m${m}`, { 'aria-pressed': String(mult === m), 'data-k': `m${m}` }))),
      h('div.keys', { class: `x${mult}` },
        Array.from({ length: 20 }, (_, i) => key(i + 1, () => throwDart(i + 1), '', { 'data-k': `s${i + 1}`, 'aria-label': `${['Single', 'Double', 'Treble'][mult - 1]} ${i + 1}` })),
        key(25, () => throwDart(25), 'outer', { disabled: mult !== 1, 'data-k': 's25' }), key(50, () => throwDart(50), 'inner', { disabled: mult !== 1, 'data-k': 's50' }),
        key('Miss', () => throwDart(0), 'miss', { 'data-k': 'miss' }), key('Miss rest', missRest, 'miss', { 'data-k': 'rest', 'aria-label': 'Miss the remaining darts' })));
  }
  const digit = (n) => { if ((typed + n).length <= 3) { typed = String(Number(typed + n)); draw(); } };
  const enter = () => (typed === '' ? toast('Enter the turn total first.') : submitTotal(Number(typed)));
  function totalPad() {
    const num = (n) => key(n, () => digit(n), 'num', { 'data-k': `n${n}` });
    const quick = (n) => key(n, () => submitTotal(n), 'quick', { 'data-k': `q${n}`, 'aria-label': `Score ${n}` });
    const rows = [[1, 2, 3], [4, 5, 6], [7, 8, 9]];
    return h('div.pad.total',
      h('div.mods', key('Bust', () => submitTotal(0, true), '', { 'data-k': 'bust' }), h('output', { 'aria-label': 'Turn total' }, typed || h('span', 'Turn total')), key('No score', () => submitTotal(0), '', { 'data-k': 'zero' })),
      h('div.keys', rows.map((r, i) => [quick(QUICK[0][i]), r.map(num), quick(QUICK[1][i])]),
        quick(60), key('⌫', () => { typed = typed.slice(0, -1); draw(); }, 'num', { 'aria-label': 'Delete', 'data-k': 'back' }), num(0), key('Enter', enter, 'enter', { 'data-k': 'enter' }), quick(180)));
  }

  function draw() {
    if (!root.isConnected || !location.hash.includes(id)) return;
    const focus = document.activeElement?.dataset?.k;
    if (state.winner !== null) { stayAwake(false); return finish(); }
    root.replaceChildren(h('div.game', { class: `n${Math.min(match.players.length, 8)}` },
      h('header', h('button.quiet', { type: 'button', onclick: menu }, 'Menu'),
        h('span', h('strong', `Leg ${state.leg}`), ` ${describe(cfg)}`),
        h('button.quiet', { type: 'button', 'aria-pressed': String(settings.caller), onclick: () => { settings.set('caller', !settings.caller); if (settings.caller) say('Game on'); else hush(); draw(); } }, settings.caller ? 'Caller on' : 'Caller off')),
      h('div.cards', match.players.map(card)), strip(),
      h('div.input', settings.entry === 'darts' ? dartPad() : totalPad(),
        h('div.actions', key('Undo', undo, 'undo', { 'data-k': 'undo' }), segmented('Score entry', [['darts', 'Each dart'], ['total', 'Turn total']], settings.entry, (v) => {
          if (match.partial.length) return toast('Finish or undo this turn first.');
          typed = '';
          settings.set('entry', v);
          draw();
        })))));
    if (focus) root.querySelector(`[data-k="${focus}"]`)?.focus({ preventScroll: true });
  }

  function finish() {
    const waiting = unsent().some((m) => m.id === id) && syncProblem();
    root.replaceChildren(h('div.page.result',
      h('p.dim', describe(cfg)), h('h1', match.players.length === 1 ? `${names[0]} finished ${legsToWin(cfg)} ${legsToWin(cfg) === 1 ? 'leg' : 'legs'}` : `${names[state.winner]} wins`),
      resultTable(match, state),
      waiting && h('p.dim', `Saved on this device. ${waiting}`),
      h('div.stack',
        h('button.primary.big', { type: 'button', onclick: () => throwOff(root, go, { config: cfg, players: match.players, method: match.startMethod }) }, 'Rematch'),
        h('button', { type: 'button', onclick: () => go('play') }, 'New match'),
        h('button.quiet', { type: 'button', onclick: undo }, 'Undo last throw'))));
  }

  const onkey = (e) => {
    if (settings.entry !== 'total' || state.winner !== null || document.querySelector('dialog') || e.metaKey || e.ctrlKey) return;
    const at = document.activeElement?.dataset?.k;
    if (/^\d$/.test(e.key)) digit(Number(e.key));
    else if (e.key === 'Backspace') { typed = typed.slice(0, -1); draw(); } else if (e.key === 'Enter' && (document.activeElement === document.body || /^(n\d|enter)$/.test(at || ''))) enter();
    else return;
    e.preventDefault();
  };
  const wake = () => { if (!document.hidden && state.winner === null) stayAwake(true); };
  document.addEventListener('keydown', onkey);
  document.addEventListener('visibilitychange', wake);
  wake();
  draw();
  return () => {
    document.removeEventListener('keydown', onkey);
    document.removeEventListener('visibilitychange', wake);
    stayAwake(false);
  };
}
