# ADR-0003: On-device pose detection with MediaPipe in a module worker
- Status: Accepted
- Date: 2026-12-17
- Decided by: engineering (validated by a spike on 2026-12-17)

## Context
The game must find people in the phone camera image and know where their head, torso and limbs are, to place
nameplates above heads and detect hits per body zone. No markers, no depth sensors, mobile browsers only.

## Decision
- `@mediapipe/tasks-vision` PoseLandmarker (33 body landmarks, up to 4 people, VIDEO mode). The lite model is
  the default; the full model is a setting.
- Model and WASM are self-hosted (`client/public/models`, `client/public/mediapipe/wasm`, fetched by
  `scripts/fetch-assets.mjs`) — no third-party CDN at runtime; the service worker caches them.
- Runs in a **module Web Worker** loaded with `FilesetResolver.forVisionTasks(absoluteUrl, true)` (ES-module
  loader; the classic loader fails in module workers). Main-thread fallback when the worker cannot start.
- Frames: the video (or the zoomed crop) is drawn to a canvas ≤ 640 px, turned into an `ImageBitmap` and
  transferred; exactly one frame in flight; strictly increasing timestamps.
- Delegate `'auto'`: GPU first, CPU fallback; CPU directly on software WebGL (ADR-0010).
- Scope zoom crops frames manually (PoseLandmarker has no region-of-interest support) and resets MediaPipe
  tracking when the crop changes.
- The outfit colour descriptor (ADR-0004) is computed in the worker from the same pixels.

## Alternatives considered
- TensorFlow.js pose models: similar capability; MediaPipe Tasks was verified working in a module worker in
  the spike and provides per-landmark visibility.
- Person bounding-box detectors: no body parts, so no head placement or hit zones.
- Server-side detection: video upload latency, bandwidth and privacy costs.
- WebXR / ARCore / ARKit: not available to a cross-platform PWA (ADR-0001).

## Consequences
- About 10 MB first download per device (model + compressed WASM), then cached.
- Measured in headless Chromium on CPU: 8–15 detections/s (60–110 ms per frame); phone GPUs should be faster
  (not yet measured on devices).
- 2D only: no distance or occlusion information; people must be reasonably visible (the detector keys on the
  face, so heads cut off by a zoomed crop may not be detected).
- Camera frames never leave the device.
