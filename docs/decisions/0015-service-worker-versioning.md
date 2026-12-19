# ADR-0015: Service worker cache version is stamped automatically at build time
- Status: Accepted; its model-cache bullet (a fixed model cache that survives app updates) is superseded by ADR-0022; the related
  "no `skipWaiting()`" rule (updates wait until every tab is closed) is superseded by ADR-0028
- Date: 2026-12-18
- Decided by: engineering (integration step)

## Context
The service worker replaces its app-shell cache when its `VERSION` constant changes. With a hand-edited
constant, forgetting to bump it ships stale app files to installed PWAs, and every release leaves old hashed
assets in the cache.

## Decision
- `client/public/sw.js` contains `const VERSION = 'dev';` in source.
- A Vite plugin (`serviceWorkerVersion` in `vite.config.ts`) replaces it in `dist/client/sw.js` with a hash of
  the build output on every production build; the build fails if the constant is missing.
- The large pose model and WASM files live in a separate cache that survives app updates.

## Consequences
- Every build that changes the app gets a new cache version; no manual step in the release process.
- Unchanged builds keep the same version, so phones do not re-download anything.
