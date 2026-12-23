"""Bonus target: a brilliant-cut hexagonal crystal in sand gold, held by a slim graphite cradle.

1 reference unit = 1 target width = 2 model units (the hit circle is 0.5 wide around the centre). The crystal repeats
every 60 degrees, so FRAMES pictures of one sixth of a turn are a complete, seamless spin."""

import math

import bmesh
import bpy
import numpy as np

from nt3d import Layer, Prop
from nt3d.kit import chamfer_rect, ngon
from nt3d.materials import srgb

FRAMES = 20
STEP = 60 / FRAMES
START = 40  # the first frame is the resting picture (reduced motion): one with a broad highlight

ASSET = Prop(
    "crystal",
    accent="#E2C48F",
    units=2.0,
    distance=12.0,
    pitch=math.radians(-13),
    ref_px=250,
    quality=80,
    light_scale=1.25,
    layers=[
        Layer("cradle"),
        Layer("spin", frames=FRAMES),
    ],
)


def crystal_material():
    """Amber glass over a milky body. Pure glass takes the colour of whatever is refracted (khaki in this dark studio, and
    the same bright caustic at the bottom in every frame); the body keeps each facet's own light, so the highlights move
    from facet to facet with the spin. Facet edges are polished lighter, like a cut stone."""
    m = bpy.data.materials.new("crystal")
    m.use_nodes = True
    n, link = m.node_tree.nodes, m.node_tree.links.new
    b = next(x for x in n if x.type == "BSDF_PRINCIPLED")
    b.inputs["Roughness"].default_value = 0.10
    b.inputs["IOR"].default_value = 1.75
    b.inputs["Specular Tint"].default_value = (*srgb("#FFC24A"), 1)  # gold, not white, in the glints
    # A metallic share colours the mirrored softboxes: without it the upper facets turn grey-beige, like the wall behind.
    b.inputs["Metallic"].default_value = 0.36
    b.inputs["Coat Weight"].default_value = 0.06
    b.inputs["Coat Roughness"].default_value = 0.04
    # Edge mask from the bevel node: normals bend only next to an edge.
    bev = n.new("ShaderNodeBevel")
    bev.samples = 8
    bev.inputs["Radius"].default_value = 0.014
    geo = n.new("ShaderNodeNewGeometry")
    dot = n.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    link(bev.outputs[0], dot.inputs[0])
    link(geo.outputs["True Normal"], dot.inputs[1])
    ramp = n.new("ShaderNodeMapRange")
    ramp.inputs["From Min"].default_value = 0.999
    ramp.inputs["From Max"].default_value = 0.985
    link(dot.outputs["Value"], ramp.inputs["Value"])
    # Facets turned to the key light are pale gold, those turned away deep amber: the contrast inside the stone, which walks
    # from facet to facet as it spins. (World axes: x right, y into the picture, z up.)
    side = n.new("ShaderNodeVectorMath")
    side.operation = "DOT_PRODUCT"
    side.inputs[1].default_value = (-0.72, -0.35, 0.60)
    link(geo.outputs["True Normal"], side.inputs[0])
    away = n.new("ShaderNodeMapRange")
    away.interpolation_type = "SMOOTHSTEP"
    away.inputs["From Min"].default_value = 0.80
    away.inputs["From Max"].default_value = -0.35
    link(side.outputs["Value"], away.inputs["Value"])
    body = n.new("ShaderNodeMix")
    body.data_type = "RGBA"
    body.inputs["A"].default_value = (*srgb("#FBBE4C"), 1)
    body.inputs["B"].default_value = (*srgb("#74380A"), 1)
    link(away.outputs[0], body.inputs["Factor"])
    col = n.new("ShaderNodeMix")
    col.data_type = "RGBA"
    col.inputs["B"].default_value = (*srgb("#FFD98C"), 1)
    link(body.outputs["Result"], col.inputs["A"])
    link(ramp.outputs[0], col.inputs["Factor"])
    link(col.outputs["Result"], b.inputs["Base Color"])
    clear = n.new("ShaderNodeMapRange")
    clear.inputs["To Min"].default_value = 0.85
    clear.inputs["To Max"].default_value = 0.10
    link(ramp.outputs[0], clear.inputs["Value"])
    link(clear.outputs[0], b.inputs["Transmission Weight"])
    return m


def core_material():
    m = bpy.data.materials.new("core")
    m.use_nodes = True
    b = next(x for x in m.node_tree.nodes if x.type == "BSDF_PRINCIPLED")
    c = srgb("#E3B469")
    b.inputs["Base Color"].default_value = (*c, 1)
    b.inputs["Roughness"].default_value = 0.4
    b.inputs["Emission Color"].default_value = (*c, 1)
    b.inputs["Emission Strength"].default_value = 0.35
    return m


def gem(k, rings, mat):
    """Convex hull of point rings [(radius, y, offset degrees)] with 6 points each: flat facets with fine bevels."""
    bm = bmesh.new()
    for r, y, off in rings:
        for x, z in ngon(0, 0, r, 6, math.radians(off)) if r > 0 else [(0, 0)]:
            bm.verts.new((x, z, y))
    bmesh.ops.convex_hull(bm, input=bm.verts)
    bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(1), verts=bm.verts, edges=bm.edges)
    o = k._new(bm, mat, 0.010, 2, "gem", sharp=math.radians(5))
    for p in o.data.polygons:
        p.use_smooth = False
    o.modifiers.clear()
    return o


def crystal(k):
    """Two crowns of large facets. Each ring is turned a little further than the one above, so the facets wind around the
    stone and the eye can follow the spin."""
    k.layer("spin")
    gem(k, [(0.0, 1.40, 0), (0.33, 1.00, 0), (0.63, 0.54, 22), (0.80, 0.10, 44), (0.64, -0.42, 68), (0.32, -0.90, 92), (0.0, -1.24, 0)], crystal_material())
    gem(k, [(0.0, 0.66, 0), (0.15, 0.16, 0), (0.15, -0.02, 14), (0.0, -0.58, 0)], core_material())


def smooth(points, n):
    """Catmull-Rom through the points, n steps per span."""
    p = np.array([points[0], *points, points[-1]], float)
    out = []
    for i in range(1, len(p) - 2):
        a, b, c, d = p[i - 1 : i + 3]
        for t in np.arange(n) / n:
            out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t**3))
    return [tuple(q) for q in out] + [tuple(p[-1])]


def cradle(k):
    """Two broad side arms and one behind the stone: the front, where the crosshair sits, stays open."""
    k.layer("cradle")
    # Base: stepped puck with a knurled ring, a lit band and a socket for the tip of the stone.
    web = k.mats.custom("web", color="#4C5358", rough=0.5, vary=0.12, wear=0.2, grain=0.15)
    y = -1.44
    k.cyl((0, y, 0), (0, 1, 0), 0.22, 0.07, "gunmetal_dark", bevel=0.02, r1=0.29)
    k.knurl((0, y + 0.07, 0), (0, 1, 0), 0.31, 0.085, 30, 0.018, "gunmetal", bevel=0.014)
    k.cyl((0, y + 0.150, 0), (0, 1, 0), 0.262, 0.035, "lamp", bevel=0.004)
    k.cyl((0, y + 0.18, 0), (0, 1, 0), 0.295, 0.06, "gunmetal", bevel=0.018, r1=0.20)
    k.cyl((0, y + 0.23, 0), (0, 1, 0), 0.12, 0.08, "steel_dark", bevel=0.015, r1=0.09)
    for a in (0, 180, 270):
        side = a != 270
        path = smooth([(0.18, -1.34), (0.47, -1.20), (0.72, -0.86), (0.865, -0.42), (0.905, -0.06), (0.90, 0.10)], 5)
        pts = np.array(path)
        thick = np.interp(np.linspace(0, 1, len(path)), (0, 0.25, 0.75, 1), (0.085, 0.080, 0.056, 0.050))
        tan = np.gradient(pts, axis=0)
        tan /= np.linalg.norm(tan, axis=1)[:, None]
        nor = np.stack([tan[:, 1], -tan[:, 0]], axis=1)

        def band(i0, i1, out, inn):
            r = list(zip(pts, nor, thick))[i0:i1]
            return [tuple(p + n * (t + out)) for p, n, t in r] + [tuple(p + n * (inn - t)) for p, n, t in r[::-1]]

        # I-beam: two flanges and a recessed web, so the arm shows its section instead of a black tube.
        parts = [k.prism(band(0, None, 0, 0), -0.034, 0.034, web, bevel=0.006)]
        r = list(zip(pts, nor, thick))
        parts.append(k.prism([tuple(p + n * t) for p, n, t in r] + [tuple(p + n * (t - 0.040)) for p, n, t in r[::-1]], -0.075, 0.075, "gunmetal", bevel=0.012))
        parts.append(k.prism([tuple(p + n * (0.032 - t)) for p, n, t in r] + [tuple(p - n * t) for p, n, t in r[::-1]], -0.060, 0.060, "gunmetal_dark", bevel=0.010))
        # Lightening struts across the web.
        for i in (7, 12, 17):
            p, n, t = r[i]
            parts.append(k.prism([tuple(p + n * t * 0.8 + tan[i] * 0.02), tuple(p - n * t * 0.8 + tan[i] * 0.02), tuple(p - n * t * 0.8 - tan[i] * 0.02), tuple(p + n * t * 0.8 - tan[i] * 0.02)], -0.058, 0.058, "gunmetal", bevel=0.006))
        # Armour shoe on the outside.
        shoe = [tuple(p + n * (t + 0.030)) for p, n, t in r[8:19]] + [tuple(p + n * (t - 0.004)) for p, n, t in r[7:20][::-1]]
        parts.append(k.prism(shoe, -0.050, 0.050, "ceramic", bevel=0.010))
        # Clamp: hinge barrel with a screw, a jaw over the girdle and a rubber pad on the stone.
        c = (0.90, 0.13)
        parts.append(k.cyl((c[0], c[1], -0.115), (0, 0, 1), 0.082, 0.23, "gunmetal", bevel=0.014))
        if side:
            for z in (-0.115, 0.115):
                parts.append(k.cyl((c[0], c[1], z - (0.012 if z < 0 else 0)), (0, 0, 1), 0.050, 0.012, "enamel", bevel=0.003))
                parts.append(k.cyl((c[0], c[1], z - (0.020 if z < 0 else 0)), (0, 0, 1), 0.030, 0.020, "steel", bevel=0.004, sides=6))
        parts.append(k.prism([(0.85, 0.16), (0.965, 0.17), (0.980, 0.30), (0.92, 0.43), (0.79, 0.47), (0.75, 0.42), (0.85, 0.36), (0.87, 0.28)], -0.070, 0.070, "gunmetal", bevel=0.016))
        parts.append(k.prism([(0.975, 0.20), (0.991, 0.21), (1.001, 0.30), (0.945, 0.415), (0.933, 0.405), (0.981, 0.30)], -0.045, 0.045, "ceramic", bevel=0.006))
        parts.append(k.prism([(0.75, 0.335), (0.85, 0.32), (0.845, 0.375), (0.73, 0.44), (0.655, 0.435), (0.665, 0.405)], -0.050, 0.050, "rubber", bevel=0.010))
        for o in parts:
            k.turn(o, "y", a)


def pose(k, layer, frame):
    if layer == "spin":
        k.pose(k.objects("spin"), yaw=START + frame * STEP)


def build(k):
    s = bpy.context.scene
    s.cycles.max_bounces = 14
    s.cycles.transmission_bounces = 12
    cradle(k)
    crystal(k)
