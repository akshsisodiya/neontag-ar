# Module report: Effects and audio (client/src/fx, client/src/audio)

Final report returned by the module engineer at the end of the build (archived verbatim). Screenshot and scratch paths under /tmp refer to the build sandbox and no longer exist. The code and SPEC.md are the source of truth if they disagree.

## Summary

I finished the effects and audio module for NeonTag AR (SPEC §6) and checked it in the browser. Typecheck is clean, 109 unit tests pass, and the Playwright screenshots show no console errors.

**FxEngine** (`client/src/fx/FxEngine.ts`, implements `FxEngineApi`). This is the Canvas 2D overlay. Event calls are queued and run at the start of the next `render()`, so they always use the latest bodies. Effects tied to a body are stored as (u, v) body anchors, recomputed every frame. If a track disappears, its effects stay on the last known body and fade out over about 350 ms.
- Drawing order follows SPEC §6: skeletons, body flashes, scorches, shields, ripples, nameplates, particles, rings, flashes, tracers, text, scope, crosshair, gun (with shake), then full-screen effects (without shake).
- Speed measures: glow sprites drawn in advance, colour strings cached, text sprites cached per DPR, additive (`lighter`) blending, a 600-particle pool drawn in batches by colour and alpha, almost no per-frame allocation, DPR capped at 2.

Helper files:
- `anchor.ts`: body-anchor maths.
- `particles.ts`: sparks, embers, smoke, de-rez pixels.
- `nameplate.ts`: name, health bar with damage ghost and ticks, confidence dots, aim brackets, ally/unknown/dummy/dead states, kept from overlapping.
- `crosshair.ts`: crosshair states, hit marker, caption.
- `screenFx.ts`: damage vignette and crack lines, shake, low-health pulse, death tint with "ELIMINATED", respawn flash, spawn-shield edge glow, scope view.
- `gun.ts` and `gunModel.ts`: three procedural low-poly 3D guns (Volt Pistol, Pulse Rifle, Rail Lance), rendered once per weapon and screen size into body and glow sprites. Each is placed so its barrel lines up with the crosshair, with recoil springs, muzzle flash, reload dip, switch lower/raise and a drop on death.
- `text.ts`, `sprites.ts`, `color.ts`, `easing.ts`, `rng.ts`, `canvas.ts`: shared utilities.

Visual fixes in this session:
- **Gun placement:** reworked so the barrel points at the crosshair. Glowing rings are drawn without end caps, which had been painting over the parts they wrap. The rail gun got a cleaner scope and is turned slightly more to the side.
- **Tracers:** glow, plus a solid coloured beam and a white core, so they stay visible over bright walls. The front reaches the target by the second frame. The rail beam's spiral uses the weapon's colour.
- **Body hit flash:** painted at 1/5 resolution and scaled up, which gives soft glowing edges without a blur filter and no bright spots where shapes overlap. It is weaker for rapid-fire weapons. Before, it looked like a debug stick figure.
- **Headshot numbers:** now pop up beside the head (gold, with "HEADSHOT" underneath) so they no longer cover the nameplate.
- **Damage numbers:** hits on the same target within 260 ms add up into one number (a rifle burst shows "40" instead of four overlapping "10"s). Numbers are kept on screen.
- **Scorch marks:** stay fully visible for 45% of their 1.5 s life, with a burn ring, glow and three drifting ember specks. Capped at 24.
- **Unknown weapon ids:** fall back to the blaster instead of breaking the frame.

**Sfx** (`client/src/audio/Sfx.ts`, implements `SfxEngineApi`). All 21 sounds are synthesised with WebAudio. Everything goes through a master volume and a compressor. The AudioContext is created only in `unlock()`. `play()` silently does nothing before unlock, when muted or when audio is unavailable, and never throws. There is a voice cap of 40, a guard against the same sound retriggering within 28 ms, and a look-ahead heartbeat loop.

**Haptics** (`client/src/audio/Haptics.ts`, implements `HapticsApi`). Wraps `navigator.vibrate` with patterns, minimum gaps and priorities. It does nothing if vibration is unsupported or disabled; disabling cancels any vibration in progress.

**Test page** (`client/dev/fx.html` + `fx.ts`). Draws the test photo as the camera background and builds bodies from the landmark JSON with its own converter (SPEC 5.6/5.7). It has a virtual clock, optional sway with a 1.1 zoom so no black edges show, solo and duo scenes, a simulated game with network delay, a panel with 28 buttons, the `window.__fx` API and `measure()`. When the crosshair is over the requested zone, test shots land at the crosshair, as in the real game.

## Files

- client/src/fx/FxEngine.ts
- client/src/fx/anchor.ts
- client/src/fx/canvas.ts
- client/src/fx/color.ts
- client/src/fx/crosshair.ts
- client/src/fx/easing.ts
- client/src/fx/gun.ts
- client/src/fx/gunModel.ts
- client/src/fx/nameplate.ts
- client/src/fx/particles.ts
- client/src/fx/rng.ts
- client/src/fx/screenFx.ts
- client/src/fx/sprites.ts
- client/src/fx/text.ts
- client/src/fx/test-helpers.ts
- client/src/fx/FxEngine.test.ts
- client/src/fx/anchor.test.ts
- client/src/fx/color.test.ts
- client/src/fx/easing.test.ts
- client/src/fx/gun.test.ts
- client/src/fx/hud.test.ts
- client/src/fx/nameplate.test.ts
- client/src/fx/particles.test.ts
- client/src/audio/Sfx.ts
- client/src/audio/Haptics.ts
- client/src/audio/Sfx.test.ts
- client/src/audio/Haptics.test.ts
- client/dev/fx.html
- client/dev/fx.ts
- client/dev/assets/solo_portrait.png
- client/dev/assets/solo_portrait.landmarks.json
- client/dev/assets/duo_landscape.png
- client/dev/assets/duo_landscape.landmarks.json

## Tests

- `npx tsc -p tsconfig.json --noEmit`: 0 errors in my paths, and 0 errors in the whole project at the time of the run.
- `npx vitest run client/src/fx`: 8 files, 90 tests, all passed (0 failed).
- `npx vitest run client/src/audio`: 2 files, 19 tests, all passed (0 failed).
- Combined `npx vitest run client/src/fx client/src/audio`: 10 files, 109 tests, all passed.

Tests added this session:
- A test that rapid body hits add up into one number, a new number starts outside the 260 ms window, head hits merge only with head hits, and headshot numbers sit beside the head below its top.
- Two scorch tests updated for the new layout (burn and glow centred on the anchor, three ember specks within 20 px).
- The bad-input test now also checks that unknown weapon ids are survived.

## Verification

Playwright Chromium against `http://localhost:5182/dev/fx.html?ui=0&paused=1` (virtual clock, so frames are reproducible), viewport 390x844 at DSF 1 unless noted. All 37 shots ran with no console errors or page errors. I looked at every screenshot, mostly through contact sheets, and fixed what was wrong.

Screenshots are in /tmp/claude-0/s/732397977369/scratchpad/fx/shots/:
- `01_idle.png`: nameplate "◆BOB" with confidence dots, green health bar with 25-HP ticks, red aim brackets; crosshair locked with "LOCKED · BOB".
- `02_torso_hit.png`: impact ring and sparks at the crosshair, white "20" with dark outline, white damage-ghost segment on the health bar.
- `02b_rifle_burst.png`: four rifle hits shown as a single "40".
- `03_headshot.png`: gold "34" with "HEADSHOT" beside the head; nameplate unobstructed; gold head ring.
- `04_kill_early.png` / `05_kill_late.png`: magenta de-rez body glow and pixel burst, shockwave rings, "ELIMINATED" stamp, nameplate "ELIMINATED · 5s", crosshair "DOWN".
- `06_damage_vignette.png`: red plus attacker-coloured edges and crack lines.
- Weapons: `07_weapon_blaster_fire.png`, `08_weapon_rifle.png`, `09_weapon_rifle_fire.png`, `10_weapon_rail.png`, `11_weapon_rail_fire.png`. Three distinct guns; the muzzle flash star is at the barrel tip and the tracer runs from the muzzle to the impact at the crosshair; soft body flash; rail beam with a magenta spiral.
- `12_reload.png` (gun dipped and rotated, reload arc around the crosshair), `13_switch_mid.png` (gun lowered), `14_scope.png` (3x zoom, dark circle with tick reticle, "×3.0", no gun).
- Labels: `15_ally.png` (green, no brackets, "ALLY · BOB"), `16_unidentified.png` (grey "?" pill), `17_dummy.png` ("DUMMY 1"), `18_dead_label.png` (grey bar, "ELIMINATED · 3s").
- `19_spawn_shield.png` (hex-pattern bubble, "SHIELDED"), `20_blocked.png` (ripple on the shield).
- `21_self_protected.png` (cyan edge glow), `22_low_health.png`, `23_death.png` (dark scanline tint, big "ELIMINATED", gun dropped), `24_respawn_flash.png`.
- `25_remote_fire.png` (flash at the opponent's hand), `26_remote_impact.png`, `27_miss.png`, `28_limb_hit.png`, `29_skeleton.png`, `30_scorch_follow.png` (scorch marks still glowing about 1 s later).
- DSF 2: `40_idle_dpr2.png`, `41_torso_hit_dpr2.png` (crisp text and lines at 780x1688).
- Duo landscape (844x390): `50_duo.png`, `51_duo_hit.png` (enemy plus ally plates).
- Heavy load: `60_perf_load.png`, `60_perf_load_dpr2.png`. Test-page panel: `70_panel.png` (28 buttons work; stats line reads 60 fps / render 1.62 ms).

Render cost, `__fx.measure(300)` after a 60-frame warm-up. Load: rifle hit every 6 frames (alternating head/torso) plus a kill burst every 25 frames; about 502 particles on average, peak 592 against the 600 cap.

| DPR | ms/frame, JS + draw calls only | ms/frame, forced raster (`getImageData` each frame) |
|---|---|---|
| 1 | 1.89 (max 6.3) | 13.8 (max 24.6) |
| 2 | 1.91 (max 5.5) | 43.6 (max 81.8) |

The forced-raster numbers come from headless Chromium using software rendering (WebGL renderer = SwiftShader, no GPU), so they are a worst case; phones draw the canvas on the GPU.

Per scenario, forced raster in software (DPR1 / DPR2):

| Scenario | DPR 1 | DPR 2 |
|---|---|---|
| Idle with gun | 1.4 ms | 4.1 ms |
| Idle, no gun | 0.5 ms | 0.7 ms |
| Rifle hits | 5.2 ms | 14.8 ms |
| Kills | 8.2 ms | 23.5 ms |
| Damage vignette | 5.3 ms | 19.8 ms |

The Vite dev server I started (PID 1259, with children 1271 and 1272, port 5182) is stopped; the port no longer answers. I did not touch other engineers' processes (Vite on 5181, the vision team's Playwright).

## Integration notes

**FxEngine**
- Create with `new FxEngine(canvas, { createCanvas?, seed? })`. The overlay canvas should sit above the video with `pointer-events: none`.
- Call `resize(cssW, cssH, min(devicePixelRatio, 2))` on every layout or orientation change. If it is never called, `render()` sizes itself from the canvas's on-screen size.
- Call `render(performance.now(), targets, hud)` every animation frame, even when there are no targets; it drives the gun, crosshair and screen effects. The `now` passed to `render` must be the same clock as `performance.now()`.
- Event methods (`fire`, `confirmHit`, `blocked`, `remoteFire`, `remoteImpact`, `damageTaken`, `death`, `respawn`, `reload`, `switchWeapon`, `clear`) only queue work. They run at the start of the next `render()` against that frame's bodies, so they are safe to call from network callbacks at any time.
- `fire(weapon, {x: W/2, y: H/2}, claimOrNull, myColor)`: the predicted impact is drawn at once, with no damage number. Later, `confirmHit(sameHit, damage, killed)` adds the hit marker and number, plus the kill burst if `killed`. Pass the same `trackId` and anchor as in the claim so they stay attached.
- Rapid confirms on one target within 260 ms are added into one number on purpose.
- For a kill, `confirmHit` uses the colour from the last `fire()`; that colour, the player colour, also tints the tracer, impact and body flash. The weapon's accent colour is used for the gun strips, muzzle flash and rail spiral.
- `hud.showWeapon = false` hides the gun. When `hud.zoom > 1` the gun is hidden and the scope view is drawn.
- Extra read-only getters `particleCount` and `effectCount` are available for debugging. `fxScale(bodyScale)` is exported.

**Sfx**
- Create with `new Sfx({ volume? })`, which allocates nothing.
- Call `sfx.unlock()` synchronously inside the first user-gesture handler (the join/start button); `play()` is silent until then.
- `setHeartbeat(intensity 0..1)` drives the low-health pulse and only runs after unlock. `setMuted(bool)` fades the master volume.

**Haptics**
- Create with `new Haptics()`; it defaults to `navigator`. Use `pulse('shot' | 'hit' | 'hurt' | 'kill' | 'death' | 'tap')`.
- It does nothing on iOS Safari (no Vibration API) or when disabled with `setEnabled(false)`.

**Test page**
- Run `NO_HTTPS=1 npx vite --port 5182` and open `/dev/fx.html`. Options: `?scene=duo`, `?ui=0`, `?demo=1`, `?sway=0`, `?paused=1`.
- `window.__fx` exposes the API for scripted screenshots: `advance(ms)`, `fire(zone|'miss', weapon?)`, `kill`, `setLabel`, `setTarget`, `measure(frames, flush)`, and so on.

## Issues and limitations

- Web fonts (Rajdhani/Orbitron) are not bundled; text uses the fallback fonts in the SPEC font stack. The fx text cache is cleared and rebuilt when `document.fonts` finishes loading, so if the app module adds the fonts, sprites switch over automatically.
- The test page (`client/dev/fx.ts`) has its own copy of the SPEC 5.6/5.7 landmark-to-body converter, because FxEngine must not import from `client/src/ar`. The test page is dev-only, so this copy is never shipped.
- Additive glows are less visible over very bright backgrounds. To compensate, tracers have a solid coloured beam and a white core, text has dark outlines and backplates, and scorch marks add a dark burn mark.
- The damage vignette mixes red with the attacker's colour, so a magenta attacker gives pinkish edges. This is deliberate (it shows who hit you), but it is strong for big hits.
- Without a GPU (headless SwiftShader), forced-raster frames under the heavy stress load cost 13.8 ms at DPR 1 and 43.6 ms at DPR 2. Most of that is full-screen or full-body scaled image draws (vignette, body-flash blit, gun sprite). Phones draw the canvas on the GPU, so this is the worst case; check on a real low-end Android.
- In landscape (844x390) the first-person gun takes a fairly large share of the short screen height and can partly cover a person on the right; it is sized from a reference based on screen size. In portrait it looks right.
- Vite prints a harmless dependency-scan warning (`client/index.html` missing) until the app module adds that file. This is outside my files.

