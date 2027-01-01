// Light Ops service worker (SPEC §7.5).
//
// - Versioned caches. The app-shell cache (index.html, build assets, icons) is replaced when VERSION changes (every
//   build stamps a new VERSION). The large pose model + MediaPipe WASM files live in their own cache, named after
//   MODEL_VERSION (a hash of exactly those shipped bytes + the tasks-vision version, ADR-0022): it survives
//   ordinary app updates, and is replaced when the runtime or a model changes, so new tasks-vision JS (bundled in
//   the hashed /assets/) never runs against an old cached WASM.
// - Install precaches the shell plus every built JS/CSS file, font and game sprite (PRECACHE), including the lazily loaded vision
//   worker / main-thread backend: a page that outlives a deploy can still start AR (old chunks 404 on the server).
//   Install FAILS when the shell or any of those files cannot be stored (only the icons / manifest are optional):
//   the browser then discards this worker and retries at its next update check, instead of installing a version
//   whose cache-first shell would later need a chunk the server no longer has.
// - A release that crashes before the app boots cannot show the update prompt; the boot-rescue script inline in
//   index.html (ADR-0032) then activates a newer waiting worker through the same SKIP_WAITING message.
// - Navigations to app routes (extension-less paths): this worker's own cached shell (SHELL_CACHE '/'), cache-first.
//   A page therefore always runs the build that matches the worker controlling it and that worker's caches, also on
//   the first open after a deploy (the old worker answers that navigation; the new worker is only found and
//   installed by the update check it triggers) and after "Later" on the update prompt. The network is used only
//   when this version's shell is missing (first visit before install finished, evicted cache); that copy is stored
//   under '/' only if '/' is still empty, never over the installed shell. No network and no shell: an offline page.
//   New versions are still discovered: sw.js itself is fetched by the browser (registration.update(), served
//   with Cache-Control: no-cache) and never through this handler.
// - /models/ + /mediapipe/ misses are fetched with cache: 'no-cache' (revalidated, never a stale HTTP-cache copy).
// - /assets/ (content-hashed build output), /icons/, /models/, /mediapipe/: cache-first.
// - /motion-test (hidden test page, ADR-0043) is left to the network: not the game, never cached, not in PRECACHE.
// - /privacy and /support (plain pages for the stores, ADR-0047) are left to the network too: always the current text, not in PRECACHE.
// - /api/ and /auth/ (optional sign-in, ADR-0059) are left to the network: /auth/callback/... is a page load, and the saved start page
//   must not answer it.
// - The game WebSocket (/ws) and the health endpoint (/healthz) are never intercepted or cached.
// - Updates (ADR-0028, superseding ADR-0015's "no skipWaiting"): a new worker installs and then WAITS; it never
//   activates by itself while an old version controls a page. The page shows "Update available" (never during a
//   countdown or a match) and, when the player taps Update, posts { type: 'SKIP_WAITING' }: only then does this
//   worker skipWaiting(), activate (dropping the old caches) and claim the pages, which reload once.
// - First-load AR data (ADR-0027): the page fetches the /models/ + /mediapipe/ files AR will need right after the
//   first load; the cache-first route below stores them in MODEL_CACHE, so the first game does not download them.

// Stamped by vite.config.ts (serviceWorkerVersion → client/src/ui/swBuild.ts) on every production build:
// VERSION = hash of the build output; MODEL_VERSION = hash of the shipped /mediapipe/ + /models/ files;
// PRECACHE = every built /assets/ JS, CSS, font (.woff2) and game sprite (.webp) file, without the lobby pictures.
const VERSION = 'dev';
const MODEL_VERSION = 'dev';
const PRECACHE = [];
const SHELL_CACHE = `neontag-shell-${VERSION}`;
const MODEL_CACHE = `neontag-models-${MODEL_VERSION}`;
const KEEP = new Set([SHELL_CACHE, MODEL_CACHE]);
const SHELL_URL = '/';
const SHELL_EXTRAS = ['/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png', '/icons/favicon-32.png'];

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Light Ops — offline</title><style>html,body{margin:0;height:100%;background:#0d0f11;color:#f1f3f4;font:400 14px/1.45 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}
main{min-height:100%;display:grid;place-items:center;text-align:center;padding:24px}small{font-weight:600;font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:#9aa3aa}
h1{margin:8px 0 6px;font-size:22px;font-weight:600}p{margin:0;color:#9aa3aa}
button{margin-top:18px;height:48px;padding:0 22px;border-radius:10px;border:0;background:#d8ece8;color:#0d1513;font:600 14px system-ui,sans-serif}</style></head>
<body><main><div><small>Light Ops</small><h1>You are offline</h1><p>Light Ops needs a connection to the game server.</p><button onclick="location.reload()">Retry</button></div></main></body></html>`;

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

// The page's Update button (client/src/ui/update.ts): activate this waiting version now.
self.addEventListener('message', (event) => {
  const data = event.data;
  if (data && typeof data === 'object' && data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  // Live endpoints: always straight to the server.
  if (path === '/ws' || path.startsWith('/ws/') || path === '/healthz') return;
  if (path === '/motion-test' || path.startsWith('/motion-test/')) return;
  if (/^\/(privacy|support)(\/|$)/.test(path)) return;
  if (path.startsWith('/api/') || path.startsWith('/auth/')) return;
  // Partial-content requests (media seeking) are left to the browser.
  if (req.headers.has('range')) return;

  if (req.mode === 'navigate' && isAppRoute(path)) {
    event.respondWith(shellPage(event));
  } else if (path.startsWith('/models/') || path.startsWith('/mediapipe/')) {
    event.respondWith(cacheFirst(event, MODEL_CACHE, true));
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
 * Rejects (install fails, the browser retries later) when the shell or any of those files cannot be stored; a
 * failed install leaves no half-filled cache behind.
 */
async function precache() {
  const cache = await caches.open(SHELL_CACHE);
  try {
    await cache.add(new Request(SHELL_URL, { cache: 'reload' }));
    await Promise.all(SHELL_EXTRAS.map((u) => cache.add(u).catch(() => undefined)));
    const shell = await cache.match(SHELL_URL);
    if (!shell) throw new Error('app shell missing after precache');
    const html = await shell.text();
    const assets = new Set(PRECACHE);
    for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"?#]+)"/g)) assets.add(m[1]);
    await Promise.all([...assets].map((u) => cache.add(u)));
  } catch (err) {
    await caches.delete(SHELL_CACHE).catch(() => undefined);
    throw err;
  }
}

/** A response worth keeping: complete, successful, same-origin. */
function cacheable(res) {
  return res && res.status === 200 && res.type === 'basic';
}

/**
 * `revalidate`: a miss asks the server even when the browser's HTTP cache has a copy (`cache: 'no-cache'`, a cheap
 * 304 through the ETag). /models/ and /mediapipe/ keep their URLs across releases and are served with a day of
 * max-age, so after an update that changed MODEL_VERSION the new cache must not be filled with yesterday's files.
 */
async function cacheFirst(event, cacheName, revalidate = false) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(event.request, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(revalidate ? new Request(event.request, { cache: 'no-cache' }) : event.request);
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

/** App routes are the extension-less paths (the server answers them with index.html), plus /index.html itself. */
function isAppRoute(path) {
  if (path === '/' || path === '/index.html') return true;
  const last = path.slice(path.lastIndexOf('/') + 1);
  return !last.includes('.');
}

/**
 * Navigations (ADR-0027 / ADR-0028, SPEC §7.5): this version's own shell first, so the page always matches this
 * worker and its caches, whether or not a newer worker was found yet. The network only fills a missing shell.
 */
async function shellPage(event) {
  const cache = await caches.open(SHELL_CACHE);
  const own = await cache.match(SHELL_URL, { ignoreVary: true });
  if (own) return own;
  try {
    const res = await fetch(event.request);
    if (cacheable(res)) {
      const copy = res.clone();
      // Only into an empty slot: install (precache) may have stored the shell meanwhile; never replace it.
      event.waitUntil(
        (async () => {
          if (!(await cache.match(SHELL_URL, { ignoreVary: true }))) await cache.put(SHELL_URL, copy);
        })().catch(() => undefined),
      );
    }
    return res;
  } catch {
    return new Response(OFFLINE_HTML, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
}
