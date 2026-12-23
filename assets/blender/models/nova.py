"""Nova Cannon (bonus weapon): short, wide-bore and heavy. The player looks into the chamber, a slow turbine behind a
champagne bezel; a stack of thick heat fins and a flared mouth make the silhouette. Nothing is shared with the lance."""

import math

from nt3d import Gun, Layer, Pose, key
from nt3d.kit import chamfer_rect, mirror_x, ngon, round_rect
from nt3d.view import Placement

CY = 0.07  # bore / chamber axis
KICK = (0, 0, -0.24)
TURN = 2 * math.pi

ASSET = Gun(
    id="nova",
    accent="#E2C48F",
    placement=Placement(-0.15, 0.06, 0.06, 0.83, -0.955, 2.42),
    muzzle=(0, CY, 2.06),
    grip=(0, -0.3, 0.2),
    pose=Pose(dip_x=-0.02, dip_y=0.12, rot=-0.16),
    layers=[
        # Mouth and inner barrel run back into the fins.
        Layer("barrel", pivot=(0, CY, 1.75), fire=[key(0), key(50, move=KICK, ease="out"), key(120, move=KICK), key(480, ease="inout")]),
        Layer("frame"),
        # Fin gaps stay warm for a moment after a shot (dim, no glow).
        Layer("heat", rest=0, fire=[key(0, alpha=0), key(60, alpha=0.65, ease="out"), key(220, alpha=0.65), key(1500, alpha=0, ease="out")]),
        # Chamber turbine: turns slowly, spins up with a shot. `disc`: rotates in its own plane, not in the screen's.
        Layer(
            "rotor",
            pivot=(0, CY, -0.44),
            standalone=True,
            disc=True,
            idle=[key(0), key(30000, rot=TURN)],
            fire=[key(0), key(1300, rot=TURN, ease="out")],
        ),
    ],
)


def arc(r0, r1, a0, a1, n=10):
    """Ring segment outline (degrees, counter-clockwise from the viewer's right)."""
    out = [(r1 * math.cos(math.radians(a0 + (a1 - a0) * i / n)), r1 * math.sin(math.radians(a0 + (a1 - a0) * i / n))) for i in range(n + 1)]
    return out + [(r0 * math.cos(math.radians(a1 + (a0 - a1) * i / n)), r0 * math.sin(math.radians(a1 + (a0 - a1) * i / n))) for i in range(n + 1)]


def side(s, pts):
    """(z, y) outline -> profile for k.on() on the flank with normal (s, 0, 0)."""
    return [(s * z, y) for z, y in pts]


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
    # Bezel: champagne ring in a dark seat, with notches and a lit six-part arc.
    k.tube((0, CY, -0.405), (0, 0, 1), 0.300, 0.240, 0.12, "steel_dark", bevel=0.010, sides=96)
    ring = k.tube((0, CY, -0.440), (0, 0, 1), 0.286, 0.226, 0.09, gold, bevel=0.010, sides=96)
    for i in range(12):
        t = math.radians(15 + 30 * i)
        if 100 < 15 + 30 * i < 200:
            continue
        k.cut(ring, k.on((0.256 * math.cos(t), CY + 0.256 * math.sin(t), -0.440), n, chamfer_rect(-0.007, 0.007, -0.016, 0.016, 0.003), 0.05, "void", up=(math.cos(t), math.sin(t), 0), sink=0.012))
    k.cut(ring, k.on((0, CY, -0.440), n, [(x, y) for x, y in arc(0.243, 0.270, 96, 204, 24)], 0.05, "polymer_dark", sink=0.010))
    for i in range(6):
        k.on((0, CY, -0.432), n, arc(0.2475, 0.2655, 99 + i * 17.2, 113 + i * 17.2, 5), 0.006, "lamp")
    # Tunnel behind the turbine.
    k.cyl((0, CY, -0.30), (0, 0, 1), 0.27, 0.05, "void")
    # Flanks: ceramic armour with a sunk vent field, a dial-like pressure port, bolts.
    shell = k.mats.custom("shell", color="#6A7074", rough=0.45, wear=0.14, grain=0.05, coat=0.1)
    for s in (-1, 1):
        m = (s, 0, 0)
        plate = k.on((s * 0.336, 0.075, 0.045), m, side(s, [(-0.335, -0.165), (0.250, -0.165), (0.335, -0.080), (0.335, 0.165), (-0.255, 0.165), (-0.335, 0.085)]), 0.034, shell, bevel=0.011, sink=0.03)
        k.cut(plate, k.on((s * 0.370, 0.075, 0.150), m, side(s, chamfer_rect(-0.150, 0.150, -0.105, 0.115, (0.0, 0.06, 0.0, 0.06))), 0.05, "polymer_dark", sink=0.026))
        for i in range(5):
            fin = k.on((s * 0.342, 0.080, 0.035 + i * 0.058), m, side(s, [(-0.012 - 0.022, -0.098), (0.012 - 0.022, -0.098), (0.012 + 0.022, 0.100), (-0.012 + 0.022, 0.100)]), 0.026, "gunmetal", bevel=0.005)
        k.cyl((s * 0.364, 0.150, -0.175), m, 0.050, 0.014, "steel_dark", bevel=0.004)
        k.tube((s * 0.372, 0.150, -0.175), m, 0.041, 0.027, 0.012, gold, bevel=0.003)
        k.screw((s * 0.378, 0.150, -0.175), m, 0.018, spin=30)
        k.on((s * 0.369, -0.020, -0.175), m, side(s, chamfer_rect(-0.060, 0.060, -0.012, 0.012, 0.006)), 0.004, "enamel", bevel=0.002)
        k.screw((s * 0.370, -0.052, -0.240), m, 0.015, into=plate, spin=10)
        k.screw((s * 0.370, 0.205, 0.345), m, 0.015, into=plate, spin=50)
        # Upper chamfer: two sunk panels.
        up = (s * 0.707, 0.707, 0)
        for z0, z1 in ((-0.28, -0.02), (0.03, 0.37)):
            k.cut(body, k.on((s * 0.265, 0.335, (z0 + z1) / 2), up, side(s, [(z, y) for z, y in chamfer_rect((z0 - z1) / 2, (z1 - z0) / 2, -0.055, 0.055, 0.022)]), 0.05, "polymer_dark", sink=0.014))
            k.on((s * 0.257, 0.327, (z0 + z1) / 2), up, side(s, chamfer_rect((z0 - z1) / 2 + 0.018, (z1 - z0) / 2 - 0.018, -0.037, 0.037, 0.016)), 0.010, "gunmetal_dark", bevel=0.004)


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
    for s in (-1, 1):
        k.cut(bar, k.on((s * 0.070, 0.497, 0.62), (s, 0, 0), side(s, chamfer_rect(-0.42, 0.42, -0.011, 0.011, 0.005)), 0.05, "gunmetal_dark", sink=0.008))
        # Rear sight wings.
        k.prism([(-0.135, 0.49), (-0.03, 0.51), (-0.045, 0.588), (-0.10, 0.588)], s * 0.050 - 0.018, s * 0.050 + 0.018, "steel_dark", bevel=0.006, axis="x")
        k.cyl((s * 0.050, 0.563, -0.107), (0, 0, -1), 0.010, 0.006, "print", sides=20)
        k.screw((s * 0.070, 0.452, 0.165), (s, 0, 0), 0.020, into=bar, spin=20)
    k.prism([(1.10, 0.50), (1.22, 0.49), (1.20, 0.580), (1.16, 0.580)], -0.014, 0.014, "enamel", bevel=0.004, axis="x")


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
    R = 0.214
    base = k.cyl((*c, -0.425), (0, 0, 1), R, 0.006, "polymer_dark", bevel=0.002, sides=96)
    for i in range(8):
        a = 45 * i
        t = math.radians(a)
        # Swept, overlapping iris vanes with a bright leading edge.
        def pt(r, d):
            return (r * math.cos(math.radians(a + d)), r * math.sin(math.radians(a + d)))
        vane = [pt(0.092, -4), pt(0.130, 4), pt(0.170, 14), pt(0.203, 26), pt(0.203, 44), pt(0.203, 58), pt(0.168, 46), pt(0.130, 35), pt(0.092, 24)]
        k.on((*c, -0.424), n, vane, 0.013, "gunmetal", bevel=0.004)
        edge = [pt(0.094, -5), pt(0.130, 3), pt(0.170, 13), pt(0.202, 24), pt(0.202, 28), pt(0.170, 17), pt(0.130, 7.5), pt(0.094, 1)]
        k.on((*c, -0.436), n, edge, 0.005, gold)
    core = k.mats.custom("core", color="#D9AE6C", rough=0.3, vary=0.0, wear=0.0, grain=0.0, emit=0.55)
    # Hub: ring, dark glass, small lit core.
    k.tube((*c, -0.446), (0, 0, 1), 0.092, 0.066, 0.022, gold, bevel=0.007, sides=80)
    k.cyl((*c, -0.436), (0, 0, 1), 0.068, 0.012, "void")
    k.lathe([(0.0, -0.012), (0.03, -0.009), (0.052, 0.0), (0.066, 0.010)], (*c, -0.440), (0, 0, 1), core, 64)
    for i in range(4):
        k.on((*c, -0.440), n, [(x, y) for x, y in arc(0.028, 0.068, 90 * i - 9, 90 * i + 9, 3)], 0.016, "steel_dark", bevel=0.002)


def build(k):
    gold = k.mats.custom("champagne", color="#8D7B5C", metallic=0.9, rough=0.38, vary=0.10, wear=0.25, grain=0.05)
    barrel(k, gold)
    housing(k, gold)
    fins(k, gold)
    top(k, gold)
    lower(k, gold)
    heat(k)
    rotor(k, gold)
