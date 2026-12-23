"""Volt Pistol: compact energy pistol. A gunmetal slide shell runs over a fixed breech tube; the energy cell sits in
the breech and is drawn out of the REAR of the gun, where the player sees it."""

import math

import bpy

from nt3d import Gun, Layer, Pose, Swap, key
from nt3d.kit import chamfer_rect, mirror_x, ngon, round_rect

# Slide travel: a snap on fire (the cell rides along for part of it, so it stays seated), the full stroke when racked.
KICK = (0, 0, -0.115)
CELL_KICK = (0, 0, -0.065)
RACK = (0, 0, -0.15)
# The cell just unlatched, half out, and with its nose just out of the gun.
SEAT = (0, 0, -0.05)
HALF = (0, 0, -0.17)
CLEAR = (0, 0, -0.47)
CELL_Y = 0.205
slide_fire = [key(0), key(26, move=KICK, ease="out"), key(48, move=KICK), key(135, ease="inout")]
cell_fire = [key(0), key(30, move=CELL_KICK, ease="out"), key(50, move=CELL_KICK), key(125, ease="inout")]
slide_rack = [key(0.0), key(0.63), key(0.68, move=RACK, ease="out"), key(0.71, move=RACK), key(0.745, ease="in"), key(1)]

ASSET = Gun(
    id="blaster",
    quality=91,
    accent="#8FD3CA",
    muzzle=(0, CELL_Y, 2.1),
    grip=(0, -0.3, 0.25),
    pose=Pose(dip_x=-0.02, dip_y=0.13, rot=-0.2),
    swap=Swap("cell", None, 0.6),  # the haze layer is the smoke of this one
    layers=[
        # Dark inside of the slide shell: fills the opening around the breech while the slide is back.
        Layer("bore", pivot=(0, 0.2, 0.2), fire=slide_fire, reload=slide_rack),
        Layer("frame"),
        # Thin haze in the open breech. It belongs to the gun, so it follows the dip, and the shell clips it at the rim.
        # It replaces the engine's generic smoke puff (see `swap`).
        Layer(
            "haze",
            pivot=(0, CELL_Y, -0.08),
            standalone=True,
            rest=0,
            reload=[
                key(0, alpha=0.05),
                key(0.13, alpha=0.05),
                key(0.2, move=(0, 0, -0.03), alpha=0.42, ease="out"),
                key(0.34, move=(0.004, 0.012, -0.08), rot=0.16, alpha=0.24),
                key(0.6, move=(0.006, 0.024, -0.13), rot=0.36, alpha=0.01),
                key(0.6001, alpha=0, ease="hold"),
                key(1, alpha=0),
            ],
        ),
        Layer(
            "cell",
            pivot=(0, CELL_Y, -0.08),
            shadow=False,
            fire=cell_fire,
            reload=[key(0), key(0.115), key(0.13, move=SEAT, ease="in"), key(0.1301, alpha=0, ease="hold"), key(0.6, alpha=0), key(0.6001, move=SEAT, ease="hold"), key(0.62, ease="out"), key(1)],
        ),
        # The whole cell while it slides through the opening: under the slide, so the shell hides what is still inside.
        Layer(
            "draw",
            pivot=(0, CELL_Y, -0.08),
            standalone=True,
            rest=0,
            reload=[
                key(0, alpha=0),
                key(0.13, move=SEAT, ease="hold"),
                key(0.146, move=HALF),
                key(0.185, move=CLEAR),
                key(0.1851, alpha=0, ease="hold"),
                key(0.555, alpha=0),
                key(0.5551, move=CLEAR, ease="hold"),
                key(0.587, move=HALF),
                key(0.6, move=SEAT),
                key(0.6001, alpha=0, ease="hold"),
                key(1, alpha=0),
            ],
        ),
        Layer("slide", pivot=(0, 0.2, 0.2), fire=slide_fire, reload=slide_rack),
        # The end of the cell that is already outside: over the rear plate, joins the drawn cell below.
        Layer(
            "cap",
            pivot=(0, CELL_Y, -0.08),
            standalone=True,
            rest=0,
            reload=[
                key(0, alpha=0),
                key(0.146, move=HALF, ease="hold"),
                key(0.185, move=CLEAR),
                key(0.1851, alpha=0, ease="hold"),
                key(0.555, alpha=0),
                key(0.5551, move=CLEAR, ease="hold"),
                key(0.587, move=HALF),
                key(0.5871, alpha=0, ease="hold"),
                key(1, alpha=0),
            ],
        ),
        Layer(
            "loose",
            pivot=(0, CELL_Y, -0.08),
            standalone=True,
            rest=0,
            reload=[
                key(0, alpha=0),
                key(0.185, move=CLEAR, ease="hold"),
                key(0.225, move=(0.03, -0.01, -0.78), rot=0.10, ease="out"),
                key(0.36, move=(0.5, -1.35, -0.95), rot=1.5, ease="in"),
                key(0.3601, alpha=0, ease="hold"),
                key(0.4, alpha=0),
                key(0.4001, move=(0.45, -1.2, -0.9), rot=0.5, ease="hold"),
                key(0.52, move=(0.02, -0.01, -0.74), rot=0.03, ease="out"),
                key(0.555, move=CLEAR, ease="in"),
                key(0.5551, alpha=0, ease="hold"),
                key(1, alpha=0),
            ],
        ),
    ],
)


def slide(k):
    k.layer("slide")
    rear = mirror_x([(0.205, 0.045), (0.222, 0.075), (0.222, 0.27), (0.135, 0.405), (0.0, 0.405)])
    mid = mirror_x([(0.200, 0.045), (0.215, 0.075), (0.215, 0.262), (0.132, 0.392), (0.0, 0.392)])
    front = mirror_x([(0.180, 0.060), (0.192, 0.085), (0.192, 0.240), (0.120, 0.345), (0.0, 0.345)])
    nose = mirror_x([(0.150, 0.085), (0.160, 0.105), (0.160, 0.225), (0.105, 0.300), (0.0, 0.300)])
    body = k.loft([(-0.13, rear), (0.55, mid), (1.52, front), (1.66, nose)], "shell", bevel=0.014, seg=3)
    # Breech tunnel: the shell rides over the fixed tube.
    k.cut(body, k.cyl((0, CELL_Y, -0.4), (0, 0, 1), 0.153, 1.35, "polymer_dark"))
    k.cut(body, k.cyl((0, CELL_Y, 0.9), (0, 0, 1), 0.095, 1.0, "polymer_dark"))
    k.cut(body, k.box(-0.11, 0.11, -0.1, 0.16, -0.4, 1.8, "polymer_dark"))
    # Rear face: recessed plate around the breech.
    k.cut(body, k.prism(mirror_x([(0.165, 0.09), (0.182, 0.107), (0.182, 0.255), (0.112, 0.36), (0, 0.36)]), -0.2, -0.108, "gunmetal_dark"))
    # Flank: long armour insert with a step, slanted grip cuts behind it, vents in front of it.
    for s in (-1, 1):
        n = (s, 0, 0)
        x = s * 0.2185
        k.slots(body, (x, 0.166, -0.045), n, 5, (0, 0, 0.068), (0.030, 0.185), 0.022, "gunmetal_dark", slant=0.32 * s)
        k.slots(body, (s * 0.199, 0.165, 1.16), n, 4, (0, 0, 0.082), (0.036, 0.105), 0.05, "void", slant=0.32 * s)
        k.cut(body, k.box(min(x * 0.945, s * 0.3), max(x * 0.945, s * 0.3), 0.092, 0.246, 0.36, 1.07, "gunmetal_dark"))
        # Raised plate following the taper.
        plate = k.on((s * 0.207, 0.169, 0.715), n, [(a * -s, b) for a, b in chamfer_rect(-0.335, 0.335, -0.062, 0.062, (0.0, 0.05, 0.0, 0.05))], 0.013, "ceramic_dark", bevel=0.006, sink=0.02)
        k.turn(plate, "y", s * -0.55, (s * 0.207, 0.169, 0.36))
        k.cut(plate, k.box(min(s * 0.17, s * 0.3), max(s * 0.17, s * 0.3), 0.160, 0.178, 0.47, 0.95))
        line = k.box(min(s * 0.2, s * 0.2135), max(s * 0.2, s * 0.2135), 0.162, 0.176, 0.472, 0.948, "enamel")
        k.turn(line, "y", s * -0.55, (s * 0.207, 0.169, 0.36))
        k.groove(body, [(s * 0.213, 0.083, 0.36), (s * 0.196, 0.083, 1.12)], n, 0.010, 0.012)
        # Panel line that splits the rear housing from the forward shell, over flank and chamfer.
        up = (s * 0.84, 0.54, 0)
        k.groove(body, [(s * 0.2185, 0.06, 0.315), (s * 0.2185, 0.265, 0.315)], n, 0.011, 0.014)
        k.groove(body, [(s * 0.2185, 0.265, 0.315), (s * 0.133, 0.397, 0.315)], up, 0.011, 0.016)
        # Long inset on the chamfer.
        k.groove(body, [(s * 0.1875, 0.306, 0.46), (s * 0.1700, 0.270, 1.36), (s * 0.1400, 0.317, 1.36), (s * 0.1525, 0.360, 0.46)], up, 0.009, 0.012, closed=True)
    # Top: one clean recessed channel with three wide vents in its floor, well apart.
    top = lambda z: 0.392 - 0.0485 * (z - 0.55)
    k.cut(body, k.box(-0.092, 0.092, 0.30, 0.5, 0.34, 1.26, "gunmetal_dark"))
    floor = k.prism([(0.335, 0.29), (1.265, 0.29), (1.265, top(1.265) - 0.030), (0.335, top(0.335) - 0.026)], -0.093, 0.093, "floor", axis="x")
    for i in range(3):
        z = 0.47 + i * 0.25
        k.cut(floor, k.box(-0.064, 0.064, 0.318, 0.5, z, z + 0.135, "void"))
    # Rear sight: low ramped block with a notch and two inserts, sunk in dark wells.
    block = k.prism([(-0.085, 0.385), (0.17, 0.385), (0.17, 0.398), (0.02, 0.474), (-0.062, 0.474), (-0.085, 0.452)], -0.109, 0.109, "steel_dark", bevel=0.007, axis="x")
    k.cut(block, k.box(-0.036, 0.036, 0.422, 0.6, -0.3, 0.3))
    for s in (-1, 1):
        c = (s * 0.0725, 0.4335)
        k.cut(block, k.cyl((*c, -0.2), (0, 0, 1), 0.0165, 0.13, "void", sides=32))
        k.cyl((*c, -0.076), (0, 0, 1), 0.0098, 0.02, "sight", bevel=0.002, sides=24)
    # Front sight.
    post = k.prism([(1.33, 0.33), (1.52, 0.33), (1.50, 0.425), (1.44, 0.425)], -0.021, 0.021, "steel_dark", bevel=0.005, axis="x")
    k.cyl((0, 0.402, 1.436), (0, 0.2, -1), 0.013, 0.006, "enamel", sides=20)
    # Charging ears: the parts a thumb and finger would pull.
    for s in (-1, 1):
        ear = k.on((s * 0.186, 0.322, 0.03), (s, 0.68, 0), [(a * -s, b) for a, b in [(-0.15, -0.040), (0.13, -0.040), (0.21, 0.0), (0.13, 0.040), (-0.15, 0.040)]], 0.026, "gunmetal_dark", bevel=0.007, sink=0.04)
        for i in range(5):
            k.cut(ear, k.on((s * 0.2085, 0.337, -0.085 + i * 0.040), (s, 0.68, 0), chamfer_rect(-0.009, 0.009, -0.07, 0.07, 0), 0.05, None, sink=0.010))
    # Rear plate screws and a bezel around the breech.
    for s in (-1, 1):
        k.screw((s * 0.1935, 0.128, -0.130), (0, 0, -1), 0.0125, into=body, spin=20 * s)
        k.screw((s * 0.1935, 0.250, -0.130), (0, 0, -1), 0.0125, into=body, spin=35 * s)
    bez = k.tube((0, CELL_Y, -0.138), (0, 0, 1), 0.158, 0.137, 0.05, "steel_dark", bevel=0.007)
    k.cut(bez, k.box(-0.105, 0.105, 0, 0.13, -0.3, 0.1))


def frame(k):
    k.layer("frame")
    # Breech tube and the bay the cell slides into.
    k.tube((0, CELL_Y, -0.085), (0, 0, 1), 0.140, 0.124, 1.0, "gunmetal_dark", bevel=0.006)
    k.cyl((0, CELL_Y, 0.62), (0, 0, 1), 0.13, 0.05, "polymer_dark")
    for z in (0.08, 0.22, 0.36):
        k.tube((0, CELL_Y, z), (0, 0, 1), 0.127, 0.114, 0.03, "steel", bevel=0.004)
    k.cyl((0, CELL_Y, 0.56), (0, 0, 1), 0.035, 0.08, "steel", bevel=0.01)
    # Barrel and emitter.
    k.cyl((0, CELL_Y, 0.9), (0, 0, 1), 0.092, 0.9, "steel_dark", bevel=0.01)
    for i in range(3):
        k.tube((0, CELL_Y, 1.70 + i * 0.055), (0, 0, 1), 0.118 - i * 0.004, 0.08, 0.032, "steel_dark", bevel=0.006)
    crown = k.prism(ngon(0, CELL_Y, 0.142, 6, 0), 1.88, 2.06, "ceramic_dark", bevel=0.012)
    k.cut(crown, k.cyl((0, CELL_Y, 1.8), (0, 0, 1), 0.075, 0.5, "void"))
    for a in range(6):
        t = math.radians(30 + 60 * a)
        k.cut(crown, k.on((0.124 * math.cos(t), CELL_Y + 0.124 * math.sin(t), 1.97), (math.cos(t), math.sin(t), 0), round_rect(-0.018, 0.018, -0.052, 0.052, 0.014, 4), 0.05, "void", up=(0, 0, 1), sink=0.025))
    k.tube((0, CELL_Y, 1.862), (0, 0, 1), 0.122, 0.09, 0.014, "enamel", bevel=0.004)
    # Lower receiver with a stepped nose.
    low = k.prism([(-0.02, 0.06), (0.02, -0.10), (0.40, -0.20), (1.50, -0.20), (1.66, -0.10), (1.66, 0.06)], -0.168, 0.168, "polymer", bevel=0.018, axis="x")
    for s in (-1, 1):
        n = (s, 0, 0)
        k.cut(low, k.on((s * 0.168, -0.075, 1.17), n, [(a * -s, b) for a, b in chamfer_rect(-0.36, 0.36, -0.055, 0.055, (0.05, 0, 0.05, 0))], 0.05, "polymer_dark", sink=0.018))
        for i in range(3):
            k.on((s * 0.152, -0.075, 0.95 + i * 0.22), n, chamfer_rect(-0.075, 0.075, -0.026, 0.026, 0.01), 0.012, "polymer", bevel=0.005)
        k.groove(low, [(s * 0.168, 0.005, 0.12), (s * 0.168, 0.005, 1.6)], n, 0.010, 0.012)
        # Slide lock: disc and lever.
        k.cyl((s * 0.165, -0.055, 0.30), n, 0.042, 0.022, "steel_dark", bevel=0.006, sides=40)
        k.on((s * 0.170, -0.050, 0.40), n, [(a * -s, b) for a, b in [(-0.12, -0.018), (0.10, -0.012), (0.10, 0.018), (-0.12, 0.022)]], 0.020, "steel_dark", bevel=0.005)
        k.screw((s * 0.168, -0.075, 0.66), n, 0.022, into=low, spin=30)
    # Accessory rail under the nose.
    for i in range(3):
        k.box(-0.10, 0.10, -0.245, -0.19, 1.08 + i * 0.15, 1.17 + i * 0.15, "polymer_dark", bevel=0.01)
    # Beavertail and grip.
    tang = k.prism([(-0.02, 0.055), (-0.155, 0.045), (-0.185, 0.015), (-0.13, -0.02), (-0.04, -0.09), (0.02, -0.22), (0.42, -0.22), (0.42, 0.055)], -0.138, 0.138, "polymer", bevel=0.022, axis="x")
    k.cut(tang, k.box(-0.080, 0.080, 0.006, 0.022, -0.25, -0.158))
    k.cut(tang, k.cyl((0, CELL_Y, -0.4), (0, 0, 1), 0.156, 1.4))
    grip(k)
    # Trigger guard and trigger.
    guard = k.prism([(0.38, -0.19), (0.98, -0.19), (0.98, -0.30), (0.88, -0.45), (0.50, -0.45), (0.36, -0.36)], -0.055, 0.055, "polymer", bevel=0.016, axis="x")
    k.cut(guard, k.prism([(0.42, -0.1), (0.925, -0.1), (0.925, -0.285), (0.855, -0.40), (0.52, -0.40), (0.42, -0.33)], -0.2, 0.2, axis="x"))
    k.prism([(0.60, -0.18), (0.68, -0.18), (0.655, -0.29), (0.68, -0.37), (0.645, -0.37), (0.60, -0.29)], -0.028, 0.028, "steel_dark", bevel=0.008, axis="x")


def grip_at(y):
    """Half width, rear and front depth of the grip at height y."""
    rows = [(-0.10, 0.140, -0.030, 0.47), (-0.35, 0.150, -0.115, 0.40), (-0.70, 0.156, -0.225, 0.27), (-0.94, 0.150, -0.293, 0.19), (-1.10, 0.152, -0.340, 0.15)]
    if y > rows[0][0]:
        rows = rows[:2]
    for a, b in zip(rows, rows[1:]):
        if y >= b[0]:
            break
    t = (y - a[0]) / (b[0] - a[0])
    return [p + (q - p) * t for p, q in zip(a[1:], b[1:])]


def grip(k):
    """Dark rubber sleeve moulded into large facets, split by a hard backstrap in its own channel."""

    def ring(y, inset=0.0):
        hw, z0, z1 = grip_at(y)
        return chamfer_rect(-hw + inset, hw - inset, z0 + inset, z1 - inset, (0.075, 0.09))

    ys = (-0.10, -0.35, -0.70, -0.97)
    k.loft([(y, ring(y, 0.017)) for y in ys], "polymer_dark", axis="y")
    # Facets: slanted bands, cut upright into blocks. Few and large, so they survive the phone size.
    pitch, slope = 0.112, 0.30
    for i in range(8):
        y1 = -0.125 - i * pitch
        y0 = y1 - pitch + 0.022
        band = k.loft([(y0, ring(y0)), (y1, ring(y1))], "rubber", bevel=0.011, axis="y")
        for s in (-1, 1):
            hw, z0, z1 = grip_at((y0 + y1) / 2)
            for z in (z0 + 0.155, z0 + 0.30):
                k.cut(band, k.box(min(s * (hw - 0.017), s * 0.3), max(s * (hw - 0.017), s * 0.3), y0 - 0.1, y1 + 0.1, z - 0.010, z + 0.010))
        k.cut(band, k.box(-0.079, 0.079, y0 - 0.1, y1 + 0.1, -0.6, grip_at(y0)[1] + 0.055))
        # Slant: the bands climb towards the front.
        p = k.points(band)
        rear = grip_at((y0 + y1) / 2)[1]
        p[:, 1] += slope * (p[:, 2] - rear)
        k._set_points(band, p)
    # Backstrap: lighter hard shell, proud of the rubber, seams on both sides.
    prof = lambda y, w: chamfer_rect(-w, w, grip_at(y)[1] - 0.016, grip_at(y)[1] + 0.09, (0.022, 0.0))
    strap = k.loft([(-0.105, prof(-0.105, 0.064)), (-0.35, prof(-0.35, 0.062)), (-0.70, prof(-0.70, 0.057)), (-0.955, prof(-0.955, 0.053))], "strap", bevel=0.006, axis="y")
    # Four grip cuts where the web of the hand sits, screw below.
    def out(y):
        return (0, 0.30, -1), (0, y, grip_at(y)[1] - 0.016)

    for i in range(4):
        n, c = out(-0.225 - i * 0.052)
        k.cut(strap, k.on(c, n, chamfer_rect(-0.040, 0.040, -0.009, 0.009, 0.004), 0.05, "polymer_dark", sink=0.012))
    n, c = out(-0.70)
    k.screw(c, n, 0.022, into=strap, spin=15)
    # Base shoe.
    k.loft([(-0.985, ring(-0.985, -0.006)), (-1.03, ring(-1.03, -0.014)), (-1.085, ring(-1.085, -0.004))], "polymer", bevel=0.012, axis="y")


def cell(k, layer, short=False):
    """The energy cell; `short` is only the end behind the opening while it is half out."""
    k.layer(layer)
    n = (0, 0, -1)
    z = -0.105
    c = (0, CELL_Y)
    # Body: ceramic sleeve, contacts, glass window over the charge.
    k.cyl((*c, z + 0.05), (0, 0, 1), 0.112, 0.12 if short else 0.40, "cell_shell", bevel=0.008)
    k.cyl((*c, z + 0.12), (0, 0, 1), 0.1135, 0.035, "gunmetal_dark")
    if not short:
        k.cyl((*c, z + 0.19), (0, 0, 1), 0.114, 0.16, "glass")
        for i in range(3):
            k.tube((*c, z + 0.205 + i * 0.05), (0, 0, 1), 0.1165, 0.10, 0.026, "charge", bevel=0.003)
        k.cyl((*c, z + 0.45), (0, 0, 1), 0.09, 0.05, "steel", bevel=0.01)
    # End cap: knurled rim, recessed face, pull bar, three-part charge arc.
    k.knurl((*c, z), (0, 0, 1), 0.121, 0.06, 40, 0.007, "gunmetal_dark")
    face = k.cyl((*c, z - 0.012), (0, 0, 1), 0.108, 0.03, "gunmetal", bevel=0.008)
    k.cut(face, k.cyl((*c, z - 0.05), (0, 0, 1), 0.092, 0.052, "polymer_dark"))
    for i in range(3):
        a0, a1 = 146 - i * 40, 114 - i * 40
        arc = [(r * math.cos(math.radians(a0 + (a1 - a0) * t / 8)), r * math.sin(math.radians(a0 + (a1 - a0) * t / 8))) for r, seq in ((0.083, range(9)), (0.066, range(8, -1, -1))) for t in seq]
        k.on((*c, z + 0.002), n, arc, 0.008, "lamp")
    bar = k.on((c[0], c[1] - 0.012, z - 0.0), n, chamfer_rect(-0.074, 0.074, -0.021, 0.021, 0.012), 0.034, "steel_dark", bevel=0.006)
    k.cut(bar, k.box(-0.045, 0.045, c[1] - 0.030, c[1] + 0.006, z - 0.022, z + 0.1))
    # Scale ticks under the arc and an insert-direction mark.
    for i in range(9):
        t = math.radians(200 + i * 17.5)
        r = 0.079
        d = (math.cos(t), math.sin(t), 0)
        k.on((c[0] + r * d[0], c[1] + r * d[1], z), n, chamfer_rect(-0.0022, 0.0022, -0.007, 0.007, 0), 0.0015, "print_dark", up=d)
    k.on((c[0], c[1] - 0.052, z), n, [(-0.011, -0.007), (0.011, -0.007), (0, 0.009)], 0.0015, "print")


def bore(k):
    """Inside of the slide shell, seen while it is back: machined sleeve, bright rim and guide rails, not a black hole."""
    k.layer("bore")
    k.tube((0, CELL_Y, -0.085), (0, 0, 1), 0.160, 0.149, 0.70, "sleeve", bevel=0.003)
    for i in range(3):
        k.tube((0, CELL_Y, 0.02 + i * 0.12), (0, 0, 1), 0.160, 0.1445, 0.045, "sleeve_rim", bevel=0.004)
    for a in (-24, 40, 140, 204):
        t = math.radians(a)
        d = (math.cos(t), math.sin(t), 0)
        k.on((0.150 * d[0], CELL_Y + 0.150 * d[1], 0.20), (-d[0], -d[1], 0), chamfer_rect(-0.011, 0.011, -0.27, 0.27, 0.004), 0.009, "sleeve_rim", bevel=0.003, up=(0, 0, 1), sink=0.004)
    k.box(-0.11, 0.11, 0.03, 0.2, 0.45, 0.5, "void")
    k.cyl((0, CELL_Y, 0.5), (0, 0, 1), 0.155, 0.05, "void")


def haze(k):
    """A soft puff that fills the breech: one disc across it whose opacity is broad, blurred noise with no strands."""
    k.layer("haze")
    k.cyl((0, CELL_Y, -0.06), (0, 0, 1), HAZE_R, 0.002, haze_material())


HAZE_R = 0.150


def haze_material():
    mat = bpy.data.materials.new("haze")
    mat.use_nodes = True
    n, link = mat.node_tree.nodes, mat.node_tree.links.new
    n.clear()

    def node(kind, **props):
        x = n.new(kind)
        for a, v in props.items():
            setattr(x, a, v)
        return x

    def math_node(op, a, b):
        m = node("ShaderNodeMath", operation=op, use_clamp=True)
        for i, v in enumerate((a, b)):
            if isinstance(v, float):
                m.inputs[i].default_value = v
            else:
                link(v, m.inputs[i])
        return m.outputs[0]

    coord = node("ShaderNodeTexCoord").outputs["Object"]
    # Distance from the bore axis (raw Blender space: x, z, y), 1 in the middle and 0 before the edge of the disc.
    flat = node("ShaderNodeVectorMath", operation="MULTIPLY")
    flat.inputs[1].default_value = (1, 0, 1)
    link(coord, flat.inputs[0])
    dist = node("ShaderNodeVectorMath", operation="DISTANCE")
    dist.inputs[1].default_value = (0, 0, CELL_Y)
    link(flat.outputs[0], dist.inputs[0])
    fall = node("ShaderNodeMapRange", interpolation_type="SMOOTHERSTEP")
    fall.inputs["From Min"].default_value = HAZE_R * 0.98
    fall.inputs["From Max"].default_value = 0.0
    link(dist.outputs["Value"], fall.inputs["Value"])
    puff = node("ShaderNodeTexNoise", noise_dimensions="4D")
    puff.inputs["Scale"].default_value = 8.0
    puff.inputs["Detail"].default_value = 1.0
    puff.inputs["Distortion"].default_value = 0.3
    puff.inputs["W"].default_value = 1.0
    link(coord, puff.inputs["Vector"])
    cloud = node("ShaderNodeMapRange", interpolation_type="SMOOTHSTEP")
    cloud.inputs["From Min"].default_value = 0.25
    cloud.inputs["From Max"].default_value = 0.75
    cloud.inputs["To Min"].default_value = 0.45
    link(puff.outputs[0], cloud.inputs["Value"])
    glow = node("ShaderNodeEmission")
    glow.inputs["Color"].default_value = (0.36, 0.40, 0.42, 1)
    mix = node("ShaderNodeMixShader")
    link(math_node("MULTIPLY", fall.outputs[0], cloud.outputs[0]), mix.inputs[0])
    link(node("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[1])
    link(glow.outputs[0], mix.inputs[2])
    link(mix.outputs[0], node("ShaderNodeOutputMaterial").inputs[0])
    return mat


def materials(k):
    c = k.mats.custom
    k.mats._cache.update(
        # A little emission keeps the shaded inside readable.
        sleeve=c("sleeve", color="#30363A", metallic=0.5, rough=0.5, vary=0.10, wear=0.2, grain=0.05, emit=0.16),
        sleeve_rim=c("sleeve_rim", color="#596167", metallic=0.6, rough=0.4, vary=0.10, wear=0.2, grain=0.0, emit=0.16),
        # The top faces mirror the softboxes: a little darker and rougher than plain gunmetal, so they never blow out.
        shell=c("shell", color="#666E74", metallic=0.80, rough=0.43, vary=0.10, wear=0.35, grain=0.10),
        floor=c("floor", color="#33383C", metallic=0.30, rough=0.60, vary=0.08, wear=0.15, grain=0.10),
        charge=c("charge", color="#477F78", rough=0.45, vary=0.05, wear=0.0, grain=0.0, emit=0.10),
        sight=c("sight", color="#5FA39A", rough=0.5, vary=0.0, wear=0.0, grain=0.0, emit=0.25),
        cell_shell=c("cell_shell", color="#565D62", metallic=0.3, rough=0.46, vary=0.10, wear=0.2, grain=0.05),
        strap=c("strap", color="#454C51", metallic=0.25, rough=0.50, vary=0.10, wear=0.16, grain=0.2),
    )


def build(k):
    materials(k)
    bore(k)
    frame(k)
    haze(k)
    cell(k, "cell")
    slide(k)
    cell(k, "draw")
    cell(k, "cap", short=True)
    cell(k, "loose")
