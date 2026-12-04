/* global self, caches, fetch, Response, URL */
/* FactoryMesh service worker (M2 R-6, hand-written — no Workbox).
 *
 * - App shell (HTML / JS / CSS, same origin): cache-first, populated
 *   from the network when available; a navigation that fails offline
 *   falls back to the cached /index.html so the SPA still opens.
 * - /api/* : network-first; a failed GET falls back to the last cached
 *   response, otherwise a 503 { code: "OFFLINE" } JSON body so the
 *   app can tell "offline" apart from a server error. Mutations are
 *   never served from cache — the app queues them in IndexedDB
 *   (apps/web/src/pwa/queue.ts) instead.
 * - Nothing cross-origin is cached.
 */
const CACHE_NAME = "factorymesh-shell-v1";
const SHELL_URLS = ["/", "/index.html", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_URLS))
      .catch(() => undefined),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      ),
  );
  self.clients.claim();
});

function cacheCopy(request, response) {
  if (response && response.ok) {
    const copy = response.clone();
    caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    // Network-first for API calls.
    event.respondWith(
      fetch(request)
        .then((response) => cacheCopy(request, response))
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) {
            return cached;
          }
          return new Response(JSON.stringify({ code: "OFFLINE", message: "Không có mạng." }), {
            status: 503,
            headers: { "content-type": "application/json" },
          });
        }),
    );
    return;
  }

  // App shell: cache-first, refresh from the network in the background.
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => cacheCopy(request, response))
        .catch(() => undefined);
      if (cached) {
        return cached;
      }
      return network.then((response) => response ?? caches.match("/index.html"));
    }),
  );
});
