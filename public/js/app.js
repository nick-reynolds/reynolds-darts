import { h, toast } from './dom.js';
import { api, flush, on } from './store.js';
import { setupView } from './setup.js';
import { gameView } from './game.js';
import { historyView, matchView, statsView, playerView, settingsView } from './records.js';

const TABS = [['play', 'Play'], ['history', 'History'], ['stats', 'Stats'], ['settings', 'Settings']];
const VIEWS = { play: setupView, game: gameView, history: historyView, match: matchView, stats: statsView, player: playerView, settings: settingsView };
const PARENT = { match: 'history', player: 'stats' };
const nav = document.getElementById('nav');
let view = document.getElementById('view'), leave = null, visit = 0;

const go = (path, force) => { if (location.hash === `#/${path}` && force) show(); else location.hash = `/${path}`; };

async function show() {
  const mine = ++visit;
  let [, name = 'play', id] = location.hash.split('/');
  if (!VIEWS[name]) name = 'play';
  leave?.();
  leave = null;
  // Each screen gets its own element, so a slow one can't draw over the next.
  const root = h('main', { id: 'view' });
  document.body.dataset.view = name;
  nav.replaceChildren(...TABS.map(([k, label]) => h('a', { href: `#/${k}`, 'aria-current': k === (PARENT[name] || name) ? 'page' : null }, label)));
  view.replaceWith(root);
  view = root;
  try {
    const cleanup = await VIEWS[name](root, go, id);
    if (mine === visit) leave = cleanup || null; else cleanup?.();
  } catch (e) {
    if (mine !== visit || document.querySelector('.login')) return;
    if (!e.status && e.status !== 0) console.error(e);
    root.replaceChildren(h('div.page', h('h1', 'That didn’t load'), h('p.dim', e.message), h('button.primary', { type: 'button', onclick: show }, 'Try again')));
  }
}

function login() {
  if (document.querySelector('.login')) return;
  const input = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': 'Passcode', placeholder: 'Passcode', required: true });
  const box = h('dialog.login', { 'aria-label': 'Enter the passcode' }, h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      try { await api('POST', 'login', { passcode: input.value }); box.remove(); flush(); show(); } catch (x) { toast(x.message); input.select(); }
    },
  }, h('img', { src: '/icons/icon.svg', alt: '', width: 72, height: 72 }), h('h1', 'Reynolds Darts'), input, h('button.primary', { type: 'submit' }, 'Enter')));
  box.addEventListener('cancel', (e) => e.preventDefault());
  document.body.append(box);
  box.showModal();
}

on('login', login);
on('replaced', (id) => { if (location.hash.includes(id)) { toast('This match was updated on another device.'); show(); } });
addEventListener('hashchange', show);
show();
flush();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
