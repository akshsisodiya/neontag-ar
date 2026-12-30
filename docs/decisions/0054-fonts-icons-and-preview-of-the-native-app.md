# ADR-0054: The native app has the web app's fonts and icons, and its screens can be looked at without a phone
- Status: Accepted
- Date: 2026-12-30
- Decided by: engineering (#79)

## Context
The owner tried the native app: it looks awful, and the owner likes the web app. The native screens had system fonts, no icons and words instead of pictures, and nobody had ever looked at them: cloud sessions
have no phone, and the tests only read texts.

## Decision
- **Fonts:** Inter and Inter Tight, as on the web. React Native cannot choose a weight of a variable font on both platforms, so `mobile/scripts/fonts/` cuts the web app's variable files into one file per weight
  (Inter 400, 500, 600; Inter Tight 600). Family, PostScript name and file name are the same, because Android looks for the file and iOS for the name. The drawing gets two of them as base64, since it cannot read
  the app's font files; characters they do not have come from the phone.
- **Icons:** one source, `client/src/ui/icons.ts`. The same script turns the lines into a font, `LightOpsIcons.ttf`, shown by `<Icon>`. A test fails when the source changed and the font did not.
- **`mobile/preview/`** renders the real screens with React Native Web, CanvasKit, the fakes of the Jest tests and the real `RoomManager`, on a clock of its own, and puts them beside the web app's pictures.
  React Native Web, React DOM and esbuild are development dependencies; nothing of the app imports them.

- **The web app's CSS is the reference for every native screen.** Who changes the look of one changes the other. What only testers need (AR check, server address) is under Settings → *Advanced*.
- **Movement** of the interface uses React Native's own `Animated` on the native side, no new library, and stops when the phone asks for less motion.

## Alternatives considered
- `react-native-svg`: a native library with its own build on both platforms, for 40 small drawings. PNG icons: a file per size and no colours.
- Pictures from an Android emulator: too slow without hardware support in cloud sessions, and it has no person in front of its camera.

## Consequences
- The app grows by about 0.45 MB (fonts 0.28, base64 in the bundle 0.17).
- The preview is not a phone: text layout, native views, speed and touch still need one.
- The checks before a release and a TestFlight upload look for the fonts.
