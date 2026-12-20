# ADR-0031: Practice drones locked to the room with device orientation, moving on screen without it
- Status: Accepted
- Date: 2026-12-19
- Decided by: engineering (owner request, issue #50)
- Changes: SPEC §5.10 (new), §6, §7.3; contracts in `client/src/types.ts` (`RenderTarget.drone`, `DroneVisual`,
  `ScreenPointer`, `HudRenderState.pointers`, `MotionSensorApi` / `MotionState` / `MotionPermission`,
  `AppContext.motion`); `GameDebugState` (practice fields); `PracticeAuthority` (virtual dummies).
- See also: ADR-0034 (bonus targets reuse the world-locked placement online and in practice).

## Context
Practice mode only had targets when the camera saw a person: every track became a training dummy. A player alone
in an empty room saw a crosshair and nothing to shoot (issue #50; it is also the likely explanation of an iPhone
report of "only the crosshair, no targets" in practice). The owner asked for virtual practice targets that stay in
place in the room as the phone turns, with a fallback when the motion sensors are not available, and with the same
hits, health, effects and sounds as the dummies.

Constraints: iOS Safari asks for motion-sensor access only from inside a user gesture
(`DeviceOrientationEvent.requestPermission()`), WebXR is not available on iOS Safari, the mobile performance rules
(no per-frame allocation, no `shadowBlur`, DPR ≤ 2) apply, and the camera field of view is not reported by any web
API.

## Decision
1. **Drones are virtual dummies with synthetic bodies.** `PracticeAuthority.addVirtual()` registers each drone
   (`drone-<n>`, "DRONE n", 60 HP, orange `#FF7A1A`) next to the person dummies: same damage table, shot-rate
   bucket, kill, 3 s respawn and statistics; virtual dummies are never bound to tracks or forgotten. Each frame the
   game projects every drone to the screen and builds a `BodyShapes` for it (`game/droneBody.ts`: core = `head`,
   hull = `torso`, four rotor arms = `limb`), appended to the same target list as people. Aiming, aim assist,
   zoom-aware hit testing, shot claims, hit markers, damage numbers, nameplates, the kill de-rez, kill feed, sounds
   and haptics are therefore the existing code paths. Real people keep working as dummies; a respawning drone
   avoids a position over a person in view.
2. **World lock with the relative `deviceorientation` stream** (`ar/MotionSensor.ts`, `ar/devicePose.ts`).
   α/β/γ become a device rotation `R = Rz(α)·Rx(β)·Ry(γ)` kept as a quaternion (β ≈ 90°, the upright AR pose, is
   the Euler singularity; only quaternions are interpolated). The back camera looks along device −z; the screen
   axes follow `screen.orientation.angle` (`window.orientation` on older iOS). Samples sit in a preallocated ring
   buffer and the game reads the pose 50 ms in the past (the camera image lags the sensor). The relative stream is
   preferred (smooth, no magnetic jumps indoors); `deviceorientationabsolute` is used only when the relative events
   have no α.
3. **Pinhole projection with an estimated field of view**: focal length = half the camera frame's long side /
   tan(fov / 2) × `Viewport.pxPerVideoPx` (object-fit cover scale × scope zoom, so zoom is included). Defaults
   69° (iPhone) / 68° (others) along the long side; overridable with `?fov=` and
   `window.__neontag.setPracticeFov(deg)` for tuning on real phones.
4. **Sensor state from events, not from the permission answer.** Desktop Chromium also has `requestPermission()`
   (it answers 'denied' or 'prompt' and delivers no usable events), so: active = ≥ 3 valid samples; no valid
   sample within 1.2 s, or a stall → fallback; a later valid sample switches to world mode again. Browsers may send
   `deviceorientation` only when an angle changes (Chromium: by ≥ 0.1°), so a phone at rest is silent and silence
   alone is not a stall: `devicemotion` (a steady stream) is the heartbeat, and the stream has stalled only after
   1 s with neither event; a browser that sends no `devicemotion` data keeps the last pose (a frozen pose leaves
   the drones where they are, a needless fallback would move them). A 'denied' answer is shown to the player ("MOTION BLOCKED · …close and reopen the app", iOS remembers a
   denial until the app is relaunched) only on touch devices.
5. **Permission request in the Practice tap.** `ctx.motion.request()` is the first statement of Home's Practice
   click handler (it calls `requestPermission()` synchronously); when that did not work (no gesture, error), an
   in-game chip "MOTION OFF · TAP TO ENABLE" asks again inside its own tap. The game never waits for the sensor.
6. **Fallback = the same drones on a fixed basis.** Without sensors (or with the front camera) the camera basis is
   fixed (looking north, level): drones patrol and dash inside the inner 80 % of the view. Switching between the
   two frames keeps each drone at its screen point: its direction goes through the previous camera basis to the
   screen and back through the new basis (`reframe()`; a yaw / pitch offset alone would move drones by 20–60 px on
   a phone rolled 15–30° or pitched 30–40°), and its patrol keeps its amplitudes (no new random patrol). A drone
   then outside the on-screen area glides back in with a dash. This holds also after the app returns from the
   background: samples are dropped on resume and the drones are re-anchored to the new sensor frame.
   Drones are spaced by their size (bases ≥ 1.1 × the sum of both hit-shape half widths apart, ≈ 14° at 4.5 m, at
   the start too); patrols may still cross, so drones are drawn in size order (nearest on top) and an aim tie
   between a drone and a person goes to the drone, which is drawn over the camera image. A drone is hittable only
   from 60 % of its warp-in (before that its sprite is still tiny).
7. **Drone 1 starts at the crosshair** with a tiny patrol (an instant target, deterministic E2E); the others start
   to the sides (±35° with sensors). A destroyed drone respawns elsewhere (±70° around the view with sensors,
   ≥ 14° from the others) with a warp-in, faster with every kill (×1.08 per kill, capped at ×2).
8. **Rendering** (`fx/drone.ts`): hull, rotor and chevron sprites drawn once per colour (the hull in two sizes,
   192 px and 512 px, so a close drone or one in the scope is not a blurry magnified sprite); per drone about seven
   `drawImage` calls placed with `setTransform` numbers; no `shadowBlur`, no gradients per frame. Each drone life
   has its own positive track id (`2^30 + slot·4096 + life`), so scorches and flashes of a destroyed drone never
   appear on its successor; FxEngine shows "DESTROYED" instead of "ELIMINATED". Drones outside the view get an
   edge chevron; in world mode a ⟳ RECENTER button (and a hint after 8 s with every drone off screen) turns the
   group back in front of the camera. Drones are hidden for 250 ms after a screen rotation.

## Alternatives considered
- **WebXR / AR frameworks with SLAM**: not available in iOS Safari; far too heavy for the proof of concept.
- **Optical-flow tracking of the camera image**: costs CPU on top of pose detection; drifts on plain walls.
- **Absolute (compass) orientation as the primary source**: indoor magnetic disturbances make it jump. A slow
  compass drift correction (designed in the #50 study) is left for later, behind a flag, after a device check.
- **Smoothing Euler angles**: breaks at β ≈ 90° (gimbal lock), exactly the AR pose.
- **A separate hit / score path for drones**: duplicates the dummy rules and effects; rejected for one code path.
- **Only on-screen targets** (no sensors at all): simpler, but the owner asked for targets that stay in the room.

## Consequences
- Practice in an empty room has targets; practice with people has both.
- The field of view is an estimate: on a phone whose main camera differs a lot (or when `getUserMedia` picks an
  ultra-wide or telephoto camera) drones slide slightly against the room while turning. The 50 ms latency is a
  default, not measured per device. Both need a check on an iPhone and an Android phone (owner action).
- The relative yaw reference can drift (≈ 1°/min); the hover motion hides small drift, RECENTER fixes larger.
- Contracts grew (see Changes). `practiceOptions` on `window.__neontag` (`drones`, `seed`, `fov`) lets tests set
  up practice; the person-dummy E2E switches drones off.
- Practice still waits for the pose model before the loading overlay goes away, although drones do not need it.
- Chromium can only simulate the sensor (stubbed `requestPermission` + synthetic events in `e2e/practice-drones.spec.ts`);
  Safari's real permission flow and sensor behaviour still need the owner's device check.
- Follow-ups: field-of-view calibration UI, measured camera latency (`requestVideoFrameCallback` metadata), compass
  drift assist, an optional quiet drone hum.
