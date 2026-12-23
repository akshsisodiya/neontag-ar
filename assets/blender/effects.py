#!/usr/bin/env python3
"""Paints the effect sprites (muzzle bursts, shots, impacts, hit marks, shields, smoke, de-rez shards) with numpy.

    python assets/blender/effects.py                     writes client/src/assets/gfx/fx.<layer>.webp + fx.json
    python assets/blender/effects.py --out /tmp/x --debug /tmp/d

Needs only numpy and pillow (no bpy). The look: a crisp energy discharge, not gunpowder and not a glow. Every pixel is
drawn with normal blending, so an effect carries its own contrast: a hot, nearly white core, a body in the weapon's or
player's colour, and a thin rim in a darker tone of it that keeps it readable on a bright wall. Muzzle bursts have no rim:
their gas thins out softly and only deepens in tone.

The colour is only known in the game, so each frame is stored as a pair of cells: `tint` (white, its alpha = where the
colour goes) followed by `over` (darkening and the hot core, already coloured). client/src/fx/sprites.ts paints the
colour through the first and puts the second on top, once per colour. Frame order: tint 0, over 0, tint 1, over 1, ...
"""

import argparse
import json
import math
import os
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
OUT = HERE.parent.parent / "client" / "src" / "assets" / "gfx"
REF = 128  # px of the manifest's reference size
DOWN = 4  # supersampling
SS = 4  # samples per unit (DOWN x the resolution of the layer); set by main()
HOT = np.array([250, 251, 247]) / 255
RIM = np.array([13, 16, 18]) / 255


# --- Fields ---------------------------------------------------------------------------------------------------


def noise(x, y, seed, octaves=3):
    """Fractal gradient noise, about -1..1."""
    out, amp, total = np.zeros_like(x), 1.0, 0.0
    for o in range(octaves):
        g = np.random.default_rng(seed * 97 + o).uniform(0, 2 * math.pi, (256, 256))
        f = 2.0**o
        u, v = x * f, y * f
        iu, iv = np.floor(u).astype(int), np.floor(v).astype(int)
        fu, fv = u - iu, v - iv

        def corner(a, b):
            t = g[(iu + a) & 255, (iv + b) & 255]
            return np.cos(t) * (fu - a) + np.sin(t) * (fv - b)

        su, sv = fu * fu * fu * (fu * (fu * 6 - 15) + 10), fv * fv * fv * (fv * (fv * 6 - 15) + 10)
        top = corner(0, 0) * (1 - su) + corner(1, 0) * su
        low = corner(0, 1) * (1 - su) + corner(1, 1) * su
        out += amp * (top * (1 - sv) + low * sv)
        total += amp
        amp *= 0.5
    return out / total * 1.5


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def grid(w, h, ox, oy):
    """Pixel coordinates relative to the origin (y down), supersampled."""
    y, x = np.mgrid[0 : h * SS, 0 : w * SS]
    return (x + 0.5) / SS - ox, (y + 0.5) / SS - oy


def blade(x, y, angle, length, width, bend=0.0, start=0.0, peak=0.22):
    """A tapering tongue leaving the origin: 1 on its axis, 0 at its edge, negative outside."""
    c, s = math.cos(angle), math.sin(angle)
    u, v = x * c + y * s, -x * s + y * c
    v = v - bend * (u / length) ** 2 * length
    t = np.clip((u - start) / (length - start), 0, 1)
    prof = np.where(t < peak, np.sqrt(np.clip(t / peak, 0, 1)), np.clip((1 - t) / (1 - peak), 0, 1) ** 1.15)
    d = 1 - np.abs(v) / np.maximum(width * prof, 1e-3)
    return np.where((u > start) & (u < length), np.clip(d, -4, 1), -4)


def disc(x, y, r, squash=1.0):
    return 1 - np.hypot(x / squash, y) / r


def ring(x, y, r, width, squash=1.0):
    """1 on the circle, 0 at the edge of its line."""
    return 1 - np.abs(np.hypot(x / squash, y) - r) / np.maximum(width, 1e-3)


# --- Cells ----------------------------------------------------------------------------------------------------


def down(a):
    h, w = a.shape[0] // DOWN, a.shape[1] // DOWN
    return a.reshape(h, DOWN, w, DOWN, -1).mean((1, 3)).squeeze()


def cell(rgb, alpha):
    a = down(alpha)
    p = down(rgb * alpha[..., None])
    return np.dstack([np.where(a[..., None] > 1e-4, p / np.maximum(a, 1e-4)[..., None], rgb.mean((0, 1))), a]).clip(0, 1)


def energy(heat, hot=(0.42, 0.7), body=0.07, rim=0.24, body_gain=1.0, hot_gain=1.0, rim_alpha=0.42):
    """Turns a heat field (0 at the edge of the shape, up to 1 on its axis) into a tint / over pair.

    The colour runs out to the very edge and the rim lies inside it: a darker tone of the same colour, never a grey line.
    """
    tint = smooth(0, body, heat) * body_gain
    core = smooth(hot[0], hot[1], heat) * hot_gain
    dark = smooth(0, body, heat) * (1 - smooth(rim * 0.45, rim, heat)) * rim_alpha
    return pair(tint, core, dark)


def pair(tint, core, dark):
    """The two cells of a frame from three alphas: colour, hot core, darkening."""
    a = 1 - (1 - dark) * (1 - core)
    k = np.where(a > 1e-4, core / np.maximum(a, 1e-4), 0)[..., None].clip(0, 1)
    return [cell(np.ones(tint.shape + (3,)), tint.clip(0, 1)), cell(RIM * (1 - k) + HOT * k, a.clip(0, 1))]


# --- Muzzle bursts --------------------------------------------------------------------------------------------
# Pointing along +x (towards the target), origin at the muzzle. Frames: strike (small and hottest), full, breaking up.
# A burst is a density, not an outline: hot gas thins out softly in every direction, so there is no edge that could look
# cut out. Fine filaments give it scale. Each weapon has its own build: slim jet, short puff with side vents, twin
# prong arcs, wide pressure ring.


def jet(x, y, seed, length, width, spread, erode, angle=0.0, hollow=0.0):
    """A cone of gas leaving the origin along `angle`, up to 1 at its root; `erode` (0..1) tears it into streaks that fan
    out, `hollow` empties it from the root outwards (px)."""
    c, s = math.cos(angle), math.sin(angle)
    u, v = x * c + y * s, -x * s + y * c
    v = v + noise(u / 21 + seed, v / 17, seed, 2) * width * 0.55 * smooth(0, length * 0.7, u)
    w = width + np.maximum(u, 0) * spread
    along = np.where(u > 0, np.exp(-((np.maximum(u, 0) / length) ** 1.7)), np.exp(-((u / (width * 0.8)) ** 2)))
    d = along * np.exp(-((v / w) ** 2)) * (width / w) ** 0.35
    streak = noise(u / 34 + seed * 1.7, v / w * 2.3 + seed, seed + 3, 3)
    clump = noise(u / 11 + seed, v / 8, seed + 5, 3)
    tear = smooth(-0.55, 0.5, streak + clump * 0.45)
    k = erode * smooth(0, length * 0.45, u)
    return d * (1 - k + k * tear * 1.5) * (smooth(hollow * 0.4, hollow * 1.3, np.hypot(u, v)) if hollow else 1)


def glob(x, y, seed, rx, ry, rough=0.22):
    """A soft, slightly lumpy ball of light: 1 in the middle."""
    ang = np.arctan2(y, x)
    r = np.hypot(x / rx, y / ry) / (1 + rough * noise(np.cos(ang) * 1.4 + seed, np.sin(ang) * 1.4, seed, 2))
    return np.exp(-(r**2.2))


def filament(x, y, seed, angle, length, width, sway, bend=0.0, start=0.0):
    """A hair-thin discharge with a faint sheath, thinner and fainter towards its tip; it wanders, never runs straight."""
    c, s = math.cos(angle), math.sin(angle)
    u, v = x * c + y * s, -x * s + y * c
    t = np.clip((u - start) / (length - start), 0, 1)
    v = v - bend * t**2 * length - noise(u / 13 + seed * 3.7, u * 0 + seed * 1.3, seed, 3) * sway * smooth(0, 0.35, t)
    w = width * (1 - 0.55 * t)
    fade = smooth(0, 0.12, t) * (1 - t) ** 0.6 * ((u > start) & (u < length))
    patchy = 0.55 + 0.45 * smooth(-0.4, 0.2, noise(u / 9 + seed, u * 0, seed + 1, 2))
    return (np.exp(-((v / w) ** 2)) + 0.2 * np.exp(-((v / (w * 3.2)) ** 2))) * fade * patchy


def droplets(x, y, seed, n, reach, spread, size):
    """A few sparks thrown ahead of the gas, drawn out along their way."""
    rng = np.random.default_rng(seed)
    out = np.zeros_like(x)
    for _ in range(n):
        a, r, s = rng.normal(0, spread), rng.uniform(*reach), rng.uniform(0.6, 1) * size
        u, v = x * math.cos(a) + y * math.sin(a) - r, -x * math.sin(a) + y * math.cos(a)
        out = np.maximum(out, np.exp(-((u / (s * 3.4)) ** 2) - (v / s) ** 2))
    return out


def discharge(d, frame, thin=1.0):
    """Density -> tint / over pair. The colour deepens a little where the gas is thin, which carries it on a bright wall.
    `thin` below 1 makes that thin gas fainter: a yellowish green, darker than the wall, looks like smoke, not light."""
    # Nothing may reach the edge of the cell: thin gas cut off in a straight line shows on dark clothing.
    h, w = d.shape
    edge = np.minimum(np.minimum(np.arange(w), np.arange(w)[::-1])[None, :], np.minimum(np.arange(h), np.arange(h)[::-1])[:, None]) / SS
    d = np.maximum(d * smooth(0, 13, edge) - 0.035, 0)
    tint = (1 - np.exp(-3.4 * d)) * (1, 0.97, 0.9)[frame]
    core = smooth(*((0.4, 1.35), (0.42, 1.25), (0.55, 1.3))[frame], d)
    deep = smooth(0.0, 0.4, d) * (1 - smooth(0.3, 0.95, d)) * (0.13, 0.17, 0.2)[frame]
    if thin < 1:
        tint = tint * (thin + (1 - thin) * smooth(0.1, 0.6, d))
        deep = deep * thin
    return pair(tint, core, deep)


def muzzle_blaster():
    """Volt Pistol: a slim jet off a small hot core, and a few hairs of charge that jump off the crown."""
    x, y = grid(128, 112, 44, 56)
    hairs = ((0.62, 40, 0.16), (-0.42, 52, -0.12), (-1.25, 30, 0.2), (1.75, 21, -0.2), (0.12, 72, 0.04))
    out = []
    for f in range(3):
        d = jet(x, y, 11 + f, (34, 46, 54)[f], (8.5, 7.5, 7)[f], (0.1, 0.16, 0.22)[f], (0.75, 0.9, 1)[f], 0.03, (0, 0, 26)[f]) * (1.15, 0.8, 0.42)[f]
        if f < 2:
            d += glob(x - 5, y, 15 + f, (12, 9)[f], (8.5, 6.5)[f]) * (0.95, 0.75)[f]
            d += glob(x - 5, y, 16 + f, (21, 19)[f], (15, 13)[f], 0.4) * (0.24, 0.13)[f]
        for i, (a, l, b) in enumerate(hairs):
            d += filament(x, y, 21 + i * 5 + f, a + (0, 0.05, 0.1)[f] * (-1) ** i, l * (0.72, 1, 1.08)[f], (1.25, 1.1, 0.9)[f], (3, 5, 7)[f], b, (2, 5, l * 0.45)[f]) * (0.95, 0.9, 0.6)[f]
        if f:
            d += droplets(x, y, 29, 6, ((0, 0), (34, 66), (48, 78))[f], 0.3, (0, 0.9, 0.7)[f]) * (0, 0.4, 0.4)[f]
        out += discharge(d, f)
    return out


def muzzle_rifle():
    """Pulse Rifle: a short, full puff with one strong swept side vent and a weak one; it fires fastest and has to read in
    one or two frames. Lopsided on purpose: mirrored and leaning, consecutive shots differ."""
    x, y = grid(96, 96, 40, 48)
    hairs = ((0.62, 36, 0.2), (-0.12, 44, -0.1), (-1.5, 17, 0.25), (1.75, 25, -0.2))
    out = []
    for f in range(3):
        d = jet(x, y, 33 + f, (27, 30, 33)[f], (10, 9, 9)[f], (0.2, 0.34, 0.45)[f], (0.75, 0.9, 1)[f], 0, (0, 0, 20)[f]) * (1.0, 0.8, 0.42)[f]
        for i, a in enumerate((1.0, -1.2)):
            d += jet(x, y, 41 + i * 4 + f, (18, 25, 29)[f] * (1, 0.6)[i], (5.5, 5, 5)[f], 0.24, (0.5, 0.9, 1)[f], a, (0, 0, 15)[f]) * (0.8, 0.62, 0.36)[f] * (1, 0.45)[i]
        if f < 2:
            d += glob(x - 5, y, 37 + f, (12, 8.5)[f], (10, 7.5)[f]) * (0.95, 0.75)[f]
            d += glob(x - 5, y, 38 + f, (20, 18)[f], (17, 15)[f], 0.45) * (0.15, 0.08)[f]
        for i, (a, l, b) in enumerate(hairs):
            d += filament(x, y, 51 + i * 5 + f, a, l * (0.8, 1, 1.08)[f], (1.25, 1.1, 0.9)[f], (3, 4, 6)[f], b, (2, 5, l * 0.45)[f]) * (0.9, 0.8, 0.55)[f]
        if f:
            d += droplets(x, y, 45, 5, ((0, 0), (26, 46), (36, 52))[f], 0.45, (0, 0.8, 0.7)[f]) * (0, 0.35, 0.4)[f]
        out += discharge(d, f, 0.5)
    return out


def muzzle_rail():
    """Rail Lance: two fine arcs run out along the prongs and close on the beam, inside a long thin sheath."""
    x, y = grid(176, 88, 30, 44)
    out = []
    for f in range(3):
        length = (112, 128, 92)[f]
        t = np.clip(x / length, 0, 1)
        d = jet(x, y, 51 + f, (56, 70, 60)[f], (8.5, 7.5, 7)[f], 0.02, (0.7, 0.9, 1)[f]) * (0.5, 0.32, 0.18)[f]
        for i, side in enumerate((-1, 1)):
            # The arcs leave the prongs side by side, bulge a little and close in at the tip.
            path = side * (8.5 + 3 * np.sin(t * math.pi)) * (1 - 0.8 * t**2)
            wave = noise(x / 15 + f * 3 + i * 9, x * 0 + i, 53 + f, 3) * (3, 5.5, 8)[f] * smooth(0, 0.25, t)
            w = (2.1, 1.7, 1.2)[f] * (1 - 0.45 * t)
            v = y - path - wave
            line = np.exp(-((v / w) ** 2)) + 0.26 * np.exp(-((v / (w * 3)) ** 2))
            gaps = 1 if f == 0 else smooth((0, -0.7, -0.35)[f], (0, -0.2, 0.3)[f], noise(x / 19 + i * 7, x * 0 + f, 59 + i, 2))
            d += line * smooth(-3, 4, x) * (1 - t) ** 0.6 * gaps * (1.05, 0.95, 0.7)[f]
        for i, cx in enumerate(((24, 57), (33, 70), (22,))[f]):
            n = noise(y / 6 + i * 5, y * 0 + f, 57 + i, 3) * 6
            d += np.exp(-(((x - cx - n) / 1.1) ** 2)) * smooth(12, 7, np.abs(y)) * 0.42
        if f < 2:
            d += glob(x - 5, y, 63 + f, (13, 9)[f], (10, 7.5)[f]) * (0.9, 0.65)[f]
            d += glob(x - 6, y, 64 + f, (25, 22)[f], (16, 14)[f], 0.4) * (0.22, 0.12)[f]
            for i, (a, l, b) in enumerate(((0.75, 34, 0.25), (-0.5, 40, -0.2))):
                d += filament(x, y, 65 + i * 3 + f, a, l, 1.1, 6, b, 6) * 0.7
        out += discharge(d, f)
    return out


def muzzle_nova():
    """Nova Cannon: a wide pressure front thrown forwards, torn into uneven arcs, with streaks of gas behind it."""
    x, y = grid(160, 144, 46, 72)
    # Where the front holds together: (angle on the ellipse, half length, strength). 0 points ahead, down is positive.
    arcs = ((-1.0, 0.95, 1.0), (0.85, 0.6, 0.85), (2.3, 0.42, 0.55))
    out = []
    for f in range(3):
        cx, r, sq = (26, 40, 51)[f], (36, 50, 60)[f], 0.42
        e = np.arctan2(y, (x - cx) / sq)
        rad = np.hypot((x - cx) / sq, y) - r - noise(np.cos(e) * 1.6 + f, np.sin(e) * 1.6, 141, 3) * (7, 9, 11)[f]
        w = (6.5, 4.6, 3.2)[f] * (1 + 0.4 * noise(np.cos(e) * 2.2 + f, np.sin(e) * 2.2, 147))
        if f:
            part = np.zeros_like(x)
            for a, half, k in arcs:
                off = np.abs(np.angle(np.exp(1j * (e - a)))) + noise(x / 14, y / 14, 145, 2) * 0.35
                part = np.maximum(part, k * smooth(half * (1.2, 1.05)[f - 1], half * 0.25, off))
            # The edge frays: the front comes apart into streaks blown outwards.
            part *= 0.45 + 0.55 * smooth(-0.4, 0.2, noise(e * 3.2, rad / 20, 146, 2))
        else:
            part = smooth(-1.2, -0.5, noise(np.cos(e) * 1.7, np.sin(e) * 1.7, 143))
        # A sharp front outside, a soft trail inside: air pushed ahead, not a drawn hoop.
        d = np.where(rad > 0, np.exp(-((rad / (w * (0.55, 0.8, 0.8)[f])) ** 2)), np.exp(-((np.abs(rad) / (w * 1.7)) ** 1.3))) * part * (0.8, 0.95, 1.0)[f]
        d += jet(x, y, 149 + f, (44, 58, 66)[f], (15, 12, 12)[f], (0.45, 0.5, 0.7)[f], (0.85, 1, 1)[f], 0, (0, 0, 34)[f]) * (0.7, 0.5, 0.34)[f]
        if f < 2:
            d += glob(x - (20, 12)[f], y, 153 + f, (22, 15)[f], (20, 13)[f]) * (1.0, 0.75)[f]
            d += glob(x - 18, y, 154 + f, (36, 30)[f], (34, 24)[f], 0.45) * (0.2, 0.05)[f]
        for i, (a, l, b) in enumerate(((0.14, 98, 0.05), (-0.3, 88, -0.1), (0.95, 66, 0.12))):
            d += filament(x, y, 161 + i * 3 + f, a, l * (0.8, 1, 1.05)[f], (1.6, 1.3, 1.1)[f], (4, 7, 9)[f], b, (20, 30, 50)[f]) * (0.9, 0.75, 0.6)[f]
        if f:
            d += droplets(x, y, 173, 9, ((0, 0), (52, 92), (72, 104))[f], 0.4, (0, 1.2, 0.9)[f]) * (0, 0.55, 0.45)[f]
        out += discharge(d, f)
    return out


# --- Shots ----------------------------------------------------------------------------------------------------
# Stretched between two points of a shot, flying along +x. The taper towards the target is part of the picture.


def bolt():
    """Frame 0: pistol dart, 1: rifle dash, 2 and 3: Nova slug (a bright head and a short, broken wake)."""
    w, h, ox = 192, 40, 184
    x, y = grid(w, h, 0, h / 2)
    t = x / ox
    out = []
    # Dart: hot over its whole length, widest near the head.
    prof = 10 * np.where(t < 0.82, np.clip(t / 0.82, 0, 1) ** 0.8, np.sqrt(np.clip((1 - t) / 0.18, 0, 1)))
    out += energy(np.where(t < 1, (1 - np.abs(y) / np.maximum(prof, 1e-3)).clip(-4, 1), -4), hot=(0.36, 0.68))
    # Dash: even thickness, blunt.
    prof = 9 * np.sqrt(np.clip(t / 0.28, 0, 1)) * np.sqrt(np.clip((1 - t) / 0.1, 0, 1))
    out += energy(np.where(t < 1, (1 - np.abs(y) / np.maximum(prof, 1e-3)).clip(-4, 1), -4), hot=(0.32, 0.62))
    for f in range(2):
        n = noise(x / 15 + f * 7, y / 5, 171 + f, 3)
        cx, r = 160, 17
        head = 1 - np.hypot(np.where(x > cx, (x - cx) / 1.35, (x - cx) / 2.3), y + n) / r
        tail = np.full(x.shape, -4.0)
        for i, (x0, x1, dy, wd) in enumerate(((96, 142, 0, 9), (52, 88, 4, 5.5), (60, 104, -7, 4), (14, 44, -2, 3.6), (108, 138, 9, 3.2))):
            m = (x - x0 - f * 7) / (x1 - x0)
            p = wd * np.sin(np.clip(m, 0, 1) * math.pi) ** 0.8
            tail = np.maximum(tail, np.where((m > 0) & (m < 1), (1 - np.abs(y - dy * (1 - 2 * f * (i % 2)) + n * 1.5) / np.maximum(p, 1e-3)).clip(-4, 1), -4) * 0.8)
        out += energy(np.maximum(head * 1.25, tail), hot=(0.25, 0.85), rim=0.15)
    return out


def beam():
    """Rail Lance, muzzle at x = 0, target at the right edge. Frames: strike, coil opening, last filaments."""
    w, h = 512, 72
    x, y = grid(w, h, 0, h / 2)
    t = x / w
    persp = 1.55 - 1.1 * t
    near = smooth(0.0, 0.16, t)  # fades out towards the gun: it never ends in a point there
    n = noise(x / 34, y * 0, 181, 3)
    out = []
    for f in range(3):
        thick = (7.4, 5.2, 2.6)[f] * persp * (1 + 0.16 * n + 0.08 * noise(x / 9 + f * 9, y * 0, 183, 2))
        wob = noise(x / 60 + f * 5, y * 0, 185, 2) * (0.4, 1.0, 2.2)[f]
        core = (1 - np.abs(y - wob) / thick).clip(-4, 1)
        gleam = 0.88 + 0.12 * smooth(-0.3, 0.3, noise(x / 22 + f * 4, y * 0, 189, 2))
        tint = smooth(0, 0.1, core) * (0.92, 0.9, 0.7)[f]
        hot = smooth((0.34, 0.4, 0.6)[f], (0.72, 0.8, 1.0)[f], core) * gleam * (1, 1, 0.7)[f]
        dark = smooth(0, 0.1, core) * (1 - smooth(0.1, 0.24, core)) * 0.4
        if f == 2:  # the core dissolves in soft patches
            left = smooth(0.35, -0.3, noise(x / 40, y * 0 + 3, 187, 3) + noise(x / 12, y / 7, 188) * 0.6)
            tint, hot, dark = tint * left, hot * left, dark * left
        # Two strands winding around it: fine, brighter in front, broken up by noise, dissolving.
        phase = np.power(t.clip(1e-4), 0.72) * 34 + f * 1.1
        for i in range(2):
            ph = phase + i * math.pi
            amp = (8, 14, 20)[f] * persp * 0.72 * smooth(0, 0.1, t)
            line = np.sin(ph) * amp + noise(x / 16 + i * 11, y * 0 + f, 191, 2) * (1, 3, 7)[f]
            slope = np.abs(np.cos(ph)) * amp * 34 * 0.72 / w * np.power(t.clip(0.02), -0.28)
            wd = (1.5, 1.35, 1.2)[f] * (0.75 + 0.35 * persp) * np.sqrt(1 + slope**2)
            strand = (1 - np.abs(y - line) / wd).clip(0, 1) ** 0.6
            gaps = smooth((-0.75, -0.5, -0.3)[f], (-0.1, 0.15, 0.4)[f], noise(x / 27 + i * 17 + f * 3, y / 40, 193 + i, 3))
            depth = 0.45 + 0.55 * smooth(-0.4, 0.8, np.cos(ph))
            a = strand * gaps * depth * (0.85, 0.95, 0.9)[f] * (1 - smooth(0.0, 0.3, core))
            tint = 1 - (1 - tint) * (1 - a)
            dark = 1 - (1 - dark) * (1 - a * 0.28)
        fade = near
        out += pair(tint * fade, hot * fade, dark * fade)
    return out


# --- Impacts --------------------------------------------------------------------------------------------------
# +x points back towards the shooter: the spray leaves in a cone on that side.


def arc(x, y, seed, angle, length, width, sway, start=0.0, step=9.0):
    """A thin jagged discharge along `angle`: 1 on the line, 0 at its edge; thinner towards the tip."""
    c, s = math.cos(angle), math.sin(angle)
    u, v = x * c + y * s, -x * s + y * c
    n = noise(u / step + seed * 3.7, u * 0 + seed * 1.3, seed, 3) * sway * smooth(0, length * 0.3, u)
    t = np.clip((u - start) / (length - start), 0, 1)
    d = 1 - np.abs(v - n) / np.maximum(width * (1 - t) ** 0.7 * smooth(0, 0.08, t + 0.03), 1e-3)
    return np.where((u > start) & (u < length), d.clip(-4, 1), -4)


def ball(x, y, seed, r, squash=1.0, rough=0.2):
    ang = np.arctan2(y, x)
    return 1 - np.hypot(x / squash, y) / (r * (1 + rough * noise(np.cos(ang) * 1.9, np.sin(ang) * 1.9, seed)))


def spray(s, seed, rays, core, fronts=(0, 24, 36, 46), h=None, extra=None):
    """Four frames: contact, spray, tips, last filaments. `rays`: (angle, length, width)."""
    h = h or s
    x, y = grid(s, h, s / 2, h / 2)
    ang, rad = np.arctan2(y, x), np.hypot(x, y)
    out = []
    for f in range(4):
        n = noise(np.cos(ang) * 1.5 + 4, np.sin(ang) * 1.5, seed)
        n2 = noise(x / 8 + f, y / 8, seed + 1)
        heat = np.full(x.shape, -4.0)
        if f < 2:
            heat = ball(x, y, seed + 2 + f, core * (1.0, 0.72)[f], 1.0, 0.34) * (1.35, 1.1)[f]
        for i, (a, l, wd) in enumerate(rays):
            reach, start = ((0.62, 0), (1.0, l * 0.12), (1.06, l * 0.5), (1.1, l * 0.8))[f]
            heat = np.maximum(heat, blade(x + n2 * 0.7, y, a, l * reach, wd * (1.15, 1, 0.62, 0.4)[f], start=start, peak=0.35))
        # Shock front: one or two arcs on the side of the spray, never a full circle.
        if f:
            open_ = smooth(2.2, 0.7, np.abs(ang) + n * 0.5)
            lw = (0, 2.4, 1.9, 1.2)[f] * open_ * smooth(-0.35, 0.25, noise(ang * 2.4, rad * 0 + f, seed + 5))
            heat = np.maximum(heat, (1 - np.abs(rad + n2 * 1.2 - fronts[f]) / np.maximum(lw, 1e-3)).clip(-4, 1) * 0.65)
        if extra:
            heat = extra(f, x, y, heat)
        out += energy(heat, hot=((0.3, 0.6), (0.4, 0.75), (0.6, 1.0), (0.85, 1.3))[f], body_gain=(1, 1, 0.92, 0.75)[f], rim_alpha=(0.42, 0.42, 0.34, 0.25)[f])
    return out


def cone_rays(seed, n, spread, long, short, width):
    rng = np.random.default_rng(seed)
    rays = [(rng.normal(0, spread), rng.uniform(*long), rng.uniform(*width)) for _ in range(n)]
    return rays + [(rng.uniform(0.9, 5.4), rng.uniform(*short), rng.uniform(*width) * 0.85) for _ in range(n // 2 + 1)]


def impact_blaster():
    return spray(128, 61, cone_rays(12, 10, 0.62, (34, 60), (14, 26), (2.2, 4.0)), 10)


def impact_rifle():
    """Small and quick: a few fat sparks."""
    return spray(96, 71, cone_rays(31, 6, 0.5, (24, 44), (10, 18), (2.4, 3.8)), 8, (0, 17, 27, 35))


def impact_rail():
    """Rail Lance: a spike straight through the target, a narrow spray, and an arc that stays for a moment."""

    def pierce(f, x, y, heat):
        for a, l, wd in ((math.pi, 90, 5.5), (0, 78, 5)):
            reach, start = ((0.85, 0), (1.0, 4), (1.0, l * 0.3), (1.02, l * 0.66))[f]
            heat = np.maximum(heat, blade(x, y, a, l * reach, wd * (1.2, 1, 0.6, 0.35)[f], start=start, peak=0.12))
        if f:
            for i, (a, l) in enumerate(((1.0, 44), (-1.9, 40), (2.5, 34))):
                heat = np.maximum(heat, arc(x, y, 83 + i + f * 9, a, l * (0, 0.8, 1, 1.05)[f], (0, 2.6, 2.3, 1.7)[f], 9, (0, 2, 6, 14)[f], 7) * 0.9)
        return heat

    return spray(192, 81, cone_rays(43, 9, 0.42, (34, 62), (16, 30), (2.2, 3.8)), 11, (0, 26, 38, 48), 128, pierce)


def impact_nova():
    """Nova Cannon: a heavy splash, wide cone and thick drops of plasma."""

    def splash(f, x, y, heat):
        rng = np.random.default_rng(97)
        for _ in range(9):
            a, r, s = rng.normal(0, 0.85), rng.uniform(0.55, 1), rng.uniform(1.8, 3.6)
            d = (14, 40, 54, 62)[f] * r
            u, v = x * math.cos(a) + y * math.sin(a) - d, -x * math.sin(a) + y * math.cos(a)
            heat = np.maximum(heat, (1 - np.hypot(u / 2.8, v) / (s * (1, 1, 0.7, 0.42)[f])) * 0.95)
        return heat

    return spray(144, 91, cone_rays(53, 11, 0.8, (36, 66), (18, 32), (3.2, 5.6)), 15, (0, 30, 44, 56), None, splash)


def mark():
    """Energy burn left on a hit: a soft scorch ring. Frame 0: still hot; frame 1: only the scorch."""
    s = 64
    x, y = grid(s, s, s / 2, s / 2)
    ang, rad = np.arctan2(y, x), np.hypot(x, y)
    edge = noise(np.cos(ang) * 1.6, np.sin(ang) * 1.6, 71)
    fine = noise(x / 6, y / 6, 72)
    r = rad / (1 + 0.22 * edge) + fine * 1.6
    ringed = np.exp(-(((r - 13) / 5.2) ** 2))
    soot = ringed * 0.62 + 0.34 * smooth(17, 4, r)
    # Pale ash just outside keeps the ring visible on black clothing.
    ash = np.exp(-(((r - 21) / 3.0) ** 2)) * 0.22 * smooth(-0.4, 0.3, fine + edge)
    warm = np.exp(-(((r - 10.5) / 2.6) ** 2)) * smooth(-0.55, 0.2, noise(np.cos(ang) * 2.6, np.sin(ang) * 2.6, 74)) * 0.95 + smooth(7, 1, r) * 0.55
    hot = smooth(5.5, 1.5, r) * 0.85 + np.exp(-(((r - 10.5) / 1.3) ** 2)) * 0.35 * smooth(0, 0.4, fine)
    return pair(warm, hot, soot) + pair(warm * 0, ash, soot)


def ring_front():
    """Pressure ring opening out: thick to thin around the circle. Frames: firm, opening, breaking up."""
    s = 160
    x, y = grid(s, s, s / 2, s / 2)
    ang = np.arctan2(y, x)
    out = []
    for f in range(3):
        n = noise(np.cos(ang) * 1.3, np.sin(ang) * 1.3, 201, 2)
        n2 = noise(np.cos(ang) * 3.2 + f, np.sin(ang) * 3.2, 203, 3)
        w = (3.3, 2.1, 1.3)[f] * (0.75 + 0.5 * np.sin(ang * 2 + 0.6 + n * 2)) * smooth((-1.5, -0.6, -0.25)[f], (-0.9, -0.1, 0.35)[f], n2)
        heat = ring(x, y, 70 + n * 1.5, w)
        out += energy(heat, hot=((0.45, 0.8), (0.6, 0.95), (0.9, 1.4))[f], rim=0.34, rim_alpha=0.45)
    return out


def hexes(x, y, size):
    """Nearest cell centre of a pointy-top honeycomb and the distance to its edge."""
    best = np.full(x.shape, 1e9)
    cx, cy = np.zeros_like(x), np.zeros_like(x)
    ry, rx = int(np.abs(y).max() / size / 1.5) + 2, int(np.abs(x).max() / size / 1.7) + 2
    for r in range(-ry, ry + 1):
        for q in range(-rx, rx + 1):
            hx, hy = size * math.sqrt(3) * (q + (r % 2) / 2), size * 1.5 * r
            d = np.hypot(x - hx, y - hy)
            m = d < best
            best, cx, cy = np.where(m, d, best), np.where(m, hx, cx), np.where(m, hy, cy)
    lx, ly = np.abs(x - cx), np.abs(y - cy)
    return cx, cy, size * math.sqrt(3) / 2 - np.maximum(lx, lx * 0.5 + ly * math.sqrt(3) / 2)


def shield():
    """A patch of shield cells lights up around the hit and runs outwards."""
    s = 128
    x, y = grid(s, s, s / 2, s / 2)
    cx, cy, inside = hexes(x, y, 11.0)
    far = np.hypot(cx, cy)
    jitter = noise(cx / 7.3 + 9.1, cy / 7.3, 81, 1)
    # Every cell is a shallow glass tile: lit from the upper left.
    tilt = 0.5 - ((x - cx) + (y - cy)) / 26
    out = []
    for f in range(3):
        front = (8, 27, 44)[f]
        lit = np.clip(1 - np.abs(far + jitter * 9 - front) / (17, 17, 13)[f], 0, 1)
        if f == 0:
            lit = np.maximum(lit, far < 1)
        line = smooth(0.4, 0.9, inside) * (1 - smooth(1.5, 2.3, inside))
        fill = smooth(1.3, 2.2, inside)
        t = line * smooth(0, 0.35, lit) * 0.95 + fill * lit * (0.62, 0.42, 0.24)[f] * (0.55 + 0.9 * tilt)
        hot = line * smooth(0.5, 1, lit) * (1, 0.7, 0.3)[f] * (0.35 + tilt) + fill * smooth(0.75, 1, lit) * (0.7, 0.2, 0)[f] * tilt * 1.6
        dark = fill * lit * 0.3 * (1 - tilt) + line * smooth(0, 0.4, lit) * 0.18
        out += pair(t, hot.clip(0, 0.95), dark.clip(0, 1))
    return out


# --- Particles ------------------------------------------------------------------------------------------------


def smoke():
    """Four soft puffs (single cells, already grey: light with a darker lower side, so they read on any wall)."""
    s = 64
    x, y = grid(s, s, s / 2, s / 2)
    out = []
    for f in range(4):
        rng = np.random.default_rng(90 + f)
        blobs = [(rng.normal(0, 9), rng.normal(0, 7), rng.uniform(4.5, 9), rng.uniform(0.35, 0.9)) for _ in range(9)]

        def density(x, y):
            u, v = x + noise(x / 26, y / 26, 95 + f, 2) * 11, y + noise(x / 26, y / 26, 195 + f, 2) * 11
            d = sum(w * np.exp(-((u - a) ** 2 + (v - b) ** 2) / (2 * r * r)) for a, b, r, w in blobs)
            return (1 - np.exp(-0.6 * d)) * smooth(31, 6, np.hypot(x, y))

        d = density(x, y)
        lit = np.clip(0.55 + (d - density(x - 4, y - 5)) * 0.8, 0, 1)[..., None]
        out.append(cell(np.array([104, 110, 115]) / 255 * (1 - lit) + np.array([222, 226, 228]) / 255 * lit, d * 0.85))
    return out


def derez():
    """The line that dissolves an eliminated player (origin on the line). Frame 0: the line, thin, torn into narrow
    uneven steps and broken, with threads rising from it; frame 1: how the hatch above it fades out."""
    w, h, oy = 256, 88, 74
    x, y = grid(w, h, w / 2, oy)
    rng = np.random.default_rng(233)
    edges = np.cumsum(rng.choice([1.4, 2.0, 2.8, 3.8, 5.4], 140, p=[0.24, 0.28, 0.24, 0.16, 0.08])) - w / 2 - 2
    col = np.searchsorted(edges, x[0])
    pick = lambda values: values[col][None, :]  # noqa: E731
    mid = edges - 1.5
    drift = noise(mid / 38, mid * 0, 235, 2) * 13
    at = pick(drift + rng.normal(0, 1.5, 140) + (rng.random(140) < 0.12) * rng.uniform(-8, 0, 140))
    solid = smooth(-0.32, 0.02, noise(mid / 13, mid * 0 + 4, 237, 2) + 0.12) * rng.uniform(0.7, 1, 140) * (rng.random(140) > 0.1)
    up = at - y  # distance above the line
    line = smooth(-0.1, 0.35, up) * smooth(1.9, 1.3, up) * pick(solid)
    tall = np.where(rng.random(140) < 0.3, rng.uniform(8, 30, 140), rng.uniform(1.5, 5, 140))
    thread = np.where(up > 0, np.clip(1 - up / pick(tall), 0, 1) ** 1.7, 0) * pick(solid) * 0.42
    veil = np.where(up > 0, np.clip(1 - up / 62, 0, 1) ** 1.9, 0) * 0.62
    return pair(np.maximum(line, thread), line * pick((rng.random(140) < 0.55) * 0.8), line * 0) + pair(veil, veil * 0, veil * 0)


def shard():
    """De-rez fragments: chunk, plate and sliver, four turns each. Graphite or ceramic faces, cut edges in the colour."""
    s = 32
    x, y = grid(s, s, s / 2, s / 2)
    light = np.array([-0.5, 0.72, -0.48])
    light = light / np.linalg.norm(light)
    # Outline (irregular polygon), half thickness, tone of the faces, how much of the cut edge is painted.
    kinds = (
        ([(-9, -7), (3, -10), (10, -2), (6, 8), (-6, 9), (-11, 2)], 4.2, 0.30),
        ([(-11, -6), (6, -11), (12, 1), (3, 10), (-9, 6)], 1.9, 0.60),
        ([(-13, -2.5), (4, -5), (13.5, 0), (2, 5), (-9, 3.5)], 2.3, 0.40),
    )
    out = []
    for kind, (poly, half, tone) in enumerate(kinds):
        planes = [((0, 0, 1), half, False), ((0, 0, -1), half, False)]
        for (x0, y0), (x1, y1) in zip(poly, poly[1:] + poly[:1]):
            n = np.array([y1 - y0, -(x1 - x0), 0.0])
            n = n / np.linalg.norm(n)
            planes.append((n, float(n @ np.array([x0, y0, 0])), True))
        for turn in range(4):
            a, b = (0.55, 1.0, -0.75, -0.35)[turn], (0.5, -0.45, 0.35, -0.7)[turn] + kind * 0.12
            ry = np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])
            rx = np.array([[1, 0, 0], [0, math.cos(b), -math.sin(b)], [0, math.sin(b), math.cos(b)]])
            m = rx @ ry
            enter, leave = np.full(x.shape, -1e9), np.full(x.shape, 1e9)
            second = np.full(x.shape, -1e9)
            lum, cut = np.zeros_like(x), np.zeros_like(x)
            for n, d, side in planes:
                n = m @ np.array(n, float)
                rest = d - n[0] * x + n[1] * y
                if abs(n[2]) < 1e-4:
                    leave = np.where(rest < 0, -1e9, leave)
                    continue
                z = rest / n[2]
                if n[2] < 0:  # facing the viewer (looking along +z)
                    front = z > enter
                    second = np.where(front, enter, np.maximum(second, z))
                    enter = np.where(front, z, enter)
                    lum = np.where(front, 0.42 + 0.95 * max(0.0, float(n @ light)), lum)
                    cut = np.where(front, float(side), cut)
                else:
                    leave = np.minimum(leave, z)
            cover = (enter < leave).astype(float)
            bevel = cover * (1 - smooth(0.2, 1.3, enter - second)) + cover * (1 - smooth(0.4, 1.6, leave - enter)) * 0.6
            grain = 1 + 0.16 * noise(x / 5 + kind * 9, y / 5 + turn, 221)
            v = (tone * lum * grain + bevel.clip(0, 1) * 0.34).clip(0.05, 0.84)
            paint = cover * cut
            # Painted cuts: shaded by the face light through the overlay; faces: opaque material.
            face = cover * (1 - cut)
            hi, lo = paint * np.clip(lum - 0.85, 0, 0.5) + paint * bevel.clip(0, 1) * 0.35, paint * np.clip(0.95 - lum, 0, 0.5)
            al = face + (1 - face) * (1 - (1 - hi) * (1 - lo))
            col = np.where(face[..., None] > 0, v[..., None] * np.array([0.955, 0.985, 1.0]), np.where((hi > lo)[..., None], HOT, RIM))
            out += [cell(np.ones(x.shape + (3,)), paint), cell(col, al)]
    return out


# Cell pixels per painted unit, for the large ones: drawn about twice their CSS size on a phone.
RES = {"muzzle-blaster": 1.5, "muzzle-rifle": 1.5, "muzzle-rail": 1.25, "muzzle-nova": 1.25, "derez": 1.5}

# The soft gas of the bursts shows steps below this.
ALPHA_QUALITY = {f"muzzle-{w}": 92 for w in ("blaster", "rifle", "rail", "nova")}

# name: (painter, origin in the cell as a fraction: x, and y when it is not the middle)
LAYERS = {
    "muzzle-blaster": (muzzle_blaster, 44 / 128),
    "muzzle-rifle": (muzzle_rifle, 40 / 96),
    "muzzle-rail": (muzzle_rail, 30 / 176),
    "muzzle-nova": (muzzle_nova, 46 / 160),
    "bolt": (bolt, 184 / 192),
    "beam": (beam, 0.0),
    "impact-blaster": (impact_blaster, 0.5),
    "impact-rifle": (impact_rifle, 0.5),
    "impact-rail": (impact_rail, 0.5),
    "impact-nova": (impact_nova, 0.5),
    "mark": (mark, 0.5),
    "ring": (ring_front, 0.5),
    "shield": (shield, 0.5),
    "smoke": (smoke, 0.5),
    "shard": (shard, 0.5),
    "derez": (derez, 0.5, 74 / 88),
}


def preview(cells, single, colours=("#8FD3CA", "#E2A9C8")):
    """Every frame on a bright wall and on dark clothing."""
    rows = []
    for bg, col in ((0.79, colours[0]), (0.07, colours[0]), (0.45, colours[1])):
        c = np.array([int(col[i : i + 2], 16) / 255 for i in (1, 3, 5)])
        row = []
        for i in range(0, len(cells), 1 if single else 2):
            img = np.ones(cells[i].shape[:2] + (3,)) * bg
            if single:
                img = img * (1 - cells[i][..., 3:]) + cells[i][..., :3] * cells[i][..., 3:]
            else:
                img = img * (1 - cells[i][..., 3:]) + c * cells[i][..., 3:]
                img = img * (1 - cells[i + 1][..., 3:]) + cells[i + 1][..., :3] * cells[i + 1][..., 3:]
            row.append(img)
        rows.append(np.hstack(row))
    return Image.fromarray((np.vstack(rows) * 255).astype(np.uint8))


def dumps(m):
    """Readable JSON: one line per layer (as render.py writes it, without importing bpy)."""
    head = ",\n".join(f'  "{k}": {json.dumps(v)}' for k, v in m.items() if k != "layers")
    return "{\n" + head + ',\n  "layers": [\n' + ",\n".join("    " + json.dumps(r) for r in m["layers"]) + "\n  ]\n}\n"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out")
    ap.add_argument("--debug", help="directory for <layer>.png: every frame tinted, on bright, dark and mid grey")
    ap.add_argument("--layers", nargs="*", help="paint only these (no manifest; needs --out)")
    args = ap.parse_args()
    if args.layers and not args.out:
        ap.error("--layers needs --out")
    global SS
    out = Path(args.out) if args.out else OUT
    out.mkdir(parents=True, exist_ok=True)
    rows, total, pixels = [], 0, 0
    for name, (paint, ox, *rest) in LAYERS.items():
        oy = rest[0] if rest else 0.5
        if args.layers and name not in args.layers:
            continue
        res = RES.get(name, 1)
        SS = round(DOWN * res)
        cells = paint()
        h, w = cells[0].shape[:2]
        n = len(cells)
        cols = n if n * w <= 400 else max(2, 2 * round(math.sqrt(n * h / w) / 2))
        sheet = np.zeros((h * math.ceil(n / cols), w * cols, 4))
        for i, c in enumerate(cells):
            sheet[i // cols * h : (i // cols + 1) * h, i % cols * w : (i % cols + 1) * w] = c
        file = f"fx.{name}.webp"
        Image.fromarray((sheet * 255 + 0.5).astype(np.uint8), "RGBA").save(out / file, "WEBP", quality=82, alpha_quality=ALPHA_QUALITY.get(name, 70), method=6)
        total += os.path.getsize(out / file)
        pixels += sheet.shape[0] * sheet.shape[1]
        rows.append({"name": name, "file": file, "x": round(-ox * w / REF, 5), "y": round(-oy * h / REF, 5), "w": w / REF, "h": h / REF, "px": [w, h], "frames": {"count": n, "cols": cols}, "pivot": [0, 0], "rest": 1})
        if args.debug:
            Path(args.debug).mkdir(parents=True, exist_ok=True)
            img = preview(cells, name == "smoke")
            img.resize((img.width * 2, img.height * 2), Image.BICUBIC).save(Path(args.debug) / f"{name}.png")
    if not args.layers:
        for old in set(out.glob("fx.*.webp")) - {out / r["file"] for r in rows}:
            old.unlink()
        (out / "fx.json").write_text(dumps({"id": "fx", "kind": "prop", "refPx": REF, "bytes": total, "points": {}, "layers": rows}))
    print(f"fx: {len(rows)} layers, {total / 1024:.1f} KB, {pixels * 4 / 1e6:.2f} MB decoded")


if __name__ == "__main__":
    main()
