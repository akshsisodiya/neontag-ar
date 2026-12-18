# Project status

_Last updated: 2026-12-18. Update this file at every milestone (see `CLAUDE.md` → Rules)._

## Where we are
**Phase 1 — core proof of concept (PWA)** is functionally complete (see ADR-0009 for how it was built).
All five modules are written, unit-tested and checked in a browser; integration is done (all four
end-to-end specs pass repeatedly, Docker image verified, README and `render.yaml` written). The code is on
GitHub: https://github.com/akshsisodiya/neontag-ar (`main`). The review + fix pass is paused before its
first results.

| Module | State | Evidence |
|---|---|---|
| Vision — `client/src/ar` | Done | 148 unit tests; fake-camera checks: two people tracked with stable ids, outfit identity correct, zoom/crop aligned, worker + main-thread fallback |
| Effects + audio — `client/src/fx`, `client/src/audio` | Done | 109 unit tests; 37 screenshot checks; ~1.9 ms/frame of JS under heavy particle load |
| Server — `server`, `shared/rules.ts` | Done | 201 unit + in-process integration tests; HTTP and HTTPS (LAN) modes smoke-tested |
| Gameplay — `client/src/game`, Game/Calibrate screens | Done | 48 unit tests; practice, online and outfit-scan flows checked in the browser |
| App shell — `main.ts`, `net`, `state`, `ui` | Done | 54 unit tests; two-browser create/join/settings/ready/kick/resume/start/end/results flow passed on the production build |
| Integration — E2E, Docker, README | Done | E2E: multiplayer, identity (3 players), practice, PWA — 4/4 passed in three full runs (last two on 2026-12-18 after the restart: 34.5 s, 34.0 s); Docker image built and smoke-tested (non-root, health check, vision works from the container); README, `render.yaml`, screenshots in `docs/screenshots/`; SPEC updated. Log: `docs/process/reports/integration.md` |
| Review + fix pass | Paused | 4 areas (server/security, vision, gameplay/app flow, mobile/PWA/effects): find → adversarial verify → fix. Started twice on 2026-12-18; both runs stopped before any result (first a usage limit, then stopped). Script: `docs/process/briefs/review.workflow.js` |

Checked 2026-12-18 after the restart: typecheck clean, 39 test files / 562 unit tests passing.

## Next steps (in order)
1. Review + fix pass: server/netcode/security, vision/geometry, gameplay/app flow, mobile/PWA/performance —
   **paused until the owner resumes it**. Re-run `docs/process/briefs/review.workflow.js` (first update its
   `ROOT` and `SCRATCH` paths for the new sandbox).
2. Deployment preparation — `docs/deployment.md`, ADR-0012 (**blocked on D2–D4**).
3. Phase 2: accounts, friends and direct invites — `docs/design/accounts-friends-invites.md`, ADR-0013
   (**blocked on D5–D8**).
4. Real-device playtest on Android and iPhone; tune detection / identity thresholds from the findings.

## Open decisions (product owner)
| # | Decision | Options | Recommendation |
|---|---|---|---|
| D1 | Code repository | **Decided: `akshsisodiya/neontag-ar`** (GitHub, public) | Done — pushed 2026-12-18 (`sisodiyaaksh/neontag-ar`, recorded earlier, was a typo) |
| D2 | Hosting | Render Starter (~$7/month) · Oracle Cloud Always Free VM + Caddy ($0, more setup) · Fly.io | See ADR-0012 |
| D3 | Region | Closest to the testers | — |
| D4 | Domain | Platform subdomain · custom domain (e.g. `play.company.com`) | Decide before sharing install links: an installed PWA is tied to its domain |
| D5 | Sign-in | Automatic guest accounts (+ optional Google/email later) · sign-in required | Guest accounts |
| D6 | Database | PostgreSQL on the game VM · Oracle-managed MySQL HeatWave Always Free | PostgreSQL on the VM |
| D7 | Push notifications for invites when the app is closed | Now · later | Now |
| D8 | Profile data | Name/colour/friend code · plus match history and stats | — |

## Known issues and limitations
- Not yet tested on real phones (only headless Chromium with software rendering). Unverified: iOS Safari
  (incl. the main-thread fallback on Safari 16), wake lock, vibration, safe areas, the camera track ending in
  the background, the real Android install prompt, phone GPU speed.
- Rooms live in server memory: one server instance only; a restart or deploy ends all matches.
- Fonts (Rajdhani / Orbitron) are not bundled; system fallback fonts are used.
- Fixed during integration: the gun is smaller in landscape and mirrors to the left in left-handed mode
  (ADR-0014); the service-worker cache version is stamped on every build (ADR-0015); the lobby's "scan
  needed" warning only appears with 3+ players.
- With a single opponent, any person within outfit distance 0.6 is labelled as that opponent (confidence can
  be as low as 0.3); the UI should treat low confidence as uncertain.
- The damage vignette is tinted with the attacker's colour (deliberate, strong for big hits).
- Kill-feed rows can briefly cover a nameplate when a head is at the very top of the frame.
- On localhost the lobby QR / invite link points to localhost; use the server's Network URL on a LAN.
- No real client IP behind hosting proxies yet, and the failed-join limiter is per connection (reconnecting
  resets it) — hardening planned in `docs/deployment.md`.
- Contract deviations accepted during the build: ADR-0010.

## How to resume
- This repository (code + `docs/`) is the source of truth: https://github.com/akshsisodiya/neontag-ar,
  default branch `main`. A cloud session can attach it once GitHub is linked to that Claude account (done for
  the owner's account on 2026-12-18). Commit new work on a branch and push it. Agent scratch notes lived in
  an ephemeral sandbox and are not needed.
- What each module engineer built, verified and flagged: `docs/process/reports/`. The briefs they worked
  from: `docs/process/briefs/`.
