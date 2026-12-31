# ADR-0056: The lobby is a stage with everybody on it; every player has a character
- Status: Accepted
- Date: 2026-12-30
- Changed by: ADR-0058 (removing a player takes a second tap)
- Decided by: product owner (squad stage, bobbleheads, wanted in the app now); details by engineering (#74). Pictures: `docs/design/lobby/stage-1.png`, `stage-2.png`

## Context
The lobby was a page of cards. With 3 or more players it scrolled, and who still had to scan or was not ready was in small lines. The owner wanted all players standing together without boxes, each as a
bobblehead that is easy to tell apart, grey until the outfit is scanned.

## Decision
- **One screen, no scrolling.** The arena picture fills it. Top bar: leave, code, invite, match length, settings, last results, connection. Bottom bar: scan, motion, team, Ready / Start. The filled button is
  always the next step. Below 700 px of usable width the bars have a compact form; the match length is then in the settings sheet. Everything else is in sheets: settings or rules, invite, one player, own
  character, motion.
- **Places come from one pure module** (`client/src/ui/lobby/squad.ts`): players and free area in, ground points, sizes and labels out. You stand in front; the others keep their seat and side in join order.
  Up to 4 players stand in an arc beside the QR code; from 5 on they form a wedge and the QR code moves to the invite sheet. Teams are two groups, red left, blue right.
- **Every state is in words**: on the label or on the blank head, in the accessible name of the player, and explained in the player's sheet. Labels never meet: they slide, use more lines, shorten the name, and
  last use short words ("By tap", "No scan").
- **Characters.** Ten looks, painted once with Blender (`assets/blender/lobby/`), each idle and with thumbs up. The top is a separate grey picture over the scanned colour. Nothing is derived from a camera
  picture: a character says nothing about how somebody looks.
- **Protocol: one optional number `look`** (0 to `LOOK_COUNT` - 1). `PlayerState.look`: the server gives everybody the first one nobody has. `{t: 'name', name, look?}` picks another one, in any phase; the
  server refuses unknown numbers. Two players may pick the same. The phone remembers the pick (`LocalSettings.look`) and sends it after joining. The protocol version stays 3.
- **`name` carries it, not a new message:** a server without characters refuses unknown messages, but ignores unknown fields; a name that did not change changes nothing.
  On such a server `look` is missing in the snapshots: the app takes the place in the join order and does not offer the picker. Older apps ignore the field.
- **Motion** (ADR-0044): before the first Ready or Start a sheet says why, then the phone asks. "Not now" goes on without.
- The pictures are not in the precache of the service worker. A lobby needs the server anyway, and a phone loads only the characters in its room (arena 33 kB, about 40 kB per character).

## Alternatives considered
- The directions A, B and C of `docs/design/lobby/README.md` (board, steps, rail): boxes; the owner preferred the stage.
- Real 3D in the browser: a renderer and models to load beside the pose detection, for figures that only stand there.
- A new protocol version or a `look` message: more code on both sides and errors on older servers.

## Consequences
- The native app uses the same places, words and pictures (`mobile/src/logic/index.ts`).
- New looks may only be appended, and an older app shows an unknown number as the look of the seat.
- 450 kB of pictures in the build. The match length takes two taps more on small phones.
- A server deployed before the apps is harmless in both directions; characters appear when both are new.
