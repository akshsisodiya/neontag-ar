# ADR-0027: AR data downloads on the first app load, page-driven through the service worker cache
- Status: Accepted
- Date: 2026-12-19
- Decided by: product owner (request, issue #46) + engineering (how); the iPhone-tab behaviour (no automatic download, Download button, install first) was confirmed by the product owner on 2026-12-19

## Context
The pose model and the MediaPipe WASM runtime (~21 MB with the Lite model) were fetched only when AR first
started (practice, outfit scan or a match), so the first game waited on a download, sometimes on mobile data in
the middle of a group of players. The owner asked for the download to happen when the app first loads, with
visible progress, and not when the game starts. Constraints:
- the service worker already stores `/models/` and `/mediapipe/` cache-first in `neontag-models-<MODEL_VERSION>`
  (ADR-0022), and a game must reuse that, never download twice;
- the server runs on Render's free plan (ADR-0026): it sleeps after 15 minutes and a cold start can make
  requests slow or fail, so the download must tolerate failures and retry;
- iOS Safari can evict script-writable storage of sites that are not used for a while (home-screen apps are
  exempt) and its service workers are stopped aggressively; Chrome evicts non-persistent storage under pressure.
- On iOS a Home Screen web app gets its own storage and service-worker registration, separate from Safari's (and
  from link-preview browsers such as SFSafariViewController). Data downloaded in the Safari tab is not visible to
  the installed app, and the install sheet (ADR-0029) sends every iPhone player there. iOS also does not expose
  Low Data Mode to pages (`navigator.connection` is missing), so a data-saver check never applies on iPhone.
- `/models/` and `/mediapipe/` keep their URLs across releases and are served with `max-age=86400`: the browser's
  HTTP cache can answer a request without asking the server.

## Decision
- **Page-driven fetch, service-worker storage.** Once a service worker controls the page (immediately on later
  starts; after its activation's `clients.claim()` on the first visit), `client/src/ar/assetPrefetch.ts`
  (`AssetPrefetcher`) fetches each file AR loads, one after the other: `vision_wasm_module_internal.js`,
  `vision_wasm_module_internal.wasm` and `pose_landmarker_<model>.task` for the current model setting. The list
  comes from `client/src/ar/visionAssets.ts`, which `VisionPipeline` also uses for its URLs (a unit test checks the
  file names against the installed `@mediapipe/tasks-vision`). The requests go through the worker's existing
  cache-first route, which stores the responses; the page reads the bodies to count bytes, then polls
  `caches.match()` until each file is stored (else: "storage full?" error).
- **Progress and states** on Home (`home-assets`, right under the header so it is visible without scrolling; a
  small "AR ready" chip once done): checking → downloading (percent, MB) → ready; on failure retrying (automatic
  retries after 3 s, 10 s, 30 s) → error with a Retry button. A network error is then retried again by the
  `online` event, when the app returns to the foreground and every 90 s while it is visible (a Render wake or
  deploy can outlast the three retries, and no `online` event fires when the device never went offline).
- **Stalls**: a file request that receives nothing (no response, no bytes) for 30 s is aborted and counts as a
  failed attempt; Retry aborts a transfer that has received nothing for 5 s and starts it again at once. So a
  game waiting for the prefetch (below) is released at the latest after the stall timeout and loads by itself
  with its own stall guard (ADR-0023).
- **Storage full**: when the worker could not store a downloaded file, the prefetch stops with its own error kind
  (`errorKind: 'storage'`, "Not enough space on this phone ...") and is not retried automatically (every retry
  would download the same bytes again); Retry is still offered.
- **iOS browser tabs do not download by themselves** (`InstallManager.iosGuide` non-null, i.e. iPhone / iPad not
  in standalone): state `paused` with `pauseReason: 'ios-tab'` ("AR data downloads when you play. Add to Home
  Screen first to download it only once.", with a Download button). The installed app (standalone) and every other
  platform download automatically. A game played in the tab loads the data itself as before; afterwards (and on
  every start) `recheck()` turns the row "ready" without downloading when everything is cached.
- **Which runtime**: the module-worker runtime (`vision_wasm_module_internal.*`) normally; the main-thread
  fallback's (`vision_wasm_internal.*`) when that is what the last successful AR start on this device used
  (`localStorage['neontag.visionRuntime']`, written by `ensureVision`) or, before any game, when the module worker
  cannot run MediaPipe: iOS / iPadOS before 17 (Safari 16 has no WebGL in an OffscreenCanvas) or no
  `OffscreenCanvas` (`chooseVisionRuntime`). The other runtime is fetched on demand if it is ever used.
- **Revalidated fills**: the worker fetches `/models/` + `/mediapipe/` cache misses with `cache: 'no-cache'`
  (a cheap 304 through the ETag), so a new `neontag-models-<MODEL_VERSION>` is never filled from a day-old HTTP
  cache copy after an update.
  Files already cached are skipped, so the same code resumes after a failure (finished files are kept), refills
  the cache after an eviction, fetches the other model after a settings change, and downloads the new files after
  an update that changed `MODEL_VERSION` (the new worker's activation deleted the old model cache).
- **No double download.** `ensureVision` waits for a running prefetch (and shows its progress, never moving the
  bar backwards) before the pipeline loads; while the pipeline loads or switches the model it holds the
  prefetch (`hold()`), which then finds the files cached instead of fetching them.
- **Data saver**: with `navigator.connection.saveData` the download waits for a tap ("Download"; `pauseReason:
  'save-data'`).
- **Persistence**: once the data is ready the page calls `navigator.storage.persist()` (when not yet persisted).
- The lazily loaded vision JS (worker and main-thread backend chunks) needs nothing new: the worker's install
  already precaches every built chunk (`PRECACHE`, ADR-0022).

## Alternatives considered
- **Service-worker-driven download** (the page posts "prefetch", the worker fetches and reports progress by
  `postMessage`): a worker may be stopped while idle or after a few minutes even with `waitUntil` (Safari does so
  aggressively), so a 21 MB download on a slow line could stop half-way with nobody noticing; progress needs a
  message channel to every client; and the first visit has no controller to ask anyway. The page is open and
  visible while the player looks at Home, so it is the reliable owner of the download.
- **Precaching in the worker's `install` event**: a failure (sleeping server, flaky network) would fail the whole
  install and so also the app-shell cache and updates; no progress for the player; every shell update would wait
  for 21 MB.
- **Page writes to the cache itself** (`cache.put` with a teed stream): the page would need to know the
  `MODEL_VERSION` cache name (stamped only into `sw.js`), duplicating the naming rule; the worker's route already
  stores what passes through it.
- **Prefetch both models**: +9 MB for a setting most players never change; the other model is fetched when the
  setting changes.

## Consequences
- The first game (and offline practice) starts from the cache; the first load costs ~21 MB right away. Players on
  metered data with data saver on are asked first. iPhone players in Safari download once, in the installed app
  (or at their first game in the tab, if they never install).
- The page and the worker cooperate through the shared Cache Storage: the check uses `caches.match()` over all
  caches, which during an update window may still find the old version's model cache. Since the worker always
  answers navigations from its own cached shell (ADR-0028), the page then runs the old version too, so this is
  correct.
- Storage can still be evicted (non-installed iOS sites, storage pressure); every start re-checks and refills.
- Unit tests: `visionAssets.test.ts` (runtime choice), `assetPrefetch.test.ts` (stalls, storage errors, recheck); E2E: `e2e/pwa-update.spec.ts` (data cached after
  the first load; practice starts with the network off).
