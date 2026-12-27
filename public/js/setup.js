import { h, segmented, toast, describe, askText } from './dom.js';
import { START_SCORES, MODES, MAX_PLAYERS, checkConfig, replay } from './engine.js';
import { api, getPlayers, heldMatches, lastSetup, newId, saveMatch, unsent } from './store.js';

const DEFAULTS = { start: 501, in: 'single', out: 'double', format: 'best', legs: 3, method: 'coin', players: [] };

export async function setupView(root, go) {
  const [players, recent] = await Promise.all([getPlayers(), api('GET', 'matches?limit=100').catch(() => ({ matches: [], offline: true }))]);
  const last = recent.matches[0];
  // This device's last setup first, then the last match anyone played.
  const s = { ...DEFAULTS, ...(last && { ...last.config, format: DEFAULTS.format, players: last.players.map((p) => p.id) }), ...lastSetup.get() };
  const active = players.filter((p) => !p.archived);
  s.players = s.players.filter((id) => active.some((p) => p.id === id));
  const held = heldMatches(recent.offline ? null : new Set(recent.matches.filter((m) => m.status === 'active').map((m) => m.id)));
  const live = [...held.filter((m) => m.status === 'active'),
    ...recent.matches.filter((m) => m.status === 'active' && !held.some((x) => x.id === m.id))];
  let custom = !START_SCORES.includes(s.start);

  // Best of only works for two, so other line-ups use first to without losing the preference.
  const format = () => (s.format === 'best' && [0, 2].includes(s.players.length) ? 'best' : 'first');
  const legs = () => (format() === 'best' && s.legs % 2 === 0 ? s.legs + 1 : s.legs);

  const set = (patch) => { Object.assign(s, patch); draw(); };
  const toggle = (id) => {
    if (s.players.includes(id)) s.players = s.players.filter((x) => x !== id);
    else if (s.players.length < MAX_PLAYERS) s.players = [...s.players, id];
    else toast(`Up to ${MAX_PLAYERS} players in a match.`);
    draw();
  };
  async function add() {
    const name = await askText('New player', '', 'Add player');
    if (!name?.trim()) return;
    try {
      const p = await api('POST', 'players', { id: newId(), name });
      active.push(p);
      toggle(p.id);
    } catch (e) { toast(e.message); }
  }
  const step = (by) => {
    const jump = format() === 'best' ? by * 2 : by;
    set({ legs: Math.min(99, Math.max(1, legs() + jump)) });
  };
  const begin = () => {
    const config = { start: s.start, in: s.in, out: s.out, format: format(), legs: legs() };
    const problem = !s.players.length ? 'Pick who is playing.' : checkConfig(config, s.players.length);
    if (problem) return toast(problem);
    lastSetup.set(s);
    const chosen = s.players.map((id) => active.find((p) => p.id === id)).map(({ id, name }) => ({ id, name }));
    throwOff(root, go, { config, players: chosen, method: s.method });
  };

  const field = (title, ...kids) => h('section.field', h('h2', title), ...kids);
  function draw() {
    const top = root.scrollTop, ends = Object.entries(MODES);
    root.replaceChildren(h('div.page.setup',
      h('header.brand', h('img', { src: '/icons/icon.svg', alt: '', width: 52, height: 52 }), h('h1', 'Reynolds Darts')),
      live.length > 0 && h('section.live', live.map((m) => {
        const legs = m.visits ? replay(m).side.map((x) => x.legs) : m.players.map((p) => p.legs);
        return h('button.resume', { type: 'button', onclick: () => go(`game/${m.id}`) },
          h('span', h('strong', m.players.map((p, i) => `${p.name} ${legs[i]}`).join('  v  ')), h('small', describe(m.config))), h('b', 'Resume'));
      })),
      h('div.fields',
        field('Players',
          h('div.chips', active.map((p) => {
            const n = s.players.indexOf(p.id);
            return h('button.chip', { type: 'button', 'aria-pressed': String(n >= 0), onclick: () => toggle(p.id) }, n >= 0 && h('i', n + 1), p.name);
          }), h('button.chip.add', { type: 'button', onclick: add }, '+ Add player')),
          !active.length && h('p.dim', 'Add the people you play with. They stay saved for next time.'),
          s.players.length === 1 && h('p.dim', 'One player: this counts as practice, so it won’t change win totals.')),
        field('Game', h('div.chips.games', START_SCORES.map((n) =>
          h('button.chip', { type: 'button', 'aria-pressed': String(!custom && s.start === n), onclick: () => { custom = false; set({ start: n }); } }, n)),
        h('button.chip', { type: 'button', 'aria-pressed': String(custom), onclick: () => { custom = true; draw(); root.querySelector('#custom').select(); } }, 'Custom')),
        custom && h('input#custom', { id: 'custom', type: 'number', inputmode: 'numeric', min: 2, max: 10001, value: s.start, 'aria-label': 'Custom starting score', oninput: (e) => { s.start = Number(e.target.value); } })),
        field('Start on', segmented('Start on', ends.map(([k, v]) => [k, `${v} in`]), s.in, (v) => set({ in: v }))),
        field('Finish on', segmented('Finish on', ends.map(([k, v]) => [k, `${v} out`]), s.out, (v) => set({ out: v })),
          (s.in === 'master' || s.out === 'master') && h('p.dim', 'Master means a double, a treble or the bull.')),
        field('Legs',
          h('div.legs', segmented('Match length', [['first', 'First to'], ['best', 'Best of']], format(), (v) => {
            if (v === 'best' && ![0, 2].includes(s.players.length)) return toast('Best of is for two players.');
            set({ format: v });
          }), h('div.stepper', h('button', { type: 'button', 'aria-label': 'Fewer legs', onclick: () => step(-1) }, '−'),
            h('output', legs()), h('button', { type: 'button', 'aria-label': 'More legs', onclick: () => step(1) }, '+')))),
        field('Who throws first', segmented('Who throws first', [['coin', 'Coin toss'], ['bull', 'Nearest the bull'], ['skip', 'Skip']], s.method, (v) => set({ method: v })))),
      unsent().length > 0 && h('p.dim', 'Some scores are saved on this device and will upload when the server is reachable.'),
      h('div.startbar', h('button.primary.big', { type: 'button', onclick: begin }, s.method === 'coin' && s.players.length > 1 ? 'Toss the coin' : s.method === 'bull' && s.players.length > 1 ? 'Throw for the bull' : 'Start match'))));
    root.scrollTop = top;
  }
  draw();
}

const pick = (n) => { // unbiased random integer below n
  const a = new Uint32Array(1), limit = 2 ** 32 - (2 ** 32 % n);
  do crypto.getRandomValues(a); while (a[0] >= limit);
  return a[0] % n;
};

/** Decide the throwing order, then create the match. */
export function throwOff(root, go, { config, players, method }) {
  const start = (order) => {
    const match = {
      id: newId(), createdAt: Date.now(), status: 'active', startMethod: method, config, rev: 0, visits: [], partial: [],
      players: order.map(({ id, name }) => ({ id, name })),
    };
    saveMatch(match);
    go(`game/${match.id}`);
  };
  if (method === 'skip' || players.length === 1) return start(players);
  const page = (...kids) => root.replaceChildren(h('div.page.throwoff', ...kids, h('button.quiet', { type: 'button', onclick: () => go('play', true) }, 'Back to setup')));
  const list = (order) => h('ol.order', order.map((p) => h('li', p.name)));

  if (method === 'bull') {
    const order = [];
    const draw = () => {
      const left = players.filter((p) => !order.includes(p));
      if (left.length === 1) order.push(left.pop());
      if (order.length === players.length) {
        page(h('h1', `${order[0].name} throws first`), players.length > 2 && list(order),
          h('button.primary.big', { type: 'button', onclick: () => start(order) }, 'Start match'),
          h('button', { type: 'button', onclick: () => { order.length = 0; draw(); } }, 'Throw again'));
      } else {
        page(h('div.bull', { 'aria-hidden': 'true' }), h('h1', order.length ? 'Who was next nearest?' : 'Who was nearest the bull?'),
          h('div.stack', left.map((p) => h('button.big', { type: 'button', onclick: () => { order.push(p); draw(); } }, p.name))));
      }
    };
    return draw();
  }

  const toss = () => {
    const order = [...players];
    for (let i = order.length - 1; i > 0; i--) { const j = pick(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
    const heads = players[0], tails = players[1], two = players.length === 2;
    const coin = h('div.coin', { class: two && order[0] === tails ? 'tails' : 'heads', 'aria-hidden': 'true' },
      h('span', two ? heads.name.slice(0, 1) : '?'), h('span', two ? tails.name.slice(0, 1) : '?'));
    page(coin, h('h1', { 'aria-live': 'polite' }, 'Tossing…'));
    setTimeout(() => {
      if (!coin.isConnected) return;
      page(coin, h('h1', `${order[0].name} throws first`), !two && list(order),
        h('button.primary.big', { type: 'button', onclick: () => start(order) }, 'Start match'),
        h('button', { type: 'button', onclick: toss }, 'Toss again'));
      coin.classList.add('still');
    }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 100 : 1500);
  };
  toss();
}
