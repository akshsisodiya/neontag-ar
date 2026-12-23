"""Practice drone, seen from the front: a graphite quad with a gimballed glass sensor eye, armoured cheeks, four slim
arms with finned motor pods and closed rotor guards, each held by three struts and a bracket on its arm. The upper
edges of arms, pods and guards carry pale strakes: a cool rim that keeps them apart when the drone is drawn small.

1 reference unit = 1 hull width = 2 model units. The hit shapes (client/src/game/droneBody.ts) are given in hull widths
from the centre, so everything that can be hit is placed with at(u, v, z): core circle 0.24, hull +-0.5 x +-0.28, arms
from (0.3, 0.12) to (0.75, 0.32).

`tint` / `iris` are rendered in a neutral light grey: the client multiplies them with the drone's colour once."""

import math

import bmesh
import bpy
import numpy as np

from nt3d import Layer, Prop
from nt3d.kit import chamfer_rect, mirror_x, ngon, round_rect
from nt3d.view import place

EYE_YAW = tuple(range(-24, 25, 6))
PHASES = 4

ASSET = Prop(
    "drone",
    accent="#DADADA",
    units=2.0,
    distance=13.0,
    pitch=math.radians(-10),
    ref_px=360,
    light_scale=1.55,
    light_gain=1.25,
    layers=[
        Layer("hull"),
        Layer("tint"),
        Layer("eye", frames=len(EYE_YAW)),
        Layer("iris", frames=len(EYE_YAW)),
        # Right-hand rotors only: the client mirrors them. Four phases of the smeared blades.
        Layer("rotor_top", frames=PHASES, shadow=False),
        Layer("rotor_low", frames=PHASES, shadow=False),
    ],
)

ROTOR_TILT = math.radians(15)
AXIS = (0, math.cos(ROTOR_TILT), -math.sin(ROTOR_TILT))
FRONT = (0, 0, -1)
# Small guards: solid parts must stay close to the arm capsules (radius 0.07 hull widths), or a shot through one misses.
ROTOR_R = 0.270


def at(u, v, z):
    """Model point at depth z that is drawn at (u, v) hull widths from the centre, v down."""
    p = np.array([0.0, 0.0, z])
    for _ in range(12):
        d = place(p, ASSET.placement)[2]
        q = ASSET.to_ref(p)
        k = d / ASSET.focal
        p = p + np.array([(u - q[0]) * k, -(v - q[1]) * k, 0])
    return p


# name: motor centre (arm tip), arm root. Motor and rotor hub together are centred on ARM_TO of droneBody.ts.
ARMS = {
    "top": (at(0.75, -0.278, 0.35), at(0.27, -0.10, 0.25)),
    # Flatter than the upper arm, so it passes below its rotor.
    "low": (at(0.75, 0.350, -0.25), at(0.25, 0.215, -0.05)),
}
EYE = at(0, 0, -0.62)


def unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v)


def both(k, *objs):
    for o in objs:
        k.mirrored(o)


def ring_arc(r0, r1, a0, a1, n=24):
    """Flat ring segment as a profile (degrees, counter-clockwise)."""
    t = [math.radians(a0 + (a1 - a0) * i / n) for i in range(n + 1)]
    return [(r1 * math.cos(a), r1 * math.sin(a)) for a in t] + [(r0 * math.cos(a), r0 * math.sin(a)) for a in reversed(t)]


def chassis(k):
    k.layer("hull")
    # Core box: long octagon, tapered to the rear.
    prof = lambda w, h, c: chamfer_rect(-w, w, -h, h, c)
    core = k.loft([(-0.50, prof(0.56, 0.42, 0.16)), (-0.36, prof(0.70, 0.49, 0.18)), (0.35, prof(0.66, 0.47, 0.18)), (0.70, prof(0.40, 0.30, 0.12))], "gunmetal_dark", bevel=0.02)
    # Turret well.
    k.cut(core, k.cyl((EYE[0], EYE[1], -0.9), (0, 0, 1), 0.36, 0.75, "void"))
    # Top deck: vented spine plate.
    deck = k.prism(chamfer_rect(-0.27, 0.27, -0.42, 0.42, 0.10), 0.420, 0.505, "gunmetal", bevel=0.014, axis="y")
    k.slots(deck, (0, 0.505, -0.20), (0, 1, 0), 5, (0, 0, 0.11), (0.30, 0.045), 0.05)
    for s in (-1, 1):
        k.screw((s * 0.20, 0.505, -0.34), (0, 1, 0), 0.024, into=deck)
    # Rear stabiliser fins, canted outwards, with a steel antenna tip.
    fin = k.prism([(0.10, 0.40), (0.56, 0.40), (0.60, 0.49), (0.42, 0.49)], -0.014, 0.014, "gunmetal_dark", bevel=0.007, axis="x")
    tip = k.prism([(0.415, 0.482), (0.605, 0.482), (0.62, 0.515), (0.47, 0.515)], -0.019, 0.019, "steel", bevel=0.008, axis="x")
    for o in (fin, tip):
        k.turn(o, "z", -24, about=(0, 0.40, 0))
        k.move(o, x=0.40)
    both(k, fin, tip)
    # Belly pack: battery ledge with ribs left and right of the turret, inside the hull's hit shape.
    pack = k.loft([(-0.46, chamfer_rect(-0.44, 0.44, -0.485, -0.30, (0.07, 0.02))), (0.30, chamfer_rect(-0.36, 0.36, -0.485, -0.30, (0.07, 0.02)))], "gunmetal", bevel=0.016)
    for s in (-1, 1):
        k.slots(pack, (s * 0.33, -0.420, -0.46), FRONT, 4, (s * 0.034, 0, 0), (0.016, 0.070), 0.05)


def cheeks(k):
    """Ceramic armour left and right of the eye: the light mass of the drone, out to the hull half width."""
    n = unit((0.34, 0.03, -1))
    k.layer("hull")
    # Carrier under the armour.
    car = k.loft([(-0.40, [(0.42, -0.36), (0.80, -0.30), (0.95, -0.06), (0.95, 0.10), (0.80, 0.34), (0.42, 0.42)]), (0.30, [(0.42, -0.32), (0.72, -0.24), (0.82, -0.06), (0.82, 0.10), (0.72, 0.26), (0.42, 0.36)])], "polymer_dark", bevel=0.018)
    k.slots(car, (0.93, 0.02, -0.16), (1, 0, 0.13), 4, (0, 0, 0.09), (0.035, 0.18), 0.05)
    # Plates: profile in the plate's own plane (u: viewer's right = +x when seen from the front).
    o = np.array([0.70, 0.02, -0.425])
    flip = lambda pts: pts
    upper = [(-0.215, 0.10), (-0.03, 0.055), (0.285, 0.055), (0.285, 0.11), (0.13, 0.335), (-0.20, 0.405)]
    lower = [(-0.215, -0.10), (-0.20, -0.375), (0.12, -0.315), (0.285, -0.10), (0.285, -0.030), (-0.03, -0.030)]
    a = k.on(o, n, flip(upper), 0.085, "ceramic", bevel=0.020, up=(0, 1, 0))
    b = k.on(o, n, flip(lower), 0.085, "ceramic", bevel=0.020, up=(0, 1, 0))
    f = frame(n)
    p = lambda u, v, h=0.085: o + f @ np.array([u, v, h])
    k.groove(a, [p(-0.10, 0.36), p(-0.10, 0.20), p(0.02, 0.13), p(0.24, 0.13)], n, 0.012, 0.014)
    k.groove(b, [p(-0.10, -0.36), p(-0.10, -0.16), p(0.04, -0.105), p(0.27, -0.105)], n, 0.012, 0.014)
    k.slots(b, p(-0.045, -0.235), n, 4, f @ np.array([0.052, 0.012, 0]), (0.022, 0.11), 0.05, slant=0.25, up=(0, 1, 0))
    s1 = k.screw(p(-0.155, 0.325), n, 0.022, into=a, spin=10)
    s2 = k.screw(p(-0.155, -0.300), n, 0.022, into=b, spin=40)
    s3 = k.screw(p(0.225, 0.090), n, 0.016, into=a, spin=25)
    dash = k.on(p(0.05, 0.265), n, [(-0.055, -0.010), (0.055, -0.010), (0.045, 0.010), (-0.065, 0.010)], 0.0015, "print_dark", up=(0, 1, 0))
    both(k, car, a, b, s1, s2, s3, dash)
    k.layer("tint")
    # Colour: the long bar between the plates and a slim upper blade.
    bar = k.on(p(0.0, 0.0125, 0.0), n, [(-0.035, -0.030), (0.292, -0.030), (0.292, 0.030), (-0.035, 0.030)], 0.066, "enamel", bevel=0.008, up=(0, 1, 0))
    blade = k.on(p(0.0, 0.0, 0.085), n, [(-0.075, 0.205), (0.035, 0.150), (0.185, 0.150), (0.105, 0.225), (-0.075, 0.245)], 0.012, "enamel", bevel=0.005, up=(0, 1, 0))
    both(k, bar, blade)


def frame(n):
    n = unit(n)
    v = np.array([0.0, 1.0, 0.0])
    v = unit(v - n * np.dot(v, n))
    return np.stack([np.cross(n, v), v, n], axis=1)


def turret(k):
    k.layer("hull")
    c = EYE
    z = -0.50
    # Collar with a knurled drive ring, bezel, eight screws, hood.
    k.tube((c[0], c[1], z - 0.10), (0, 0, 1), 0.470, 0.36, 0.16, "gunmetal", bevel=0.026, sides=96)
    ring = k.tube((c[0], c[1], z - 0.165), (0, 0, 1), 0.425, 0.345, 0.08, "gunmetal_dark", bevel=0.014, sides=96)
    for i in range(8):
        t = math.radians(22.5 + i * 45)
        k.screw((c[0] + 0.386 * math.cos(t), c[1] + 0.386 * math.sin(t), z - 0.165), FRONT, 0.017, into=ring, spin=i * 17)
    k.tube((c[0], c[1], z - 0.150), (0, 0, 1), 0.352, 0.318, 0.10, "rubber", bevel=0.008, sides=96)
    # Hood: an arched visor over the eye.
    hood = k.on((c[0], c[1], z - 0.02), FRONT, ring_arc(0.435, 0.525, 32, 148, 40), 0.235, "gunmetal_dark", bevel=0.018, up=(0, 1, 0))
    k.cut(hood, k.on((c[0], c[1] + 0.48, z - 0.255), FRONT, chamfer_rect(-0.13, 0.13, -0.03, 0.2, 0.02), 0.05, "gunmetal_dark", up=(0, 1, 0), sink=0.05))
    # Lower jaw: the pitch actuator.
    k.on((c[0], c[1], z - 0.02), FRONT, ring_arc(0.44, 0.515, 236, 304, 24), 0.12, "steel_dark", bevel=0.014, up=(0, 1, 0))
    k.layer("tint")
    # Two short light bars on the hood edge.
    for s in (-1, 1):
        a = 90 + s * 34
        k.on((c[0], c[1], z - 0.255), FRONT, ring_arc(0.462, 0.500, a - 11, a + 11, 10), 0.010, "lamp", bevel=0.003, up=(0, 1, 0))


def eye(k):
    """Ball gimbal: turned by pose() about its own centre, so it is modelled around the origin."""
    k.layer("eye")
    ball = k.lathe([(0, -0.30)] + [(0.30 * math.sin(math.radians(a)), -0.30 * math.cos(math.radians(a))) for a in range(6, 176, 5)] + [(0, 0.30)], (0, 0, 0), (0, 0, 1), "polymer_dark", 96)
    k.cut(ball, k.cyl((0, 0, -0.5), (0, 0, 1), 0.222, 0.31, "void"))
    k.tube((0, 0, -0.262), (0, 0, 1), 0.246, 0.204, 0.10, "steel_dark", bevel=0.010, sides=96)
    # Dark floor of the lens with aperture blades and the pupil barrel.
    k.cyl((0, 0, -0.205), (0, 0, 1), 0.206, 0.05, "polymer_dark", sides=96)
    for a in range(0, 360, 30):
        t = math.radians(a)
        d = (math.cos(t), math.sin(t), 0)
        k.on((0.100 * d[0], 0.100 * d[1], -0.205), FRONT, chamfer_rect(-0.006, 0.006, -0.018, 0.018, 0.002), 0.006, "steel_dark", up=d)
    k.tube((0, 0, -0.222), (0, 0, 1), 0.074, 0.060, 0.03, "steel", bevel=0.004, sides=64)
    # Gimbal marks on the ball.
    for a in (45, 135, 225, 315):
        t = math.radians(a)
        d = np.array([math.cos(t) * 0.86, math.sin(t) * 0.86, -0.51])
        k.cyl(d * 0.292, d, 0.018, 0.014, "steel_dark", bevel=0.004, sides=24)
    k.layer("iris")
    lit = k.mats.custom("iris", color="#F0F0F0", rough=0.3, vary=0.0, wear=0.0, grain=0.0, emit=2.2)
    for a in (0, 120, 240):  # three-part light ring
        k.on((0, 0, -0.206), FRONT, ring_arc(0.142, 0.182, a + 37, a + 143, 28), 0.012, lit, bevel=0.003, up=(0, 1, 0))
    k.lathe([(0, -0.236), (0.024, -0.234), (0.044, -0.226), (0.052, -0.21), (0, -0.21)], (0, 0, 0), (0, 0, 1), lit, 48)


def arm(k, name):
    tip, root = ARMS[name]
    up = np.array(AXIS)
    d = tip - root
    L = np.linalg.norm(d)
    d = d / L
    k.layer("hull")
    parts = []
    # Two-stage beam: shoulder block, slim blade, clamp.
    beam = lambda a0, a1, w, h, mat, b, c: k.on(root + d * L * a0, d, chamfer_rect(-w, w, -h, h, c), L * (a1 - a0), mat, bevel=b, up=(0, 1, 0))
    parts.append(beam(-0.05, 0.40, 0.085, 0.105, "polymer", 0.016, 0.035))
    parts.append(beam(0.36, 0.90, 0.055, 0.062, "gunmetal_dark", 0.012, 0.022))
    parts.append(beam(0.385, 0.45, 0.100, 0.115, "steel_dark", 0.012, 0.035))
    parts.append(beam(0.70, 0.735, 0.068, 0.078, "steel_dark", 0.008, 0.025))
    # Power cable along the lower front edge.
    side = np.cross(d, (0, 0, 1))
    low = -unit(side) if side[1] > 0 else unit(side)
    off = low * 0.075 + np.array([0, 0, -0.045])
    parts.append(k.wire([root + d * L * 0.30 + off, root + d * L * 0.45 + off * 1.5, root + d * L * 0.62 + off * 1.25, root + d * L * 0.84 + off * 1.2, tip + off * 1.1], 0.015, "rubber"))
    # Pale strakes along the upper edge of both stages.
    rim = k.mats.custom("rim", color="#98A3AB", rough=0.42, vary=0.05, wear=0.0, grain=0.05, specular=0.6)
    f = frame(d)
    strake = lambda a0, a1, h: k.on(root + d * L * a0 + f[:, 1] * h, d, chamfer_rect(-0.030, 0.030, -0.010, 0.012, 0.005), L * (a1 - a0), rim, bevel=0.004, up=(0, 1, 0))
    parts.append(strake(0.00, 0.375, 0.109))
    parts.append(strake(0.46, 0.695, 0.066))
    # Motor pod: base cup, finned bell, top cap.
    base = tip - up * 0.115
    parts.append(k.cyl(base, up, 0.115, 0.075, "polymer", bevel=0.02, r1=0.148))
    parts.append(k.cyl(base - up * 0.018, up, 0.070, 0.04, "steel_dark", bevel=0.012))
    parts.append(k.knurl(base + up * 0.075, up, 0.145, 0.095, 26, 0.016, "steel", bevel=0.012))
    parts.append(k.cyl(base + up * 0.165, up, 0.130, 0.035, rim, bevel=0.012))
    parts.append(k.cyl(base + up * 0.195, up, 0.045, 0.080, "steel", bevel=0.010))
    # Rotor guard: a closed ring around the blades with a pale top edge.
    hub = base + up * 0.21
    parts.append(k.tube(hub - up * 0.030, up, ROTOR_R + 0.036, ROTOR_R + 0.014, 0.050, "polymer", bevel=0.008, sides=128))
    parts.append(k.tube(hub + up * 0.020, up, ROTOR_R + 0.034, ROTOR_R + 0.017, 0.012, rim, bevel=0.004, sides=128))
    for a in (-52, 0, 52):
        t = math.radians(a)
        r = unit(np.array([math.cos(t), 0, math.sin(t)]) - up * np.dot((math.cos(t), 0, math.sin(t)), up))
        parts.append(k.on(base + up * 0.050 + r * 0.12, unit(r * (ROTOR_R - 0.09) + up * 0.135), chamfer_rect(-0.012, 0.012, -0.018, 0.018, 0.005), math.hypot(ROTOR_R - 0.09, 0.135), "polymer", bevel=0.005, up=up))
    # Bracket: where the ring crosses the arm, a post and a clamp tie the two together.
    r = -d - up * np.dot(-d, up)
    r = unit(r)
    seat = hub + r * (ROTOR_R + 0.024)
    foot = root + d * np.dot(seat - root, d)
    post = seat - foot
    parts.append(k.on(foot, unit(post), chamfer_rect(-0.030, 0.030, -0.022, 0.022, 0.008), np.linalg.norm(post), "steel_dark", bevel=0.006, up=(0, 0, 1)))
    parts.append(k.on(seat - up * 0.040, up, chamfer_rect(-0.055, 0.055, -0.024, 0.024, 0.010), 0.068, "gunmetal", bevel=0.010, up=r))
    both(k, *parts)
    k.layer("tint")
    band = k.tube(base + up * 0.056, up, 0.158, 0.13, 0.034, "enamel", bevel=0.004, sides=80)
    cap = k.on(hub + unit([1, 0, 0]) * (ROTOR_R + 0.034), (1, 0, 0), chamfer_rect(-0.09, 0.09, -0.036, 0.024, 0.02), 0.012, "enamel", bevel=0.005, up=up)
    both(k, band, cap)
    return hub


def smear_material(k):
    m = bpy.data.materials.new("smear")
    m.use_nodes = True
    n, link = m.node_tree.nodes, m.node_tree.links.new
    n.clear()
    out = n.new("ShaderNodeOutputMaterial")
    mix = n.new("ShaderNodeMixShader")
    att = n.new("ShaderNodeAttribute")
    att.attribute_name = "smear"
    clear = n.new("ShaderNodeBsdfTransparent")
    d = n.new("ShaderNodeBsdfPrincipled")
    d.inputs["Base Color"].default_value = (0.075, 0.082, 0.09, 1)
    d.inputs["Roughness"].default_value = 0.9
    d.inputs["Specular IOR Level"].default_value = 0.1
    link(att.outputs["Fac"], mix.inputs[0])
    link(clear.outputs[0], mix.inputs[1])
    link(d.outputs[0], mix.inputs[2])
    link(mix.outputs[0], out.inputs[0])
    return m


def rotor(k, name, hub):
    """Blades smeared by motion: a disc whose opacity follows two blades swept over 70 degrees. The phase is baked by
    pose() into the `smear` attribute."""
    k.layer("rotor_" + name)
    up = np.array(AXIS)
    u = unit(np.cross(up, (0, 0, 1)))
    v = np.cross(up, u)
    bm = bmesh.new()
    rings, seg = 20, 144
    vs = []
    for i in range(rings + 1):
        r = 0.05 + (ROTOR_R - 0.05) * i / rings
        row = []
        for j in range(seg):
            a = 2 * math.pi * j / seg
            p = hub + up * 0.02 + u * r * math.cos(a) + v * r * math.sin(a)
            row.append(bm.verts.new((p[0], p[2], p[1])))
        vs.append(row)
    for i in range(rings):
        for j in range(seg):
            bm.faces.new((vs[i][j], vs[i][(j + 1) % seg], vs[i + 1][(j + 1) % seg], vs[i + 1][j]))
    o = k._new(bm, smear_material(k), 0, name="smear_" + name)
    o.data.attributes.new("smear", "FLOAT", "POINT")
    k.objects(k.current)
    # Spinner nut.
    k.cyl(hub + up * 0.005, up, 0.050, 0.05, "steel_dark", bevel=0.014, sides=32)
    return o


def pose(k, layer, frame_no):
    if layer in ("eye", "iris"):
        yaw = EYE_YAW[frame_no]
        for l in ("eye", "iris"):
            k.pose(k.objects(l), yaw=-yaw, pitch=10, move=(EYE[0], EYE[1], -0.56))
    if layer.startswith("rotor_"):
        rings, seg = 20, 144
        phase = 180 / PHASES * frame_no
        vals = []
        for i in range(rings + 1):
            r = i / rings
            body = min(1, r / 0.12) * (1 - 0.35 * r)
            for j in range(seg):
                a = (360 * j / seg - phase) % 180
                sweep = 1 - a / 85 if a < 85 else 0  # sharp leading edge, fading tail
                lead = min(1, (180 - a) / 6) if a > 174 else 0
                blade = max(sweep, 1 - lead if lead else 0)
                edge = 0.16 if i >= rings - 1 else 0
                vals.append(0.13 + 0.62 * body * blade + edge)
        for o in k.objects(layer):
            if "smear" in o.data.attributes:
                o.data.attributes["smear"].data.foreach_set("value", vals)
                o.data.update()


def build(k):
    chassis(k)
    cheeks(k)
    turret(k)
    eye(k)
    for name in ("top", "low"):
        hub = arm(k, name)
        rotor(k, name, hub)
