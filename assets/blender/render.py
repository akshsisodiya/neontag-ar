#!/usr/bin/env python3
"""Renders game sprites from assets/blender/models/<id>.py into client/src/assets/gfx/.

    python assets/blender/render.py blaster             final quality: writes <id>.<layer>.webp + <id>.json
    python assets/blender/render.py --all
    python assets/blender/render.py blaster --preview --out /tmp/x      quick look: half size, few samples
    python assets/blender/render.py --check             camera self-test

Besides the sprites, --debug <dir> writes the full-asset render on light and dark (<id>.sheet.png) and the raw layers.
"""

import argparse
import importlib.util
import json
import math
import os
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True

import bpy  # noqa: E402
import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from nt3d import Kit, lighting, view  # noqa: E402

OUT = HERE.parent.parent / "client" / "src" / "assets" / "gfx"


def load(asset_id):
    path = HERE / "models" / f"{asset_id}.py"
    spec = importlib.util.spec_from_file_location(f"model_{asset_id}", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    if mod.ASSET.id != asset_id:
        raise SystemExit(f"{path}: ASSET.id must be {asset_id!r}")
    return mod


def reset(samples, threads):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    s.cycles.device = "CPU"
    s.cycles.samples = samples
    s.cycles.use_adaptive_sampling = True
    s.cycles.adaptive_threshold = 0.012
    s.cycles.use_denoising = True
    s.cycles.denoiser = "OPENIMAGEDENOISE"
    s.cycles.seed = 7
    s.cycles.max_bounces = 6
    s.cycles.caustics_reflective = False
    s.cycles.sample_clamp_indirect = 4
    s.render.film_transparent = True
    s.cycles.film_transparent_glass = False
    s.cycles.filter_width = 1.2
    s.render.use_persistent_data = True
    s.view_settings.view_transform = "AgX"
    s.view_settings.look = "AgX - Medium High Contrast"
    s.view_settings.exposure = 0.35
    s.render.image_settings.file_format = "PNG"
    s.render.image_settings.color_mode = "RGBA"
    s.render.image_settings.color_depth = "8"
    if threads:
        s.render.threads_mode = "FIXED"
        s.render.threads = threads
    return s


def shoot(scene, path):
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    return np.asarray(Image.open(path).convert("RGBA"), float) / 255


def show(kit, asset, layer, full=False):
    """Visibility for one layer: lower layers cut it (holdout), higher ones only shadow it."""
    order = [l.name for l in asset.layers]
    by_name = {l.name: l for l in asset.layers}
    i = 0 if full else order.index(layer.name)
    for o in kit.objects():
        l = by_name[o["nt_layer"]]
        j = order.index(l.name)
        if full:
            o.hide_render = l.standalone or l.rest == 0
            o.is_holdout = False
            o.visible_camera = True
            continue
        own = l.name == layer.name
        o.hide_render = not own and (layer.standalone or l.standalone or l.rest == 0)
        # A part without shadows still has to cut the layers above it, but does not darken those below.
        if not own and not l.shadow and j > i:
            o.hide_render = True
        o.is_holdout = not own and j < i
        o.visible_camera = own or j < i


def bounds(kit, asset, frames_pose):
    lo, hi = np.full(2, np.inf), np.full(2, -np.inf)
    clo, chi = np.full(3, np.inf), np.full(3, -np.inf)
    dg_objs = kit.objects()
    for pose in frames_pose:
        pose()
        bpy.context.view_layer.update()
        for o in dg_objs:
            # Object transforms set by pose() count too (vertices are stored as x, z, y).
            m = np.array(o.matrix_basis)
            a = np.empty(len(o.data.vertices) * 3)
            o.data.vertices.foreach_get("co", a)
            p = (a.reshape(-1, 3) @ m[:3, :3].T + m[:3, 3])[:, [0, 2, 1]]
            q = asset.to_ref(p)
            lo, hi = np.minimum(lo, q.min(0)), np.maximum(hi, q.max(0))
            c = view.place(p, asset.placement)
            clo, chi = np.minimum(clo, c.min(0)), np.maximum(chi, c.max(0))
    return lo, hi, (clo + chi) / 2


def premul(a):
    out = a.copy()
    out[..., :3] *= a[..., 3:]
    return out


def straight(p):
    out = p.copy()
    out[..., :3] = np.where(p[..., 3:] > 1e-4, p[..., :3] / np.maximum(p[..., 3:], 1e-4), 0)
    return np.clip(out, 0, 1)


def over(top, bottom):
    return top + bottom * (1 - top[..., 3:])


def seal(images, full_alpha):
    """Where a layer is cut along the edge of the one below, both edges are half transparent and the background would
    shine through the seam. Makes the lower layer opaque there, so the stack at rest equals the full render."""
    above = np.zeros_like(full_alpha)
    fixed = []
    # Coverage of everything above layer i.
    covers = []
    for img in reversed(images):
        covers.append(above.copy())
        above = img[..., 3] + above * (1 - img[..., 3])
    covers.reverse()
    total = above
    for img, cov in zip(images, covers):
        a = img[..., 3]
        missing = np.clip(full_alpha - total, 0, 1)
        room = 1 - cov
        edge = (missing > 0.01) & (a > 0.02) & (room > 0.02)
        want = np.where(edge, np.clip(a + missing / np.maximum(room, 0.02), 0, 1), a)
        k = np.where(edge, want / np.maximum(a, 1e-4), 1)
        img = img * k[..., None]
        total = np.where(edge, full_alpha, total)
        fixed.append(np.clip(img, 0, 1))
    return fixed


def crop_box(alpha, pad=1):
    ys, xs = np.where(alpha > 1.5 / 255)
    if len(xs) == 0:
        raise SystemExit("a layer rendered empty")
    h, w = alpha.shape
    return max(0, xs.min() - pad), max(0, ys.min() - pad), min(w, xs.max() + 1 + pad), min(h, ys.max() + 1 + pad)


def to_image(p):
    return Image.fromarray((straight(p) * 255 + 0.5).astype(np.uint8), "RGBA")


def tracks(asset, layer):
    return {t: asset.track(layer, getattr(layer, t)) for t in ("fire", "reload", "idle") if getattr(layer, t)}


def movement(asset):
    """Reload pose and energy cell of a gun, as in the manifest."""
    out = {}
    if asset.pose:
        out["pose"] = {"dipX": asset.pose.dip_x, "dipY": asset.pose.dip_y, "rot": asset.pose.rot}
    if asset.swap:
        at = asset.pivot(next(l for l in asset.layers if l.name == asset.swap.layer))
        out["cell"] = {"at": [round(float(v), 5) for v in asset.to_ref(at)], "out": asset.swap.out, "in": asset.swap.into}
    return out


def retrack(asset_id, args):
    """Writes the animation of the script into an existing manifest; the pictures stay as they are."""
    asset = load(asset_id).ASSET
    path = (Path(args.out) if args.out else OUT) / f"{asset_id}.json"
    manifest = json.loads(path.read_text())
    if {k: [round(float(v), 5) for v in asset.to_ref(p)] for k, p in asset.points.items()} != manifest["points"]:
        raise SystemExit(f"{asset_id}: the camera or a point changed: render it")
    manifest.update(movement(asset))
    by_name = {l.name: l for l in asset.layers}
    for row in manifest["layers"]:
        for t in ("fire", "reload", "idle"):
            row.pop(t, None)
        row.update(tracks(asset, by_name[row["name"]]))
    path.write_text(dumps(manifest))
    print(f"{asset_id}: tracks written")


def render(asset_id, args):
    t0 = time.time()
    mod = load(asset_id)
    asset = mod.ASSET
    scale = args.scale or (0.5 if args.preview else 1.0)
    samples = args.samples or (32 if args.preview else 256)
    scene = reset(samples, args.threads)
    kit = Kit(asset)
    mod.build(kit)
    pose_fn = getattr(mod, "pose", None)

    def posed(layer, f):
        def run():
            if pose_fn:
                pose_fn(kit, layer.name, f)

        return run

    all_poses = [posed(l, f) for l in asset.layers for f in range(l.frames)]
    lo, hi, centre = bounds(kit, asset, all_poses)
    ref = asset.ref_px * scale
    pad = 3
    ppx, ppy = math.ceil(-lo[0] * ref) + pad, math.ceil(-lo[1] * ref) + pad
    w, h = ppx + math.ceil(hi[0] * ref) + pad, ppy + math.ceil(hi[1] * ref) + pad
    view.setup_camera(scene, asset.focal * ref, w, h, ppx, ppy)
    kit.root.matrix_world = view.blender_matrix(asset.placement)
    lighting.setup(scene, asset.light_centre or centre, asset.light_scale, asset.light_gain)

    layers = [l for l in asset.layers if not args.layers or l.name in args.layers]
    tmp = Path(tempfile.mkdtemp(prefix=f"nt3d-{asset_id}-"))
    shots = {}
    for l in layers:
        if not kit.objects(l.name):
            raise SystemExit(f"layer {l.name!r} has no parts")
        frames = []
        for f in range(l.frames):
            posed(l, f)()
            show(kit, asset, l)
            frames.append(premul(shoot(scene, tmp / f"{l.name}-{f}.png")))
        shots[l.name] = frames
    show(kit, asset, None, full=True)
    for l in asset.layers:
        posed(l, 0)()
    full = premul(shoot(scene, tmp / "full.png"))

    stack = [l for l in layers if l.rest > 0 and not l.standalone and l.frames == 1]
    if len(stack) > 1 and not args.layers:
        for l, img in zip(stack, seal([shots[l.name][0] for l in stack], full[..., 3])):
            shots[l.name][0] = img

    out = Path(args.out) if args.out else OUT
    out.mkdir(parents=True, exist_ok=True)
    rows, total, pixels, images = [], 0, 0, {}
    for l in layers:
        frames = shots[l.name]
        x0, y0, x1, y1 = crop_box(np.max([f[..., 3] for f in frames], axis=0))
        cw, ch = int(x1 - x0), int(y1 - y0)
        n = len(frames)
        # Close to square, but without empty cells: they would be decoded too.
        want = math.sqrt(n * ch / cw)
        cols = min((c for c in range(1, n + 1) if n % c == 0), key=lambda c: abs(math.log(c / want)))
        sheet = np.zeros((ch * math.ceil(n / cols), cw * cols, 4))
        for i, f in enumerate(frames):
            r, c = divmod(i, cols)
            sheet[r * ch : (r + 1) * ch, c * cw : (c + 1) * cw] = f[y0:y1, x0:x1]
        file = f"{asset_id}.{l.name}.webp"
        image = to_image(sheet)
        # A part that is shown twice (in place and flying free) shares one file.
        twin = next((name for name, other in images.items() if other.size == image.size and other.tobytes() == image.tobytes()), None)
        if twin:
            file = twin
        else:
            images[file] = image
            image.save(out / file, "WEBP", quality=asset.quality, alpha_quality=95, method=6)
            total += os.path.getsize(out / file)
            pixels += sheet.shape[0] * sheet.shape[1]
        row = {
            "name": l.name,
            "file": file,
            "x": round((x0 - ppx) / ref, 5),
            "y": round((y0 - ppy) / ref, 5),
            "w": round(cw / ref, 5),
            "h": round(ch / ref, 5),
            "px": [cw, ch],
        }
        if n > 1:
            row["frames"] = {"count": n, "cols": cols}
        row["pivot"] = [round(float(v), 5) for v in asset.to_ref(asset.pivot(l))]
        row["rest"] = l.rest
        if l.hide_mirrored:
            row["hideMirrored"] = True
        if l.disc:
            row["plane"] = asset.disc_plane(l)
        row.update(tracks(asset, l))
        rows.append(row)

    if not args.layers:
        manifest = {"id": asset_id, "kind": asset.kind, "refPx": round(ref), "bytes": total, "points": {k: [round(float(v), 5) for v in asset.to_ref(p)] for k, p in asset.points.items()}, "layers": rows}
        manifest.update(movement(asset))
        (out / f"{asset_id}.json").write_text(dumps(manifest))
        for old in out.glob(f"{asset_id}.*.webp"):
            if old.name not in {r["file"] for r in rows}:
                old.unlink()

    if args.debug:
        dbg = Path(args.debug)
        dbg.mkdir(parents=True, exist_ok=True)
        rest = np.zeros_like(full)
        for l in layers:
            if l.rest > 0:
                rest = over(shots[l.name][0], rest)
        cells = []
        for img, bg in ((full, 0.80), (rest, 0.80), (full, 0.09)):
            cells.append(over(img, np.dstack([np.full(img.shape[:2], bg)] * 3 + [np.ones(img.shape[:2])])))
        Image.fromarray((np.hstack(cells)[..., :3].clip(0, 1) * 255).astype(np.uint8)).save(dbg / f"{asset_id}.sheet.png")
        to_image(full).save(dbg / f"{asset_id}.full.png")
        for l in layers:
            for i, f in enumerate(shots[l.name][:1]):
                bg = over(f, np.dstack([np.full(f.shape[:2], v) for v in (0.45, 0.35, 0.5)] + [np.ones(f.shape[:2])]))
                Image.fromarray((bg[..., :3].clip(0, 1) * 255).astype(np.uint8)).save(dbg / f"{asset_id}.layer.{l.name}.png")
        if not args.layers:
            err = np.abs(rest - full).max(axis=-1)
            print(f"  layers vs full render: mean {err.mean():.4f}, worst {err.max():.3f}")
    print(f"{asset_id}: {len(rows)} layers, {total / 1024:.1f} KB, {pixels * 4 / 1e6:.2f} MB decoded, frame {w}x{h}px, {time.time() - t0:.0f}s")


def dumps(m):
    """Readable JSON: one line per layer / point."""
    head = ",\n".join(f'  "{k}": {json.dumps(v)}' for k, v in m.items() if k != "layers")
    rows = ",\n".join("    " + json.dumps(r) for r in m["layers"])
    return "{\n" + head + ',\n  "layers": [\n' + rows + "\n  ]\n}\n"


def check():
    """A tiny lamp at a model-space point must be rendered at the pixel project() predicts."""
    pl = view.Placement(-0.12, 0.06, 0.06, 0.78, -1.02, 2.5)
    worst = 0.0
    for p in [(0, 0.2, 2.08), (0, -0.3, 0.25), (-0.2, 0.4, 0.9), (0.25, -0.9, -0.2), (0.4, 0.5, 1.5)]:
        s = reset(64, 0)
        s.cycles.use_denoising = False
        root = bpy.data.objects.new("root", None)
        s.collection.objects.link(root)
        me = bpy.data.meshes.new("dot")
        r = 0.012
        v = [(p[0] + a * r, p[2] + b * r, p[1] + c * r) for a, b, c in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1))]
        me.from_pydata(v, [], [(a, b, c) for a in (0, 1) for b in (2, 3) for c in (4, 5)])
        o = bpy.data.objects.new("dot", me)
        o.parent = root
        s.collection.objects.link(o)
        w, h, ppx, ppy, f = 440, 640, 35.0, 28.0, 1.7 * 400
        view.setup_camera(s, f, w, h, ppx, ppy)
        root.matrix_world = view.blender_matrix(pl)
        a = shoot(s, Path(tempfile.mkdtemp()) / "dot.png")[..., 3]
        ys, xs = np.mgrid[0:h, 0:w] + 0.5
        got = np.array([(a * xs).sum(), (a * ys).sum()]) / a.sum()
        want = view.project(p, pl, f) + (ppx, ppy)
        worst = max(worst, float(np.abs(got - want).max()))
        print(f"  {p}: expected {want.round(2)}, rendered {got.round(2)}")
    print(f"camera check: worst error {worst:.3f} px")
    if worst > 0.35:
        raise SystemExit("camera does not match view.project()")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("ids", nargs="*", help="asset ids (file names in models/)")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--preview", action="store_true", help="half size, 32 samples; use with --out")
    ap.add_argument("--out", help="output directory (default: client/src/assets/gfx)")
    ap.add_argument("--debug", help="directory for check sheets and raw layers")
    ap.add_argument("--layers", nargs="*", help="render only these layers (no manifest)")
    ap.add_argument("--samples", type=int)
    ap.add_argument("--scale", type=float)
    ap.add_argument("--threads", type=int, default=0)
    ap.add_argument("--tracks", action="store_true", help="only update tracks and reload pose in the existing manifest")
    ap.add_argument("--check", action="store_true", help="camera self-test")
    args = ap.parse_args()
    if args.check:
        check()
        return
    ids = sorted(p.stem for p in (HERE / "models").glob("*.py")) if args.all else args.ids
    if not ids:
        ap.error("give asset ids or --all")
    if (args.preview or args.layers or args.scale or args.samples) and not args.out:
        ap.error("test renders need --out, so they never replace the shipped sprites")
    for i in ids:
        (retrack if args.tracks else render)(i, args)


if __name__ == "__main__":
    main()
