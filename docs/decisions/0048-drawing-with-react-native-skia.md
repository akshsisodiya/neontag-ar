# ADR-0048: Match graphics of the native app are drawn with react-native-skia
- Status: Accepted, on condition: both builds on GitHub have to pass, and the speed on real phones is not measured yet
- Date: 2026-12-29
- Decided by: engineering (#79, step 1)

## Context
The match draws nameplates, bars, crosshair, tracers and drones over the camera in every frame. The issue forbids doing that through React
rendering. The web app draws on a 2D canvas, which React Native does not have. Players type names in any script and with emoji, so text needs
the phone's own fonts.

## Decision
- **`react-native-skia`, exactly 2.15.7** (MIT). It draws with OpenGL on Android and Metal on iOS.
- **Name and publisher, checked on npm on 2026-12-29:** the project moved. `@shopify/react-native-skia` ends at 2.14.0; its authors go on as `react-native-skia`.
  Version 2.15.7 was published by GitHub Actions from the branch `2.x` of `wcandillon/react-native-skia`, with a signed proof of origin (npm provenance) whose
  checksum is the one in our lock file. The Skia libraries themselves are separate packages (`react-native-skia-android` and three for Apple, 154.0.0) with
  the same kind of proof. No package runs a script at installation.
- **All drawing goes through `mobile/src/draw/`.** `skiaPackage.ts` is the only file that loads the library, so a change of version or library stays in this folder.
- **No React per frame:** `GameCanvas` records the drawing commands of a frame into a picture on the JS thread (`requestAnimationFrame`) and hands it to one
  transparent `SkiaPictureView`. The picture is freed at once; the view keeps its own reference.
- **Not used:** the library's `<Canvas>` and React components, Reanimated, Worklets.
- **Only four parts of the package are imported, by their inner paths.** The whole package would add 0.49 MB of bytecode, among it its own React renderer, made for
  an older React than ours; the four parts add 0.08 MB. The price: inner paths can change, so the version is exact and bundling fails if one is missing.
- **Loaded at first use.** If the native part is missing or fails, the app still starts and the screen says that drawing does not work.
- The AR check screen has a **Drawing test**: 8 moving nameplates with names in several scripts, 30 lines and a crosshair, with frames per second, the slowest
  frame and the time to record a frame.

## What was measured (2026-12-29, cloud session)
| Check | Result |
|---|---|
| Gradle script, code generation and linking of the library with React Native 0.89.1 | pass |
| Android release APK, arm64-v8a + armeabi-v7a | builds; every native symbol exists in React Native 0.89.1 and Android 9; 16 KB pages |
| Size of that APK | 88.7 MB before, 113.1 MB after: **+24.5 MB**. The Skia library is 14.3 MB (arm64) + 9.9 MB (32 bit), stored uncompressed |
| Download from a store, where files are compressed and a phone gets one processor type | about +5 MB, estimated by compressing the library |
| `pod install` with the library | passes |
| JavaScript bundles for both platforms | pass |

React Native itself came from an own build of its 0.89.1 source, because this session cannot reach the official Android libraries.

**Not proven:** the iOS build (needs a Mac), any run on a phone or emulator, transparency over the camera, frame rate, heat.

## Go or no-go
- **Go**, when the jobs *Android* and *iOS* of the *Mobile* workflow pass on the pull request.
- **No-go:** try version 3 of the same library, then an own small native view. Only `mobile/src/draw/` changes.
- Before the beta: the drawing test on a mid-range Android phone and an iPhone with detection running. Below 30 frames per second: fewer effects first, then
  labels drawn once and reused as pictures, then a native view.

## Alternatives considered
- **Version 3 of the library:** newer, but on Android it draws with Vulkan through one more large native library. Changing to it later stays inside `src/draw/`.
- **React views for every frame:** against the rule of the issue; every frame would go through React.
- **react-native-svg:** also goes through React.
- **An own canvas in Kotlin and Swift:** two drawing implementations that cannot be tested here. It stays the last way out.
- **expo-gl:** needs Expo (ADR-0040), and text would be ours to do.

## Consequences
- The APK on GitHub is about a quarter larger, because it holds both processor types.
- `mobile/node_modules` grows by about 780 MB, 310 MB of it libraries for Apple TV and Mac that nobody uses; the packages do not allow leaving them out.
- The first Android build compiles the library's C++ code, which takes some minutes.
- **Licence notices are due with every copy**, so from the first public APK with the library, which the merge publishes (ADR-0042). The library's packages bring
  only the MIT text of react-native-skia, not those of Skia and what is built into it. `mobile/modules/neontag-native/notices/third-party-notices.txt` has them:
  15 entries, made from the names of the object files inside the Skia binaries and the licence files of their projects. Where the exact revision could not be
  reached (zlib, libjpeg-turbo, ICU, PIEX, Adobe DNG SDK) the text is from a public copy of the project. The file is an asset in the APK and the bundle `NeonTagNotices` on iOS,
  and the release text links to it; the release stops when it is missing from the APK. A test fails when the library's version changes, so that somebody checks again.
- Not solved here: the app has no page that shows the notices, and the file does not list React Native, Hermes, MediaPipe and the other software that was in the
  app before. Both are needed before a store release (#89).
- Drawing commands are made on the JS thread, together with game logic and detection results. The recording time in the test shows the cost.
