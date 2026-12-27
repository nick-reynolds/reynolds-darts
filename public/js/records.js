// History, match detail, stats and settings.
import { h, svg, segmented, toast, fmt, pct, when, describe, confirmBox, askText } from './dom.js';
import { replay, dartLabel, START_SCORES } from './engine.js';
import { summarise } from './stats.js';
import { currentVoice, onVoices, say, voices } from './voice.js';
import { api, deleteMatch, loadMatch, newId, settings } from './store.js';

const scroll = (table) => h('div.scroll', { tabindex: 0, role: 'region', 'aria-label': 'Table' }, table);

const ROWS = [
  ['Three-dart average', (s) => fmt(s.average)], ['First nine average', (s) => fmt(s.first9)],
  ['Checkout', (s) => pct(s.checkoutPct) + (s.doublesThrown ? ` (${s.doublesHit}/${s.doublesThrown})` : '')],
  ['Highest checkout', (s) => s.highCheckout || '–'], ['Best leg', (s) => (s.bestLeg ? `${s.bestLeg} darts` : '–')], ['Highest turn', (s) => s.high],
  ['180s', (s) => s.t180], ['140+', (s) => s.t140], ['100+', (s) => s.t100], ['60+', (s) => s.t60],
];
export function resultTable(match, state) {
  const sums = match.players.map((_, i) => summarise(state.log.filter((v) => v.p === i)));
  return scroll(h('table.compare', h('thead', h('tr', h('th', ''), match.players.map((p) => h('th', { scope: 'col' }, p.name)))),
    h('tbody', h('tr.legsrow', h('th', { scope: 'row' }, 'Legs'), state.side.map((x) => h('td', x.legs))),
      ROWS.map(([label, get]) => h('tr', h('th', { scope: 'row' }, label), sums.map((s) => h('td', get(s))))))));
}

const STATUS = { active: 'In progress', abandoned: 'Ended early' };
function matchRow(m, go) {
  const winner = m.players.find((p) => p.id === m.winnerId);
  return h('button.row', { type: 'button', onclick: () => go(m.status === 'active' ? `game/${m.id}` : `match/${m.id}`) },
    h('span', h('strong', m.players.map((p) => (m.players.length > 1 ? `${p.name} ${p.legs}` : p.name)).join('  v  ')), h('small', `${when(m.createdAt)}. ${describe(m.config)}`)),
    h('b', STATUS[m.status] || (m.players.length === 1 ? 'Practice' : `${winner?.name} won`)));
}

export async function historyView(root, go) {
  const list = h('div.rows'), more = h('button', { type: 'button' }, 'Show older matches');
  let before = '';
  const load = async () => {
    const page = await api('GET', `matches?before=${before}`);
    list.append(...page.matches.map((m) => matchRow(m, go)));
    before = page.matches.at(-1)?.createdAt ?? before;
    more.hidden = !page.more;
    if (!list.childElementCount) list.append(h('p.dim', 'No matches yet. Finished matches show up here with every throw.'));
  };
  await load();
  more.addEventListener('click', () => load().catch((e) => toast(e.message)));
  root.replaceChildren(h('div.page', h('h1', 'History'), list, more));
}

export async function matchView(root, go, id) {
  const match = await loadMatch(id), state = replay(match), name = (i) => match.players[i].name;
  const legs = Map.groupBy(state.log, (v) => v.leg);
  root.replaceChildren(h('div.page',
    h('p.dim', `${when(match.createdAt)}. ${describe(match.config)}`),
    h('h1', state.winner === null ? STATUS[match.status] : match.players.length === 1 ? `${name(0)}, practice` : `${name(state.winner)} won`),
    resultTable(match, state),
    [...legs].map(([n, turns]) => h('details', h('summary', `Leg ${n}`, state.legWinners[n - 1] !== undefined && h('span.dim', ` ${name(state.legWinners[n - 1])}, ${turns.at(-1).legDarts} darts`)),
      scroll(h('table', h('thead', h('tr', ['Player', 'Scored', 'Left', 'Darts'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', turns.map((v) => h('tr', h('th', { scope: 'row' }, name(v.p)), h('td', v.bust ? 'Bust' : v.scored), h('td', v.after),
          h('td', v.detail ? v.detail.map((d) => dartLabel([d.segment, d.multiplier])).join(' ') : '–')))))))),
    h('button.danger', { type: 'button', onclick: async () => {
      if (!await confirmBox('Delete this match?', 'Its scores also leave everyone’s stats. This can’t be undone.', 'Delete match')) return;
      try { await deleteMatch(id); toast('Match deleted'); go('history'); } catch (e) { toast(e.message); }
    } }, 'Delete match')));
}

// One filter row drives both the table and the player page.
const filter = { days: 0, start: 0, kind: '' };
const legGame = () => filter.start || 501; // best legs only compare within one game
const loadStats = () => {
  const q = new URLSearchParams();
  if (filter.start) q.set('start', filter.start);
  if (filter.kind) q.set('kind', filter.kind);
  if (filter.days) q.set('since', Date.now() - filter.days * 864e5);
  return api('GET', `stats?${q}`);
};
function filters(redraw) {
  const select = (label, key, options) => h('label', h('span.sr', label), h('select', {
    onchange: (e) => { filter[key] = key === 'kind' ? e.target.value : Number(e.target.value); redraw().catch((x) => toast(x.message)); },
  }, options.map(([v, t]) => h('option', { value: v, selected: v === filter[key] }, t))));
  return h('div.filters', select('Dates', 'days', [[0, 'All time'], [30, 'Last 30 days'], [90, 'Last 90 days'], [365, 'Last year']]),
    select('Game', 'start', [[0, 'All games'], ...START_SCORES.map((n) => [n, String(n)])]),
    select('Type', 'kind', [['', 'Matches and practice'], ['match', 'Matches only'], ['practice', 'Practice only']]));
}

export async function statsView(root, go) {
  const all = await loadStats();
  const shown = all.filter((p) => !p.archived).sort((a, b) => (b.average ?? -1) - (a.average ?? -1)), hidden = all.filter((p) => p.archived);
  const add = async () => {
    const name = await askText('New player', '', 'Add player');
    if (!name?.trim()) return;
    try { await api('POST', 'players', { id: newId(), name }); await statsView(root, go); } catch (e) { toast(e.message); }
  };
  root.replaceChildren(h('div.page.wide', h('h1', 'Stats'), filters(() => statsView(root, go)),
    shown.length ? scroll(h('table.board', h('thead', h('tr', ['Player', 'Average', 'First 9', 'Checkout', '180s', `Best ${legGame()} leg`, 'Legs won', 'Matches won'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', shown.map((p) => h('tr', h('th', { scope: 'row' }, h('button.link', { type: 'button', onclick: () => go(`player/${p.id}`) }, p.name)),
        h('td.strong', fmt(p.average)), h('td', fmt(p.first9)), h('td', pct(p.checkoutPct)), h('td', p.t180), h('td', p.bestLegs[legGame()] ?? '–'),
        h('td', `${p.legsWon} of ${p.legsWon + p.legsLost}`), h('td', `${p.won} of ${p.played}`))))))
      : h('p.dim', 'Add a player to start tracking averages, checkouts and wins.'),
    h('button', { type: 'button', onclick: add }, 'Add player'),
    hidden.length > 0 && h('details', h('summary', `Hidden players (${hidden.length})`), h('div.rows', hidden.map((p) => h('button.row', { type: 'button', onclick: () => go(`player/${p.id}`) }, p.name))))));
}

function trendChart(points) {
  const box = h('div.chart', { tabindex: 0, role: 'group', 'aria-label': `Three-dart average over ${points.length} matches, latest ${fmt(points.at(-1).average)}. Use the arrow keys to read each match.` });
  const tip = h('div.tip', { hidden: true });
  let at = points.length - 1, place = () => {};
  const draw = () => {
    const w = box.clientWidth, H = 210, l = 34, r = 44, t = 12, b = 26;
    if (!w) return;
    const vals = points.map((p) => p.average), step = Math.max(5, Math.ceil((Math.max(...vals) - Math.min(...vals)) / 4 / 5) * 5);
    const lo = Math.floor(Math.min(...vals) / step) * step, hi = Math.max(lo + step, Math.ceil(Math.max(...vals) / step) * step);
    const x = (i) => l + (i / (points.length - 1)) * (w - l - r), y = (v) => t + (1 - (v - lo) / (hi - lo)) * (H - t - b);
    const g = svg('svg', { width: w, height: H, 'aria-hidden': 'true' });
    const text = (s, attrs) => { const el = svg('text', attrs); el.textContent = s; g.append(el); };
    for (let v = lo; v <= hi; v += step) { g.append(svg('line', { x1: l, x2: w - r, y1: y(v), y2: y(v), class: 'grid' })); text(v, { x: l - 8, y: y(v) + 4, 'text-anchor': 'end' }); }
    text(when(points[0].at), { x: l, y: H - 6 });
    text(when(points.at(-1).at), { x: w - r, y: H - 6, 'text-anchor': 'end' });
    g.append(svg('polyline', { class: 'line', points: points.map((p, i) => `${x(i)},${y(p.average)}`).join(' ') }));
    if (points.length <= 30) points.forEach((p, i) => g.append(svg('circle', { class: 'dot', r: 4, cx: x(i), cy: y(p.average) })));
    text(fmt(vals.at(-1)), { x: w - r + 9, y: y(vals.at(-1)) + 4, class: 'end' });
    const hair = svg('line', { class: 'hair', y1: t, y2: H - b, visibility: 'hidden' }), mark = svg('circle', { class: 'dot', r: 6, visibility: 'hidden' });
    g.append(hair, mark);
    place = (i) => {
      at = Math.max(0, Math.min(points.length - 1, i));
      const p = points[at], px = x(at);
      hair.setAttribute('x1', px); hair.setAttribute('x2', px); mark.setAttribute('cx', px); mark.setAttribute('cy', y(p.average));
      hair.setAttribute('visibility', 'visible'); mark.setAttribute('visibility', 'visible');
      tip.replaceChildren(h('b', fmt(p.average)), h('span', `${p.game} on ${when(p.at)}`), h('span', `First nine ${fmt(p.first9)}`));
      tip.hidden = false;
      tip.style.left = `${Math.max(0, Math.min(w - tip.offsetWidth, px - tip.offsetWidth / 2))}px`;
    };
    box.onpointermove = box.onpointerdown = (e) => place(Math.round(((e.clientX - box.getBoundingClientRect().left - l) / (w - l - r)) * (points.length - 1)));
    box.onpointerleave = box.onblur = () => { tip.hidden = true; hair.setAttribute('visibility', 'hidden'); mark.setAttribute('visibility', 'hidden'); };
    box.replaceChildren(g, tip);
    tip.hidden = true;
  };
  box.onfocus = () => place(at);
  box.onkeydown = (e) => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (by) { e.preventDefault(); place(at + by); } };
  new ResizeObserver(draw).observe(box);
  return box;
}

export async function playerView(root, go, id) {
  const [all, recent] = await Promise.all([loadStats(), api('GET', `matches?limit=10&player=${encodeURIComponent(id)}`)]);
  const p = all.find((x) => x.id === id);
  if (!p) throw new Error('Player not found.');
  const redraw = () => playerView(root, go, id);
  const edit = async (patch) => { try { await api('PATCH', `players/${id}`, patch); await redraw(); } catch (e) { toast(e.message); } };
  const trend = p.trend.filter((m) => m.average != null);
  const doubles = Object.entries(p.doubles).map(([d, x]) => ({ d: Number(d), ...x })).sort((a, b) => b.thrown - a.thrown);
  const rivals = Object.entries(p.versus).map(([r, x]) => ({ name: all.find((y) => y.id === r)?.name ?? '?', ...x })).sort((a, b) => b.played - a.played);
  const tile = (label, value) => h('div.tile', h('b', value), h('span', label));
  root.replaceChildren(h('div.page.wide', h('h1', p.name), filters(redraw),
    h('div.tiles', tile('Three-dart average', fmt(p.average)), tile('First nine average', fmt(p.first9)), tile('Checkout', pct(p.checkoutPct)),
      tile('Matches won', `${p.won} of ${p.played}`), tile('Legs won', `${p.legsWon} of ${p.legsWon + p.legsLost}`), tile(`Best ${legGame()} leg`, p.bestLegs[legGame()] ? `${p.bestLegs[legGame()]} darts` : '–'),
      tile('Highest checkout', p.highCheckout || '–'), tile('Highest turn', p.high || '–'), tile('180s', p.t180), tile('140+', p.t140), tile('100+', p.t100), tile('Darts thrown', p.darts.toLocaleString())),
    h('section', h('h2', 'Three-dart average by match'), trend.length > 1 ? trendChart(trend) : h('p.dim', 'Play two or more matches to see a trend.'),
      trend.length > 1 && h('details', h('summary', 'See as a table'), scroll(h('table', h('thead', h('tr', ['Date', 'Game', 'Average', 'First 9'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', trend.toReversed().map((m) => h('tr', h('th', { scope: 'row' }, when(m.at)), h('td', m.game), h('td', fmt(m.average)), h('td', fmt(m.first9))))))))),
    h('div.two',
      h('section', h('h2', 'Doubles'), doubles.length ? h('table', h('thead', h('tr', ['Double', 'Hit', 'Thrown', 'Rate'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', doubles.map((x) => h('tr', h('th', { scope: 'row' }, x.d === 25 ? 'Bull' : `D${x.d}`), h('td', x.hit), h('td', x.thrown), h('td', pct((x.hit / x.thrown) * 100))))))
        : h('p.dim', 'Score a double-out game dart by dart to see which doubles you hit.')),
      h('section', h('h2', 'Head to head'), rivals.length ? h('table', h('thead', h('tr', ['Opponent', 'Played', 'Won', 'Lost'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', rivals.map((x) => h('tr', h('th', { scope: 'row' }, x.name), h('td', x.played), h('td', x.won), h('td', x.lost)))))
        : h('p.dim', 'No finished matches against other players yet.'))),
    recent.matches.length > 0 && h('section', h('h2', 'Recent matches'), h('div.rows', recent.matches.map((m) => matchRow(m, go)))),
    h('div.stack', h('button', { type: 'button', onclick: async () => { const name = await askText('Rename player', p.name, 'Save name'); if (name?.trim()) edit({ name }); } }, 'Rename'),
      h('button', { type: 'button', onclick: () => edit({ archived: !p.archived }) }, p.archived ? 'Show in player lists' : 'Hide from player lists'),
      !p.archived && h('p.dim', 'Hiding keeps all of their matches and stats.'))));
}

function voicePicker() {
  const list = voices();
  if (!list.length) return h('p.dim', 'This device has no English voices to offer.');
  const test = () => say('One hundred and forty', 'Sam, you require 40');
  return h('div.voice', h('label', h('span.sr', 'Voice'), h('select', { onchange: (e) => { settings.set('voice', e.target.value); test(); } },
    list.map((v) => h('option', { value: v.voiceURI, selected: v === currentVoice() }, `${v.name} (${v.lang.replace('_', '-')})`)))),
  h('button', { type: 'button', onclick: test }, 'Test voice'));
}

export function settingsView(root) {
  onVoices(() => { if (root.isConnected) settingsView(root); });
  const set = (k) => (v) => { settings.set(k, v); settingsView(root); };
  const onoff = [[true, 'On'], [false, 'Off']];
  const field = (title, note, ...kids) => h('section.field', h('h2', title), ...kids, note && h('p.dim', note));
  root.replaceChildren(h('div.page', h('h1', 'Settings'), h('p.dim', 'These apply to this device.'),
    field('Score entry', null, segmented('Score entry', [['darts', 'Each dart'], ['total', 'Turn total']], settings.entry, set('entry'))),
    field('Voice caller', 'Reads out each turn and what the next player needs.', segmented('Voice caller', onoff, settings.caller, set('caller')), settings.caller && voicePicker()),
    field('Ask for darts at a double', 'Only when you enter turn totals. Without it, those turns are left out of checkout percentage.', segmented('Ask for darts at a double', onoff, settings.askDoubles, set('askDoubles'))),
    field('Your data', 'The backup holds every player, match and throw. The spreadsheet has one row per turn.',
      h('div.stack', h('a.button', { href: '/api/export.json', download: '' }, 'Download backup'), h('a.button', { href: '/api/export.csv', download: '' }, 'Download spreadsheet (CSV)'))),
    field('Add to your home screen', 'On iPhone or iPad, open this page in Safari, tap Share, then Add to Home Screen. It opens full screen like an app.')));
}
