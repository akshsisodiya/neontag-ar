# ADR-0023: Vision pipeline: frame deadline, crash budget per time window, failures reported to the UI
- Status: Accepted
- Date: 2026-12-18
- Decided by: engineering (review + fix pass, findings VIS-2, VIS-3, VIS-4, VIS-5, VIS-6)

## Context
- One frame is analysed at a time. A frame whose analysis never settled (a hung detector rebuild, a GPU driver
  spinning inside WASM) stopped detection for the rest of the page's life, with no error shown.
- A crashed worker was replaced at most 3 times per app lifetime (the pipeline is an app-wide singleton); after
  that detection stopped silently while the game still looked healthy.
- MediaPipe's tracking state was dropped only when the analysed crop changed, not after a rotation (new input
  size) or a camera flip / restart (new scene), which briefly produced displaced or duplicated people.
- The outfit scan counted MediaPipe's near-duplicate poses of the scanned person as "multiple people".
- Every detection frame read back the whole frame (~0.9 MB `getImageData`) to sample a few hundred pixels.

## Decision
- Frame deadline: `max(10 s, 20 × smoothed inference time)`. On expiry the request is abandoned and the backend
  is treated as dead (disposed — terminating the worker — and re-initialised).
- Recovery budget: at most 3 backend replacements per 60 s (sliding window). Beyond that, and when a restart
  fails, `VisionPipelineApi.onError(cb)` (new contract member) fires; the game and outfit-scan screens show
  their "AR could not start" overlay, whose Retry calls `init()` again with a fresh budget.
- Tracking reset: `PoseEngine` drops MediaPipe tracking (one blank frame) when the crop, the detector input
  size or the scene changes; the pipeline flags the first frame after `start()` and any frame whose video
  `srcObject` or size changed (`resetTracking` in the frame message).
- `suppressNearDuplicates` (poseGeometry.ts) is shared by the Tracker and the outfit scan.
- Descriptor pixels: only the union rectangle of the regions the descriptors sample is read back
  (`descriptorSampleBounds`; `EngineInput.readPixels(rect)` returns a window `ImageDataLike`).

## Alternatives considered
- Resetting the crash counter after N healthy frames: equivalent in practice; the time window is simpler.
- A shorter frame deadline: the first frames on a slow GPU can legitimately take seconds.

## Consequences
- Detection recovers from hangs within ~10 s and from occasional crashes indefinitely; a crash loop is visible
  to the player with a Retry button instead of a silently dead AR view.
- One extra blank inference per rotation / camera flip / start.
