# Game sprites: how they are made

The first-person weapons, drones, the bonus crystal and rendered effects are modelled in Python with Blender (`bpy`),
rendered offline with Cycles and shipped as WebP sprites (issue #66). Everything is procedural: no downloaded models,
textures or HDRIs, fixed seeds, no `.blend` files. The app needs none of this at build time; the sprites are committed.

```
assets/blender/render.py          the one command: renders assets, writes sprites + manifests
assets/blender/nt3d/              shared library (camera, modelling kit, materials, lighting, layers, tracks)
assets/blender/models/<id>.py     one script per asset
assets/blender/effects.py         paints the effect sprites (muzzle bursts, shots, impacts, marks, shield, smoke, shards, kill line)
assets/blender/hud_pictures.py    simplified side view of each weapon for the HUD weapon panel
client/src/assets/hud/<weapon>.webp   those pictures (generated)
client/src/assets/gfx/<id>.json   its manifest (generated)
client/src/assets/gfx/<id>.<layer>.webp   its sprites (generated)
assets/blender/lobby/             the lobby characters and the arena (own scripts, below)
client/src/fx/gfx.ts              typed manifests, loading, decoding, track sampling
```

## Install and run
From the repository root (needs [uv](https://docs.astral.sh/uv/); `bpy` 5.3.1 needs exactly Python 3.13, about 400 MB):

```bash
uv venv --python 3.13 .venv-blender        # keep it outside git
uv pip install --python .venv-blender/bin/python bpy==5.3.1 pillow

.venv-blender/bin/python assets/blender/render.py blaster          # one asset, final quality
.venv-blender/bin/python assets/blender/render.py --all            # everything
.venv-blender/bin/python assets/blender/render.py blaster --preview --out /tmp/p --debug /tmp/d
.venv-blender/bin/python assets/blender/render.py rifle --tracks   # only tracks and reload pose, no rendering
.venv-blender/bin/python assets/blender/hud_pictures.py            # weapon panel pictures (numpy + pillow only)
.venv-blender/bin/python assets/blender/effects.py                 # effect sprites (numpy + pillow only)
.venv-blender/bin/python assets/blender/render.py --check          # camera self-test
```

- `--preview` (half size, 32 samples), `--scale`, `--samples` and `--layers a b` are for test renders and need `--out`,
  so they cannot replace shipped sprites. `--threads N` leaves cores free.
- `--debug <dir>` writes `<id>.sheet.png` (full render on light, the layers composited on light, full render on dark)
  and every raw layer, and prints how far the composited layers are from the full render.

## Adding an asset
1. Write `models/<id>.py` with `ASSET = Gun(...)` or `Prop(...)` and `build(k)`. Guns use the weapon id (`blaster`,
   `rifle`, `rail`, `nova`). `models/blaster.py` is the reference for quality and structure.
2. Iterate with `--preview --out ... --debug ...`, then render it for real.
3. Nothing else to register: `gfx.ts` collects manifests and images by glob, `GunView` uses a gun as soon as its
   sprites exist (a renderer for a prop asks `store.ready(id)`, then `manifest(id)` / `image(layer)`, bakes once per
   size with `bakeGfx` and keeps a fallback until then; targets must stay visible, a gun without sprites is simply not drawn), and the build precaches every `.webp`. Different assets never touch the same file.
4. `npx vitest run client/src/fx/gfx.test.ts` checks the manifest, orphaned files and the download budget; `memory.test.ts` checks memory.

## Coordinates and camera
- Author in **game space**: x right, y up, z forward (barrel), about 10 cm per unit. The
  library converts to Blender. All kit functions take and return game space; only raw `bpy` calls need the swap
  `(x, y, z) -> (x, z, y)`.
- `Gun(placement=Placement(yaw, pitch, roll, tx, ty, tz), focal=1.7)` is `place()` + `project()` in
  `nt3d/view.py`.
  `render.py --check` proves it: a lamp at a model point is rendered within 0.05 px of the predicted pixel.
- The projection centre of a gun is the screen centre, so the barrel points at the crosshair. Keep `tx`, `ty`, `tz`
  close to the existing values: the gun must not cover more of the centre / right than before.
- `Prop(units=, distance=, yaw=, pitch=)` is centred on its model origin; `units` = model units per reference size.
- Manifest numbers are **ref units**: fractions of the size the asset is drawn at (`gunReferenceSize()` for guns, the
  size the caller chooses for props), y down, from the projection centre / origin.

## Layers
`Asset.layers` lists sprite layers bottom to top; `k.layer("slide")` assigns the parts that follow. Each layer is
rendered with the same camera and light: layers below it cut it out where they are in front, layers above it only shade
it. Lower layers are complete underneath, so a part may move without leaving a hole. `render.py` seals the
anti-aliased seams, so at rest the stack equals one full render.

- `standalone=True, rest=0`: a part that flies free (a loose cell). Rendered alone and drawn only by its tracks.
- `shadow=False`: does not darken the layers below, for parts that get lifted off.
- An opening that moves (the slide's rear opening) needs something dark behind it: see the `bore` layer.
- `Gun(swap=Swap(layer, out, into))` tells the engine when a loose cell leaves and the new one locks in (smoke, sparks).
  `out=None` when the model shows the smoke itself, like the pistol's `haze` layer.
- `hide_mirrored=True`: readable text. The left-handed layout mirrors the gun; prefer symbols.
- `disc=True`: `rot` keys turn the part about its own barrel-parallel axis, so a wheel seen at an angle stays a
  foreshortened circle. Keep the part flat, and use `standalone=True` so that no baked shadow turns with it (see the
  turbine in `nova.py`). A `fire` spin adds to the `idle` turn. To sit deep in an opening, the disc goes under the frame,
  whose rim then cuts its edge, with a still layer below it for what shows between the blades (`tunnel` in `nova.py`).
- `frames=N` (props): the script's `pose(kit, layer_name, frame)` is called before each frame (turn the parts with
  `kit.pose(kit.objects(layer_name), yaw=...)`) and the frames are exported as one sheet. The manifest then has
  `frames: {count, cols}`; `bakeGfx(create, image, layer, w, h, frame)` in `gfx.ts` cuts and scales one frame.

## Animation
Tracks are lists of `key(at, move=, screen=, rot=, alpha=, ease=)`:

| Track | `at` | Played |
|---|---|---|
| `fire` | ms since the shot | after each shot; restarts on the next one |
| `reload` | progress 0..1 | during a reload; must start at 0 and end at 1 in the rest state |
| `idle` | ms, last key = period | in a loop while nothing else plays |

`move` is in model units and becomes a screen offset plus a perspective scale at the layer's `pivot`; choose the pivot
at the depth that matters most. `Pose(dip_x, dip_y, rot)` is how the whole gun moves at the bottom of the reload (the
defaults lower it almost out of view). The area around the crosshair must clear during a reload, because opponents
stand there: about `dip_y=0.2` for a tall gun, with the cell swap played beside the gun (`rifle.py`, `rail.py`): `screen=` offsets hold the
loose part whole beside the gun for a moment, clear of the crosshair and the screen edge (`gun.test.ts` checks it). With reduced motion the
layers keep still. `GunView` already adds recoil, sway, switching and the muzzle burst: do not repeat them in tracks.

## Look
Graphite (ADR-0035): matte graphite, gunmetal, ceramic grey, one small muted accent, no bloom.
- Materials by name: `polymer`, `polymer_dark`, `gunmetal`, `gunmetal_dark`, `steel`, `steel_dark`, `ceramic`,
  `ceramic_dark`, `rubber`, `grip`, `void` (insides), `print`, `print_dark`, `glass`, `lens`, `enamel` (accent paint),
  `lamp` (small lit status element). One-offs: `k.mats.custom(...)`.
- Two or three materials side by side read better than one: light slide, dark frame, a ceramic plate.
- Give every primitive a `bevel` (real geometry, made before cuts). Cuts need none: the materials round their shading.
- The lighting rig is fixed to the camera and shared. Use `light_scale` for an asset much larger or smaller than a
  gun; do not add lights per asset.
- Check on the light and on the dark half of the sheet, and in the game over the camera picture.
- Designs are original: no real firearm, nothing from another game or film.

## Effects and weapon pictures
`effects.py` paints the effects with noise fields; there is nothing to model in a flash that lasts 50 to 125 ms. They are
stored without a colour, as pairs of cells: a tint mask, then an overlay with a darker rim (always inside the tint, so it is a darker tone of the
colour and never a grey line) and the hot core.
`SpriteCache.sheet(name, colour)` (`client/src/fx/sprites.ts`) puts a pair together once per colour, and
`drawSheet()` draws a frame, `drawStrip()` stretches a bolt or the Rail Lance beam between two points. Directions: muzzle
bursts point along +x with the muzzle at the manifest origin, and `GunView` turns them along the shot and draws them
behind the gun; impacts (one sheet per weapon) throw their spray along +x, back towards the shooter.
Muzzle bursts are painted as gas density (jets, globs, filaments, droplets) that `discharge()` turns into a pair, without the
dark rim, which looked cut out on a bright wall; `thin` fades the outer gas (the rifle's green looked like smoke). They need
a finer alpha channel (`ALPHA_QUALITY`). Keep them lopsided: the engine leans and mirrors them, so shots in a row differ. The
beam changes from the weapon's to the player's colour along its length (`BEAM_BLEND` in `sprites.ts`).
`derez` holds the line that dissolves an eliminated player and the fade of the hatch above it; `FxEngine.drawDerez()` cuts
both to the body once per frame. Muzzle vapour is positioned relative to the muzzle, so it follows the recoil. The light of a
muzzle burst on the gun is not a sprite: `GunView` brightens its own baked layers around the muzzle once. Check with
`--out <dir> --debug <dir>`: every frame on a bright wall, on dark clothing and on mid grey.

`hud_pictures.py` paints a simplified side view of each weapon from a few polygons, because a render of the real model
turns into noise at 70 CSS px. All pictures share one canvas, baseline and scale of detail. When a model changes its
outline or its parts, change the points there too; a new weapon needs an entry in `WEAPONS`.

## Sizes and budgets
Guns are rendered at `ref_px = 640`. A phone in landscape draws them at a reference size of 195 to 215 CSS px, so 390
to 430 device px at the DPR cap of 2: the sprite is scaled down about 1.5 times, once, into a canvas of the exact size.
The largest case, a tablet at 420 CSS px, needs 840 px and is scaled up 1.3 times. Props: `ref_px` = about 2.5 times
their usual drawn CSS size.

All sprites together: at most 1.0 MB to download (`gfx.test.ts`). Decoded images and every canvas of the overlay together:
at most 40 MB in a match on a common phone (`memory.test.ts`). `GunView` frees the images of a gun once it is copied, and the
drone's images are only kept in practice. Frame counts are laid out without empty cells, and layers with the same picture
share one file.

Drone parts must stay near the hit shapes in `client/src/game/droneBody.ts` (`drone.test.ts`): a solid part outside them
looks hit but is not.

## Lobby characters and arena (`lobby/`, ADR-0056)
`figure.py` builds and renders one of the ten looks (`looks.py`), the grey figure and the top alone; `arena.py` the background; `pictures.py` turns the raw renders into `client/src/assets/lobby/*.webp`
and writes `tops.json` (upper end of every head; `client/src/ui/lobby/looks.ts` has the same numbers, a test compares them). Original work, nothing downloaded, no real people as models.
