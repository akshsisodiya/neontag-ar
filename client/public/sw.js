// NeonTag AR service worker (SPEC §7.5).
//
// - Versioned caches. The app-shell cache (index.html, build assets, icons) is replaced when VERSION changes (every
//   build stamps a new VERSION). The large pose model + MediaPipe WASM files live in their own cache, named after
//   MODEL_VERSION (a hash of exactly those shipped bytes + the tasks-vision version, ADR-0022): it survives
//   ordinary app updates, and is replaced when the runtime or a model changes, so new tasks-vision JS (bundled in
//   the hashed /assets/) never runs against an old cached WASM.
// - Install precaches the shell plus every built JS/CSS file (PRECACHE), including the lazily loaded vision
//   worker / main-thread backend: a page that outlives a deploy can still start AR (old chunks 404 on the server).
// - Navigations: network-first (fresh index.html when online); the cached shell when offline or the network
//   is slower than NAV_TIMEOUT_MS.
// - /assets/ (content-hashed build output), /icons/, /models/, /mediapipe/: cache-first.
// - The game WebSocket (/ws) and the health endpoint (/healthz) are never intercepted or cached.
// - No skipWaiting(): an updated worker takes over once every tab of the old version is closed, so a running
//   game never loses the files of the version it started with.

// Stamped by vite.config.ts (serviceWorkerVersion → client/src/ui/swBuild.ts) on every production build:
// VERSION = hash of the build output; MODEL_VERSION = hash of the shipped /mediapipe/ + /models/ files;
// PRECACHE = every built /assets/ JS and CSS file.
const VERSION = 'dev';
const MODEL_VERSION = 'dev';
const PRECACHE = [];
const SHELL_CACHE = `neontag-shell-${VERSION}`;
const MODEL_CACHE = `neontag-models-${MODEL_VERSION}`;
const KEEP = new Set([SHELL_CACHE, MODEL_CACHE]);
const SHELL_URL = '/';
const SHELL_EXTRAS = ['/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png', '/icons/favicon-32.png'];
const NAV_TIMEOUT_MS = 4000;

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>NeonTag AR — offline</title><style>html,body{margin:0;height:100%;background:#070b14;color:#e8f6ff;font:600 18px/1.4 system-ui,sans-serif}
main{min-height:100%;display:grid;place-items:center;text-align:center;padding:24px}h1{color:#00e5ff;letter-spacing:.2em;text-transform:uppercase;text-shadow:0 0 14px rgba(0,229,255,.7)}
button{margin-top:18px;min-height:52px;padding:0 26px;border-radius:14px;border:1.5px solid #00e5ff;background:rgba(0,229,255,.12);color:#e8f6ff;font:800 16px system-ui;letter-spacing:.12em;text-transform:uppercase}</style></head>
<body><main><div><h1>Offline</h1><p>NeonTag AR needs a connection to the game server.</p><button onclick="location.reload()">Retry</button></div></main></body></html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n.startsWith('neontag-') && !KEEP.has(n)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  // Live endpoints: always straight to the server.
  if (path === '/ws' || path.startsWith('/ws/') || path === '/healthz') return;
  // Partial-content requests (media seeking) are left to the browser.
  if (req.headers.has('range')) return;

  if (req.mode === 'navigate') {
    event.respondWith(networkFirstPage(event));
  } else if (path.startsWith('/models/') || path.startsWith('/mediapipe/')) {
    event.respondWith(cacheFirst(event, MODEL_CACHE));
  } else if (path.startsWith('/assets/') || path.startsWith('/icons/')) {
    event.respondWith(cacheFirst(event, SHELL_CACHE));
  } else if (path === '/manifest.webmanifest') {
    event.respondWith(networkFirst(event, SHELL_CACHE));
  }
  // Anything else (sw.js, robots.txt, ...): default network handling.
});

/**
 * Caches the app shell, the build assets index.html references and every other built JS/CSS file (PRECACHE),
 * so the next start works offline and AR can start after a deploy removed this release's chunks from the server.
 */
async function precache() {
  const cache = await caches.open(SHELL_CACHE);
  await cache.add(new Request(SHELL_URL, { cache: 'reload' }));
  await Promise.all(SHELL_EXTRAS.map((u) => cache.add(u).catch(() => undefined)));
  const shell = await cache.match(SHELL_URL);
  if (!shell) return;
  const html = await shell.text();
  const assets = new Set(PRECACHE);
  for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"?#]+)"/g)) assets.add(m[1]);
  await Promise.all([...assets].map((u) => cache.add(u).catch(() => undefined)));
}

/** A response worth keeping: complete, successful, same-origin. */
function cacheable(res) {
  return res && res.status === 200 && res.type === 'basic';
}

async function cacheFirst(event, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(event.request, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(event.request);
  if (cacheable(res)) {
    // Stored in the background: large model files stream to the page meanwhile.
    event.waitUntil(cache.put(event.request, res.clone()).catch(() => undefined));
  }
  return res;
}

async function networkFirst(event, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(event.request);
    if (cacheable(res)) event.waitUntil(cache.put(event.request, res.clone()).catch(() => undefined));
    return res;
  } catch (err) {
    const hit = await cache.match(event.request, { ignoreVary: true });
    if (hit) return hit;
    throw err;
  }
}

function networkFirstPage(event) {
  const cachePromise = caches.open(SHELL_CACHE);
  const network = fetch(event.request).then((res) => {
    // Every route serves the same single-page shell: keep the freshest copy under '/'.
    if (cacheable(res)) {
      const copy = res.clone();
      event.waitUntil(cachePromise.then((c) => c.put(SHELL_URL, copy)).catch(() => undefined));
    }
    return res;
  });
  // Keep the worker alive until the network answer is cached, even after a cached fallback was served.
  event.waitUntil(network.then(() => undefined, () => undefined));
  return (async () => {
    const timeout = new Promise((resolve) => setTimeout(resolve, NAV_TIMEOUT_MS, null));
    const first = await Promise.race([network.catch(() => null), timeout]);
    if (first) return first;
    const cached = await (await cachePromise).match(SHELL_URL, { ignoreVary: true });
    if (cached) return cached;
    try {
      return await network;
    } catch {
      return new Response(OFFLINE_HTML, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
    }
  })();
}
