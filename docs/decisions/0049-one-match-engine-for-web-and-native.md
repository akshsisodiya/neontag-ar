# ADR-0049: One match engine for the web page and the native app
- Status: Accepted
- Date: 2026-12-29
- Decided by: engineering (#79)

## Context
The native app has to play matches. In the web app the whole match was in `GameController` (2510 lines): the rules of play mixed with page elements, camera
start-up, overlays and keyboard. The native app cannot run that file, and a second copy of the rules would drift away from the first one.

## Decision
- **`client/src/game/MatchEngine.ts` plays the match:** tracker, names, aim, zoom and detector crop, weapon, shot claims, own and other shots, death and respawn, phases,
  countdown, bonus target, drones, "Anna?" and undo, sending movement, HUD data, debug data.
- **`GameController` is the browser shell:** page elements, camera and detector start-up, overlays, menu, keyboard, wake lock, page visibility, frame loop, `window.__neontag`.
- **Everything from the outside comes in through `matchPorts.ts`:** room store, connection, clocks, sensors, camera size, detector, effects, HUD, sound, haptics, settings, "something covers
  the game", "does not want to share movement". The engine and all it imports compile in `mobile/` without the DOM library.
- `practicePeople: false` is a new option: drones and bonus targets only, people in the picture are nothing. For the native practice mode. The web page keeps its dummies.
- **The code was moved, not rewritten.** `GameController.test.ts` plays three scripted runs and compares every call to the outside with recordings that were made before the move.

## Alternatives considered
- A second match loop in the native app on top of the shared rules: two places for every change of play, and differences nobody sees.
- Running `GameController` in the app with pretended page elements: hides mistakes until they crash on a phone.

## Consequences
- A change of play is made once. It needs the checks in `mobile/` too.
- Small differences in order that players cannot notice: a camera that stopped is restarted before the effects take on a new size (was: after), and when the page is hidden the detector stops after
  the heartbeat sound (was: before). On leaving, the match lets go of its subscriptions and timers after the camera stopped (was: before), also when stopping the camera fails.
- A wanted change of play changes the recordings: `npx vitest run GameController -u`, then read the difference.
- The effects (`fx/*`), the DOM HUD and the sounds stay web only. The app brings its own behind the same ports (next steps of #79).
