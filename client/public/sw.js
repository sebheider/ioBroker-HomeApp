/*
 * HomeApp service worker.
 *
 * Makes the app installable and lets it start quickly:
 *   - built files under /assets/ have content hashes in their names -> cache first, kept forever
 *     (a new build has new file names, so a cached file can never be outdated)
 *   - pages (navigation) -> network first, the cached start page is only used when the server
 *     is unreachable (the app then shows its own "Server nicht erreichbar" screen)
 *   - API calls, the WebSocket, camera pictures and the files of external modules (/extensions/) are never cached
 *
 * Registered by client/src/lib/pwa.ts (production build only). Bump CACHE to drop all cached files of
 * older versions on the next activation.
 */
const CACHE = 'homeapp-v1';
/** Mount path of the app (e.g. "/homeapp/"), derived from the scope the worker was registered with. */
const BASE = new URL('./', self.registration.scope).pathname;
/** Path prefixes that always go to the network: live data, the push channel and sandboxed module files. */
const NEVER_CACHED = ['api/', 'ws', 'extensions/'].map((p) => `${BASE}${p}`);

/**
 * Stores a copy of a response in the background. Only complete, same-origin answers are kept: opaque or
 * partial responses (206) could not be served again, and a redirected response must never answer a
 * navigation request (browsers reject it with a network error).
 */
function remember(event, key, res) {
  if (!res.ok || res.status !== 200 || res.type !== 'basic' || res.redirected) return;
  const copy = res.clone();
  // waitUntil keeps the worker alive for the write without delaying the response to the page
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.put(key, copy))
      .catch(() => undefined),
  );
}

// activate a new worker at once instead of waiting until every tab of the old version is closed
self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));

self.addEventListener('activate', (event) => {
  // drop caches of older service worker versions, then take control of the open pages
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // not handled (= normal network request): other origins and everything that must stay live
  if (url.origin !== location.origin || NEVER_CACHED.some((prefix) => url.pathname.startsWith(prefix))) return;

  if (url.pathname.startsWith(`${BASE}assets/`)) {
    event.respondWith(
      (async () => {
        const hit = await caches.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        remember(event, req, res);
        return res;
      })(),
    );
    return;
  }

  // only the app itself is kept as start page, not pages shown in frames
  if (req.mode === 'navigate' && req.destination === 'document') {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          // only successful pages are kept (not the 401 of the access protection); every address of the
          // single-page app shares one entry under the base path
          remember(event, BASE, res);
          return res;
        } catch {
          return (await caches.match(BASE)) || Response.error();
        }
      })(),
    );
  }
});
