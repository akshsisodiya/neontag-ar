# Native app for Android and iOS (issue #67)

Decisions: ADR-0040 (React Native) and ADR-0041 (own vision module, logic reuse). Setup and commands: `mobile/README.md`.

The base of the native app in `mobile/`: one bare React Native 0.89.1 project (new architecture, Hermes, TypeScript
strict) that **reuses the tested game logic of the web app by importing it**, with native camera, preview and pose
detection. Application id on both platforms: `com.lightops.app`
(Kotlin packages, modules and the Xcode project keep the old name, ADR-0045). Android 9 (API 28, required by MediaPipe) or
newer, iOS 15.1 or newer. React Native was the owner's decision (issue #58, 2026-12-22).

Added since: drawing, practice, the online match and sound (#79). Not built: store setup (issues #80 to #90), update notice (#76). APK releases:
`docs/release.md` (#75).

## Architecture

```
 screens (React, src/screens)            UI thread: native views only
      | src/app/services.ts
      | NativeCamera, NativeVisionPipeline      JS thread: game logic imported from ../shared and ../client/src
      |        ^ onFrameReady (signal only)
      v        | readFrame(buffer)  copies the newest result, 7 KB at most
 modules/neontag-native  (TurboModules NeonTagVision, NeonTagMotion, NeonTagStorage; Fabric view NeonTagCameraPreview)
      |                                   detector thread: MediaPipe, then cpp/neontag_frame.cpp (outfit descriptor)
      v
 CameraX / AVFoundation ----------------> native preview view (never waits for detection or JS)
```

- `mobile/` has its own `package.json` and lock file. The web app's dependencies do not change.
- **Metro** watches `../shared` and `../client/src`; packages come only from `mobile/node_modules`
  (`nodeModulesPaths` + a `blockList` for the root's `node_modules`).
- **TypeScript** checks the reused files again with the mobile configuration, *without* the DOM library:
  `tsconfig.json` (everything) and `tsconfig.app.json` (shipped code, without Node.js and Jest globals).
  `types/web-only.d.ts` declares the few browser names that appear in reused signatures.
- **Native code** is one local library, `modules/neontag-native`, autolinked through `react-native.config.js`. New native
  files are picked up by Gradle and CocoaPods; the Xcode project never has to be edited for them.
- Landscape: `sensorLandscape` + `appCategory="game"` (Android ignores orientation locks on large screens except for
  games), `UISupportedInterfaceOrientations` on iOS. iPhone only (`TARGETED_DEVICE_FAMILY = 1`, ADR-0047).

## App shell

- `App.tsx` creates the services (`src/app/services.ts`: storage, connection, room store, camera, vision) and the
  `AppController` (`src/app/controller.ts`), the counterpart of `client/src/main.ts`: route, messages, create / join, following the
  room's phase with the web app's `phaseNavigation`. Screens read both through `useApp()`.
- `src/app/useArSession.ts` runs camera and detector while a screen is shown; `src/ui/ArStage.tsx` is the camera screen around it.
  `src/screens/MatchScreen.tsx` uses the hook with its own HUD.
- Changing the server leaves the room first, so a session token never goes to another server.
- The public server sleeps when nobody plays: create / join waits 75 s for a connection, says after 5 s that the server may be waking up, and can be
  cancelled.
- Texts that change by themselves use `LiveText` (`src/ui/components.tsx`): iOS ignores React Native's live regions, so it announces them.
- The screen stays on while the app is in front (`MainActivity.kt`, `SceneDelegate.swift`): a sleeping phone loses its connection.

## Drawing

Decision and measurements: ADR-0048. `src/draw/` draws over the camera in every frame, without React.

- `GameCanvas.tsx`: a transparent view that never takes touches. It calls a `Painter` once per frame with a canvas, the size in dp and the time, and shows the
  result. `createPainter` makes the paints and texts, `dispose` frees them. An error stops the drawing and goes to `onError`; it never ends the app.
- `skia.ts` and `skiaPackage.ts`: the only files that know the library. Take types and functions from `skia.ts`; add a missing part of the library in `skiaPackage.ts`.
- `testLoad.ts` and `frameStats.ts`: the *Drawing test* of the AR check screen. The frame rate is that of the JS thread; the graphics chip is not measured.
- In a `Painter`: make paints, texts and rectangles once and change them, use paragraphs for names (they find letters of other fonts), free what you make,
  also when `createPainter` fails half-way.
- `dispose()` is not on every native object, although the types and the WebAssembly version have it: a `ParagraphBuilder` does not have it on phones, and the call
  throws there. Before calling it on a new kind of object, look for `installCommon` in its class in the package's `cpp/api` and add it to `drawPixels.test.ts`.
- Licence texts of the library and of everything built into it: `modules/neontag-native/notices/`, packed into both apps. Check them with every new version.
- Tests: `__tests__/helpers/fakeSkia.ts` counts native objects that nobody freed; `helpers/realSkia.ts` draws with the real Skia as WebAssembly, without fonts.

## Match screen

Decisions: ADR-0051 (drawing, HUD, touch), ADR-0052 (online match, sound). Practice and the online match share all parts.

| File | Task |
|---|---|
| `src/screens/PracticeScreen.tsx` | Camera, drawing, HUD and menu together; messages when the camera or the drawing fails |
| `src/screens/MatchScreen.tsx` | The same for an online match, with the detector; the results when it has ended (`match/Results.tsx`) |
| `src/app/useMatch.ts`, `matchSession.ts` | One `MatchEngine` with native ports for as long as the screen is shown. `setRun`: practice stands still without a picture, in the background and in the menu; an online match goes on and only this player's buttons are off (it rests in the background). `GameCanvas` drives the frames; a frame that throws is skipped, after 60 in a row the screen says so |
| `src/app/hudStore.ts` | `MatchHud` for React. `flush()` after each frame; `useHud(hud, select)` renders a part only when its value changed. `select` must not make new objects |
| `src/app/useCamera.ts` | Camera without the detector |
| `src/draw/NativeMatchFx.ts`, `pen.ts` | The graphics. `pen.ts` is the only place that makes paints and texts, with fixed limits. `faded()` needs the place of what it draws: without one the layer is as large as the screen, for each plate. No method may need the canvas outside `beginFrame()` / `endFrame()` |
| `src/screens/match/layout.ts`, `TouchPad.ts` | Places of all HUD parts, and which button a finger is on. Do not give HUD buttons touch handlers of their own (second finger on Android). The view with the handlers has to stay `box-only`: React Native never reports the end of a touch whose innermost view was removed meanwhile. `edgePlaces()`: see "Edge gestures" |
| `src/screens/match/parts.tsx`, `MenuSheet.tsx` | The HUD parts and the menu |
| `src/audio/NativeSfx.ts` | The engine's sounds: silent when muted and in the background. No heartbeat |

Tests: `matchFx.test.ts` (what is drawn in which state, plates within their layer, limits over 10 000 frames), `hud.test.tsx` (places on seven screens, fingers, parts), `practice.test.tsx` and `match.test.tsx` (whole app with the real engine; `helpers/phone.tsx`),
`server.test.ts` (matches against the real server, one with the app's own session in a public place), `sound.test.ts`,
`drawPixels.test.ts` (real Skia).

## Reuse map

`mobile/src/logic/index.ts` is this map in code. App code imports game logic only from there.

| Web module | Native app | Browser API it needs → what the app injects |
|---|---|---|
| `shared/*` | reused | none |
| `client/src/types.ts` | reused | names `HTMLElement` / `HTMLVideoElement` in types only → `types/web-only.d.ts` |
| `net/serverClock.ts` | reused | none |
| `net/Connection.ts` | reused | `WebSocket` → `nativeSocket` (`src/platform/socket.ts`): on Android a socket cannot be closed while it connects; `location` → URL from `src/platform/server.ts` |
| `state/RoomStore.ts`, `roomSession.ts` | reused | `sessionStorage` → `null`; `localStorage` → `createStorage(NeonTagStorage)`; Web Locks → `singleWindowSlotLock` (the app has one window) |
| `state/settings.ts`, `game/signatureStore.ts` | reused | `localStorage` → pass the storage argument **always** (the default is nothing here) |
| `ar/descriptor.ts` | distance, average, blend, swatch reused; the per-pose computation runs in C++ | pixels stay native |
| `ar/Tracker`, `IdentityResolver`, `Calibration`, `BodyModel`, `Viewport`, `frameMath`, `devicePose`, `OneEuro`, `poseGeometry` | reused | none (`Viewport` works in dp instead of CSS px) |
| `game/MatchEngine`, `matchPorts` (the match itself, ADR-0049) | reused by practice and the online match (`src/app/matchSession.ts`) | effects, HUD, sound, haptics, camera, detector, clock → `MatchPorts`; the app passes in its own |
| `ar/movement`, `phoneMotion`, `clockSync`, `game/movementLink`, `whoButton`, `recognitionReport`, `ui/motionConsent` | reused | compass → `MatchPorts.compass`: `services.motion` |
| `game/WeaponState`, `targeting`, `PracticeAuthority`, `bonus*`, `drone*`, `arView`, `pointers`, `hudFormat`, `hudView`, `hudRows` | reused | none (`cameraHelp` has browser texts: write native ones) |
| `ui/errors`, `format`, `routing` | reused | none |
| `ar/VisionPipeline`, `poseEngine`, `vision.worker` | rewritten: `src/vision/NativeVisionPipeline.ts` + native | WebAssembly, WebGL, workers |
| `ar/Camera` | rewritten: `src/vision/NativeCamera.ts` + native | `getUserMedia`, `<video>` |
| `ar/MotionSensor` | rewritten: `src/motion/NativeMotionSensor.ts` + native | `deviceorientation` |
| `fx/easing`, `color`, `palette`, `anchor`, `plate` (health bar, plates apart), `aimState` (crosshair colours and captions) | reused | none |
| `audio/Haptics` | reused | `navigator.vibrate` → `NeonTagHaptics.vibrate` |
| the other `fx/*`, `game/Hud` | rewritten: `src/draw/NativeMatchFx.ts`, `src/screens/match/` | canvas, DOM |
| `audio/names` | reused | none |
| `audio/Sfx` | its sounds as files (`npm run sounds`), played by `NeonTagSound` | WebAudio |
| `game/GameController`, `overlays` | not needed (browser shell) | DOM |
| `ui/screens`, `main.ts`, PWA code | rewritten as React screens / not needed | DOM |

The only web file changed: `net/Connection.ts` has defaults for the close code and reason, which are optional in React Native's type
declarations.

## Vision contract

Contract files: `modules/neontag-native/src/specs/*.ts` and `cpp/neontag_frame.h`. Changing one means changing both platforms,
`src/vision` and `__tests__/helpers/fakeVision.ts`.

**Threads.** `readFrame`, `nowMs`, `getCameraPermission` run on the JS thread: short, thread-safe, never waiting for the
camera or the detector. The other methods arrive in call order on the module's queue and must not block it. Events may be
emitted from any thread.

**Camera.** `startCamera(facing)` resolves when the first frame arrived. Rejection codes: `denied`, `not_found`, `in_use`,
`unsupported`, `unknown`; `cancelled` when a later `startCamera` / `stopCamera` replaced it. Ask for 1280×720 (30 fps);
preview and analysis must show the **same field of view** (same aspect ratio), or bodies and picture drift apart. In the
background, or when the system takes the camera, the native side stops by itself, sends `onCameraState` `interrupted`, and
`running` when frames are back; `failed` + code when it will not come back. Starting again is then up to JS. The first frame
has to arrive within 20 s in the foreground; time in the background does not count. Then the native side opens the camera again
once by itself, with another 20 s, before it gives up (not when another app has the camera). Android prepares CameraX 2 s after the app's start when the permission is there. Android also
notices a camera that silently stops and opens it again; iOS relies on the system's notifications.

**Frames and coordinates** (as `client/src/types.ts`):
- The frame is **upright as displayed** (rotated by the display rotation, also after turning between the two landscape
  directions) and **never mirrored**, for the front camera too. `width` × `height` is its size.
- `setCrop` is a region of that frame. The detector input is the region scaled so that its longest side is at most
  `detectMaxSize`, never enlarged, rounded like `cropGeometry()` in `frameMath.ts`. iOS cuts at whole camera pixels: each frame carries
  the region that was really analysed.
- Landmarks are written **relative to the analysed crop**, `v = min(visibility, presence)` with a missing score counted as
  1, clamped to 0..1. JS maps them to the full frame with the web app's `mapToFullFrame()`.
- `captureMs`: when the picture was taken, on the clock of `nowMs()` (Android `System.nanoTime()`, iOS host clock). A sensor
  timestamp in another clock (`SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME`) has to be converted. `ClockSync` turns it into
  `performance.now()` time.

**Detector.** `loadDetector` loads the bundled `pose_landmarker_{lite,full}.task`, options as in `poseEngine.ts` (`numPoses`,
three confidences 0.5, no masks): GPU first, CPU fallback, one warm-up detection before resolving. A new model replaces the
old one only when ready. `releaseDetector` must work while a detection hangs: abandon that thread and use a new one next
time. A failing detection is rebuilt natively (GPU → CPU, at most 3 times), then `onDetectorError`. iOS refuses GPU work in
the background: a delegate that failed there, also while loading, is tried again with the first picture in the foreground,
outside that count. On Android the module's manifest names the phone's OpenCL library; without it Android 12 and newer hide
it and MediaPipe falls back to OpenGL. A hang is noticed in JS: no frame for 10 s from a running camera restarts the
detector, 3 times a minute at most (ADR-0023).

**One frame at a time, the latest wins.** Nothing queues. While a detection runs, iOS drops camera frames; Android keeps the newest one
waiting, so the next detection starts at once. Use running mode
**VIDEO on an own thread** rather than LIVE_STREAM: the descriptor needs exactly the pixels that were analysed, and a
tracking reset (below) must happen between two frames; the asynchronous mode may drop either.

**Tracking reset.** MediaPipe's tracking state refers to the previous input picture. Feed one blank 64×64 grey frame (value
128) before the next frame when the crop, the input size, the camera or the rotation changed, and after `startDetection`.
Timestamps must rise strictly (`trackingResetNeeded`, `nextTimestamp` in `poseEngine.ts`).

**Results.** Each result goes through `nt_write_frame()` (Kotlin: `FrameWriter.write`) into `ResultSlot`, with the pixels the
detector saw, so the outfit descriptor is computed natively without copying pictures to JS. `ResultSlot` keeps the newest
result and sends `onFrameReady` once until JS called `readFrame`: a busy JS thread skips frames and never builds a queue.
`readFrame` copies into one buffer that JS owns. `generation` (from `startDetection`) lets JS drop results from before a stop.

**Outfit descriptions.** A web player and a native player compare outfits, so the numbers must be equal. `cpp/neontag_frame.cpp`
is one port of `descriptor.ts` for both platforms; `__tests__/nativeFrame.test.ts` compiles it on the development computer
and compares it with `descriptor.ts` on several hundred random poses (tolerance 1e-6, transport is float32). It must be
compiled with `-ffp-contract=off`. Change both files together. `cpp/neontag_outfit.cpp` is the twin of `outfit.ts` (ADR-0061); its 72 bytes must be
identical, also on `client/src/ar/outfit.cases.json`. Layout version 3 (`neontag_frame.h`): after the 56 numbers of a person come the light (float, −1 = unknown), how the person was found, the box (4 floats, 0..1 of the
camera picture, width 0 = none) and these 72 bytes. The header has the numbers of the person detector for the tester report.

**Person detector** (ADR-0062). What to search, how often, whom to look at closer and what becomes of the boxes is `cpp/neontag_finder.cpp`, the twin of `client/src/ar/personFinder.ts` for both platforms; `__tests__/nativeFinder.test.ts` runs
`personFinder.cases.json` and random films through both. Change both files together. Kotlin (`PersonSearch`, `PersonDetector`) and Swift (files of the same names) only run the models and measure time:
- An `ObjectDetector` (always CPU) and a second `PoseLandmarker` for the closer look (the delegate that works for the pose model; the CPU when that fails on the GPU), both in IMAGE mode, on the detector thread between pose model and `nt_write_frame()`. So a picture is in use by one
  thread only, and its clothes are read from the same pixels. `nt_cut()` copies the part of the upright, unmirrored picture, black outside it; the order of the colours stays what it is (Android RGBA, iOS BGRA).
- Loading starts after 5 analysed pictures on a thread of its own, with one trial run, and is handed over between two pictures. The pose model never waits for it.
- File missing, loading or a run fails: no detector any more, and everything is as without it. A finder that breaks while its closer look uses the GPU is loaded once more, for the CPU. On iOS a failure in the background is tried again, 3 times at most. Too slow (`FinderPace`): less often, or off.
- A call that hangs stops the pictures; the watchdog in JS restarts the pose model after 10 s, and the new one does not load the person detector while the old call has not come back (`HangWatch`). A crash inside MediaPipe cannot be caught.

**Preview.** `NeonTagCameraPreview` shows the running camera like CSS `object-fit: cover`, scaled by `zoom` around its centre
(what `Viewport` computes), front camera mirrored. It attaches to the camera session; it does
not start it. It may be mounted before or after `startCamera`.

**Permission.** `granted` / `denied` (asking again is possible) / `blocked` (only the system settings help). On Android only
`requestCameraPermission` can tell `blocked`; `getCameraPermission` says `denied` there.

## Motion contract

Contract file: `modules/neontag-native/src/specs/NativeNeonTagMotion.ts`. Changing it means changing `MotionModule.kt`, `MotionController.swift`, both `MotionSamples`,
`src/motion/NativeMotionSensor.ts` and `__tests__/helpers/fakeMotion.ts`.

- **No events.** The native side keeps the newest 128 readings; JS fetches them with `readSamples` when it needs a pose, all in one call. Nobody has to keep up with the sensor.
- **All methods are synchronous.** Methods without a result would run later on another thread, so a `stop` could overtake the `start` after it.
- **Rotation:** a unit quaternion from the phone (x right, y top, z out of the screen, as held upright) to the world (z up), the frame of `devicePose.ts`. Android: `TYPE_GAME_ROTATION_VECTOR`
  (without gyroscope: `TYPE_ROTATION_VECTOR`), 50 per second. iOS: `CMDeviceMotion.attitude` with `xArbitraryZVertical`, 50 per second.
- **Compass** (kind 1, a second rotation with north as zero): Android `TYPE_ROTATION_VECTOR`, 10 per second. iOS sends none yet, and the privacy page says so.
- **Clock:** the time of the measurement on the clock of `NeonTagVision.nowMs()`. iOS: `CMLogItem.timestamp` is that clock. Android: sensors count sleep (`elapsedRealtimeNanos`) or, on some
  phones, do not; `PoseMath.captureTimeMs` decides, as for camera pictures. `src/vision/clock.ts` turns both into `performance.now()` time and looks every second whether the clocks still
  fit, because one of them can stop while the phone sleeps.
- **Screen angle:** as `screen.orientation.angle`. iOS names its orientations after the home button: `landscapeRight` is 90.
- **Background:** JS stops the sensors (`services.ts`) and starts them anew afterwards.
- **Permission:** neither system asks. The app does (ADR-0050). `permission` is the player's answer, `needsGesture` is always false.

What the match session passes to the engine: `motion: services.motion`, `compass: services.motion`, `clock: services.clock`, `movementRefused: () => motionRefused(services)`.

**To check on real phones** (AR check shows the numbers): turning to the right raises *Turn*, in both landscape directions; *tilt* is about 0 with the camera on the horizon and rises when it
looks up; *roll* is about 0 when held level; *compass* on Android is about 0 to the north.

## Sound

Contract file: `modules/neontag-native/src/specs/NativeNeonTagSound.ts`. `scripts/render-sounds.mjs` lets the web app's `Sfx.ts` play every sound into a file: mono, 16 bit, 32 kHz, 0.7 MB in
all, in `media/sounds/`. Android: `SoundPool`, 12 at once, media volume, no audio focus. iOS: `AVAudioPlayer`, three each for sounds that overlap
(list in `SoundController.swift`) and one for the others, made again when iOS restarts its sound system; session category *ambient*: the silent switch mutes the game, and
music of other apps goes on. A new sound needs its name in `client/src/audio/names.ts` and a new run of the script; `sound.test.ts` notices a missing file, but not an outdated one.

## Edge gestures

Contract file: `modules/neontag-native/src/specs/NativeNeonTagEdges.ts`, decision: ADR-0053. `MatchHudView` hands over the places of FIRE, weapon panel and MENU while nothing covers the HUD. Android:
`EdgesModule.kt` sets them as exclusion rectangles (at most 200 dp per side). iOS: `RCTNeonTagEdges.mm` posts the notification `NeonTagPlayEdges`, which `RootViewController` in `SceneDelegate.swift` listens to: the
name is in both files. On Android the bottom edge cannot be protected.

## Native code layout (`mobile/modules/neontag-native`)

| Path | Content |
|---|---|
| `media/sounds/` | The sound files, for both platforms |
| `src/specs/`, `cpp/neontag_frame.*` | The contract: module interfaces, result layout, outfit descriptor |
| `cpp/neontag_finder.*`, `cpp/neontag_finder_rules.h` | Rules of the person detector and cutting parts out of a picture, for both platforms |
| `android/` | Kotlin: `VisionModule` (JS face), `VisionController`, `CameraSession` + `CameraStatus` (CameraX), `PoseEngine` (detector thread), `PersonSearch` + `PersonDetector` (people whom the pose model misses), `FrameGeometry` + `resample.cpp` (rotate, crop, scale in one pass), `CameraPreviewView`, `storage/`, `haptics/`, `motion/`, `sound/`, `edges/`; unit tests in `src/test` |
| `ios/*.swift`, `ios/*.mm` | Swift / Objective-C++ that needs Apple's frameworks: `VisionController`, `CameraSession`, `PoseDetector`, `PersonDetector`, `PixelBuffers`, `CameraPreviewView`, `MotionController`, `SoundController`, module faces |
| `ios/Logic/`, `ios/Tests/` | Swift without Apple frameworks and its XCTest tests, run by `swift test` (`Package.swift`) on macOS or Linux |

New source folders below `ios/` must be added to `NeonTagNative.podspec`.

## Build notes

Commands and tools are in `mobile/README.md`; CI is `.github/workflows/mobile.yml`: JavaScript checks, Android tests + lint + debug APK, iOS
`swift test` + unsigned simulator build.

**Network.** Gradle needs `dl.google.com`, Maven Central and `repo.reactnative.dev`: Maven Central only redirects to the last
one for `react-android` 0.89.1, so turning React Native's mirror setting off does not help. CocoaPods needs
`cdn.cocoapods.org` and the hosts it redirects to. Where one is blocked, the build stops when it resolves dependencies.

Generated files (`build/`, `Pods/`, `ios/models/`, `.cxx/`) are git-ignored.

## State of the checks (2026-12-23)

**Person detector (2027-01-02):** the C++ agrees with the web rules. Android: the Kotlin of the vision code except the two React Native faces was compiled against the real MediaPipe 1.4.0 and CameraX 1.7.0 classes with the cached compiler, and its unit
tests passed on the computer, again after the changes of the review (38 tests; `swift test` 53). iOS: the logic passes `swift test`; the MediaPipe part was type-checked against stand-ins written from the headers of MediaPipe 1.0.1. **Not done:** Gradle, Xcode, CocoaPods, a run of the
detector through either native library, any phone.

Built and checked in a cloud session without a Mac, a phone or hardware emulation:

- **Android, arm64-v8a:** debug and release APKs build, 29 Kotlin unit tests pass, lint reports no errors. The release APK is unsigned
  without signing properties and is 67 MB; the debug APK is 94 MB with its JavaScript. All native libraries are 16 KB page aligned.
- These builds compiled **React Native from source**, because `repo.reactnative.dev` was blocked. The normal build with prebuilt
  libraries passed in CI on 2026-12-23.
- **Android 9 emulator in software mode (x86_64):** Home and Lobby work against a local server (the look before ADR-0054). The camera permission dialog appears and the emulated camera shows in AR check. MediaPipe loaded both models on the CPU, but was too
  slow there to deliver a result before the 10 s watchdog stopped it. **No pose has been detected on a device yet.**
- **The same emulator on 2026-12-30** (debug build, JavaScript included, React Native from source, x86_64, a photo of a person as the camera picture): Home, the lobby with up to 4 players and its QR code, joining
  by code, Practice with gun, drones and hits. A muzzle flash or bolt lives shorter than one frame there (about 1 s), so for those pictures **the clock of the effects was slowed by a test patch**; the drawing was the app's
  own. With **a second patch that replaced the detector by a fixed body pose**, a whole match against a scripted opponent on a local server ran: names, shots, hits confirmed by the server, a kill, the own death and
  return, results. No JavaScript error in the log. This says nothing about speed, person detection, sound or vibration.
- Two things seen on that very slow emulator are **not explained**: a white screen on AR check after tapping the developer warning bar,
  and, after another start, a Home screen that did not react to two taps while the system reported pause and redraw timeouts.
- **iOS:** the Swift logic passes 32 tests on Linux; the rest was only type-checked against hand-written stand-ins for Apple's frameworks. The first
  Xcode build, unsigned for the simulator, passed in CI on 2026-12-23 (pull request #78); the app has not run on an iPhone.
  Release builds for TestFlight: `.github/workflows/testflight.yml`, [`docs/testflight.md`](../testflight.md).

- **Drawing library (2026-12-29, ADR-0048):** the release APK with it builds here for both ARM types against React Native built from source, and `pod install` works.
  The iOS build and every run on a phone are open.

## Known gaps

- The outfit scan works with the phone upright on the web (ADR-0038). The native app is locked to landscape; the scan screen needs a
  way to allow portrait. The vision contract already covers it: frames follow the display rotation and each frame carries its size.
- iOS uses MediaPipe 1.0.1 (newest on CocoaPods), Android and web 1.4.0; the model files are the same.
- iOS does not notice a camera that reports "running" but sends no pictures and no error; JS then restarts the detector instead.
- If a graphics driver crashes the whole process while the detector loads, the app would crash again each time a camera screen opens.
- If a phone offers no common 16:9 size for both camera streams, picture and detection could show different parts of the scene (logged).
