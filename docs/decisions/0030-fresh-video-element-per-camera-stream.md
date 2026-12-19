# ADR-0030: A fresh `<video>` element for every camera stream
- Status: Accepted
- Date: 2026-12-19
- Decided by: engineering (bug #49)
- Changes: SPEC §5.1 and `CameraController.video` (`client/src/types.ts`): the camera element is no longer stable
  for the app's lifetime.

## Context
Issue #49: in an iPhone Safari tab the camera view is sometimes small, centred, with black borders when a game
starts — typically not the first one after a page load. The app had one `Camera` with one `<video>` for its whole
lifetime: every game, practice run, outfit scan and camera restart (after the app returned from the background,
or the 2 s health check) set `srcObject = null` and then gave the next `getUserMedia` stream to the same element.
WebKit has a reported regression (bug 330932, Safari 27) that paints a camera preview at ~56 % size, centred, when
a second stream is assigned to a `<video>` that already had one: the element keeps its full size, only the
picture shrinks (≈ 720/1280, a landscape buffer fitted and then rotated). Related reports: object-fit `cover`
painted as `contain` for the first frames of a stream (WebKit 275210, Apple forum thread 707247). The diagnosis
reproduced the lifecycle in Chromium (same element, second stream) and confirmed that every box the app controls
(stage, video, overlay canvas, viewport mapping) stays full-screen; the paint bug itself can only be seen on an
iPhone. Details: the bug #49 thread.

## Decision
- `Camera.start()` never gives a stream to an element that had one: after releasing the old stream it creates a
  fresh `<video>` (playsinline / muted / autoplay attributes, same `className` and inline style — the zoom /
  mirror transform), puts it in the old element's place (`replaceWith`) when that is in the DOM, then attaches the
  new stream. An element that never received a stream (a failed start) is kept.
- `Camera.video` becomes a getter; `CameraController.video` is documented as not stable. GameController and
  CalibrateScreen append `camera.video` on mount and read it again on every use; GameController resets its cached
  transform after each successful start so zoom / mirror are written onto the new element, and `maybeRun()` hands
  the new element to `VisionPipeline.start()`, which restarts its frame loop for a different element.
- Cheap safeguards against related WebKit paint issues: on `loadeddata` and the video `resize` event the element
  sets an inline `object-fit: fill` for one animation frame, so the stylesheet's `cover` is re-applied (the known
  workaround); the home screen's floor grid (`body::before`) is no longer wider than the viewport (it was
  `left/right: -50%`; now viewport-wide with `scaleX(2)`, same look), so it cannot widen the page and let iOS zoom
  it out.

## Alternatives considered
- **A new element per screen mount** (`Camera.resetElement()` in each screen's mount): does not cover the
  restarts inside one screen (foreground return, health check, selfie/back switch in the outfit scan).
- **Draw the camera frame into a canvas** instead of showing the `<video>`: the app would control the fit fully,
  but it costs a full-screen draw per frame and is a larger change; revisit only if the iPhone check shows the
  picture still shrinking.
- **Keep the element, only toggle object-fit**: does not address the second-stream bug, which is the matching one.

## Consequences
- Code must not hold on to `camera.video` across a `start()`; listeners on the element are lost with it (none
  outside `Camera` exist).
- One extra element per camera start; the old one is detached and garbage-collected.
- During a restart the pipeline briefly points at the old, detached element (no frames) until `maybeRun()` moves
  it; no detections are lost that the restart did not already lose.
- The `object-fit` nudge shows at most one frame stretched to the element (`fill`) when a stream starts or
  rotates; on a phone the stream and the screen have nearly the same aspect, so it is not noticeable.
- Not verifiable without an iPhone: the owner checks in a Safari tab (practice / online several times in a row,
  outfit scan in between, background and return) that the picture always fills the screen.
- Tests: `client/src/ar/Camera.test.ts` (fresh element per stream, DOM place / class / style kept, failed start
  keeps the element); `e2e/camera.spec.ts` (a `srcObject` hook fails on any second stream for one element through
  outfit scan → practice → exit → practice → background restart → health-check restart; the video is the only
  one, in the stage, `object-fit: cover`, filling the screen, and detection runs on it).
