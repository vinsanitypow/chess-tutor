// The service worker: the whole app works offline after the first visit.
//
// Built by scripts/precache-plugin.mjs, which puts two constants in front of this file:
//   VERSION   a hash of every built file (a new deploy = a new worker)
//   PRECACHE  every file in dist/, relative to this worker's URL
// Strategy: precache everything on install, serve cache-first. A new version waits
// until the page asks it to take over (the "New version: tap to reload" banner), so
// files are never swapped mid-game.
/* global VERSION, PRECACHE */

const PREFIX = 'chess-tutor-';
const CACHE = `${PREFIX}${VERSION}`;
const INDEX = new URL('index.html', self.registration.scope).href;
// ignoreVary: hosts send "Vary: Origin" (vite preview) or "Vary: Accept-Encoding", and
// module scripts are requested with an Origin header the precache request didn't have.
// The cache holds only this app's own static files, so Vary means nothing here.
const MATCH = { cacheName: CACHE, ignoreVary: true };

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      // cache: 'reload' skips the HTTP cache, so a stale file never lands in a new version.
      cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' }))),
    ),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    // Any page in scope is the app.
    event.respondWith(caches.match(INDEX, MATCH).then((hit) => hit ?? fetch(req)));
    return;
  }
  event.respondWith(caches.match(req, { ...MATCH, ignoreSearch: true }).then((hit) => hit ?? fetch(req)));
});
