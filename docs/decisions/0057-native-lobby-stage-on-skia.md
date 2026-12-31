# ADR-0057: The native lobby draws the stage on Skia, with views over it
- Status: Accepted; not yet seen on a phone
- Date: 2026-12-30
- Changed by: ADR-0058 (when the pictures are painted and freed)
- Decided by: engineering, for the owner's request that the app looks like the web app (#79, #74)

## Context
The native lobby was still the old page of cards. The web lobby (ADR-0056) is HTML images with CSS masks, blend modes and filters. React Native has none of them on every version we support.

## Decision
- **The shared modules decide, the app only draws.** Places, words, characters and button texts come from `client/src/ui/lobby/`; the QR code from `client/src/ui/qrGeometry.ts` (split from `qr.ts`, no DOM).
- **Everything painted is on Skia** through the Canvas 2D of ADR-0055: arena, shadows, rings, characters, heads, QR code. The coloured top is mixed once per character and kept; one character is painted per frame.
- **A canvas that rests** (`StillCanvas`): it draws when something changed or moves, not 60 times a second. A lobby can stay open for long.
- **Words and buttons are React Native views** over the drawing, one button per player with the spoken text of the web. The text in the bars and labels grows little with the phone's text size, because the places are counted; the sheets grow normally.
- **Copy** uses React Native's own `Clipboard`. It is marked as deprecated; when it goes, only `platform/clipboard.ts` changes.
- The app draws over the whole Android screen; the system's bars appear after a swipe. The camera has 20 s for its first picture on both platforms: 10 s was too short on a slow phone that loads the detector at the same time.

## Alternatives considered
- React Native `<Image>`: the coloured top needs a blend mode; one picture per colour is impossible.
- Ready-made pictures from the server: a second source of truth, and nothing without a network.

## Consequences
- Who changes `lobby.css` changes `mobile/src/screens/lobby/` too. `npm run preview:shots -- --only lobby` shows both side by side.
- Up to about 36 MB of pictures while the lobby is open, freed when it closes.
