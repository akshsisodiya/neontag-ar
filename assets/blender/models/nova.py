"""Nova Cannon (bonus weapon): short, wide-bore and heavy. The player looks into the chamber, a slow turbine behind a
champagne bezel; a stack of thick heat fins and a flared mouth make the silhouette. Nothing is shared with the lance."""

import math

import bmesh
import bpy

from nt3d import Gun, Layer, Pose, key
from nt3d.kit import chamfer_rect, mirror_x, ngon, round_rect
from nt3d.materials import srgb
from nt3d.view import Placement

CY = 0.07  # bore / chamber axis
KICK = (0, 0, -0.24)
TURN = 2 * math.pi

ASSET = Gun(
    id="nova",
    accent="#E2C48F",
    placement=Placement(-0.135, 0.06, 0.06, 0.70, -1.06, 2.66),
    muzzle=(0, CY, 2.06),
    grip=(0, -0.3, 0.2),
    pose=Pose(dip_x=-0.02, dip_y=0.12, rot=-0.16),
    layers=[
        # Mouth and inner barrel run back into the fins.
        # The bottom of the chamber. It lies under the turbine, and the frame over both: the rim cuts and shades the blades.
        Layer("tunnel", shadow=False),
        Layer("barrel", pivot=(0, CY, 1.75), fire=[key(0), key(50, move=KICK, ease="out"), key(120, move=KICK), key(480, ease="inout")]),
        # Chamber turbine: turns slowly, spins up with a shot. `disc`: rotates in its own plane, not in the screen's.
        Layer(
            "rotor",
            pivot=(0, CY, -0.315),
            standalone=True,
            disc=True,
            idle=[key(0), key(30000, rot=TURN)],
            fire=[key(0), key(1300, rot=TURN, ease="out")],
        ),
        Layer("frame"),
        # Fin gaps stay warm for a moment after a shot (dim, no glow).
        Layer("heat", rest=0, fire=[key(0, alpha=0), key(60, alpha=0.65, ease="out"), key(220, alpha=0.65), key(1500, alpha=0, ease="out")]),
    ],
)


def arc(r0, r1, a0, a1, n=10):
    """Ring segment outline (degrees, counter-clockwise from the viewer's right)."""
    out = [(r1 * math.cos(math.radians(a0 + (a1 - a0) * i / n)), r1 * math.sin(math.radians(a0 + (a1 - a0) * i / n))) for i in range(n + 1)]
    return out + [(r0 * math.cos(math.radians(a1 + (a0 - a1) * i / n)), r0 * math.sin(math.radians(a1 + (a0 - a1) * i / n))) for i in range(n + 1)]


def side(s, pts):
    """(z, y) outline -> profile for k.on() on the flank with normal (s, 0, 0)."""
    return [(s * z, y) for z, y in pts]


def insert(k, target, x, y, z, r, mat):
    """Sight insert facing the player: a small dot sunk in a dark well."""
    k.cut(target, k.cyl((x, y, z - 0.1), (0, 0, 1), r * 1.65, 0.1 + r * 1.4, "void", sides=32))
    k.cyl((x, y, z + r * 0.5), (0, 0, 1), r, r, mat, bevel=r * 0.2, sides=24)


def painted(name, color):
    """Metal whose light and shade come mostly from the `tone` vertex attribute (see rotor()). The turbine is one sprite
    that turns, so light baked from one side would travel around with it; painted shade is the same in every position."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    n, link = mat.node_tree.nodes, mat.node_tree.links.new
    b = next(x for x in n if x.type == "BSDF_PRINCIPLED")
    tone = n.new("ShaderNodeAttribute")
    tone.attribute_name = "tone"
    for socket, k in (("Base Color", 0.45), ("Emission Color", 1.0)):
        mul = n.new("ShaderNodeVectorMath")
        mul.operation = "MULTIPLY"
        link(tone.outputs["Color"], mul.inputs[0])
        mul.inputs[1].default_value = [c * k for c in srgb(color)]
        link(mul.outputs[0], b.inputs[socket])
    b.inputs["Emission Strength"].default_value = 0.8
    b.inputs["Metallic"].default_value = 0.3
    b.inputs["Roughness"].default_value = 0.5
    return mat


def housing(k, gold):
    k.layer("frame")
    # Chamber housing: faceted block, one step narrower at the front.
    body = k.loft(
        [
            (-0.34, chamfer_rect(-0.335, 0.335, -0.275, 0.405, (0.12, 0.15))),
            (0.42, chamfer_rect(-0.345, 0.345, -0.285, 0.415, (0.12, 0.15))),
            (0.56, chamfer_rect(-0.300, 0.300, -0.240, 0.370, (0.11, 0.13))),
        ],
        "gunmetal_dark",
        bevel=0.018,
    )
    k.cut(body, k.cyl((0, CY, -0.6), (0, 0, 1), 0.268, 0.62, "void"))
    # Rear face plate with corner lugs.
    n = (0, 0, -1)
    face = k.prism(chamfer_rect(-0.312, 0.312, -0.252, 0.382, (0.11, 0.14)), -0.375, -0.335, "gunmetal", bevel=0.012)
    k.cut(face, k.cyl((0, CY, -0.6), (0, 0, 1), 0.285, 0.5))
    for x, y in ((-0.243, 0.292), (0.243, 0.292), (-0.250, -0.172), (0.250, -0.172)):
        lug = k.on((x, y, -0.372), n, ngon(0, 0, 0.056, 6, math.pi / 6), 0.028, "steel_dark", bevel=0.007)
        k.screw((x, y, -0.400), n, 0.026, into=lug, spin=17)
    # Bezel: a wide gunmetal seat, in it a narrow bronze ring with notches and a lit six-part arc.
    seat = k.tube((0, CY, -0.405), (0, 0, 1), 0.300, 0.236, 0.12, "gunmetal_dark", bevel=0.012, sides=96)
    for i in range(24):
        t = math.radians(7.5 + 15 * i)
        k.cut(seat, k.on((0.291 * math.cos(t), CY + 0.291 * math.sin(t), -0.405), n, chamfer_rect(-0.004, 0.004, -0.007, 0.007, 0), 0.05, "void", up=(math.cos(t), math.sin(t), 0), sink=0.008))
    bronze = k.mats.custom("bronze", color="#665A47", metallic=0.9, rough=0.42, vary=0.10, wear=0.15, grain=0.05)
    ring = k.tube((0, CY, -0.434), (0, 0, 1), 0.278, 0.233, 0.035, bronze, bevel=0.009, sides=96)
    for i in range(12):
        t = math.radians(15 + 30 * i)
        if 100 < 15 + 30 * i < 200:
            continue
        # Every second notch is a wide gunmetal clamp, so the bronze never closes to a full bright circle.
        if i % 2:
            k.on((0, CY, -0.434), n, arc(0.231, 0.280, 15 + 30 * i - 7, 15 + 30 * i + 7, 6), 0.007, "gunmetal_dark", bevel=0.004)
        else:
            k.cut(ring, k.on((0.256 * math.cos(t), CY + 0.256 * math.sin(t), -0.434), n, chamfer_rect(-0.006, 0.006, -0.014, 0.014, 0.003), 0.05, "void", up=(math.cos(t), math.sin(t), 0), sink=0.012))
    k.cut(ring, k.on((0, CY, -0.434), n, arc(0.2445, 0.2675, 96, 204, 24), 0.05, "polymer_dark", sink=0.010))
    for i in range(6):
        k.on((0, CY, -0.426), n, arc(0.2485, 0.2635, 99 + i * 17.2, 113 + i * 17.2, 5), 0.005, "lamp")
    # Two dark steps lead down to the turbine and narrow the opening.
    k.tube((0, CY, -0.400), (0, 0, 1), 0.268, 0.214, 0.05, "gunmetal_dark", bevel=0.010, sides=96)
    k.tube((0, CY, -0.352), (0, 0, 1), 0.268, 0.194, 0.12, "polymer_dark", bevel=0.010, sides=96)
    # Flanks: ceramic armour with a sunk vent field, a dial-like pressure port, bolts.
    shell = k.mats.custom("shell", color="#6A7074", rough=0.45, wear=0.14, grain=0.05, coat=0.1)
    mark = k.mats.custom("mark", color="#A8906A", rough=0.5, vary=0.0, wear=0.0, grain=0.0, emit=0.12)
    for s in (-1, 1):
        m = (s, 0, 0)
        plate = k.on((s * 0.336, 0.075, 0.045), m, side(s, [(-0.335, -0.165), (0.250, -0.165), (0.335, -0.080), (0.335, 0.165), (-0.255, 0.165), (-0.335, 0.085)]), 0.034, shell, bevel=0.011, sink=0.03)
        k.cut(plate, k.on((s * 0.370, 0.075, 0.150), m, side(s, chamfer_rect(-0.150, 0.150, -0.105, 0.115, (0.0, 0.06, 0.0, 0.06))), 0.05, "polymer_dark", sink=0.026))
        for i in range(5):
            fin = k.on((s * 0.342, 0.080, 0.035 + i * 0.058), m, side(s, [(-0.012 - 0.022, -0.098), (0.012 - 0.022, -0.098), (0.012 + 0.022, 0.100), (-0.012 + 0.022, 0.100)]), 0.026, "gunmetal", bevel=0.005)
        k.cyl((s * 0.364, 0.150, -0.175), m, 0.050, 0.014, "steel_dark", bevel=0.004)
        k.tube((s * 0.372, 0.150, -0.175), m, 0.041, 0.027, 0.012, gold, bevel=0.003)
        k.screw((s * 0.378, 0.150, -0.175), m, 0.018, spin=30)
        # Charge marks: three small inserts in a dark slot.
        k.cut(plate, k.on((s * 0.370, -0.012, -0.175), m, side(s, chamfer_rect(-0.074, 0.074, -0.022, 0.022, 0.009)), 0.05, "void", sink=0.016))
        for i in range(3):
            k.on((s * 0.354, -0.012, -0.222 + i * 0.047), m, side(s, chamfer_rect(-0.016, 0.016, -0.010, 0.010, 0.003)), 0.008, mark, bevel=0.003)
        k.screw((s * 0.370, -0.052, -0.240), m, 0.015, into=plate, spin=10)
        k.screw((s * 0.370, 0.205, 0.345), m, 0.015, into=plate, spin=50)
        # Upper chamfer: a flush latch with a pull at the back, a slatted vent in front of it.
        up = (s * 0.707, 0.707, 0)

        def on(z, d, prof, h, mat, bevel=0.0, sink=0.0):
            return k.on((s * (0.265 + d), 0.335 + d, z), up, side(s, prof), h, mat, bevel=bevel, sink=sink)

        k.cut(body, on(-0.15, 0, chamfer_rect(-0.125, 0.125, -0.050, 0.050, 0.020), 0.05, "void", sink=0.022))
        lid = on(-0.15, -0.013, chamfer_rect(-0.118, 0.118, -0.043, 0.043, 0.017), 0.014, "gunmetal", bevel=0.005)
        k.cut(lid, on(-0.095, 0, round_rect(-0.044, 0.044, -0.025, 0.025, 0.022, 5), 0.05, "void", sink=0.020))
        on(-0.095, -0.016, chamfer_rect(-0.011, 0.011, -0.030, 0.030, 0.003), 0.018, "steel_dark", bevel=0.004)
        k.screw((s * 0.2635, 0.3335, -0.225), up, 0.014, into=lid, mat="steel_dark", spin=20)
        k.cut(body, on(0.20, 0, [(-0.170, -0.050), (0.150, -0.050), (0.170, -0.030), (0.170, 0.050), (-0.150, 0.050), (-0.170, 0.030)], 0.05, "void", sink=0.040))
        for i in range(6):
            c = -0.128 + i * 0.051
            on(0.20, -0.026, [(c - 0.024, -0.052), (c - 0.002, -0.052), (c + 0.024, 0.052), (c + 0.002, 0.052)], 0.020, "gunmetal", bevel=0.005)


def tunnel(k):
    """What shows between the blades: a dark floor with slanted stator struts. It lies close behind them: further down,
    the wall of the frame would cover their tips."""
    k.layer("tunnel")
    k.cyl((0, CY, -0.280), (0, 0, 1), 0.200, 0.02, "void")
    for i in range(7):
        t = math.radians(360 / 7 * i + 10)
        k.on((0.14 * math.cos(t), CY + 0.14 * math.sin(t), -0.279), (0, 0, -1), chamfer_rect(-0.012, 0.012, -0.05, 0.05, 0.004), 0.008, "gunmetal_dark", bevel=0.003, up=(math.cos(t), math.sin(t), 0))


def fins(k, gold):
    k.layer("frame")
    # Core sleeve and six thick plates; every plate is notched so the cooling pipes pass through.
    core = k.tube((0, CY, 0.50), (0, 0, 1), 0.255, 0.215, 0.98, "gunmetal_dark", bevel=0.01)
    for i in range(6):
        z = 0.625 + i * 0.128
        g = 1.0 - 0.012 * i
        prof = chamfer_rect(-0.372 * g, 0.372 * g, CY - 0.355 * g, CY + 0.365 * g, (0.15 * g, 0.17 * g))
        fin = k.prism(prof, z, z + 0.066, "gunmetal", bevel=0.013)
        k.cut(fin, k.cyl((0, CY, z - 0.2), (0, 0, 1), 0.245, 0.6))
        for s in (-1, 1):
            k.cut(fin, k.box(min(s * 0.330, s * 0.5), max(s * 0.330, s * 0.5), CY - 0.075, CY + 0.075, z - 0.1, z + 0.2, "void"))
        k.cut(fin, k.box(-0.085, 0.085, CY + 0.315, 0.6, z - 0.1, z + 0.2, "void"))
    # Front clamp plate.
    clamp = k.prism(chamfer_rect(-0.335, 0.335, CY - 0.325, CY + 0.335, (0.14, 0.16)), 1.40, 1.485, "steel_dark", bevel=0.014)
    k.cut(clamp, k.cyl((0, CY, 1.2), (0, 0, 1), 0.232, 0.6))
    # Flank pistons in the notches.
    for s in (-1, 1):
        x = s * 0.362
        k.cyl((x, CY, 0.44), (0, 0, 1), 0.052, 0.52, "ceramic_dark", bevel=0.010, sides=48)
        k.tube((x, CY, 0.945), (0, 0, 1), 0.058, 0.03, 0.038, gold, bevel=0.005, sides=48)
        k.cyl((x, CY, 0.95), (0, 0, 1), 0.031, 0.50, "steel", bevel=0.005, sides=40)
        k.cyl((x, CY, 1.39), (0, 0, 1), 0.050, 0.085, "steel_dark", bevel=0.010, sides=48)
        k.box(min(s * 0.30, x), max(s * 0.30, x), CY - 0.035, CY + 0.035, 1.405, 1.465, "steel_dark", bevel=0.008)


def top(k, gold):
    k.layer("frame")
    # Carry bridge: a low arched bar over chamber and fins, with an aiming channel instead of a scope.
    bar = k.prism([(-0.23, 0.395), (-0.17, 0.500), (0.02, 0.535), (1.18, 0.515), (1.36, 0.415), (1.30, 0.395), (1.12, 0.462), (0.34, 0.468), (0.24, 0.395)], -0.070, 0.070, "polymer", bevel=0.014, axis="x")
    k.cut(bar, k.box(-0.030, 0.030, 0.497, 0.7, 0.06, 1.30, "void"))
    k.box(-0.012, 0.012, 0.485, 0.505, 0.10, 1.10, gold, bevel=0.004)
    sight = k.mats.custom("sight", color="#A48E66", rough=0.5, vary=0.0, wear=0.0, grain=0.0, emit=0.15)
    for s in (-1, 1):
        k.cut(bar, k.on((s * 0.070, 0.497, 0.62), (s, 0, 0), side(s, chamfer_rect(-0.42, 0.42, -0.011, 0.011, 0.005)), 0.05, "gunmetal_dark", sink=0.008))
        # Rear sight wings.
        wing = k.prism([(-0.125, 0.48), (-0.02, 0.51), (-0.045, 0.588), (-0.112, 0.588)], s * 0.050 - 0.021, s * 0.050 + 0.021, "steel_dark", bevel=0.006, axis="x")
        insert(k, wing, s * 0.050, 0.558, -0.114, 0.0085, sight)
        k.screw((s * 0.070, 0.452, 0.165), (s, 0, 0), 0.020, into=bar, spin=20)
    post = k.prism([(1.09, 0.49), (1.24, 0.48), (1.21, 0.588), (1.13, 0.588)], -0.024, 0.024, "steel_dark", bevel=0.005, axis="x")
    insert(k, post, 0, 0.560, 1.126, 0.012, sight)


def lower(k, gold):
    k.layer("frame")
    keel = k.prism([(-0.30, -0.24), (-0.20, -0.36), (0.55, -0.36), (0.75, -0.30), (1.34, -0.30), (1.42, -0.22), (1.42, -0.18), (-0.30, -0.18)], -0.180, 0.180, "polymer", bevel=0.020, axis="x")
    k.cut(keel, k.cyl((0, CY, 0.3), (0, 0, 1), 0.262, 1.5))
    for s in (-1, 1):
        k.groove(keel, [(s * 0.18, -0.305, -0.14), (s * 0.18, -0.305, 0.52)], (s, 0, 0), 0.012, 0.012)
    k.loft(
        [
            (-0.30, round_rect(-0.140, 0.140, -0.02, 0.44, 0.10)),
            (-0.52, round_rect(-0.150, 0.150, -0.09, 0.37, 0.11)),
            (-0.84, round_rect(-0.156, 0.156, -0.19, 0.25, 0.115)),
            (-1.06, round_rect(-0.160, 0.160, -0.26, 0.18, 0.11)),
        ],
        "grip",
        axis="y",
    )
    # Hard backstrap over the rubber, and a wide foot.
    k.loft(
        [
            (-0.32, round_rect(-0.064, 0.064, -0.050, 0.10, 0.028)),
            (-0.52, round_rect(-0.060, 0.060, -0.108, 0.05, 0.028)),
            (-0.84, round_rect(-0.052, 0.052, -0.208, -0.05, 0.026)),
            (-1.00, round_rect(-0.044, 0.044, -0.256, -0.12, 0.024)),
        ],
        "polymer",
        axis="y",
    )
    k.prism(round_rect(-0.172, 0.172, -0.285, 0.195, 0.10), -1.13, -1.05, "polymer", bevel=0.018, axis="y")
    guard = k.prism([(0.42, -0.33), (0.98, -0.33), (0.98, -0.42), (0.90, -0.56), (0.50, -0.56), (0.40, -0.46)], -0.06, 0.06, "polymer", bevel=0.016, axis="x")
    k.cut(guard, k.prism([(0.47, -0.2), (0.92, -0.2), (0.92, -0.41), (0.865, -0.505), (0.53, -0.505), (0.47, -0.44)], -0.2, 0.2, axis="x"))
    # Braided feed line from the housing to the clamp plate.
    k.wire([(-0.30, -0.20, 0.10), (-0.40, -0.24, 0.20), (-0.43, -0.25, 0.45), (-0.42, -0.24, 0.95), (-0.40, -0.22, 1.25), (-0.27, -0.14, 1.42)], 0.030)
    for z in (0.36, 0.72, 1.08):
        k.tube((-0.427, -0.247, z), (0, 0, 1), 0.040, 0.02, 0.05, "steel_dark", bevel=0.006, sides=32)


def barrel(k, gold):
    k.layer("barrel")
    k.tube((0, CY, 0.75), (0, 0, 1), 0.208, 0.16, 0.95, "steel", bevel=0.01, sides=80)
    # Mouth: flared octagonal crown with cooling windows and a champagne lip.
    k.tube((0, CY, 1.52), (0, 0, 1), 0.232, 0.17, 0.05, gold, bevel=0.008, sides=80)
    crown = k.loft([(1.60, ngon(0, CY, 0.255, 8, math.pi / 8)), (1.70, ngon(0, CY, 0.330, 8, math.pi / 8)), (1.98, ngon(0, CY, 0.350, 8, math.pi / 8)), (2.05, ngon(0, CY, 0.325, 8, math.pi / 8))], "gunmetal_dark", bevel=0.014)
    k.cut(crown, k.cyl((0, CY, 1.4), (0, 0, 1), 0.235, 1.0, "void"))
    for i in range(8):
        t = math.radians(45 * i)
        r = 0.312
        k.cut(crown, k.on((r * math.cos(t), CY + r * math.sin(t), 1.84), (math.cos(t), math.sin(t), 0), chamfer_rect(-0.070, 0.070, -0.070, 0.070, 0.025), 0.1, "void", up=(0, 0, 1), sink=0.06))
    k.prism(ngon(0, CY, 0.338, 8, math.pi / 8), 1.700, 1.728, gold, bevel=0.005)


def heat(k):
    k.layer("heat")
    warm = k.mats.custom("warm", color="#A8733F", rough=0.6, wear=0.0, grain=0.0, emit=0.30)
    # Thin skins on the rear faces of the fins: the part of them the player sees in the gaps.
    for i in range(1, 6):
        z = 0.625 + i * 0.128
        g = 0.965 - 0.012 * i
        skin = k.prism(chamfer_rect(-0.372 * g, 0.372 * g, CY - 0.355 * g, CY + 0.365 * g, (0.15 * g, 0.17 * g)), z - 0.004, z - 0.001, warm)
        k.cut(skin, k.box(-0.085, 0.085, CY + 0.315, 0.6, z - 0.1, z + 0.2), k.box(-0.5, -0.330, CY - 0.075, CY + 0.075, z - 0.1, z + 0.2), k.box(0.330, 0.5, CY - 0.075, CY + 0.075, z - 0.1, z + 0.2))


def rotor(k, gold):
    k.layer("rotor")
    n = (0, 0, -1)
    c = (0, CY)
    # Eleven swept, pitched blades: the leading edge stands proud, the trailing edge dives under the next blade.
    # Only the blades are in this layer; between them the static tunnel of the frame shows.
    metal = painted("blade", "#4A5055")
    count, nr, nt = 11, 16, 12
    r0, r1, span, z_front, z_back = 0.070, 0.190, 31.0, -0.325, -0.299
    for b in range(count):
        bm = bmesh.new()
        skins = []
        for back in (0, 1):
            rows = []
            for i in range(nr + 1):
                u = i / nr
                r = r0 + (r1 - r0) * u
                sweep = 360 / count * b + 46 * u**1.35
                row = []
                for j in range(nt + 1):
                    v = j / nt
                    a = math.radians(sweep + span * v)
                    z = z_front + (z_back - z_front) * (v**0.8) * (0.55 + 0.45 * u) + back * 0.005
                    row.append(bm.verts.new((r * math.cos(a), z, CY + r * math.sin(a))))  # Blender order: x, z, y
                rows.append(row)
            skins.append(rows)
        f, g = skins
        for i in range(nr):
            for j in range(nt):
                bm.faces.new((f[i][j], f[i + 1][j], f[i + 1][j + 1], f[i][j + 1]))
                bm.faces.new((g[i][j], g[i][j + 1], g[i + 1][j + 1], g[i + 1][j]))
        for i in range(nr):
            bm.faces.new((f[i][0], g[i][0], g[i + 1][0], f[i + 1][0]))
            bm.faces.new((f[i][nt], f[i + 1][nt], g[i + 1][nt], g[i][nt]))
        for j in range(nt):
            bm.faces.new((f[0][j], f[0][j + 1], g[0][j + 1], g[0][j]))
            bm.faces.new((f[nr][j], g[nr][j], g[nr][j + 1], f[nr][j + 1]))
        o = k._new(bm, metal, name="blade")
        # Shade by place on the blade: bright leading edge, dark where it dives under the next one and at hub and rim.
        tone = o.data.color_attributes.new("tone", "FLOAT_COLOR", "POINT")
        for i, (x, y, _) in enumerate(k.points(o)):
            r = math.hypot(x, y - CY)
            u = (r - r0) / (r1 - r0)
            a = math.degrees(math.atan2(y - CY, x)) - 360 / count * b - 46 * max(u, 0) ** 1.35
            v = min(max(((a + 180) % 360 - 180) / span, 0), 1)
            t = (0.20 + 0.80 * math.sin(math.pi * min(max(u * 0.92 + 0.02, 0), 1)) ** 1.2) * (0.10 + 0.90 * (1 - v) ** 1.5)
            t += 0.55 * max(0, 1 - v / 0.07) * (0.3 + 0.7 * math.sin(math.pi * min(max(u, 0), 1)))
            tone.data[i].color = (t, t, t, 1)
    core = k.mats.custom("core", color="#A07F4C", rough=0.45, vary=0.0, wear=0.0, grain=0.0, emit=0.25)
    # Hub: stepped spinner with a thin bronze ring, dark well, small lit core behind a three-arm cap.
    k.cyl((*c, -0.323), (0, 0, 1), 0.076, 0.05, "gunmetal_dark", bevel=0.010, sides=80)
    k.tube((*c, -0.330), (0, 0, 1), 0.058, 0.048, 0.02, gold, bevel=0.004, sides=80)
    k.cyl((*c, -0.3245), (0, 0, 1), 0.050, 0.01, "void")
    k.lathe([(0.0, -0.008), (0.018, -0.006), (0.034, 0.002)], (*c, -0.326), (0, 0, 1), core, 64)
    for i in range(3):
        k.on((*c, -0.326), n, arc(0.020, 0.051, 120 * i + 30 - 16, 120 * i + 30 + 16, 4), 0.010, "steel_dark", bevel=0.003)


def build(k):
    gold = k.mats.custom("champagne", color="#7C6B4E", metallic=0.9, rough=0.38, vary=0.10, wear=0.25, grain=0.05)
    tunnel(k)
    barrel(k, gold)
    housing(k, gold)
    fins(k, gold)
    top(k, gold)
    lower(k, gold)
    heat(k)
    rotor(k, gold)
