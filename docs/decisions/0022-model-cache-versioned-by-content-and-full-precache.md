# ADR-0022: Model/WASM cache named after a content hash; every built chunk is precached
- Status: Accepted
- Date: 2026-12-18
- Decided by: engineering (review + fix pass, findings MOB-1, SRV-6, MOB-4)
- Supersedes: the bullet "The large pose model and WASM files live in a separate cache that survives app
  updates" of ADR-0015 (the rest of ADR-0015 stands).

## Context
- The MediaPipe WASM runtime (`/mediapipe/wasm/*`) and the pose models (`/models/*`) have fixed URLs and were
  cached cache-first in `neontag-models-v1`, a name that never changed. The tasks-vision JS is bundled into the
  content-hashed `/assets/` chunks and updates with every release. After a tasks-vision upgrade every returning
  player (above all installed PWAs) would run new JS against the old cached WASM — MediaPipe's JS and WASM are
  version-locked, so AR would fail to start until the player clears site data.
- Install precached only the chunks `index.html` references. The lazily loaded vision worker and main-thread
  backend chunks were only cached after a game had run under that service-worker version. A deploy deletes the
  previous release's hashed chunks from the server, so a page that outlived a deploy could not start AR.

## Decision
- `client/public/sw.js` has three build-stamped constants: `VERSION` (unchanged), `MODEL_VERSION` and
  `PRECACHE`. The model cache is `neontag-models-${MODEL_VERSION}`.
- `vite.config.ts` (`serviceWorkerVersion`, helpers in `client/src/ui/swBuild.ts`, unit-tested) computes
  `MODEL_VERSION` = sha256 of the installed `@mediapipe/tasks-vision` version plus path, size and bytes of every
  shipped file under `dist/client/mediapipe/` and `dist/client/models/` (12 hex chars). The existing activate
  step deletes the old model cache when it changes. `PRECACHE` lists every emitted `.js` / `.css` file (no maps,
  no `.br`/`.gz`); install adds them to the shell cache. The build fails if a placeholder is missing.

## Alternatives considered
- Versioned URLs (`/mediapipe/<version>/wasm`): needs changes in the asset download script and a generated
  constant; the content hash also covers re-downloaded models (`latest` URLs) and catches any byte change.
- Network-first with revalidation for `/mediapipe/`: costs a request per file on every start and does not help
  offline.

## Consequences
- A runtime or model change re-downloads the models once (5–9 MB + ~10 MB WASM); ordinary releases do not.
- The first release with this change replaces `neontag-models-v1` once (one re-download for existing players).
- Install downloads ~0.5 MB more (the vision chunks), so AR can start even after a deploy.
