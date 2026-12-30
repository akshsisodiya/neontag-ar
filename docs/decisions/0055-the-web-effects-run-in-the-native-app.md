# ADR-0055: The web app's effects engine draws the match in the native app too
- Status: Accepted; speed on phones not measured
- Date: 2026-12-30
- Decided by: engineering (#79)
- Changed by: ADR-0058 (pictures of the weapon panel)
- Changes: ADR-0051, first and third point of its decision (own simple drawing, its fixed limits)

## Context
The owner tried the native app: no guns, no shooting animation. They were not broken, they had never been built: ADR-0051 chose lines and bars drawn by code of its own. Everything the web shows would have to be written
a second time and kept the same for ever: gun with moving parts, reload, muzzle flash, bolts, impacts, particles, shields, drones, crystal, screen shake.

## Decision
- **`FxEngine` runs unchanged in the app**, on `SkiaContext` (`mobile/src/draw/skiaCanvas.ts`): the part of Canvas 2D that `client/src/fx` uses, on Skia. `mobile/types/web-only.d.ts` lists that part; other calls do not compile.
  The canvas factory and the store of pictures are options of `FxEngine`. `NativeMatchFx` only connects it to the frame.
- **Few calls into Skia**, the reason why ADR-0051 refused this: matrix, styles and paths stay in JavaScript. Pictures that are moved, turned and scaled go as one `drawAtlas` per sheet. A paint changes only when its value does.
- **The pictures are the web app's files**, bundled by Metro from `client/src/assets` (52 WebP files, 0.75 MB). Skia decodes them itself on both platforms. The HUD's weapon pictures become PNG once, for React Native's `<Image>`.
  They load after the app has started, are coloured once, and guns stay for the next match. Native objects are freed at once; only pictures of old texts wait for the garbage collector, which the library tells their size.
- **Nothing fails silently.** A file that cannot be read is tried again, in the next match too. Until then there is a plain gun (also new on the web) and the simple marks of the web app. Settings and the AR check say what is missing and
  why. A read ends after 15 s, because the library never answers for a file that is not in an Android app.
- **A plain level for slow phones:** less than 42 pictures a second over two windows of 2 s, after 4 s to warm up: less than half of the particles of a kill, no smoke, no coloured body on a hit, until the app is closed.

## Measured
`MEASURE=1 npx jest drawPixels` in `mobile/`: the library's WebAssembly build in Node on a cloud computer. **It is not a phone**, where each call crosses from Hermes to C++ and the GPU draws afterwards.

| Mean of 300 frames | Calls into Skia | Recording |
|---|---|---|
| Nobody in view | 14 | 0.2 ms |
| One person | 65 | 0.5 ms |
| One person, automatic fire | 121 (at most 157) | 1.3 ms |
| Seven people | 197 | 0.8 ms |
| Seven people, everybody shoots | 254 (at most 282) | 1.3 ms |

The test fails when a scene needs many more. Preparing a gun takes one longer frame (up to 175 ms there), as on the web, one per frame and mostly in the countdown.

## Alternatives considered
- Drawing the gun and effects again with Skia's own calls: about 7000 lines twice, and every later change too.
- The web page's canvas in a WebView over the camera: a second JavaScript engine and a transparent web view on every frame.
- PNG files made for the app: a second copy of each picture, and larger.

## Consequences
- What the web app draws, the app draws. A new Canvas 2D call in `client/src/fx` needs its counterpart in `skiaCanvas.ts`; the type check says so.
- Changes in `client/src/fx` need the checks in `mobile/` too. A new picture needs a line in `mobile/src/draw/pictures.ts` (`pictures.test.ts` compares with the folder).
- Metro puts these files into a folder named `[metro-watchFolders]`. iPhones before iOS 17 refuse brackets in an address, so `pictureUri()` escapes them.
- **Not proven:** reading the files, WebP, speed, memory and heat on real phones. The AR check's drawing test now shows the real graphics and measures them.
