# ADR-0051: The match screen of the native app
- Status: Accepted; the drawing (first and third point of the decision) is replaced by [ADR-0055](0055-the-web-effects-run-in-the-native-app.md)
- Date: 2026-12-29
- Decided by: engineering (#79)

## Context
`MatchEngine` (ADR-0049) plays the match and the drawing library is chosen (ADR-0048). Missing were the drawing itself, the HUD and a screen. The web page's effects need a browser canvas, sprites and
particles; its HUD is made of page elements. The first test version for phones has to be simple and safe, not complete.

## Decision
- **Own simple drawing, shared rules.** `NativeMatchFx` gets the same calls as the web page's `FxEngine` and draws lines, bars and panels. Colours, captions, the damage ghost of the health bar, plates that make
  room for each other and the curves come from the web modules; for that `fx/plate.ts` and `fx/aimState.ts` were split off from the files that need a canvas. Not in it: gun, particles, sprites, screen shake,
  skeletons, death animation.
- **People without a name get nothing drawn on them**, as on the web (ADR-0044). The engine leaves them out in a public place; the drawing skips them too.
- **Fixed limits:** 40 effects, 48 colours each for areas and lines, 64 texts. The oldest goes first and is freed at once.
- **HUD = React views** in fixed places from one function (`hudLayout`), fed by `HudStore`. React hears of a change at most once per frame, usually ten times a second, and only the part that changed renders.
  Which rows the kill feed and the notices show is now shared (`game/hudRows.ts`).
- **One view takes all fingers** (`TouchPad`) and compares their place with the layout. On Android React Native sends the events of every finger to the view under the *first* one, so RELOAD would hear nothing
  while FIRE is held. FIRE starts on the button and goes on until that finger is lifted, also beside the button. Screen readers use accessibility actions instead of touches.
- **Practice never looks at people:** drones and bonus targets only, the detector is not started. It needs no connection. It stands still in the menu, in the background and while the camera is away. The
  back button opens the menu, because a swipe from the edge happens easily while playing.
- **Vibration is a small native module** (`NeonTagHaptics`): Android plays the web app's patterns, iPhones give one tap per "on" time. Android needs the `VIBRATE` permission, which asks nobody.

## Alternatives considered
- The web effects through a pretended canvas: thousands of calls per frame through the bridge to Skia, and a second meaning for each of them.
- The HUD on the drawing canvas too: no screen reader could find it, and buttons would need views anyway.
- `Pressable` buttons, or react-native-gesture-handler: the first fails with two fingers on Android, the second is one more native library for one screen.
- React Native's own `Vibration`: it ignores patterns' "on" times on iPhones and always plays the long buzz.

## Consequences
- The online match reuses drawing, HUD parts, touch and session. Still to build for it: kill feed, "Anna?", ping, lost connection, results.
- A new HUD part needs its place in `hudLayout`; `hud.test.tsx` checks seven screen sizes for overlaps and safe areas.
- Without a motion sensor the drones move on the screen (ADR-0031). The sensor comes in through `services.motion`.
- Nothing here has run on a phone: speed of the drawing, the feel of vibration and touch, and the native module on iOS are open.
