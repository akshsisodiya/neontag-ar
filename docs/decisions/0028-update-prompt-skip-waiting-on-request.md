# ADR-0028: "Update available" prompt; the new service worker activates when the player taps Update
- Status: Accepted; amended by ADR-0032 (boot rescue for a release that cannot show the prompt)
- Date: 2026-12-19
- Decided by: product owner (request, issue #47) + engineering (how)
- Supersedes: the rule "no `skipWaiting()`: an updated worker takes over once every tab of the old version is
  closed" (SPEC §7.5 and `client/public/sw.js`, recorded with ADR-0015). The rest of ADR-0015 and ADR-0022 stands.

## Context
Without `skipWaiting()` a new version only takes over after every window of the app was closed. A Home Screen
app (above all on iPhone) is mostly suspended and resumed, not closed, and browsers look for a new `sw.js` only on
navigations; players could stay on an old version for days, which matters as the protocol evolves
(`VERSION_MISMATCH`). The reason for the old rule still holds: an update must never break a running game (its
lazily loaded chunks and model files are deleted from the caches when the new version activates).

## Decision
- **Check often**: `registration.update()` when the app starts, when it returns to the foreground
  (`visibilitychange`, at most once a minute) and every 30 minutes while visible (`client/src/ui/update.ts`).
- **Still wait**: a new worker installs (precaches its shell) and waits. It is an update when it reaches
  `installed` while an older worker is active; the first install is not.
- **Ask the player at a safe moment**: the banner "Update available" (Update / Later) appears on Home, Lobby or
  Results and never during a countdown or a match (`isUpdateSafe(route, phase)`), nor in practice or the outfit
  scan; an update found during a match is shown after it. Later hides it until the app returns to the foreground.
- **Activate on request**: Update posts `{ type: 'SKIP_WAITING' }` to the waiting worker; `sw.js` then calls
  `skipWaiting()`, activates (deleting the old shell cache, and the old model cache if `MODEL_VERSION` changed)
  and claims the pages. The page reloads exactly once on `controllerchange` (a 6 s fallback reload covers a worker
  that never takes over). The first install's `clients.claim()` is not treated as an update.
- **Other tabs**: they receive the same `controllerchange`; each reloads at its next safe moment (immediately on
  Home / Lobby / Results, after the match otherwise). A lobby reload resumes the room session (SPEC §7.1).
- After a reload into a version with a new `MODEL_VERSION`, the first-load download (ADR-0027) fetches the new
  AR data.
- **Navigations always get the controlling worker's own shell (cache-first)**: `sw.js` answers navigations to app
  routes (extension-less paths, `/index.html`) from its own `neontag-shell-<VERSION>` `/`, which install precached.
  The network is used only when that copy is missing (the first visit before install finished, an evicted cache);
  such a copy is stored under `/` only if `/` is still empty, never over the installed shell. No shell and no
  network: the offline page. This replaces network-first navigations (and an earlier draft that switched to the
  own shell only while `registration.waiting` was set): on the first open after a deploy the new worker is not
  even installed yet — the update check runs after the page loaded — so a network-first answer ran the new
  `index.html` (new JS) under the old worker and its old model cache, the mismatch ADR-0022 exists to prevent, and
  "Later" did not keep the old version. Updates are still found: the browser fetches `sw.js` itself on
  `registration.update()` (never through the fetch handler; served with `Cache-Control: no-cache`), and a new
  `sw.js` precaches the new `index.html`.
- `controllerchange` after the player tapped Update always reloads, even on a page that loaded uncontrolled
  (hard reload) while a worker was active.

## Alternatives considered
- **Keep "no skipWaiting"**: players on Home Screen apps may never get updates.
- **`skipWaiting()` in `install`** (auto-activate): a running match could lose its chunks / model cache mid-game
  and tabs would run old JS against a new worker without notice.
- **Auto-reload at the next safe moment without asking**: reloading under the player's finger (typing a room
  code, reading results) is surprising; the owner asked for a prompt.

## Consequences
- Updates reach installed apps within a minute of the next resume, at the player's choice.
- A tab that is in a match when another tab applies the update keeps running on what it already loaded and
  reloads after the match. Its old caches are already gone: should its detector crash during that match, the
  recovery (ADR-0023) has to load the old worker chunk again (only the browser's HTTP cache or the server may
  still have it) and may meet the new version's WASM, so that recovery can fail and the player is told to
  reload. Accepted for a rare combination (two tabs, update tapped in one, detector crash in the other).
- **Rollback**: a build from before this ADR has no `SKIP_WAITING` handler. Rolling back to it makes Update only
  reload (after the 6 s fallback) and the banner come back until every tab is closed; see
  `docs/deployment.md`.
- The page never shows a newer `index.html` than its worker: a release only reaches a player through the update
  prompt (or once every tab of the old version was closed and the waiting worker activated by itself). A release
  that crashes before it can show the prompt would therefore never be replaced by a redeploy; ADR-0032 adds a boot
  rescue for that case. The
  first deploy of this rule is the exception: the worker live before it is network-first, so that one update may
  still load the new `index.html` under the old worker once.
- Tests: `client/src/ui/update.test.ts` (unit), `e2e/pwa-update.spec.ts` (simulated deploy with a new `sw.js` and
  `index.html`: the first open after the deploy and a reload after Later still run the old build; the prompt is
  hidden in a game, shown after it; Update reloads once into the new build, a second tab follows).
