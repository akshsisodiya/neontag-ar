"""Pulse Rifle: compact automatic energy rifle. A light ceramic shell over a dark lower: its two ridges run from the rear
shoulders to the sight and hold the pulse stack in the valley between them. The sight is a frameless pane between two
blades that grow out of the ridges. With every shot a shuttle runs back in the window on the flank and a T-bar pulses in
the rear plate; the cell magazine drops out of the well in front of the trigger."""

import math

import bmesh
import bpy
from nt3d import Gun, Layer, Pose, Swap, key
from nt3d.kit import chamfer_rect, mirror_x, ngon, round_rect
from nt3d.materials import srgb
from nt3d.view import Placement

BORE_Y = 0.10
PORT_Y = 0.196
REAR = -0.50
# Side window for the shuttle and the channel behind it, as (z, y).
WINDOW = [(0.05, 0.152), (0.690, 0.152), (0.716, 0.264), (0.05, 0.264)]
WELL = [(0.022, 0.140), (0.702, 0.140), (0.727, 0.278), (0.022, 0.278)]
# Magazine: tilted about this point, bottom forward.
MAG_AT = (0, -0.10, 1.16)
MAG_TILT = -9.0
# At the visible corner of the well: the reload sparks start from here.
MAG_PIVOT = (-0.13, -0.33, 1.10)
_t = math.radians(-MAG_TILT)


def _down(d, x=0.0):
    """Model movement of the magazine along its own axis."""
    return (x, -d * math.cos(_t), d * math.sin(_t))


# The loose magazine is held further away than the gun: small enough to be seen whole.
AWAY = (0, 0, 1.2)
KICK = (0, 0, -0.20)
TAIL = (0, 0, -0.036)


def _cycle(move):
    # One shot takes less than the 110 ms between two shots.
    return [key(0), key(24, move=move, ease="out"), key(42, move=move), key(104, ease="inout")]


def _rack(move):
    return [key(0), key(0.66), key(0.71, move=move, ease="out"), key(0.745, move=move), key(0.775, ease="in"), key(1)]


ASSET = Gun(
    id="rifle",
    accent="#B9D58A",
    muzzle=(0, BORE_Y, 3.74),
    grip=(0, -0.3, 0.3),
    placement=Placement(-0.10, 0.06, 0.06, 0.80, -1.04, 2.55),
    # Low enough to clear the view around the crosshair; the magazine is changed on the left, beside the gun.
    pose=Pose(dip_x=0.10, dip_y=0.20, rot=0.05),
    swap=Swap("loose", 0.15, 0.56),
    layers=[
        # The seated magazine is shaded by the well around it; a copy lit on its own does the flying. Both lie at the
        # bottom, so the magazine slides out of the well and never shows through an opening of the receiver.
        Layer("mag", pivot=MAG_PIVOT, shadow=False, reload=[key(0), key(0.15), key(0.1501, alpha=0, ease="hold"), key(0.56, alpha=0), key(0.5601, ease="hold"), key(1)]),
        Layer(
            "loose",
            pivot=MAG_PIVOT,
            standalone=True,
            rest=0,
            reload=[
                key(0, alpha=0),
                key(0.1501, ease="hold"),
                key(0.18, move=_down(0.05), ease="out"),
                # Rocked out to the left and held up beside the gun, then dropped. The gun is so low that a magazine
                # pulled straight down would leave the screen before anybody saw it.
                key(0.25, move=AWAY, screen=(-0.215, -0.10), rot=0.72, ease="inout"),
                key(0.30, move=AWAY, screen=(-0.23, -0.105), rot=0.78),
                key(0.385, move=AWAY, screen=(-0.40, 0.50), rot=1.7, ease="in"),
                key(0.3851, move=AWAY, screen=(-0.36, 0.50), rot=0.2, alpha=0, ease="hold"),
                key(0.395, move=AWAY, screen=(-0.36, 0.50), rot=0.2, alpha=0),
                key(0.3951, move=AWAY, screen=(-0.36, 0.50), rot=0.2, ease="hold"),
                # The new one comes up to the same place, then swings into the well.
                key(0.465, move=AWAY, screen=(-0.225, -0.10), rot=0.74, ease="out"),
                key(0.49, move=AWAY, screen=(-0.215, -0.10), rot=0.70),
                key(0.535, move=_down(0.16), ease="inout"),
                key(0.56, ease="in"),
                key(0.5601, alpha=0, ease="hold"),
                key(1, alpha=0),
            ],
        ),
        # The insides of the two openings, and the parts that run in them. They lie under the frame, so the edge of
        # each opening masks them and a moving part never crosses it.
        Layer("bore"),
        Layer("bolt", pivot=(-0.21, 0.206, 0.51), shadow=False, fire=_cycle(KICK), reload=_rack(KICK)),
        Layer("tail", pivot=(0, PORT_Y, REAR + 0.03), shadow=False, fire=_cycle(TAIL), reload=_rack(TAIL)),
        Layer("frame"),
    ],
)


def side(k, s, prof, xa, xb, mat=None, bevel=0.0):
    """Extrudes a (z, y) profile between two distances from the middle, on side s."""
    return k.prism(prof, min(s * xa, s * xb), max(s * xa, s * xb), mat, bevel=bevel, axis="x")


def shell_half(ridge, e=0.0):
    """Half cross-section of the shell: flank, shoulder, ridge, valley. `ridge`: height of the ridge."""
    return [(0.206 - e, 0.062), (0.246 - e, 0.100), (0.246 - e, 0.256), (0.192 - e, 0.366), (0.160 - e, ridge), (0.112 - e * 0.5, ridge), (0.092, 0.345), (0.0, 0.345)]


def upper(k, armour):
    # Dark core with a light ceramic shell over it.
    core = k.prism(mirror_x([(0.195, 0.02), (0.222, 0.05), (0.222, 0.245), (0.150, 0.336), (0.0, 0.336)]), -0.40, 1.12, "gunmetal_dark", bevel=0.012)
    sections = [(-0.38, 0.422), (0.30, 0.462), (0.60, 0.486), (0.80, 0.452), (1.09, 0.392)]
    shell = k.loft([(z, mirror_x(shell_half(r, 0.018 if z > 1 else 0))) for z, r in sections], armour, bevel=0.012)
    k.cut(shell, k.box(-0.19, 0.19, -0.1, 0.325, -0.6, 1.5))
    # Room for the inner boxes of the openings (layer "bore").
    for o in (core, shell):
        k.cut(o, k.box(-0.206, 0.206, 0.086, 0.314, -0.7, -0.12, "void"))
    # The shell is split in a rear housing and a forward plate by a slanted gap that shows the core.
    k.cut(shell, k.prism([(0.745, 0.0), (0.785, 0.0), (0.935, 0.5), (0.895, 0.5)], -0.4, 0.4, "gunmetal_dark", axis="x"))
    for s in (-1, 1):
        n = (s, 0, 0)
        k.cut(core, side(k, s, WELL, 0.128, 0.5, "void"))
        k.cut(shell, side(k, s, WELL, 0.17, 0.5, "gunmetal_dark"))
        # Forward plate: slanted vents down to the core.
        for i in range(2):
            z = 0.905 + i * 0.066
            k.cut(shell, side(k, s, [(z - 0.030, 0.125), (z + 0.008, 0.125), (z + 0.042, 0.238), (z + 0.004, 0.238)], 0.17, 0.5, "void"))
        # Rear housing: slanted vents, a screw, one accent line under the window.
        k.slots(shell, (s * 0.246, 0.172, -0.285), n, 4, (0, 0, 0.060), (0.026, 0.128), 0.02, "void", slant=0.28 * s)
        k.screw((s * 0.246, 0.112, 0.005), n, 0.015, into=shell, spin=20)
        k.cut(shell, side(k, s, [(0.10, 0.086), (0.66, 0.086), (0.672, 0.124), (0.10, 0.124)], 0.236, 0.5, "gunmetal_dark"))
        side(k, s, [(0.112, 0.095), (0.648, 0.095), (0.656, 0.115), (0.112, 0.115)], 0.20, 0.2445, "enamel")
        # Shoulder: a stepped facet that runs out towards the sight, so the ridge reads as its own blade.
        k.groove(shell, [(s * 0.219, 0.311, -0.30), (s * 0.219, 0.311, 0.40), (s * 0.196, 0.358, 0.52)], (s * 0.898, 0.44, 0), 0.010, 0.010)
        fn, fu = (s * 0.898, 0.44, 0), (0, 1, 0)
        for z in (0.030, 0.300):
            k.groove(shell, [(s * 0.2165, 0.316, z), (s * 0.194, 0.362, z + 0.022)], fn, 0.008, 0.009)
        k.screw((s * 0.206, 0.337, 0.355), fn, 0.012, into=shell, spin=35)
        # Marking: a bar and three slanted dashes (a symbol, so it may be mirrored).
        for i in range(3):
            a = -0.012 + i * 0.020
            k.on((s * 0.2335, 0.2815, -0.10), fn, [(s * a, -0.010), (s * (a + 0.010), -0.010), (s * (a + 0.018), 0.010), (s * (a + 0.008), 0.010)], 0.0012, "polymer_dark", up=fu)
        k.on((s * 0.2335, 0.2815, -0.10), fn, [(s * 0.054, -0.010), (s * 0.160, -0.010), (s * 0.160, -0.005), (s * 0.054, -0.005)], 0.0012, "polymer_dark", up=fu)
        # Notches in the ridge, widening the closer they are to the sight.
        for i in range(4):
            z = -0.20 + i * 0.075
            k.cut(shell, side(k, s, [(z, 0.405), (z + 0.026, 0.405), (z + 0.056, 0.60), (z + 0.030, 0.60)], 0.085, 0.146, "gunmetal_dark"))
    # Pulse stack in the valley: a row of finned cells on a dark tray.
    k.box(-0.090, 0.090, 0.335, 0.353, -0.37, 1.07, "polymer_dark", bevel=0.004)
    for i in range(8):
        z = -0.300 + i * 0.090
        k.cyl((-0.070, 0.362, z), (1, 0, 0), 0.034, 0.140, "steel_dark", bevel=0.008, sides=40)
        for x in (-0.074, 0.050):
            k.tube((x, 0.362, z), (1, 0, 0), 0.039, 0.02, 0.024, "gunmetal", bevel=0.005, sides=40)


def rear(k, metal, armour):
    # Rear plate (top) and brace pad carrier (bottom), with a shadow gap between them. The plate repeats the twin-ridge
    # section of the shell; two light shoulders wrap round its corners.
    def grown(pts, z0, z1, grow, mat, both=True):
        close = mirror_x if both else list
        far = [(x * (1 + grow), 0.09 + (y - 0.09) * (1 + grow)) for x, y in pts]
        return k.loft([(z0, close(pts)), (z1, close(far)), (z1 + 0.05, close(far))], mat, bevel=0.009)

    plate = grown([(0.196, 0.050), (0.230, 0.082), (0.230, 0.246), (0.178, 0.352), (0.150, 0.404), (0.110, 0.404), (0.092, 0.343), (0.0, 0.343)], REAR, REAR + 0.045, 0.05, metal)
    foot = grown([(0.128, -0.225), (0.186, -0.165), (0.222, 0.030), (0.0, 0.030)], REAR + 0.006, REAR + 0.051, 0.075, "polymer_dark")
    void = k.prism(mirror_x([(0.12, -0.20), (0.21, 0.05), (0.21, 0.26), (0.13, 0.33), (0, 0.33)]), REAR + 0.096, -0.36, "void")
    k.cut(plate, k.prism(mirror_x([(0.170, 0.072), (0.204, 0.104), (0.204, 0.240), (0.152, 0.326), (0.0, 0.326)]), -0.8, REAR + 0.026, "polymer_dark"))
    # The opening for the T-bar; its inside is the layer "bore".
    for o in (plate, void):
        k.cut(o, opening(k))
    k.cut(void, k.box(-0.206, 0.206, 0.086, 0.314, -0.7, -0.12))
    # Collar round the opening.
    collar = k.prism(t_shape(0.015), REAR + 0.010, REAR + 0.05, "gunmetal", bevel=0.006)
    k.cut(collar, opening(k))
    for s in (-1, 1):
        # Shoulders.
        pts = [(0.246, 0.172), (0.246, 0.256), (0.192, 0.366), (0.160, 0.422), (0.108, 0.422), (0.102, 0.396), (0.142, 0.396), (0.170, 0.346), (0.221, 0.242), (0.221, 0.132)]
        near = [(s * x, y) for x, y in pts]
        cap = k.prism(near, REAR - 0.016, -0.392, armour, bevel=0.007)
        if s < 0:  # Only on the side the player sees; on the far side it would nick the silhouette.
            k.cut(cap, k.box(-0.3, -0.2, 0.176, 0.186, -0.8, -0.3, "gunmetal_dark"))
        k.screw((s * 0.196, -0.012, REAR + 0.006), (0, 0, -1), 0.0125, into=foot, spin=15 * s)
        for x, y in ((0.170, 0.103),):
            k.screw((s * x, y, REAR + 0.026), (0, 0, -1), 0.0125, into=plate, spin=25 * s)
    # Status strip above the opening: five short lit segments behind a dark window.
    k.on((0, 0.306, REAR + 0.027), (0, 0, -1), chamfer_rect(-0.112, 0.112, -0.014, 0.014, 0.006), 0.006, "void", bevel=0.002)
    for i in range(5):
        k.on((-0.084 + i * 0.042, 0.306, REAR + 0.0205), (0, 0, -1), [(-0.016, -0.007), (0.012, -0.007), (0.016, 0.007), (-0.012, 0.007)], 0.0015, "lamp")
    # Brace pad: ribbed rubber.
    pad = k.prism(mirror_x([(0.105, -0.200), (0.156, -0.147), (0.180, -0.026), (0.165, 0.008), (0.0, 0.008)]), REAR - 0.035, REAR + 0.06, "rubber", bevel=0.014)
    for i in range(6):
        k.cut(pad, k.box(-0.3, 0.3, -0.158 + i * 0.030, -0.146 + i * 0.030, -0.8, REAR - 0.012))
    k.cut(pad, k.prism(chamfer_rect(-0.040, 0.040, -0.150, -0.020, 0.016), -0.8, REAR - 0.004, "polymer_dark"))
    for y in (-0.085, -0.113):
        k.on((0, y, REAR - 0.004), (0, 0, -1), [(-0.020, 0.022), (0.0, 0.002), (0.020, 0.022), (0.020, 0.006), (0.0, -0.014), (-0.020, 0.006)], 0.004, "print_dark")


def t_shape(e=0.0):
    """Outline of the T-bar opening, grown by `e`: a slot with an octagonal middle."""
    m, a, b = 0.086 + e, 0.036 + e * 0.6, 0.044 + e
    x = 0.176 + e
    return [(px, PORT_Y + py) for px, py in [(a, -m), (m, -b), (x - 0.014, -b), (x, -b + 0.014), (x, b - 0.014), (x - 0.014, b), (m, b), (a, m), (-a, m), (-m, b), (-x + 0.014, b), (-x, b - 0.014), (-x, -b + 0.014), (-x + 0.014, -b), (-m, -b), (-a, -m)]]


def opening(k):
    return k.prism(t_shape(0.0045), -0.8, -0.1, "gunmetal_dark")


def lower(k):
    prof = [(-0.40, 0.055), (-0.40, -0.13), (-0.33, -0.20), (0.10, -0.20), (0.62, -0.20), (0.82, -0.27), (1.40, -0.27), (1.46, -0.10), (1.46, 0.055)]
    low = k.prism(prof, -0.188, 0.188, "polymer_dark", bevel=0.018, axis="x")
    # Magazine well.
    well = k.box(-0.134, 0.134, -0.7, 0.0, 0.965, 1.355, "void")
    k.turn(well, "x", MAG_TILT, MAG_AT)
    k.cut(low, well)
    # Flared lip around it.
    lip = k.prism(chamfer_rect(0.90, 1.43, -0.315, -0.245, 0.02), -0.200, 0.200, "polymer_dark", bevel=0.012, axis="x")
    well = k.box(-0.134, 0.134, -0.7, 0.0, 0.965, 1.355, "void")
    k.turn(well, "x", MAG_TILT, MAG_AT)
    k.cut(lip, well)
    for s in (-1, 1):
        n = (s, 0, 0)
        # Recessed panel over the well, release paddle behind it.
        k.cut(low, side(k, s, [(0.90, -0.215), (1.36, -0.215), (1.39, -0.06), (0.94, -0.06)], 0.174, 0.4, "polymer_dark"))
        for i in range(4):
            z = 0.985 + i * 0.095
            side(k, s, [(z, -0.195), (z + 0.045, -0.195), (z + 0.072, -0.080), (z + 0.027, -0.080)], 0.165, 0.186, "polymer", bevel=0.006)
        side(k, s, [(0.70, -0.175), (0.82, -0.195), (0.845, -0.075), (0.72, -0.075)], 0.18, 0.206, "steel_dark", bevel=0.007)
        # Selector: disc, lever, three positions.
        k.cyl((s * 0.186, -0.070, 0.16), n, 0.050, 0.018, "steel_dark", bevel=0.006, sides=48)
        lever = side(k, s, [(0.13, -0.088), (0.31, -0.078), (0.31, -0.054), (0.13, -0.050)], 0.19, 0.222, "steel_dark", bevel=0.006)
        for i, a in enumerate((-32, 0, 32)):
            t = math.radians(a)
            c = (s * 0.188, -0.070 + 0.095 * math.sin(t) * 1.0, 0.16 - 0.095 * math.cos(t))
            k.cyl(c, n, 0.009, 0.0025, "enamel" if i == 1 else "print_dark", sides=20)
        k.groove(low, [(s * 0.188, 0.012, -0.36), (s * 0.188, 0.012, 1.40)], n, 0.012, 0.014)
        k.groove(low, [(s * 0.188, 0.012, 0.50), (s * 0.188, -0.18, 0.56)], n, 0.010, 0.012)
        for z, y in ((-0.30, -0.075), (0.45, -0.13), (0.62, -0.03)):
            k.screw((s * 0.188, y, z), n, 0.018, into=low, spin=15 + 90 * z)
    # Grip.
    grip = k.loft(
        [
            (-0.12, round_rect(-0.135, 0.135, 0.02, 0.50, 0.10)),
            (-0.35, round_rect(-0.146, 0.146, -0.065, 0.43, 0.11)),
            (-0.70, round_rect(-0.152, 0.152, -0.175, 0.30, 0.115)),
            (-0.94, round_rect(-0.146, 0.146, -0.243, 0.22, 0.11)),
            (-1.02, round_rect(-0.158, 0.158, -0.278, 0.22, 0.10)),
            (-1.07, round_rect(-0.158, 0.158, -0.292, 0.205, 0.10)),
        ],
        "grip",
        axis="y",
    )
    k.loft(
        [
            (-0.15, round_rect(-0.058, 0.058, -0.005, 0.10, 0.026)),
            (-0.35, round_rect(-0.054, 0.054, -0.080, 0.05, 0.026)),
            (-0.70, round_rect(-0.048, 0.048, -0.190, 0.0, 0.024)),
            (-0.92, round_rect(-0.040, 0.040, -0.250, -0.07, 0.022)),
        ],
        "polymer",
        axis="y",
    )
    # Trigger guard, closed by the magazine well.
    guard = k.prism([(0.44, -0.18), (0.94, -0.18), (0.94, -0.40), (0.86, -0.46), (0.54, -0.46), (0.42, -0.38)], -0.055, 0.055, "polymer", bevel=0.016, axis="x")
    k.cut(guard, k.prism([(0.48, -0.1), (0.89, -0.1), (0.89, -0.375), (0.84, -0.41), (0.57, -0.41), (0.48, -0.35)], -0.2, 0.2, axis="x"))
    k.prism([(0.64, -0.18), (0.72, -0.18), (0.695, -0.29), (0.72, -0.37), (0.685, -0.37), (0.64, -0.29)], -0.028, 0.028, "steel_dark", bevel=0.008, axis="x")


def front(k, armour):
    # Handguard: dark core with ribs, a side spine and a slotted heat shield on top.
    def ring(e, dy=0.0):
        return mirror_x([(0.105 + e * 0.6, -0.155 - e), (0.192 + e, -0.075 - e * 0.4), (0.192 + e, 0.205 + e * 0.4), (0.118 + e * 0.6, 0.310 + e), (0.0, 0.310 + e)])

    k.prism(ring(-0.012), 1.06, 2.42, "polymer_dark", bevel=0.008)
    k.prism(ring(0.030), 1.10, 1.17, "gunmetal_dark", bevel=0.010)
    for i in range(10):
        k.prism(ring(0.016 - i * 0.0008), 1.215 + i * 0.112, 1.280 + i * 0.112, "polymer", bevel=0.009)
    cap = k.prism(ring(0.020), 2.36, 2.47, armour, bevel=0.012, scale1=0.94)
    k.cut(cap, k.cyl((0, BORE_Y, 2.2), (0, 0, 1), 0.105, 0.6, "void"))
    for s in (-1, 1):
        # The ridges of the shell carry on as two light rails beside the heat shield.
        k.loft([(z, [(s * 0.116, 0.300), (s * 0.150, 0.300), (s * 0.150, y - 0.030), (s * 0.136, y), (s * 0.116, y)]) for z, y in ((1.13, 0.388), (1.80, 0.366), (2.34, 0.350))], armour, bevel=0.007)
        # Spine: a slim plate along the ribs with the second accent.
        sp = side(k, s, [(1.20, 0.060), (2.28, 0.066), (2.34, 0.092), (2.28, 0.118), (1.20, 0.130)], 0.185, 0.220, "gunmetal", bevel=0.007)
        k.cut(sp, side(k, s, [(1.32, 0.083), (1.86, 0.083), (1.87, 0.105), (1.32, 0.105)], 0.208, 0.4, "void"))
        for z in (1.255, 2.21):
            k.screw((s * 0.220, 0.093, z), (s, 0, 0), 0.013, into=sp, spin=40)
    # Heat shield with see-through slots over a row of coils.
    shield = k.prism(mirror_x([(0.128, 0.290), (0.138, 0.304), (0.106, 0.352), (0.0, 0.352)]), 1.14, 2.38, "gunmetal", bevel=0.008)
    for i in range(6):
        z = 1.23 + i * 0.190
        for s in (-1, 1):
            c = k.on((s * 0.040, 0.352, z + 0.055), (0, 1, 0), [(a, b + a * 0.45 * s) for a, b in round_rect(-0.024, 0.024, -0.058, 0.058, 0.018, 4)], 0.1, "void", up=(0, 0, 1), sink=0.045)
            k.cut(shield, c)
    # Hand stop under the handguard.
    stop = k.prism([(1.70, -0.12), (2.26, -0.12), (2.18, -0.21), (2.04, -0.235), (1.96, -0.375), (1.86, -0.375), (1.80, -0.235), (1.72, -0.20)], -0.075, 0.075, "polymer", bevel=0.020, axis="x")
    for i in range(3):
        k.cut(stop, k.box(-0.055, 0.055, -0.345 + i * 0.035, -0.332 + i * 0.035, 1.66, 1.865 - i * 0.012))
    # Barrel and muzzle: two prongs around a ringed emitter.
    k.cyl((0, BORE_Y, 2.3), (0, 0, 1), 0.084, 1.1, "steel_dark", bevel=0.01)
    for i in range(6):
        k.tube((0, BORE_Y, 2.52 + i * 0.075), (0, 0, 1), 0.118 - i * 0.002, 0.075, 0.040, "gunmetal_dark", bevel=0.007)
    k.tube((0, BORE_Y, 3.03), (0, 0, 1), 0.112, 0.07, 0.030, "enamel", bevel=0.004)
    k.tube((0, BORE_Y, 3.10), (0, 0, 1), 0.105, 0.07, 0.08, "steel", bevel=0.008)
    crown = k.prism(chamfer_rect(-0.158, 0.158, BORE_Y - 0.158, BORE_Y + 0.158, 0.062), 3.22, 3.70, "gunmetal", bevel=0.014, scale1=0.92)
    k.cut(crown, k.cyl((0, BORE_Y, 3.1), (0, 0, 1), 0.070, 0.9, "void"))
    k.cut(crown, k.box(-0.3, 0.3, BORE_Y - 0.034, BORE_Y + 0.034, 3.40, 3.9, "void"))
    for z in (3.30, 3.42, 3.54):
        k.cut(crown, k.box(-0.070, 0.070, BORE_Y + 0.120, BORE_Y + 0.3, z, z + 0.055, "void"))
        k.cut(crown, k.box(-0.3, -0.125, BORE_Y + 0.055, BORE_Y + 0.100, z, z + 0.055, "void"))
    # Power lead from the receiver into the handguard.
    for s in (-1, 1):
        k.wire([(s * 0.18, -0.035, 1.38), (s * 0.225, -0.040, 1.46), (s * 0.240, -0.045, 1.62), (s * 0.225, -0.050, 1.76), (s * 0.15, -0.055, 1.80)], 0.017, "rubber")
        k.cyl((s * 0.172, -0.034, 1.36), (s * 0.35, 0, 1), 0.026, 0.07, "steel_dark", bevel=0.005, sides=32)


def film(name, color, amount):
    """Flat tint of one opacity for the parts of the sight pane: the camera picture shows through."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    n, link = m.node_tree.nodes, m.node_tree.links.new
    n.clear()
    out, mix = n.new("ShaderNodeOutputMaterial"), n.new("ShaderNodeMixShader")
    tint, clear = n.new("ShaderNodeEmission"), n.new("ShaderNodeBsdfTransparent")
    tint.inputs["Color"].default_value = (*srgb(color), 1)
    mix.inputs[0].default_value = amount
    link(clear.outputs[0], mix.inputs[1])
    link(tint.outputs[0], mix.inputs[2])
    link(mix.outputs[0], out.inputs[0])
    return m


def quad(k, pts, z, mat):
    """A single flat face across the barrel, so a film is passed only once."""
    bm = bmesh.new()
    bm.faces.new([bm.verts.new((x, z, y)) for x, y in pts])
    return k._new(bm, mat)


def sight(k, armour):
    z = 0.50
    # Bridge between the ridges, with the emitter and a brightness wheel.
    k.prism([(z - 0.12, 0.35), (z + 0.26, 0.35), (z + 0.26, 0.470), (z + 0.20, 0.505), (z + 0.02, 0.505), (z - 0.12, 0.425)], -0.112, 0.112, "gunmetal_dark", bevel=0.010, axis="x")
    k.prism([(z - 0.05, 0.44), (z + 0.09, 0.44), (z + 0.09, 0.530), (z + 0.03, 0.530)], -0.046, 0.046, "polymer", bevel=0.009, axis="x")
    k.cyl((0, 0.500, z + 0.012), (0, 0.45, -0.9), 0.016, 0.012, "void", bevel=0.002, sides=32)
    # Blades: light roots growing out of the ridges, dark swept tips that hook over the corners of the pane.
    for s in (-1, 1):
        root = side(k, s, [(z - 0.20, 0.440), (z + 0.34, 0.440), (z + 0.27, 0.560), (z + 0.09, 0.560)], 0.118, 0.166, armour, bevel=0.010)
        k.screw((s * 0.166, 0.500, z + 0.10), (s, 0, 0), 0.016, into=root, spin=30)
        blade = k.loft(
            [
                (0.545, [(s * 0.124, z + 0.105), (s * 0.160, z + 0.105), (s * 0.160, z + 0.262), (s * 0.124, z + 0.262)]),
                (0.690, [(s * 0.124, z + 0.150), (s * 0.153, z + 0.150), (s * 0.153, z + 0.268), (s * 0.124, z + 0.268)]),
                (0.758, [(s * 0.092, z + 0.185), (s * 0.118, z + 0.185), (s * 0.118, z + 0.272), (s * 0.092, z + 0.272)]),
            ],
            "gunmetal_dark",
            bevel=0.007,
            axis="y",
        )
        k.cut(blade, side(k, s, [(z + 0.165, 0.585), (z + 0.225, 0.585), (z + 0.235, 0.672), (z + 0.188, 0.672)], 0.146, 0.3, "void"))
    k.knurl((-0.166, 0.505, z + 0.200), (-1, 0, 0), 0.030, 0.018, 18, 0.004, "steel_dark", bevel=0.003)
    # Frameless pane: a nearly clear coating, two soft diagonal reflections, a dark coated edge with a light top line.
    p = z + 0.215
    outer = [(-0.126, 0.500), (0.126, 0.500), (0.126, 0.690), (0.098, 0.752), (-0.098, 0.752), (-0.126, 0.690)]
    quad(k, outer, p, film("coating", "#6E8F78", 0.05))
    shine = film("shine", "#E4EFE6", 0.15)
    for a, w in ((-0.075, 0.052), (0.004, 0.018)):
        quad(k, [(a, 0.525), (a + w, 0.525), (a + w + 0.085, 0.738), (a + 0.085, 0.738)], p - 0.002, shine)
    rim = film("coated edge", "#33493B", 0.82)
    lip = film("lit edge", "#A9C4A6", 0.75)
    for (x0, y0), (x1, y1), w, m in (((-0.098, 0.752), (0.098, 0.752), 0.009, rim), ((0.126, 0.690), (0.098, 0.752), 0.009, rim), ((-0.126, 0.690), (-0.098, 0.752), 0.009, rim), ((-0.090, 0.7435), (0.090, 0.7435), 0.004, lip)):
        length = math.hypot(x1 - x0, y1 - y0)
        dx, dy = (y1 - y0) / length * w, (x1 - x0) / length * w
        side_x = -1 if x0 > 0 else 1
        quad(k, [(x0, y0), (x1, y1), (x1 + side_x * abs(dx), y1 - abs(dy)), (x0 + side_x * abs(dx), y0 - abs(dy))], p - 0.004, m)
    # Aiming dot with a dark edge, so it holds on a bright wall.
    quad(k, ngon(0, 0.632, 0.024, 32), p - 0.006, film("dot edge", "#1B2A17", 0.80))
    quad(k, ngon(0, 0.632, 0.0155, 32), p - 0.008, film("dot", "#A6E04A", 1.0))


def frame(k, armour):
    k.layer("frame")
    upper(k, armour)
    lower(k)
    front(k, armour)
    rear(k, k.mats.custom("rim", color="#3A4045", metallic=0.8, rough=0.44, vary=0.10, wear=0.3, grain=0.10), armour)
    sight(k, armour)


def bore(k):
    """The insides of the openings: a box in the rear plate, a channel with guide rod and spring in each flank."""
    k.layer("bore")
    box = k.box(-0.204, 0.204, 0.088, 0.312, REAR + 0.097, -0.13, "void")
    k.cut(box, k.box(-0.198, 0.198, 0.094, 0.306, -0.8, -0.14))
    sleeve = k.prism(t_shape(0.004), REAR + 0.0115, REAR + 0.11, "gunmetal")
    k.cut(sleeve, k.prism(t_shape(), -0.8, 0, "void"))
    for i in range(3):
        k.box(-0.19, 0.19, 0.140 + i * 0.050, 0.152 + i * 0.050, -0.20, -0.14, "gunmetal_dark", bevel=0.003)
    for s in (-1, 1):
        # The channel (and the sleeve below) reaches out to the skin: a moving part must never cover a part of the frame (that part would be
        # missing from the frame's sprite and leave a hole when the part moves).
        well = side(k, s, [(0.024, 0.142), (0.7005, 0.142), (0.7245, 0.276), (0.024, 0.276)], 0.130, 0.243, "gunmetal")
        k.cut(well, side(k, s, WINDOW, 0.136, 0.3, "void"))
        k.cyl((s * 0.166, 0.206, 0.03), (0, 0, 1), 0.017, 0.68, "steel", bevel=0.003, sides=24)
        for i in range(11):
            k.tube((s * 0.166, 0.206, 0.045 + i * 0.033), (0, 0, 1), 0.033, 0.02, 0.014, "steel_dark", bevel=0.004, sides=24)


def bolt(k):
    # Shuttle: runs flush in the window. It fills the front of it, so it has room to run back.
    k.layer("bolt")
    for s in (-1, 1):
        c = side(k, s, [(0.390, 0.164), (0.655, 0.164), (0.678, 0.250), (0.390, 0.250)], 0.138, 0.226, "steel", bevel=0.007)
        k.cut(c, side(k, s, [(0.500, 0.180), (0.632, 0.180), (0.646, 0.234), (0.500, 0.234)], 0.212, 0.4, "gunmetal_dark"))
        for i in range(4):
            z = 0.408 + i * 0.022
            k.cut(c, side(k, s, [(z, 0.1), (z + 0.010, 0.1), (z + 0.010, 0.3), (z, 0.3)], 0.214, 0.4, "gunmetal_dark"))
        side(k, s, [(0.520, 0.194), (0.560, 0.194), (0.568, 0.220), (0.520, 0.220)], 0.20, 0.2165, "enamel")


def tail(k):
    # T-bar: a hub with an accent ring and two ribbed arms.
    k.layer("tail")
    z = REAR + 0.026
    c = (0, PORT_Y)
    for s in (-1, 1):
        k.prism([(s * x, PORT_Y + y) for x, y in ((0.04, -0.030), (0.148, -0.030), (0.160, -0.018), (0.160, 0.018), (0.148, 0.030), (0.04, 0.030))], z + 0.018, z + 0.07, "gunmetal_dark", bevel=0.005)
        for x0, x1 in ((0.050, 0.091), (0.100, 0.110), (0.119, 0.129), (0.138, 0.155)):
            k.box(*sorted((s * x0, s * x1)), PORT_Y - 0.028, PORT_Y + 0.028, z + 0.004, z + 0.03, "gunmetal", bevel=0.0035)
    hub = k.prism(ngon(*c, 0.074, 8, math.pi / 8), z - 0.010, z + 0.09, "gunmetal", bevel=0.009)
    k.cut(hub, k.cyl((*c, z - 0.2), (0, 0, 1), 0.056, 0.202, "polymer_dark"))
    k.tube((*c, z - 0.008), (0, 0, 1), 0.053, 0.043, 0.03, "enamel", bevel=0.002)
    k.cyl((*c, z - 0.012), (0, 0, 1), 0.035, 0.05, "steel_dark", bevel=0.008)
    k.on((*c, z - 0.012), (0, 0, -1), [(-0.020, -0.016), (-0.012, -0.022), (0.020, 0.016), (0.012, 0.022)], 0.0012, "void")


def mag(k, layer, sleeve):
    k.layer(layer)
    p = []
    body = k.box(-0.120, 0.120, -0.93, -0.02, 0.980, 1.340, sleeve, bevel=0.014)
    p.append(body)
    # Side windows with the charge stack.
    for s in (-1, 1):
        k.cut(body, side(k, s, [(1.095, -0.80), (1.225, -0.80), (1.245, -0.77), (1.245, -0.37), (1.225, -0.34), (1.095, -0.34), (1.075, -0.37), (1.075, -0.77)], 0.105, 0.3, "void"))
        p.append(side(k, s, [(1.085, -0.79), (1.235, -0.79), (1.235, -0.35), (1.085, -0.35)], 0.09, 0.110, "glass", bevel=0.004))
        for i in range(6):
            y = -0.765 + i * 0.068
            p.append(side(k, s, [(1.105, y), (1.215, y), (1.215, y + 0.040), (1.105, y + 0.040)], 0.10, 0.1135, "enamel", bevel=0.003))
        for z in (1.025, 1.295):
            k.groove(body, [(s * 0.12, -0.80, z), (s * 0.12, -0.33, z)], (s, 0, 0), 0.012, 0.010)
    # Rear face: grip ridges.
    for i in range(7):
        k.cut(body, k.box(-0.075, 0.075, -0.80 + i * 0.062, -0.775 + i * 0.062, 0.8, 0.992, "gunmetal_dark"))
    # Upper half, seen only outside the well: contact strips, a latch notch and a collar line.
    for x in (-0.055, 0.0, 0.055):
        k.cut(body, k.box(x - 0.016, x + 0.016, -0.20, 0.1, 0.8, 0.988, "steel"))
    k.cut(body, k.box(-0.045, 0.045, -0.30, -0.255, 0.8, 1.02, "void"))
    k.groove(body, [(-0.12, -0.225, 0.98), (0.12, -0.225, 0.98)], (0, 0, -1), 0.012, 0.010)
    # Base pad and top contacts.
    p.append(k.prism(chamfer_rect(0.955, 1.375, -1.0, -0.905, (0.03, 0.03, 0.01, 0.01)), -0.136, 0.136, "polymer", bevel=0.014, axis="x"))
    p.append(k.box(-0.090, 0.090, -0.03, 0.0, 1.02, 1.30, "polymer_dark", bevel=0.006))
    for o in p:
        k.turn(o, "x", MAG_TILT, MAG_AT)


def build(k):
    shell = k.mats.custom("shell", color="#697176", metallic=0.0, rough=0.42, vary=0.16, wear=0.30, grain=0.10, specular=0.5, coat=0.10)
    sleeve = k.mats.custom("sleeve", color="#3C4246", metallic=0.0, rough=0.50, vary=0.10, wear=0.14, grain=0.15)
    bore(k)
    bolt(k)
    tail(k)
    mag(k, "mag", sleeve)
    mag(k, "loose", sleeve)
    frame(k, shell)
