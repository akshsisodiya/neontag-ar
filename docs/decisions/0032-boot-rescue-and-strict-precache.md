# ADR-0032: Boot rescue for a broken release; service-worker install fails when the precache is incomplete
- Status: Accepted
- Date: 2026-12-19
- Decided by: engineering (review finding on the cache-first shell of ADR-0028)
- Amends: ADR-0028 (how a release reaches a player when its predecessor cannot show the update prompt) and the
  precache rule of ADR-0022 / SPEC §7.5.

## Context
Since ADR-0028 every navigation is answered from the controlling worker's own shell (cache-first), and a new
worker activates only when the page posts `SKIP_WAITING` from the "Update available" banner. That banner lives in
the app bundle. If a release crashes before the app boots (or before Home renders), its page can never show the
banner: a fixed deploy installs as a waiting worker and stays waiting. In a Safari tab or an installed app that is
never fully closed, the player would stay on the broken build; a Render "Rollback" is just another deploy and waits
the same way. Before ADR-0028 the first online open after the fix was network-first and loaded it at once.

A second, smaller gap: install swallowed failures of the precached build files. A worker could install with `/`
stored but a lazily loaded chunk missing; after the next deploy removed that chunk from the server, starting AR
failed until the player tapped Update.

## Decision
- **Boot rescue, independent of the app bundle**: a small classic script inline in `index.html` runs on pages
  controlled by a worker. `main.ts` sets `window.__neontagBooted = true` at the end of `boot()` (after Home is
  shown). If the flag is still unset 1.5 s after an `error` / `unhandledrejection`, or 6 s after the script ran
  (and then every 30 s), the script activates a waiting worker with the same `{ type: 'SKIP_WAITING' }` message;
  with none waiting it calls `registration.update()` and activates the worker that installs. It reloads once on
  `controllerchange`. A page that booted is never touched (the update prompt stays in charge), and there is no
  loop: a release that is still broken has no newer waiting worker to activate.
- **Strict precache**: install fails when `/`, a build file it references or a `PRECACHE` file cannot be stored
  (icons and the manifest stay optional), and the half-filled shell cache is deleted. The browser discards the
  worker and installs again at its next update check (every start, foreground return and 30 min).

## Alternatives considered
- **Network-first navigations again**: reintroduces the problem ADR-0028 fixed (a new `index.html` running under
  the old worker and its caches).
- **The worker activates itself when a navigation reports a boot failure**: needs a page → worker message from the
  broken page anyway, i.e. the same inline script, plus state in the worker; no gain.
- **Only documenting "close every tab"**: leaves installed iPhone apps stuck on a broken build for days.

## Consequences
- A release that crashes on start is replaced by the next deploy (a fix or a Render rollback) at the player's next
  open, within about 6 s plus the worker install time, without the banner.
- It does not help a release that boots but breaks later (a broken game screen): there the banner still works
  once the player is back on Home.
- The inline script has no unit test (it is plain browser glue); `e2e/pwa-update.spec.ts` deploys a build whose
  app bundle throws, then the fix, and checks that a reload ends on the fixed build.
- A flaky connection during install now delays an update (the install is retried later) instead of installing a
  version that may fail to start AR after the next deploy.
