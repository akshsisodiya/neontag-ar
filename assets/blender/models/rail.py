"""Rail Lance: long precision twin-rail weapon. A slim skeleton stock ends at the player; the receiver behind it
carries a faceted scope, a flank-loaded energy cassette and an open bay with four capacitors; a bank of exposed coils
feeds two long rails that are only joined by ceramic bridges."""

import math

import numpy as np

from nt3d import Gun, Layer, Pose, key
from nt3d.kit import chamfer_rect, mirror_x, ngon, round_rect
from nt3d.view import Placement

AXIS_Y = 0.045  # middle of the gap between the rails
SCOPE_Y = 0.525
RAIL_KICK = (0, 0, -0.26)
BOLT_KICK = (0, 0, -0.17)

ASSET = Gun(
    id="rail",
    accent="#C2AEEA",
    placement=Placement(-0.16, 0.06, 0.06, 0.8, -0.98, 2.4),
    muzzle=(0, AXIS_Y, 4.34),
    grip=(0, -0.3, 0.3),
    pose=Pose(dip_x=-0.02, dip_y=0.07, rot=-0.13),
    layers=[
        # The rails slam back into the coil housing and settle slowly.
        Layer("rails", pivot=(0, AXIS_Y, 3.0), fire=[key(0), key(45, move=RAIL_KICK, ease="out"), key(130, move=RAIL_KICK), key(620, ease="inout")]),
        Layer("frame"),
        # Lit charge bars: dark after the shot, back when the lance may fire again.
        Layer(
            "charge",
            fire=[key(0), key(30, alpha=0, ease="out"), key(560, alpha=0), key(1000, ease="in")],
            reload=[key(0), key(0.12), key(0.16, alpha=0), key(0.8, alpha=0), key(0.9, ease="in"), key(1)],
        ),
        Layer(
            "cassette",
            pivot=(-0.27, -0.03, 0.34),
            shadow=False,
            reload=[key(0), key(0.12), key(0.18, move=(-0.12, 0, 0), ease="out"), key(0.1801, alpha=0, ease="hold"), key(0.60, alpha=0), key(0.6001, move=(-0.10, 0, 0), ease="hold"), key(0.64, ease="in"), key(1)],
        ),
        Layer(
            "bolt",
            pivot=(-0.21, 0.27, -0.08),
            fire=[key(0), key(300), key(390, move=BOLT_KICK, ease="out"), key(470, move=BOLT_KICK), key(570, ease="in")],
            reload=[key(0), key(0.70), key(0.755, move=BOLT_KICK, ease="out"), key(0.79, move=BOLT_KICK), key(0.825, ease="in"), key(1)],
        ),
        Layer(
            "loose",
            pivot=(-0.27, -0.03, 0.34),
            standalone=True,
            rest=0,
            reload=[
                key(0, alpha=0),
                key(0.18, move=(-0.12, 0, 0), ease="hold"),
                key(0.25, move=(-0.42, -0.02, -0.04), rot=-0.08, ease="out"),
                key(0.38, move=(-0.62, -1.5, -0.2), rot=-1.1, ease="in"),
                key(0.3801, alpha=0, ease="hold"),
                key(0.42, alpha=0),
                key(0.4201, move=(-0.6, -1.4, -0.2), rot=-0.5, ease="hold"),
                key(0.54, move=(-0.38, -0.01, -0.02), rot=-0.04, ease="out"),
                key(0.60, move=(-0.10, 0, 0), ease="in"),
                key(0.6001, alpha=0, ease="hold"),
                key(1, alpha=0),
            ],
        ),
    ],
)


def side(s, pts):
    """(z, y) outline -> profile for k.on() on the flank with normal (s, 0, 0)."""
    return [(s * z, y) for z, y in pts]


def receiver(k):
    k.layer("frame")
    # Upper housing: gunmetal, faceted, waisted behind the capacitor bay.
    rear = mirror_x([(0.200, 0.005), (0.232, 0.045), (0.232, 0.190), (0.150, 0.315), (0, 0.315)])
    mid = mirror_x([(0.205, 0.005), (0.240, 0.045), (0.240, 0.185), (0.158, 0.310), (0, 0.310)])
    front = mirror_x([(0.200, 0.005), (0.232, 0.045), (0.232, 0.175), (0.152, 0.292), (0, 0.292)])
    up = k.loft([(-0.30, rear), (0.62, mid), (1.56, front)], "gunmetal", bevel=0.014)
    # Lower housing: polymer keel with a raked rear edge.
    low = k.prism([(-0.30, 0.02), (-0.30, -0.16), (-0.20, -0.27), (0.70, -0.27), (0.86, -0.22), (1.46, -0.22), (1.56, -0.14), (1.56, 0.02)], -0.205, 0.205, "polymer", bevel=0.020, axis="x")
    # Rear face: recessed plate with a machined frame.
    k.cut(up, k.prism(mirror_x([(0.185, 0.05), (0.205, 0.07), (0.205, 0.180), (0.135, 0.288), (0, 0.288)]), -0.4, -0.275, "gunmetal_dark"))
    k.cut(low, k.prism(chamfer_rect(-0.165, 0.165, -0.150, -0.02, (0.03, 0.0)), -0.4, -0.28, "polymer_dark"))
    for i in range(4):
        k.box(-0.150, 0.150, -0.138 + i * 0.030, -0.122 + i * 0.030, -0.293, -0.27, "gunmetal_dark", bevel=0.004)
    # Charge gauge on the left of the rear plate (its lit bars are the `charge` layer).
    k.box(-0.196, -0.108, 0.062, 0.206, -0.288, -0.26, "polymer_dark", bevel=0.006)
    for s in (-1, 1):
        k.screw((s * 0.214, 0.030, -0.302), (0, 0, -1), 0.013, into=up, spin=20 * s)
        k.screw((s * 0.128, 0.262, -0.277), (0, 0, -1), 0.015, spin=10)
    # Flanks.
    for s in (-1, 1):
        n = (s, 0, 0)
        # Capacitor bay: open window with four cans standing in it.
        k.cut(up, k.box(min(s * 0.09, s * 0.4), max(s * 0.09, s * 0.4), 0.062, 0.40, 0.755, 1.385, "void"))
        k.cut(low, k.box(min(s * 0.09, s * 0.4), max(s * 0.09, s * 0.4), -0.150, 0.1, 0.755, 1.385, "void"))
        for i in range(4):
            z = 0.835 + i * 0.156
            c = (s * 0.168, -0.150, z)
            k.cyl(c, (0, 1, 0), 0.066, 0.375, "ceramic_dark", bevel=0.010, sides=48)
            k.cyl((c[0], -0.145, z), (0, 1, 0), 0.070, 0.055, "steel_dark", bevel=0.006, sides=48)
            k.cyl((c[0], 0.150, z), (0, 1, 0), 0.070, 0.034, "enamel", bevel=0.004, sides=48)
            k.cyl((c[0], 0.205, z), (0, 1, 0), 0.071, 0.030, "steel", bevel=0.008, sides=48)
        # Bay sill and header bar that tie the cans together.
        k.box(min(s * 0.13, s * 0.236), max(s * 0.13, s * 0.236), 0.020, 0.058, 0.735, 1.405, "gunmetal_dark", bevel=0.008)
        # Step line, forward screws.
        k.groove(low, [(s * 0.205, -0.170, -0.12), (s * 0.205, -0.170, 0.74)], n, 0.011, 0.012)
        k.groove(up, [(s * 0.236, 0.02, 0.695), (s * 0.236, 0.20, 0.695)], n, 0.011, 0.014)
        k.screw((s * 0.2325, 0.112, 1.475), n, 0.026, into=up, spin=15)
        k.screw((s * 0.205, -0.125, 1.475), n, 0.022, into=low, spin=40)
    # Right flank: plain service cover (the left one takes the cassette).
    k.on((0.236, 0.1, 0.25), (1, 0, 0), side(1, chamfer_rect(-0.36, 0.36, -0.045, 0.075, 0.03)), 0.012, "ceramic_dark", bevel=0.006, sink=0.02)
    # Cassette port, left: dark well with contact strips.
    well = [(-0.4, 0.0), (0.4, 0.0)]
    k.cut(up, k.box(-0.4, -0.10, -0.1, 0.158, 0.065, 0.615, "void"))
    k.cut(low, k.box(-0.4, -0.10, -0.205, 0.1, 0.065, 0.615, "void"))
    for y in (-0.10, 0.0, 0.09):
        k.box(-0.13, -0.095, y - 0.016, y + 0.016, 0.12, 0.56, "steel", bevel=0.005)
    # Raised collar around the port.
    rim = k.on((-0.226, -0.022, 0.34), (-1, 0, 0), side(-1, chamfer_rect(-0.315, 0.315, -0.215, 0.215, (0.05, 0.05, 0.05, 0.05))), 0.022, "gunmetal_dark", bevel=0.008, sink=0.04)
    k.cut(rim, k.box(-0.4, -0.1, -0.202, 0.158, 0.068, 0.612))
    for z, y in ((0.050, -0.215), (0.630, -0.215), (0.050, 0.172), (0.630, 0.172)):
        pass
    # Bolt slot on the left shoulder.
    d = (-0.835, 0.55, 0)
    k.cut(up, k.on((-0.193, 0.250, -0.10), d, side(-1, [(z, y) for z, y in round_rect(-0.24, 0.20, -0.026, 0.026, 0.02, 4)]), 0.1, "void", sink=0.05))
    for i in range(3):
        k.groove(up, [(-0.236, 0.196, 0.20 + i * 0.05), (-0.162, 0.306, 0.20 + i * 0.05)], d, 0.014, 0.014)
    # Scope deck: one smooth raised spine with sunk pockets, stepped at both ends.
    deck = k.prism([(-0.24, 0.29), (-0.20, 0.352), (1.36, 0.352), (1.50, 0.29)], -0.092, 0.092, "steel_dark", bevel=0.010, axis="x")
    k.cut(deck, k.box(-0.058, 0.058, 0.338, 0.5, -0.165, 0.10, "polymer_dark"))
    for i in range(4):
        k.box(-0.046, 0.046, 0.330, 0.349, -0.145 + i * 0.060, -0.107 + i * 0.060, "gunmetal", bevel=0.006)
    for i in range(3):
        k.cut(deck, k.on((0, 0.352, 0.44 + i * 0.13), (0, 1, 0), chamfer_rect(-0.052, 0.052, -0.045, 0.045, 0.018), 0.05, "void", sink=0.022))


def stock(k):
    k.layer("frame")
    shell = k.mats.custom("shell", color="#53595D", rough=0.46, wear=0.14, grain=0.05, coat=0.1)
    # Upper spine: machined bar sliding out of a collar, with position pips.
    k.box(-0.095, 0.095, 0.060, 0.245, -0.345, -0.27, "steel_dark", bevel=0.012, chamfer=0.03)
    spine = k.box(-0.060, 0.060, 0.088, 0.212, -0.90, -0.30, "gunmetal", bevel=0.010, chamfer=0.022)
    k.cut(spine, k.box(-0.2, -0.045, 0.125, 0.172, -0.80, -0.40, "gunmetal_dark"))
    for i in range(6):
        k.cyl((-0.055, 0.1485, -0.755 + i * 0.062), (-1, 0, 0), 0.013, 0.004, "void", sides=20)
    # Cheek rest: slim ceramic saddle over the spine.
    cheek = k.loft([(-0.84, mirror_x([(0.070, 0.165), (0.080, 0.185), (0.080, 0.226), (0.045, 0.256), (0, 0.256)])), (-0.43, mirror_x([(0.070, 0.165), (0.080, 0.185), (0.080, 0.228), (0.042, 0.258), (0, 0.258)]))], shell, bevel=0.010)
    k.cut(cheek, k.box(-0.050, 0.050, 0.246, 0.4, -0.76, -0.49, "polymer_dark"))
    for i in range(5):
        k.box(-0.038, 0.038, 0.236, 0.262, -0.742 + i * 0.050, -0.712 + i * 0.050, "rubber", bevel=0.006)
    # Butt: thin crescent, ceramic horns around a dark spine and three separate rubber pads.
    blade = [(-0.845, 0.262), (-0.800, 0.200), (-0.800, -0.06), (-0.842, -0.225), (-0.915, -0.330), (-0.985, -0.330), (-0.925, -0.205), (-0.895, -0.06), (-0.895, 0.190), (-0.935, 0.262)]
    core = k.prism(blade, -0.066, 0.066, shell, bevel=0.014, axis="x")
    k.cut(core, k.box(-0.040, 0.040, -0.203, 0.198, -1.2, -0.868, "gunmetal_dark"))
    for s in (-1, 1):
        k.groove(core, [(s * 0.066, 0.140, -0.86), (s * 0.066, -0.060, -0.86), (s * 0.066, -0.190, -0.895)], (s, 0, 0), 0.016, 0.012, "gunmetal_dark")
    for y0, y1, z in ((0.075, 0.190, -0.915), (-0.060, 0.055, -0.915), (-0.195, -0.080, -0.928)):
        pad = k.box(-0.047, 0.047, y0, y1, z, z + 0.08, "rubber", bevel=0.012, chamfer=0.018)
        for i in range(2):
            y = y0 + 0.030 + i * 0.030
            k.cut(pad, k.prism([(-0.032, y), (0, y + 0.018), (0.032, y), (0.032, y + 0.011), (0, y + 0.029), (-0.032, y + 0.011)], z - 0.1, z + 0.010))
    # Sling eye and a parting line in the lower horn.
    k.cut(core, k.on((-0.066, -0.268, -0.912), (-1, 0, 0), side(-1, round_rect(-0.022, 0.022, -0.026, 0.026, 0.02, 4)), 0.3, "void", sink=0.3))
    k.cut(core, k.box(-0.2, 0.2, -0.226, -0.219, -1.2, -0.90, "void"))
    k.box(-0.020, 0.020, 0.217, 0.229, -0.9385, -0.92, "enamel", bevel=0.003)


def grip(k):
    k.layer("frame")
    k.loft(
        [
            (-0.20, round_rect(-0.130, 0.130, 0.02, 0.44, 0.10)),
            (-0.45, round_rect(-0.140, 0.140, -0.04, 0.38, 0.11)),
            (-0.80, round_rect(-0.146, 0.146, -0.13, 0.27, 0.115)),
            (-1.04, round_rect(-0.150, 0.150, -0.20, 0.20, 0.11)),
        ],
        "grip",
        axis="y",
    )
    # Hard backstrap over the rubber, and a wide foot.
    k.loft(
        [
            (-0.22, round_rect(-0.060, 0.060, 0.000, 0.12, 0.026)),
            (-0.45, round_rect(-0.056, 0.056, -0.058, 0.08, 0.026)),
            (-0.80, round_rect(-0.048, 0.048, -0.148, -0.02, 0.022)),
            (-0.98, round_rect(-0.040, 0.040, -0.198, -0.08, 0.018)),
        ],
        "polymer",
        axis="y",
    )
    k.prism(round_rect(-0.160, 0.160, -0.222, 0.215, 0.10), -1.10, -1.03, "polymer", bevel=0.018, axis="y")
    guard = k.prism([(0.42, -0.24), (0.96, -0.24), (0.96, -0.34), (0.88, -0.47), (0.50, -0.47), (0.40, -0.38)], -0.05, 0.05, "polymer", bevel=0.014, axis="x")
    k.cut(guard, k.prism([(0.46, -0.1), (0.905, -0.1), (0.905, -0.33), (0.855, -0.42), (0.52, -0.42), (0.46, -0.36)], -0.2, 0.2, axis="x"))


def scope(k):
    k.layer("frame")
    c = (0, SCOPE_Y)
    before = set(k.objects())
    # Eyepiece: rubber cup, knurled focus ring, deep dark lens with a fine reticle.
    k.tube((*c, -0.20), (0, 0, 1), 0.158, 0.118, 0.085, "rubber", bevel=0.018)
    k.tube((*c, -0.125), (0, 0, 1), 0.150, 0.110, 0.05, "enamel", bevel=0.004)
    k.knurl((*c, -0.085), (0, 0, 1), 0.156, 0.105, 44, 0.008, "gunmetal_dark")
    k.cyl((*c, 0.015), (0, 0, 1), 0.140, 0.10, "gunmetal", bevel=0.012, r1=0.112)
    k.lathe([(0.0, 0.0), (0.05, 0.004), (0.085, 0.013), (0.118, 0.030)], (*c, -0.150), (0, 0, 1), "lens", 64)
    # Tube and faceted sensor housing.
    k.cyl((*c, 0.1), (0, 0, 1), 0.104, 1.0, "gunmetal", bevel=0.01)
    k.tube((*c, 0.155), (0, 0, 1), 0.111, 0.09, 0.024, "steel", bevel=0.004)
    hs = k.prism(chamfer_rect(-0.142, 0.142, SCOPE_Y - 0.135, SCOPE_Y + 0.135, 0.058), 0.33, 0.80, "ceramic_dark", bevel=0.012)
    k.cut(hs, k.box(-0.3, 0.3, SCOPE_Y - 0.4, SCOPE_Y + 0.4, 0.655, 0.667, "void"))
    k.cut(hs, k.box(-0.055, 0.055, SCOPE_Y + 0.125, SCOPE_Y + 0.3, 0.69, 0.78, "gunmetal_dark"))
    for s in (-1, 1):
        k.slots(hs, (s * 0.142, SCOPE_Y, 0.695), (s, 0, 0), 3, (0, 0, 0.034), (0.014, 0.10), 0.02, "void")
    # Turrets: elevation on top, windage on the left, both with a scale ring.
    for o, a in (((0, SCOPE_Y + 0.132, 0.49), (0, 1, 0)), ((-0.138, SCOPE_Y, 0.49), (-1, 0, 0))):
        o2 = tuple(p + q * 0.012 for p, q in zip(o, a))
        k.cyl(o, a, 0.078, 0.016, "steel_dark", bevel=0.004)
        k.knurl(o2, a, 0.068, 0.046, 30, 0.007, "gunmetal_dark")
        top = tuple(p + q * 0.056 for p, q in zip(o, a))
        k.cyl(top, a, 0.050, 0.007, "steel_dark", bevel=0.003)
    k.box(-0.006, 0.006, SCOPE_Y + 0.192, SCOPE_Y + 0.1970, 0.447, 0.478, "print")
    # Objective bell with an accent ring and sun shade.
    k.cyl((*c, 0.92), (0, 0, 1), 0.106, 0.15, "gunmetal", bevel=0.01, r1=0.150)
    k.cyl((*c, 1.06), (0, 0, 1), 0.150, 0.15, "gunmetal", bevel=0.01)
    k.tube((*c, 1.205), (0, 0, 1), 0.147, 0.12, 0.022, "enamel", bevel=0.003)
    k.tube((*c, 1.225), (0, 0, 1), 0.154, 0.125, 0.16, "gunmetal_dark", bevel=0.008)
    # Mount rings with clamp blocks.
    for z in (0.215, 0.835):
        k.tube((*c, z), (0, 0, 1), 0.124, 0.10, 0.082, "steel_dark", bevel=0.008)
        base = k.box(-0.090, 0.090, 0.340, SCOPE_Y - 0.08, z, z + 0.082, "steel_dark", bevel=0.010)
        k.slots(base, (-0.09, 0.392, z + 0.041), (-1, 0, 0), 1, (0, 0, 0), (0.044, 0.030), 0.02)
        for s in (-1, 1):
            k.box(min(s * 0.115, s * 0.146), max(s * 0.115, s * 0.146), SCOPE_Y - 0.036, SCOPE_Y + 0.036, z + 0.004, z + 0.078, "steel_dark", bevel=0.007)
            k.screw((s * 0.146, SCOPE_Y, z + 0.041), (s, 0, 0), 0.018, spin=25)
    # Modelled at 1:0.9 so the optic covers no more of the view than it has to.
    for o in set(k.objects()) - before:
        q = np.array([0, 0.345, 0.70])
        k._set_points(o, (k.points(o) - q) * 0.9 + q)


def coils(k):
    k.layer("frame")
    winding = k.mats.custom("winding", color="#4A3B31", metallic=0.9, rough=0.42, wear=0.2)
    c = (0, AXIS_Y)
    # Breech block the rails slide into.
    block = k.prism(chamfer_rect(-0.185, 0.185, AXIS_Y - 0.325, AXIS_Y + 0.265, 0.07), 1.50, 1.72, "gunmetal_dark", bevel=0.014)
    for s in (-1, 1):
        k.slots(block, (s * 0.185, AXIS_Y, 1.585), (s, 0, 0), 3, (0, 0, 0.045), (0.020, 0.20), 0.03, "void")
    # Coil drums in the gap between the rails, held by ceramic discs.
    z = 1.72
    for i in range(5):
        r = 0.150 - i * 0.004
        for j in range(4):
            k.tube((*c, z + 0.012 + j * 0.030), (0, 0, 1), r, 0.09, 0.027, winding, bevel=0.012)
        z += 0.136
        k.cyl((*c, z), (0, 0, 1), r + 0.022, 0.034, "ceramic_dark", bevel=0.007)
        z += 0.036
    k.cyl((*c, 1.7), (0, 0, 1), 0.085, 1.02, "steel", bevel=0.01, r1=0.05)
    k.cyl((*c, 2.70), (0, 0, 1), 0.052, 0.16, "steel_dark", bevel=0.01, r1=0.022)
    k.wire([(-0.20, -0.16, 1.42), (-0.255, -0.17, 1.52), (-0.265, -0.13, 1.66), (-0.24, -0.06, 1.78), (-0.15, 0.0, 1.84)], 0.022)


def rails(k):
    k.layer("rails")
    # Two long blades; each tapers to the muzzle and carries a bare conductor on its inner face.
    for s in (-1, 1):
        def y(v):
            return AXIS_Y + s * v
        bar = k.prism([(1.55, y(0.190)), (2.95, y(0.190)), (3.05, y(0.165)), (4.10, y(0.150)), (4.34, y(0.090)), (4.34, y(0.150)), (4.12, y(0.270)), (2.30, y(0.300)), (1.55, y(0.300))], -0.080, 0.080, "gunmetal", bevel=0.012, axis="x")
        for q in (-1, 1):
            for i in range(4):
                z = 2.06 + i * 0.47
                k.cut(bar, k.box(min(q * 0.062, q * 0.2), max(q * 0.062, q * 0.2), min(y(0.215), y(0.255)), max(y(0.215), y(0.255)), z, z + 0.33, "gunmetal_dark"))
        k.box(-0.050, 0.050, min(y(0.200), y(0.172)), max(y(0.200), y(0.172)), 1.7, 2.98, "steel", bevel=0.005)
        k.box(-0.050, 0.050, min(y(0.170), y(0.138)), max(y(0.170), y(0.138)), 3.02, 4.08, "steel", bevel=0.005)
        if s > 0:
            for i in range(8):
                k.cut(bar, k.box(-0.040, 0.040, y(0.285) - i * 0.0025, y(0.5), 1.95 + i * 0.17, 2.06 + i * 0.17, "void"))
        # Accent insert behind each prong.
        k.prism([(4.00, y(0.145)), (4.06, y(0.145)), (4.06, y(0.282)), (4.00, y(0.282))], -0.088, 0.088, "enamel", bevel=0.005, axis="x")
    # Ceramic bridge: the only link between the rails ahead of the coils.
    for z in (3.10, 3.62):
        br = k.prism(chamfer_rect(-0.112, 0.112, AXIS_Y - 0.318, AXIS_Y + 0.318, 0.06), z, z + 0.15, "ceramic_dark", bevel=0.012)
        k.cut(br, k.box(-0.060, 0.060, AXIS_Y - 0.13, AXIS_Y + 0.13, z - 1, z + 1, "void"))
        for q in (-1, 1):
            k.cut(br, k.box(min(q * 0.095, q * 0.2), max(q * 0.095, q * 0.2), AXIS_Y - 0.10, AXIS_Y + 0.10, z + 0.04, z + 0.11, "void"))


def cassette(k, layer):
    k.layer(layer)
    n = (-1, 0, 0)
    c = (-0.232, -0.022, 0.34)
    body = k.box(-0.250, -0.135, -0.196, 0.152, 0.074, 0.606, "gunmetal_dark", bevel=0.012)
    # Outer face: raised shell with a sunk grip bar, window over the cells.
    face = k.on(c, n, side(-1, chamfer_rect(-0.255, 0.255, -0.162, 0.162, 0.045)), 0.052, "ceramic_dark", bevel=0.012, sink=0.01)
    k.cut(face, k.box(-0.4, -0.262, -0.142, -0.030, 0.135, 0.545, "polymer_dark"))
    k.box(-0.284, -0.256, -0.104, -0.068, 0.12, 0.56, "steel_dark", bevel=0.009)
    k.cut(face, k.box(-0.4, -0.262, 0.012, 0.098, 0.135, 0.545, "polymer_dark"))
    for i in range(4):
        z = 0.152 + i * 0.097
        k.box(-0.276, -0.255, 0.024, 0.086, z, z + 0.078, "enamel", bevel=0.006)
    for z in (0.112, 0.568):
        k.screw((-0.284, -0.006, z), n, 0.013, into=face, spin=20)
    for y in (-0.10, 0.0, 0.09):
        k.box(-0.137, -0.128, y - 0.014, y + 0.014, 0.14, 0.54, "steel", bevel=0.003)


def bolt(k):
    k.layer("bolt")
    d = (-0.835, 0.55, 0)
    k.on((-0.193, 0.250, -0.08), d, side(-1, chamfer_rect(-0.10, 0.08, -0.024, 0.024, 0.01)), 0.030, "steel_dark", bevel=0.005, sink=0.03)
    lug = k.on((-0.218, 0.266, -0.08), d, side(-1, [(-0.115, -0.034), (0.03, -0.034), (0.075, 0.0), (0.03, 0.034), (-0.115, 0.034)]), 0.060, "gunmetal", bevel=0.010)
    for i in range(4):
        k.cut(lug, k.on((-0.268, 0.299, -0.170 + i * 0.034), d, chamfer_rect(-0.008, 0.008, -0.1, 0.1, 0), 0.05, "gunmetal_dark", sink=0.012))


def charge(k):
    k.layer("charge")
    for i in range(4):
        k.box(-0.182, -0.122, 0.076 + i * 0.031, 0.096 + i * 0.031, -0.294, -0.284, "lamp", bevel=0.003)


def build(k):
    rails(k)
    receiver(k)
    stock(k)
    grip(k)
    scope(k)
    coils(k)
    charge(k)
    cassette(k, "cassette")
    bolt(k)
    cassette(k, "loose")
