# ADR-0041: Own native vision module, and the web app's logic imported unchanged
- Status: Accepted
- Date: 2026-12-23
- Decided by: engineering (#67)

## Context
Tracking, identity, outfit scan and aiming depend on exact conventions: landmarks of the un-mirrored full frame,
`v = min(visibility, presence)`, capture times on the `performance.now()` clock, and an outfit descriptor (ADR-0036) that a web
player and a native player compare with each other. Detection must not block drawing, and pictures must not cross into JavaScript.

## Decision
- **One in-repo native library**, `mobile/modules/neontag-native`: Kotlin with CameraX on Android, Swift with AVFoundation on iOS,
  MediaPipe Tasks (PoseLandmarker) on both, with the same model files as the web app. It is linked like an npm package.
- **The same contract as the web:** `NativeVisionPipeline` implements `VisionPipelineApi` and delivers `DetectionFrame`
  (`client/src/types.ts`), so `Tracker`, `Calibration` and `IdentityResolver` run unchanged.
- **Results cross in one reused buffer** of at most 6 KB, landmarks and descriptors only. JS is signalled once and reads the newest
  result; a slow JS thread skips results and never builds a queue. Pictures stay native.
- **The descriptor is computed natively by one C++ file for both platforms**, a port of `descriptor.ts`. A golden test compiles it
  and compares it with `descriptor.ts` on several hundred random poses (tolerance 1e-6). The two files change together.
- MediaPipe runs in **VIDEO mode on an own thread**: the descriptor needs exactly the pixels that were analysed, and a tracking
  reset has to happen between two frames. The live-stream mode may drop either.
- **Reused modules are listed in one file**, `mobile/src/logic/index.ts`. They are type-checked again without the DOM library. A
  browser API is passed in from outside; a web file is changed only when that is impossible (so far: one line in `net/Connection.ts`).
- On Android, MediaPipe's usage reports to Google are switched off (its transport service is removed from the manifest).

## Alternatives considered
- **VisionCamera with a frame-processor plugin:** a large dependency whose releases must fit every React Native version, and the pose,
  crop and descriptor code would still be ours.
- **ML Kit pose detection:** follows one person only.
- **Pixel windows to JS for the descriptor:** no second implementation, but copies for every person and frame, on the thread that also
  runs the game.
- **A shared npm package for the logic:** clean borders, but moving the files would touch the whole web app. Possible later.
- **Copying the logic:** the copies would drift apart.

## Consequences
- Two implementations of the contract, Kotlin and Swift, must stay equal; the contract is in `docs/design/native-app.md`.
- iOS gets MediaPipe 1.0.1, the newest on CocoaPods, which Google has marked as deprecated in favour of Swift Package Manager.
  Android and web use 1.4.0. Moving is a follow-up.
- Web and native scale pictures with different code, so descriptors of the same person differ slightly although the formula is
  equal. How much, and whether the identity thresholds hold, must be measured on real phones.
