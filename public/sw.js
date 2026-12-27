// Keeps the app shell available when the connection drops. Data has its own queue in store.js.
const CACHE = 'reynolds-darts-3';
const API = new URL('api/', location).pathname;
const SHELL = ['./', 'app.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-180.png',
  ...['app', 'dom', 'store', 'engine', 'stats', 'setup', 'game', 'records', 'voice'].map((f) => `js/${f}.js`)];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('reynolds-darts-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith(API)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request, { signal: AbortSignal.timeout(4000) });
      if (res.ok) await cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request)) || (e.request.mode === 'navigate' && (await cache.match('./'))) || Response.error();
    }
  })());
});
