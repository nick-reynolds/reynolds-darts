import http from 'node:http';
import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, AppError } from './db.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};
const YEAR = 365 * 24 * 3600;
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow', // keep the URL out of search engines
};

const digest = (s) => createHash('sha256').update(String(s)).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

export function createApp({ dbFile, passcode = '', secure = false, trustProxy = false }) {
  const db = openDb(dbFile);
  // The cookie is derived from the passcode, so changing the passcode signs everyone out.
  const token = passcode && createHmac('sha256', digest(passcode)).update('reynolds-darts-session').digest('hex');
  const tries = new Map();

  const authed = (req) => {
    if (!passcode) return true;
    const cookie = /(?:^|;\s*)rd_session=([a-f0-9]+)/.exec(req.headers.cookie || '');
    return !!cookie && same(cookie[1], token);
  };
  const send = (res, status, body, headers = {}) => {
    const json = typeof body !== 'string' && !Buffer.isBuffer(body);
    res.writeHead(status, { ...HEADERS, 'Cache-Control': 'no-store', ...(json && { 'Content-Type': 'application/json' }), ...headers });
    res.end(json ? JSON.stringify(body) : body);
  };
  const readBody = async (req) => {
    if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new AppError(415, 'Send JSON.');
    let size = 0; const parts = [];
    for await (const c of req) {
      size += c.length;
      if (size > 2_000_000) throw new AppError(413, 'That is too much data.');
      parts.push(c);
    }
    try {
      const body = JSON.parse(Buffer.concat(parts));
      if (body && typeof body === 'object') return body;
    } catch { /* reported below */ }
    throw new AppError(400, 'That JSON is not valid.');
  };

  async function login(req, res) {
    const ip = (trustProxy && req.headers['x-real-ip']) || req.socket.remoteAddress;
    const now = Date.now();
    if (tries.size > 5000) tries.clear();
    const recent = (tries.get(ip) || []).filter((t) => now - t < 15 * 60_000);
    if (recent.length >= 10) throw new AppError(429, 'Too many tries. Wait 15 minutes.');
    const { passcode: given } = await readBody(req);
    if (passcode && !same(given, passcode)) {
      tries.set(ip, [...recent, now]);
      throw new AppError(401, 'That passcode is not right.');
    }
    tries.delete(ip);
    send(res, 200, { ok: true }, passcode ? { 'Set-Cookie': `rd_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${YEAR}${secure ? '; Secure' : ''}` } : {});
  }

  async function api(req, res, url) {
    const [, , what, id, extra] = url.pathname.split('/');
    const route = `${req.method} ${what}${id ? '/:id' : ''}${extra ? '/x' : ''}`;
    const arg = (k) => url.searchParams.get(k) || undefined;
    const num = (k) => { const n = Number(arg(k)); return Number.isSafeInteger(n) && n > 0 ? n : undefined; };
    if (route === 'GET health') return send(res, 200, { ok: true });
    if (route === 'GET session') return send(res, 200, { authed: authed(req) });
    if (route === 'POST login') return login(req, res);
    if (!authed(req)) throw new AppError(401, 'Enter the passcode.');
    switch (route) {
      case 'GET players': return send(res, 200, db.players());
      case 'POST players': return send(res, 201, db.addPlayer(await readBody(req)));
      case 'PATCH players/:id': return send(res, 200, db.editPlayer(id, await readBody(req)));
      case 'GET matches': return send(res, 200, db.listMatches({ player: arg('player'), before: num('before'), limit: Math.min(num('limit') ?? 30, 100) }));
      case 'GET matches/:id': return send(res, 200, db.getMatch(id));
      case 'PUT matches/:id': return send(res, 200, db.putMatch(id, await readBody(req), req.headers['x-device']));
      case 'DELETE matches/:id': db.deleteMatch(id); return send(res, 200, { ok: true });
      case 'GET stats': return send(res, 200, db.stats({ start: num('start'), kind: arg('kind'), since: num('since') }));
      case 'GET export.json': return send(res, 200, db.exportAll(), { 'Content-Disposition': 'attachment; filename="reynolds-darts.json"' });
      case 'GET export.csv': {
        const rows = db.exportTurns();
        const cell = (v) => {
          let s = v === null ? '' : String(v);
          if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheets running names as formulas
          return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
        };
        const head = Object.keys(rows[0] ?? { match_id: 0 });
        const text = [head, ...rows.map((r) => head.map((k) => (k === 'created_at' ? new Date(r[k]).toISOString() : r[k])))].map((r) => r.map(cell).join(',')).join('\n');
        return send(res, 200, text, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="reynolds-darts-turns.csv"' });
      }
    }
    throw new AppError(404, 'Not found.');
  }

  async function files(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new AppError(405, 'Not allowed.');
    let path;
    try { path = normalize(join(PUBLIC, decodeURIComponent(url.pathname))); } catch { throw new AppError(400, 'Bad address.'); }
    if (path.endsWith(sep)) path = join(path, 'index.html');
    if (!path.startsWith(PUBLIC + sep) || !TYPES[extname(path)]) throw new AppError(404, 'Not found.');
    let data;
    try { data = await readFile(path); } catch { throw new AppError(404, 'Not found.'); }
    const etag = `"${createHash('sha1').update(data).digest('hex')}"`;
    const headers = { 'Content-Type': TYPES[extname(path)], 'Cache-Control': 'no-cache', ETag: etag };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ...HEADERS, ...headers }); return res.end(); }
    send(res, 200, data, headers);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local');
      await (url.pathname.startsWith('/api/') ? api(req, res, url) : files(req, res, url));
    } catch (e) {
      if (!(e instanceof AppError)) console.error(e);
      if (!res.headersSent) send(res, e.status || 500, { error: e instanceof AppError ? e.message : 'Something went wrong on the server.' });
      else res.end();
    }
  });
  server.on('close', () => db.close());
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (existsSync(join(ROOT, '.env'))) process.loadEnvFile(join(ROOT, '.env'));
  const { PORT = 3180, HOST = '0.0.0.0', DB_FILE = join(ROOT, 'data', 'darts.db'), APP_PASSCODE = '', NODE_ENV } = process.env;
  const production = NODE_ENV === 'production';
  const server = createApp({ dbFile: DB_FILE, passcode: APP_PASSCODE, secure: production, trustProxy: production });
  server.listen(Number(PORT), HOST, () => {
    console.log(`Reynolds Darts is running at http://localhost:${PORT}`);
    if (HOST === '0.0.0.0') for (const n of Object.values(networkInterfaces()).flat()) {
      if (n.family === 'IPv4' && !n.internal) console.log(`On your phone or iPad (same wifi): http://${n.address}:${PORT}`);
    }
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(() => process.exit(0)); server.closeAllConnections(); });
}
