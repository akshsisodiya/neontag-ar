# Module report: Vision (client/src/ar)

Final report returned by the module engineer at the end of the build (archived verbatim). Screenshot and scratch paths under /tmp refer to the build sandbox and no longer exist. The code and SPEC.md are the source of truth if they disagree.

## Summary

The vision module from SPEC §5 is finished in client/src/ar plus the dev harness client/dev/vision.html and vision.ts. It covers camera, pose detection, outfit descriptors, smoothing and tracking, identity, screen mapping, body hit shapes and calibration. Every export the SPEC names is present. Unit tests pass (10 files, 148 tests), the whole project typechecks cleanly, and all four required browser checks pass on both the dev server and a production build.

How it is put together:
- **Pose engine (poseEngine.ts).** One MediaPipe PoseLandmarker wrapper, shared by the worker and the main-thread fallback. It downloads the WASM file and the model itself, so progress is real, and checks them: an HTML page served instead of the model is rejected with "run npm run assets". It tries the GPU first and falls back to the CPU. On software WebGL (SwiftShader, llvmpipe) the default 'auto' setting goes straight to CPU, because GPU is about 5x slower there. It warms up on a blank frame, and if detection fails it rebuilds itself on the CPU and retries. The outfit descriptor is computed on the same pixels, using landmarks relative to the analysed crop, and only then are landmarks mapped to full-frame coordinates (x = crop.x + x'·crop.w).
- **Worker and fallback.** vision.worker.ts handles messages strictly one at a time. If the worker cannot be created or started, the pipeline falls back to the main thread (mainThreadBackend.ts, a separate chunk that is only downloaded when needed).
- **VisionPipeline.ts.** One reusable canvas; the crop is scaled down to at most detectMaxSize. Each frame goes to the worker as a transferred ImageBitmap, with exactly one frame in flight. It uses requestVideoFrameCallback when available and falls back to requestAnimationFrame if that never fires. Timestamps strictly increase. init() can be called repeatedly and can be retried after a failure. The 45 s timeout only fires when no progress at all has been reported for 45 s. setModel() keeps the old model running until the new one is ready, failed frames back off, and a crashed worker is replaced.

Fixes and changes made in this session:
1. **Camera adds `resizeMode: {ideal: 'none'}`.** Without it, Chrome cuts a 720x1280 portrait camera down to 720x720 (head and legs missing).
2. **MediaPipe tracking is reset when the crop changes.** One blank-frame inference per change. Without it, zooming in or out gave about 5 frames of displaced landmarks or a duplicate person.
3. **Second model load in the same worker now works.** MediaPipe clears `self.ModuleFactory` after the first load; it is now restored, so switching lite to full and back works.
4. **MediaPipe's "INFO: Created TensorFlow Lite XNNPACK delegate" line is now logged as info, not as an error.** console.error is swapped only while the model is being created.
5. **No pointless main-thread retry for missing or unreachable files.** Download and file-check failures, and downloads that stall for 45 s, are reported once instead of being retried on the main thread (which would double the wait).
6. **IdentityResolver's "beats the runner-up" check considers swaps.** The margin is the evidence that would be lost by the best alternative assignment, including moving the other track out of the way.
7. **New tests:** IdentityResolver (24), Calibration, frameMath, visionProtocol.

## Files

- client/src/ar/Camera.ts
- client/src/ar/VisionPipeline.ts
- client/src/ar/vision.worker.ts
- client/src/ar/mainThreadBackend.ts
- client/src/ar/poseEngine.ts
- client/src/ar/visionProtocol.ts
- client/src/ar/visionProtocol.test.ts
- client/src/ar/frameMath.ts
- client/src/ar/frameMath.test.ts
- client/src/ar/descriptor.ts
- client/src/ar/descriptor.test.ts
- client/src/ar/OneEuro.ts
- client/src/ar/OneEuro.test.ts
- client/src/ar/Tracker.ts
- client/src/ar/Tracker.test.ts
- client/src/ar/Hungarian.ts
- client/src/ar/Hungarian.test.ts
- client/src/ar/IdentityResolver.ts
- client/src/ar/IdentityResolver.test.ts
- client/src/ar/Viewport.ts
- client/src/ar/Viewport.test.ts
- client/src/ar/BodyModel.ts
- client/src/ar/BodyModel.test.ts
- client/src/ar/Calibration.ts
- client/src/ar/Calibration.test.ts
- client/src/ar/poseGeometry.ts
- client/src/ar/test-helpers.ts
- client/dev/vision.html
- client/dev/vision.ts

## Tests

- `npx vitest run client/src/ar`: 10 test files passed, 148 of 148 tests passed (about 0.8 s).
- `npx tsc -p tsconfig.json --noEmit`: no output, 0 errors, for the whole project (so none in client/src/ar or client/dev/vision.*). Rerun after every edit, including the final ones.
- Production build: `npx vite build` with a scratch config whose input is client/dev/vision.html and whose outDir is /tmp/claude-0/s/732397977369/scratchpad/vision/dist. Built in about 0.4–0.9 s:
  - worker chunk: assets/vision.worker-*.js, 166 KB
  - main entry: 48 KB, with no MediaPipe in it
  - lazy main-thread fallback chunk: 161 KB
  - the worker URL is rewritten to `new URL('/assets/vision.worker-…js', import.meta.url)`
- No build output was left in the project.

## Verification

Setup: Playwright Chromium with the fake camera (`--use-file-for-fake-video-capture`), deviceScaleFactor 1, served by the dev server on port 5181 and also by a static server over the production build. The browser renders WebGL in software (SwiftShader), so the 'auto' delegate picks CPU. Unless noted, results are `delegate CPU, inWorker true, model lite` and init takes about 0.8–1.2 s.

**(1) duo_landscape, 1280x720 viewport: passes.**
- Exactly 2 tracks with ids 1 and 2.
- From the first track onward, every render frame had exactly {1,2}: 373 frames on dev and 349 and 411 frames on the build, with no gaps.
- The skeleton is 3–7 px off the reference landmarks (mean, video px).
- 8–10 detection fps, inference 86–109 ms, latency 95–118 ms.
- Swatches: left #141414, right #d92f2b.
- I looked at shots/1-duo.png and build-1-duo.png: skeletons and body shapes sit on both people.

**(2) Identity: passes.**
- Signatures came from solo_portrait (swatch #141414) and solo_red_portrait (#d9302b), each scanned with 1 track.
- On the duo: left track → black at 100%, right track → red at 100%.
- Distances: left person black 0.029 / red 0.50; right person black 0.51 / red 0.062–0.067.
- With only the red candidate present: left → red at 0.30 (distance 0.50 is under the SPEC's 0.6 threshold), right → red at 0.90–0.91.
- I looked at shots/2-identity.png: labels "#1 BLACK 100%" and "#2 RED 100%".

**(3) solo_portrait, 390x844 viewport: passes.**
- Video arrives at 720x1280 (it was 720x720 before the resizeMode fix).
- 1 track. A hit test at the screen centre returns zone torso, distance 0, u≈0, v 1.39.
- 4.5–7.5 px mean off the reference.
- 14–15 fps, inference 58–64 ms.
- I looked at shots/3-solo.png: shapes cover the person, and "TORSO" shows at the crosshair.

**(4) zoom=2 and crop=1: passes.**
- On solo_portrait: crop {0.295, 0.25, 0.411, 0.5}, 1 track, centre hit torso. Against the full-frame reference, shoulders are 2–9 px off and hips/knees 10–17 px. The nose is outside the crop and is extrapolated, 24–32 px off.
- Looking at shots/4-zoom2-crop.png, the torso, arms and legs line up with the person.
- Far-person fixture (scratch far_person.y4m), 1280x720:
  - at 1x the person is too small to detect
  - at 2x: 1.2 px mean error, first cropped frame already correct
  - at 3x: 0.9 px
  - inference about 60 ms
  - screenshot: shots/zoom2-far-1280x720.png
- Duo zoomed 1 → 1.5 → 1 → 1.8 → 1: ids stayed 1,2, raw landmarks were continuous across every crop change, no duplicates. shots/zoom18-duo.png lines up.

**Other checks:**
- `?thread=main`: inWorker false, 2 tracks, 9–10 fps, 89–94 ms.
- Worker script blocked: falls back to the main thread automatically (dev and build).
- `?delegate=gpu`: GPU delegate in the worker works, but takes 488 ms on SwiftShader (2 fps).
- setModel('full') then back to 'lite' in the worker: each switch takes 0.5–1 s; full model runs at 122–129 ms.
- Model returns 404, or HTML: a single clear error in about 0.25 s, e.g. "Pose detection could not start (in a worker: could not download the pose model: HTTP 404 for …)".
- Model request that never answers: "download stalled (no progress for 45 s while "Loading pose model")" after 45.2 s, with no main-thread retry.
- `?facing=user`: mirrored video and overlay line up (shots/mirror-user.png).
- requestVideoFrameCallback removed: the requestAnimationFrame fallback runs at 9.9 fps.
- Camera flip in both directions: detection keeps going.
- No page errors or console.error output in any of these runs.

All screenshots are in /tmp/claude-0/s/732397977369/scratchpad/vision/shots/ (for example /tmp/claude-0/s/732397977369/scratchpad/vision/shots/1-duo.png); build runs are the build-*.png files. Both servers I started (Vite on 5181, process group 2947, and the static server on 5191, PID 9444) are stopped, and no browsers are left running.

## Integration notes

**Imports:** `Camera, CameraError` from ar/Camera; `VisionPipeline` from ar/VisionPipeline; `Tracker` from ar/Tracker; `IdentityResolver` from ar/IdentityResolver; `Viewport` from ar/Viewport; `buildBody, hitTestBody, anchorToScreen, screenToAnchor` from ar/BodyModel; `Calibration` from ar/Calibration; `descriptorSwatch` from ar/descriptor; `FULL_FRAME` from types.

**Setup:**
1. `const camera = new Camera(videoEl?)`. Style `camera.video` full screen with `object-fit: cover` and `transform-origin: center`.
2. `const pipeline = new VisionPipeline({ model: 'lite' })`. Optional settings: `maxPoses` 4, `detectMaxSize` 640, `delegate` 'auto'|'GPU'|'CPU', `thread` 'auto'|'worker'|'main', `initTimeoutMs` 45000.
3. Call `pipeline.init((stage, fraction) => …)` early, for example in the lobby. Stages are 'Loading AI runtime', 'Loading pose model', 'Warming up', with fraction from 0 to 1. It resolves to `{delegate, inWorker, model}`. On failure the error message is readable by users; calling `init()` again retries. `pipeline.initResult`, `pipeline.lastError` and `pipeline.stats` (fps, inferenceMs, latencyMs) are available for debug views.
4. From a user gesture: `await camera.start('environment')` (throws `CameraError` with `.code`), then `pipeline.start(camera.video)`. If start() is called before init has finished, frames begin flowing once it is ready.
5. Subscribe once: `pipeline.onFrame(f => tracker.update(f))`.

**Per render frame (requestAnimationFrame):**
```ts
const now = performance.now();
viewport.configure({ screenW, screenH, videoW: camera.videoWidth, videoH: camera.videoHeight, zoom, mirror: camera.facing === 'user' });
video.style.transform = `scale(${zoom})${mirror ? ' scaleX(-1)' : ''}`;
pipeline.setCrop(zoom > 1 ? viewport.visibleCrop() : FULL_FRAME);
const tracks = tracker.tracks(now);
identity.update(tracks, candidates, now);   // candidates = OTHER players {playerId, signature}; mutates track.identity
for (const t of tracks) {
  const body = buildBody(t.landmarks, viewport);
  if (!body) continue;
  // draw with t.alpha; nameplate at body.headTop
}
// Shot: hitTestBody(body, {x: screenW/2, y: screenH/2}, tolerancePx) on every body, keep the smallest distance.
// The returned BodyHit has zone and anchor {u, v}: send the anchor; draw remote hits with anchorToScreen(body, anchor).
```

**Coordinate spaces:**
- `track.landmarks` and DetectionFrame poses are normalized full-frame camera coordinates. They are never mirrored and never relative to the crop.
- BodyShapes and hits are in screen CSS px, after zoom and mirroring. Do not mirror landmarks yourself; set `mirror: true` in the viewport and apply CSS `scaleX(-1)` to the video.

**Zoom and crop:**
- Calling setCrop with an unchanged crop every frame costs nothing.
- Every actual crop change resets MediaPipe's tracking and costs one small extra inference. Use discrete zoom steps, or update the crop only once the zoom settles.
- Cropping is what lets far players be detected: undetectable at 1x, about 1 px accurate at 2x and 3x.
- A near person whose head falls outside the zoomed region may not be detected.

**Calibration (front camera):**
```ts
await camera.start('user'); pipeline.start(camera.video);
const cal = new Calibration();
const off = cal.onProgress(p => …);   // p: {status, fraction, pose}; pose landmarks map through a mirror:true viewport
cal.start(pipeline);
const { signature, swatch, quality, samples } = await cal.result();
```
- `cal.stop()` cancels, and a pending `result()` rejects with an Error whose name is 'AbortError'.
- `cal.start()` again retries.
- The pipeline must be running while calibrating.

**Tracker and identity:**
- Track ids are unique for the tracker's lifetime; `reset()` keeps counting up.
- The tracker resets itself when the frame size changes (camera switch).
- Calling identity.update every render frame is fine: evidence only moves when a track has received a new detection.
- A changed signature automatically resets that player's evidence.
- Treat confidence ≤ 0.4 as uncertain in the UI. With a single candidate, the SPEC rule gives 0.3 even to a clearly different outfit.

**Lifecycle:** `pipeline.stop()` pauses and keeps the model; `pipeline.dispose()` terminates the worker; `camera.stop()` releases the camera. On iOS, the track's 'ended' event sets `camera.active` to false, so restart it from a user gesture.

**Harness:** `/dev/vision.html?facing=user|environment&model=lite|full&zoom=1..3&crop=1&delegate=auto|gpu|cpu&thread=auto|worker|main&raw=1`. For end-to-end tests, `window.__vision` exposes `initResult, initError, cameraError, tracks(), stats(), scan(), setCandidates(list), distances(), history(n), hitTest(x?, y?), lastFrame(), rawHistory(n), setZoom(z), setModel(m)`.

**Logs:** MediaPipe writes harmless warnings via console.warn ("Feedback manager requires a model with a single signature", "Using NORM_RECT without IMAGE_DIMENSIONS", "OpenGL error checking is disabled"). End-to-end tests should not fail on console.warn; console.error stays clean.

## Issues and limitations

- SPEC §5.1 deviation: Camera adds `resizeMode: { ideal: 'none' }` to the getUserMedia video constraints. Without it, Chrome cuts a 720x1280 portrait camera down to a 720x720 centre square because of the ideal 1280x720 request, losing head and legs. It is an ideal-only constraint and browsers without support ignore it. The TS DOM lib lacks the field, so a local interface is used.
- Default delegate 'auto' skips GPU when the WebGL renderer is software (SwiftShader, llvmpipe), because GPU measured 488 ms per frame versus about 95 ms on CPU there. The SPEC's plain GPU-then-CPU order is available with `delegate: 'GPU'`.
- IdentityResolver refines SPEC §5.5's 'beats the runner-up by ≥ 0.03' check: the margin is the evidence lost by the best alternative assignment, including moving the other track out of the way. It matches the SPEC in the simple case and avoids a stalemate when the runner-up candidate is held by another track.
- Calibration measures shoulder width in units of the frame's shorter side, so portrait and landscape frames behave the same; the SPEC does not say which unit. A frame whose descriptor is null while shoulders are visible counts as too_close.
- Zoomed crops: MediaPipe's person detector keys on the face, so a near person whose head is outside the zoomed region may not be detected. Each crop change resets MediaPipe tracking (needed; otherwise there are about 5 frames of displaced landmarks or a duplicate person). Prefer discrete zoom steps.
- The SPEC's single-candidate rule (distance < 0.6) assigns the black-shirt person to the red player at confidence 0.30, since their distance is 0.50. The UI should treat low confidence as uncertain.
- Not verified on real devices: only headless Chromium with software WebGL was available. On Safari 16, MediaPipe needs a DOM canvas inside the worker, so it should fall back to the main thread automatically; that fallback is tested here only by blocking the worker script. Speed on a phone GPU was not measured.
- Not my file: client/index.html (app module) does not exist yet, so Vite's dependency scan fails ('failed to resolve rolldownOptions.input value: client/index.html'). Dependencies are then optimized at runtime and the first dev page load may reload once. The production build input is client/index.html, which is why I built the harness with a scratch config.
- Vite 8 refuses to start a second dev server for the same project; extra instances need `--bypass-lock`.
- In the production build, the MediaPipe library appears in both the worker chunk (166 KB) and the main-thread fallback chunk (161 KB). The fallback chunk is only downloaded when the fallback is used; the main entry has no MediaPipe in it.

