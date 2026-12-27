import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { replay } from './public/js/engine.js';
import { summarise } from './public/js/stats.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS player_name ON players(name COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('active','finished','abandoned')),
  start_score INTEGER NOT NULL, in_mode TEXT NOT NULL, out_mode TEXT NOT NULL,
  format TEXT NOT NULL, legs INTEGER NOT NULL, start_method TEXT NOT NULL,
  winner_id TEXT REFERENCES players(id), rev INTEGER NOT NULL, writer TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS match_created ON matches(created_at);
CREATE TABLE IF NOT EXISTS match_players (
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, player_id TEXT NOT NULL REFERENCES players(id), legs_won INTEGER NOT NULL,
  PRIMARY KEY (match_id, position)
);
CREATE INDEX IF NOT EXISTS mp_player ON match_players(player_id);
CREATE TABLE IF NOT EXISTS visits (
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, leg INTEGER NOT NULL, turn INTEGER NOT NULL, player_id TEXT NOT NULL REFERENCES players(id),
  start_score INTEGER NOT NULL, scored INTEGER NOT NULL, darts_used INTEGER NOT NULL, leg_darts INTEGER NOT NULL,
  bust INTEGER NOT NULL, checkout INTEGER NOT NULL, darts_at_double INTEGER,
  entry TEXT NOT NULL CHECK (entry IN ('darts','total')), entered_total INTEGER, thrown_at INTEGER,
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS visit_player ON visits(player_id);
CREATE TABLE IF NOT EXISTS darts (
  match_id TEXT NOT NULL, seq INTEGER NOT NULL, dart INTEGER NOT NULL,
  segment INTEGER NOT NULL, multiplier INTEGER NOT NULL, points INTEGER NOT NULL,
  target_double INTEGER, hit INTEGER NOT NULL,
  PRIMARY KEY (match_id, seq, dart),
  FOREIGN KEY (match_id, seq) REFERENCES visits(match_id, seq) ON DELETE CASCADE
);`;

export class AppError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const need = (ok, message, status = 400) => { if (!ok) throw new AppError(status, message); };
const isId = (v) => typeof v === 'string' && /^[\w-]{8,64}$/.test(v);
const isTime = (v) => Number.isSafeInteger(v) && v > 0;

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  const cache = new Map();
  const q = (sql) => { if (!cache.has(sql)) cache.set(sql, db.prepare(sql)); return cache.get(sql); };
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };

  // Players
  const players = () => q('SELECT id, name, archived FROM players ORDER BY name COLLATE NOCASE').all()
    .map((p) => ({ ...p, archived: !!p.archived }));
  const cleanName = (name) => {
    need(typeof name === 'string', 'Enter a name.');
    const n = name.trim().replace(/\s+/g, ' ');
    need(n.length >= 1 && n.length <= 24, 'Names can be 1 to 24 characters.');
    return n;
  };
  const nameFree = (name, id) => {
    const hit = q('SELECT id, archived FROM players WHERE name = ? COLLATE NOCASE').get(name);
    need(!hit || hit.id === id, hit?.archived ? `${name} is a hidden player. Restore them instead.` : `There is already a player called ${name}.`, 409);
  };
  function addPlayer({ id, name }) {
    need(isId(id), 'Bad player id.');
    name = cleanName(name);
    nameFree(name, id);
    q('INSERT INTO players (id, name, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING').run(id, name, Date.now());
    return { id, name, archived: false };
  }
  function editPlayer(id, patch) {
    const p = q('SELECT * FROM players WHERE id = ?').get(id);
    need(p, 'Player not found.', 404);
    const name = patch.name === undefined ? p.name : cleanName(patch.name);
    nameFree(name, id);
    const archived = patch.archived === undefined ? p.archived : patch.archived ? 1 : 0;
    q('UPDATE players SET name = ?, archived = ? WHERE id = ?').run(name, archived, id);
    return { id, name, archived: !!archived };
  }

  // Matches
  const configOf = (m) => ({ start: m.start_score, in: m.in_mode, out: m.out_mode, format: m.format, legs: m.legs });
  const sides = (id) => q(`SELECT mp.player_id AS id, p.name, mp.legs_won AS legs FROM match_players mp
    JOIN players p ON p.id = mp.player_id WHERE match_id = ? ORDER BY position`).all(id);

  function getMatch(id) {
    const m = q('SELECT * FROM matches WHERE id = ?').get(id);
    need(m, 'Match not found.', 404);
    const darts = Map.groupBy(q('SELECT seq, segment, multiplier FROM darts WHERE match_id = ? ORDER BY seq, dart').all(id), (d) => d.seq);
    const visits = q('SELECT * FROM visits WHERE match_id = ? ORDER BY seq').all(id).map((v) =>
      v.entry === 'darts'
        ? { d: darts.get(v.seq).map((d) => [d.segment, d.multiplier]), at: v.thrown_at }
        : { t: v.entered_total, u: v.darts_used, a: v.darts_at_double, b: !!v.bust, at: v.thrown_at });
    return {
      id, createdAt: m.created_at, finishedAt: m.finished_at, status: m.status, startMethod: m.start_method,
      config: configOf(m), players: sides(id).map(({ id, name }) => ({ id, name })), visits, rev: m.rev,
    };
  }

  /** Save the whole match. The rules are replayed here, so bad data never lands. */
  function putMatch(id, body, writer) {
    need(isId(id) && isId(writer), 'Bad match id.');
    need(body && Array.isArray(body.visits) && Array.isArray(body.players) && body.config, 'Bad match data.');
    need(body.visits.length <= 20000, 'That match is too long.');
    need(isTime(body.createdAt), 'Bad match date.');
    need(['bull', 'coin', 'skip'].includes(body.startMethod), 'Bad start method.');
    const ids = body.players.map((p) => p?.id);
    need(new Set(ids).size === ids.length, 'Each player can only be picked once.');
    let state;
    try { state = replay(body); } catch (e) { throw new AppError(400, e.message); }
    const status = state.winner !== null ? 'finished' : body.status === 'abandoned' ? 'abandoned' : 'active';
    const c = body.config, now = Date.now();
    return tx(() => {
      for (const p of ids) need(isId(p) && q('SELECT 1 FROM players WHERE id = ?').get(p), 'A player in this match no longer exists.');
      const old = q('SELECT rev, writer, finished_at FROM matches WHERE id = ?').get(id);
      if (old && old.writer !== writer && old.rev !== body.rev) throw new AppError(409, 'This match was updated on another device.');
      const rev = (old?.rev ?? 0) + 1;
      const finishedAt = status === 'active' ? null : old?.finished_at ?? now;
      const winner = state.winner === null ? null : ids[state.winner];
      q(`INSERT INTO matches (id, created_at, updated_at, finished_at, status, start_score, in_mode, out_mode, format, legs, start_method, winner_id, rev, writer)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at, finished_at=excluded.finished_at, status=excluded.status,
           start_score=excluded.start_score, in_mode=excluded.in_mode, out_mode=excluded.out_mode, format=excluded.format, legs=excluded.legs,
           start_method=excluded.start_method, winner_id=excluded.winner_id, rev=excluded.rev, writer=excluded.writer`)
        .run(id, body.createdAt, now, finishedAt, status, c.start, c.in, c.out, c.format, c.legs, body.startMethod, winner, rev, writer);
      q('DELETE FROM visits WHERE match_id = ?').run(id);
      q('DELETE FROM match_players WHERE match_id = ?').run(id);
      ids.forEach((p, i) => q('INSERT INTO match_players VALUES (?,?,?,?)').run(id, i, p, state.side[i].legs));
      const addVisit = q('INSERT INTO visits VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
      const addDart = q('INSERT INTO darts VALUES (?,?,?,?,?,?,?,?)');
      state.log.forEach((v, seq) => {
        const typed = !v.detail;
        addVisit.run(id, seq, v.leg, v.turn, ids[v.p], v.start, v.scored, v.darts, v.legDarts, +v.bust, +v.checkout, v.atDouble,
          typed ? 'total' : 'darts', typed ? (Number.isInteger(body.visits[seq].t) ? body.visits[seq].t : 0) : null, isTime(v.at) ? v.at : null);
        v.detail?.forEach((d, i) => addDart.run(id, seq, i, d.segment, d.multiplier, d.points, d.target, +d.hit));
      });
      return { rev, status };
    });
  }

  function deleteMatch(id) {
    need(q('DELETE FROM matches WHERE id = ?').run(id).changes, 'Match not found.', 404);
  }

  const listItem = (m) => ({
    id: m.id, createdAt: m.created_at, status: m.status, config: configOf(m), winnerId: m.winner_id, players: sides(m.id),
  });
  function listMatches({ player, before, limit = 30 } = {}) {
    const rows = q(`SELECT * FROM matches m WHERE created_at < ? AND
      (? IS NULL OR EXISTS (SELECT 1 FROM match_players WHERE match_id = m.id AND player_id = ?))
      ORDER BY created_at DESC LIMIT ?`).all(before || Number.MAX_SAFE_INTEGER, player || null, player || null, limit + 1);
    return { matches: rows.slice(0, limit).map(listItem), more: rows.length > limit };
  }

  // Stats: matches still being played are left out until they end.
  function stats({ start, kind, since } = {}) {
    const rows = q(`SELECT v.*, m.created_at, m.winner_id, m.status, m.start_score AS game,
        (SELECT COUNT(*) FROM match_players WHERE match_id = m.id) AS sides
      FROM visits v JOIN matches m ON m.id = v.match_id
      WHERE m.status != 'active' AND (? IS NULL OR m.start_score = ?) AND m.created_at >= ?
      ORDER BY m.created_at, v.match_id, v.seq`).all(start || null, start || null, since || 0)
      .filter((v) => !kind || (kind === 'practice') === (v.sides === 1));
    const darts = Map.groupBy(q('SELECT match_id, seq, target_double, hit FROM darts WHERE target_double IS NOT NULL').all(), (d) => `${d.match_id}|${d.seq}`);
    const by = new Map();
    for (const v of rows) {
      const turn = {
        scored: v.scored, darts: v.darts_used, turn: v.turn, bust: !!v.bust, checkout: !!v.checkout, atDouble: v.darts_at_double, legDarts: v.leg_darts,
        detail: darts.get(`${v.match_id}|${v.seq}`)?.map((d) => ({ target: d.target_double, hit: !!d.hit })),
      };
      if (!by.has(v.player_id)) by.set(v.player_id, new Map());
      const own = by.get(v.player_id);
      if (!own.has(v.match_id)) own.set(v.match_id, { id: v.match_id, at: v.created_at, turns: [], sides: v.sides, status: v.status, winner: v.winner_id, game: v.game });
      own.get(v.match_id).turns.push(turn);
    }
    const legRows = q('SELECT match_id, player_id, legs_won FROM match_players').all();
    const legs = Map.groupBy(legRows, (r) => r.match_id);
    return players().map((p) => {
      const own = [...(by.get(p.id)?.values() ?? [])];
      const s = summarise(own.flatMap((m) => m.turns));
      const real = own.filter((m) => m.sides > 1), done = real.filter((m) => m.status === 'finished');
      const count = (mine) => real.reduce((n, m) => n + legs.get(m.id).filter((r) => (r.player_id === p.id) === mine).reduce((a, r) => a + r.legs_won, 0), 0);
      const versus = {}, bestLegs = {}; // fewest darts to win a leg, by starting score
      for (const m of own) for (const t of m.turns) {
        if (t.checkout) bestLegs[m.game] = Math.min(bestLegs[m.game] ?? Infinity, t.legDarts);
      }
      for (const m of done) for (const r of legs.get(m.id)) {
        if (r.player_id === p.id) continue;
        const row = (versus[r.player_id] ??= { played: 0, won: 0, lost: 0 });
        row.played++;
        if (m.winner === p.id) row.won++;
        if (m.winner === r.player_id) row.lost++;
      }
      return {
        ...p, ...s, bestLegs, played: done.length, won: done.filter((m) => m.winner === p.id).length, legsWon: count(true), legsLost: count(false),
        practice: own.length - real.length, versus,
        trend: own.map((m) => { const x = summarise(m.turns); return { id: m.id, at: m.at, game: m.game, average: x.average, first9: x.first9 }; }),
      };
    });
  }

  const exportAll = () => ({
    exportedAt: new Date().toISOString(), players: players(),
    matches: q('SELECT id FROM matches ORDER BY created_at').all().map((m) => getMatch(m.id)),
  });
  const exportTurns = () => q(`SELECT m.id AS match_id, m.created_at, m.status, m.start_score AS game, m.in_mode, m.out_mode, v.leg, v.turn, p.name AS player,
      v.start_score AS before, v.scored, v.darts_used, v.bust, v.checkout, v.darts_at_double,
      (SELECT group_concat(multiplier || 'x' || segment, ' ') FROM (SELECT * FROM darts d WHERE d.match_id = v.match_id AND d.seq = v.seq ORDER BY dart)) AS darts
    FROM visits v JOIN matches m ON m.id = v.match_id JOIN players p ON p.id = v.player_id ORDER BY m.created_at, m.id, v.seq`).all();

  return { players, addPlayer, editPlayer, getMatch, putMatch, deleteMatch, listMatches, stats, exportAll, exportTurns, close: () => db.close() };
}
