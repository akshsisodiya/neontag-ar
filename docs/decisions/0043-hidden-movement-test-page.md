# ADR-0043: Hidden movement test page on the live server, with its own relay
- Status: Accepted (temporary: removed after the decision in #91)
- Date: 2026-12-24
- Decided by: engineering, within the first step of `docs/design/player-identity.md` (#91, #94)

## Context
The proposal to recognise players by the movement of their phones stands or falls with one unproven point: do the hands seen by the camera follow
the phone? Only real phones can answer that. Phones give camera and motion data only on trusted HTTPS, which the public server has and a
developer's computer has not. The test must not cost players anything: no larger download, no new protocol, no risk for running matches.

## Decision
- **Shipped but hidden:** `/motion-test/index.html`. Not linked, `noindex`. It is no secret: whoever knows the address can open it, so it is safe to be found.
- **A second, separate build** (`vite.motion-test.config.ts`) adds files below `dist/client/motion-test/`. The files of the game's own build stay the
  same byte for byte, and so does the list that the service worker downloads ahead.
- **The service worker leaves `/motion-test` alone** (no answer from the saved game, no cache). Links contain `index.html`, because workers installed
  before this change answer every address without a dot with the game. The worker's own source now counts into its `VERSION`:
  a changed worker with an unchanged build would have shared the cache of the running one and could have deleted it after a failed install.
- **Own relay** at `/motion-test/ws` (`server/motionTest.ts`): own sockets, messages (`shared/motionTest.ts`), limits and timers; it imports nothing from rooms. One
  filming phone, up to 6 player phones, a code of 6 characters. It checks every batch, writes it anew and sends it on. Nothing is stored or logged.
- **Limits** for the whole server, as in ADR-0017: 20 tests, 120 connections, 1 KB per message, 10 messages per second and socket, 3 hours per test, 5 minutes without the
  filming phone, wrong codes at most 1 per second. Batches are dropped while the filming phone is slow, and a client that does not read is cut off at 256 KB. A place is free again only
  if it was left without sending any movement. Origin: as the game socket, no check.
- **Recordings stay on the filming phone** until the operator saves them. They hold body points and letters, no pictures and no typed names.
- **The comparison is its own pure module** (`shared/motionMatch.ts`): natural logarithm of "how much better does this phone explain the hands than chance",
  with a free start angle, a searched time offset (-200 to 300 ms) and limited plausible arm lengths. Too little movement = no evidence, not a mismatch.
- **The evaluation sets its limits on real recordings**, on one half, and checks them on the other. The limits on the page are for the eye only.
  A limit set on too few bystanders gives no verdict. Compasses are judged phone by phone, speeds by setting, so that one bad value cannot hide in an average.
  The limit lets 3 of 1000 bystander windows pass although GO allows 5: with the same number a perfect method would pass only every second time.
- **The 4 s row counts front and side views only** (fixed before the first real recording): the hands of a person seen from behind are hidden. The back is
  still reported, and the 8 s, bystander and contradiction rows count every view.

## Alternatives considered
- **A second input of the game's build:** Vite then moves shared code into other files, so every player's download changes.
- **The dev harness (`client/dev/`):** not shipped, so no trusted HTTPS; `npm run lan` has a self-signed certificate that iPhones do not accept for this.
- **A separate test server:** a second address, certificate and deployment for a page that lives for weeks.
- **New messages in the game protocol:** would change the contract for web and native before anybody knows whether the idea works.
- **Phones connected directly (WebRTC):** needs a signalling server anyway, and fails in many mobile networks.
- **Saving each phone's movement on that phone:** no live table, and several files to match up afterwards.
- **Sending recordings to the server:** personal data in a place that everybody can reach.

## Consequences
- The server has a second WebSocket path to maintain while the page exists. A bug there can cost memory or CPU of the game server; hence the limits.
- Deploying it changes `sw.js`, so installed apps show one "Update available".
- A merge counts as a change for players (`server/`, `shared/`), so the Android release workflow runs (ADR-0042).
- How to run it: `docs/motion-test.md`. How to remove it: the same file, "Removing the page".
