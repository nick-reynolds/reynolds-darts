import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';

async function boot(t, options = {}) {
  const server = createApp({ dbFile: ':memory:', ...options });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Device': 'device-aaaa', ...headers }, body: body && JSON.stringify(body) });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json, text, headers: res.headers };
  };
}
const A = 'player-aaaa', B = 'player-bbbb';
const T20 = [20, 3], MISS = [0, 0];
const match = (visits, extra = {}) => ({
  createdAt: 1_700_000_000_000, status: 'active', startMethod: 'coin', rev: 0, players: [{ id: A }, { id: B }],
  config: { start: 101, in: 'single', out: 'double', format: 'first', legs: 1 }, visits, ...extra,
});
async function withPlayers(call) {
  assert.equal((await call('POST', '/api/players', { id: A, name: ' Nick ' })).body.name, 'Nick');
  await call('POST', '/api/players', { id: B, name: 'Sam' });
}

test('players: saved, unique, renamed, hidden', async (t) => {
  const call = await boot(t);
  await withPlayers(call);
  assert.equal((await call('POST', '/api/players', { id: 'player-cccc', name: 'nick' })).status, 409);
  assert.equal((await call('POST', '/api/players', { id: 'player-cccc', name: '  ' })).status, 400);
  await call('PATCH', `/api/players/${B}`, { name: 'Samira', archived: true });
  assert.deepEqual((await call('GET', '/api/players')).body[1], { id: B, name: 'Samira', archived: true });
});

test('a match is stored turn by turn and comes back the same', async (t) => {
  const call = await boot(t);
  await withPlayers(call);
  const visits = [{ d: [T20, [1, 1], MISS], at: 5 }, { t: 60, u: 3, a: 0, b: false, at: 6 }, { d: [[20, 2]], at: 7 }];
  assert.equal((await call('PUT', '/api/matches/match-0001', match(visits.slice(0, 2)))).body.status, 'active');
  assert.equal((await call('GET', '/api/stats')).body[0].darts, 0, 'live matches stay out of stats');
  assert.equal((await call('PUT', '/api/matches/match-0001', match(visits))).body.status, 'finished');
  assert.deepEqual((await call('GET', '/api/matches/match-0001')).body.visits, visits);
  const nick = (await call('GET', '/api/stats')).body.find((p) => p.id === A);
  assert.deepEqual([nick.played, nick.won, nick.legsWon, nick.darts, nick.points, nick.highCheckout], [1, 1, 1, 4, 101, 40]);
  assert.deepEqual(nick.doubles, { 20: { thrown: 2, hit: 1 } });
  assert.deepEqual(nick.bestLegs, { 101: 4 });
  assert.deepEqual(nick.versus[B], { played: 1, won: 1, lost: 0 });
  assert.equal((await call('GET', '/api/stats?start=501')).body[0].darts, 0);
  assert.match((await call('GET', '/api/export.csv')).text, /Nick/);
  // Undo after the win reopens the match.
  assert.equal((await call('PUT', '/api/matches/match-0001', match(visits.slice(0, 2)))).body.status, 'active');
  assert.equal((await call('DELETE', '/api/matches/match-0001')).status, 200);
  assert.equal((await call('GET', '/api/matches')).body.matches.length, 0);
});

test('illegal scores and clashing devices are refused', async (t) => {
  const call = await boot(t);
  await withPlayers(call);
  assert.equal((await call('PUT', '/api/matches/match-0001', match([{ t: 179 }]))).status, 400);
  assert.equal((await call('PUT', '/api/matches/match-0001', match([], { players: [{ id: A }, { id: A }] }))).status, 400);
  await call('PUT', '/api/matches/match-0001', match([{ t: 26 }]));
  const other = { 'X-Device': 'device-bbbb' };
  assert.equal((await call('PUT', '/api/matches/match-0001', match([]), other)).status, 409);
  assert.equal((await call('PUT', '/api/matches/match-0001', match([{ t: 26 }, { t: 26 }], { rev: 1 }), other)).status, 200);
  assert.equal((await call('PUT', '/api/matches/match-0001', match([{ t: 26 }], { rev: 1 }))).status, 409);
});

test('passcode guards the data', async (t) => {
  const call = await boot(t, { passcode: 'treble20' });
  for (const p of ['/api/players', '/api/matches', '/api/stats', '/api/export.json']) assert.equal((await call('GET', p)).status, 401);
  assert.equal((await call('POST', '/api/login', { passcode: 'nope' })).status, 401);
  const ok = await call('POST', '/api/login', { passcode: 'treble20' });
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('GET', '/api/players', null, { Cookie: cookie })).status, 200);
  for (let i = 0; i < 10; i++) await call('POST', '/api/login', { passcode: 'nope' });
  assert.equal((await call('POST', '/api/login', { passcode: 'treble20' })).status, 429);
});

test('files outside public are not served', async (t) => {
  const call = await boot(t);
  for (const p of ['/..%2fserver.js', '/%2e%2e/package.json', '/../db.js', '/js/../../server.js', '/%']) assert.ok((await call('GET', p)).status >= 400, p);
});
