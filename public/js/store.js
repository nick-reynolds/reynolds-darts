// Talks to the server and keeps a copy of matches on this device, so a dropped
// connection mid-game loses nothing. Unsent matches are retried until they land.

const read = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };

// crypto.randomUUID is missing on plain http, which is how phones reach a local server.
export const newId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
let device = read('rd.device');
if (!device) write('rd.device', device = newId());

export const settings = {
  entry: 'darts', caller: false, askDoubles: true, ...read('rd.settings', {}),
  set(k, v) { this[k] = v; const { set, ...rest } = this; write('rd.settings', rest); },
};
export const lastSetup = {
  get() {
    const s = read('rd.setup');
    // Setups saved before best of became the default start from the new default once.
    return s && !s.v ? { ...s, format: 'best' } : s;
  },
  set: (s) => write('rd.setup', { ...s, v: 2 }),
};

export class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }
const hooks = { login: () => {}, replaced: () => {} };
export const on = (name, fn) => { hooks[name] = fn; };

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(10000),
      headers: { 'X-Device': device, ...(body && { 'Content-Type': 'application/json' }) },
    });
  } catch { throw new ApiError(0, "Can't reach the server. Check your connection."); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== 'login') hooks.login();
  if (!res.ok) throw new ApiError(res.status, data.error || 'The server had a problem. Try again.');
  return data;
}

export async function getPlayers() {
  try { const list = await api('GET', 'players'); write('rd.players', list); return list; } catch (e) {
    const saved = read('rd.players');
    if (e.status === 0 && saved) return saved;
    throw e;
  }
}

// Matches held on this device: { [id]: { match, dirty, edit } }
const held = read('rd.matches', {});
const keep = () => write('rd.matches', held);
export const unsent = () => Object.values(held).filter((x) => x.dirty).map((x) => x.match);
/** Matches on this device. Given the server's list, skips ones finished or deleted elsewhere. */
export const heldMatches = (live) => Object.values(held).filter((x) => x.dirty || !live || live.has(x.match.id)).map((x) => x.match);

export function saveMatch(match) {
  held[match.id] = { match, dirty: true, edit: (held[match.id]?.edit ?? 0) + 1 };
  keep();
  flush();
}
/** Darts thrown so far in an unfinished turn stay on this device only. */
export function savePartial(match) { if (held[match.id]) { held[match.id].match = match; keep(); } }

export async function loadMatch(id) {
  if (held[id]?.dirty) return held[id].match;
  try {
    const match = await api('GET', `matches/${id}`);
    const partial = held[id]?.match.rev === match.rev ? held[id].match.partial : [];
    match.partial = partial || [];
    if (match.status === 'active') { held[id] = { match, dirty: false, edit: held[id]?.edit ?? 0 }; keep(); }
    return match;
  } catch (e) {
    if (e.status === 0 && held[id]) return held[id].match;
    if (e.status === 404 && held[id]) { delete held[id]; keep(); }
    throw e;
  }
}
export async function deleteMatch(id) {
  try { await api('DELETE', `matches/${id}`); } catch (e) { if (e.status !== 404) throw e; }
  delete held[id];
  keep();
}

let busy = false, problem = null;
export const syncProblem = () => problem;
export async function flush() {
  if (busy) return;
  busy = true;
  problem = null;
  try {
    for (let next; (next = Object.values(held).find((x) => x.dirty && !x.refused));) {
      const { match, edit } = next, id = match.id;
      try {
        const { partial, ...body } = match;
        const { rev } = await api('PUT', `matches/${id}`, body);
        const now = held[id];
        if (!now) continue;
        now.match.rev = rev;
        if (now.edit === edit) now.dirty = false;
        if (!now.dirty && now.match.status !== 'active') delete held[id];
      } catch (e) {
        if (e.status === 409) {
          delete held[id];
          hooks.replaced(id);
        } else if (e.status === 400) { held[id].refused = true; problem = e.message; } else { problem = e.message; break; }
      }
      keep();
    }
  } finally { busy = false; }
}
addEventListener('online', flush);
document.addEventListener('visibilitychange', () => { if (!document.hidden) flush(); });
setInterval(() => { if (unsent().length) flush(); }, 15000);
