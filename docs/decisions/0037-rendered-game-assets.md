# ADR-0037: Game assets are sprites rendered offline from scripted Blender models
- Status: Accepted
- Date: 2026-12-23
- Decided by: engineering, for issue #66 (rebuild the game asset graphics)
- Changes: new `assets/blender/`, `client/src/assets/gfx/`, `client/src/assets/hud/`, `client/src/fx/gfx.ts`; `fx/gun.ts`,
  `fx/drone.ts`, `fx/bonus.ts`, `fx/shield.ts`, `fx/sprites.ts`, `fx/FxEngine.ts`; `FxEngineApi.prepare`;
  `fx/gunModel.ts` removed; SPEC §6 and §7.5.
- See also: ADR-0034 (bonus targets), ADR-0035 (Graphite look, still the style), ADR-0022 / ADR-0032 (precache).

## Context
The guns, drones and bonus crystal were polygons drawn in code. In the Graphite look they stayed flat next to a real camera
picture, and more polygons did not add materials, light or shadow.

## Decision
1. **Model in code, render offline.** Each asset is a Python script for Blender (`bpy`, Cycles) with a shared kit for
   materials, light and camera. Effects are painted with noise fields. Fixed seeds, no downloaded models or textures, original
   designs only (no real firearm, nothing from another game). No `.blend` files in the repository.
2. **Ship layered WebP sprites with JSON manifests.** Moving parts are separate layers; the manifest holds positions, the
   muzzle point and animation tracks. The sprites are committed: neither the build nor a contributor needs Blender.
3. **Keep the Canvas 2D engine.** Layers are scaled once for the screen, player colours multiplied in once per colour, then
   drawn with `drawImage`. ADR-0035's rules hold: normal compositing, no `shadowBlur`, no gradients per frame.
4. **Sprites are never required.** They load after Home is up. Muzzle, recoil and hits use the manifests in the bundle. A
   missing gun is not drawn; targets and effects use simple line art. The old procedural guns are removed instead of kept
   as a second look to maintain.
5. **Budget:** 1.0 MB download for all sprites (`gfx.test.ts`); 40 MB of memory in one match for decoded images **and** all
   overlay canvases together (`memory.test.ts`: practice with everything on screen, and a match with 8 players, 844x390 at
   DPR 2). To stay below it, the decoded gun images are freed once the guns are scaled for the screen (a rotation decodes
   them again), the drone's images are kept only in practice, and the tinted copies are freed when a match ends.
6. **Visual change only.** Hit boxes, balance and protocol are unchanged. Two clean-ups: the "blocked" crosshair uses the
   shield teal (blue is a team colour), and misses leave no mark (it slid over the wall when the phone turned).

## Alternatives considered
- **Real-time 3D (WebGL):** free viewing angles, but a second GPU context next to pose detection and the camera, more
  download and battery use. The gun is always seen from one angle.
- **Better procedural canvas art:** no download, but no believable material or light.
- **Downloaded or generated art:** licences and a consistent style are hard to guarantee.

## Consequences
- Download +731 KB (717 KB sprites, 14 KB weapon pictures), precached for offline play. All images decoded: 25.3 MB, on Home
  before the first match only. Measured in Chromium at 844x390, DPR 2, images + canvases: 35.9 MB in a practice game with
  every weapon, a drone and the crystal; 31 MB in a match against one player; 25 MB back on Home. The unit test's full match
  with 8 colours comes to 36.5 MB. Larger screens need more (the main canvas and the guns grow with the area).
- Drawing costs more than before. Software canvas at 844x390, DPR 2, JS + raster per frame: idle 1.3 -> 1.5 ms, firing
  4.1 -> 5.5 ms, kill 3.7 -> 5.5 ms, everything at once 5.8 -> 9.5 ms. Not yet measured on a phone.
- Changing an asset means editing its script and rendering again (see `assets/blender/README.md`).
- Guns are drawn from one viewpoint only; the left-handed layout mirrors them.
- 2026-12-23, polish (#68): same technique and budgets. All sprites 732 KB (were 717 KB), weapon pictures 14 KB. Unit test
  memory: 35.3 MB in practice, 36.2 MB in a full match (were 35.9 and 36.5). Frame cost in Chromium (harness, 844x390, DPR 2)
  is the same as before within noise. Guns whose images fail after a rotation now ask for them again (SPEC §6).
