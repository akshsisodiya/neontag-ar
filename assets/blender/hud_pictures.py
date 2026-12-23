#!/usr/bin/env python3
"""Paints the weapon pictures of the HUD weapon panel (issue #64).

    python assets/blender/hud_pictures.py                       writes client/src/assets/hud/<weapon>.webp
    python assets/blender/hud_pictures.py --out /tmp/x --debug /tmp/d

Needs only numpy and pillow (no bpy). At 68 to 88 CSS px a render of the real model turns into noise, so each weapon has
its own simplified side view, traced from its model in models/: the same silhouette and main parts, but few and wide
details, clear steps between light and dark parts, a light upper edge on every part and the accent of the gun.

All pictures share one canvas (muzzle at the right edge, grip on the same baseline), so the panel does not jump when
the weapon changes. If a model changes its outline, change the points here too.
"""

import argparse
import os
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent.parent.parent / "client" / "src" / "assets" / "hud"
CSS = (88, 34)  # the picture box in the panel (game.css)
DPR = 3
SS = 6  # supersampling
W, H = CSS[0] * DPR * SS, CSS[1] * DPR * SS

# Grey of each part, 0..1 (sRGB). "accent" = the colour of the weapon.
TONES = {"light": 0.86, "mid": 0.55, "dark": 0.40, "deep": 0.27, "grip": 0.47, "hole": 0.07}


def rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def slot(x, y0, y1, w, lean=0):
    """A slanted opening."""
    return [(x + lean, y0), (x + w + lean, y0), (x + w, y1), (x, y1)]


def blaster():
    yield "mid", [(76, 40), (76, 14), (106, 12), (150, 40)]
    yield "mid", [(462, 54), (486, 28), (504, 28), (508, 56)]
    yield "dark", rect(540, 66, 606, 110)
    yield "light", rect(598, 50, 650, 122)
    yield "hole", rect(616, 76, 650, 96)
    yield "line", [(214, 190), (214, 236), (240, 256), (330, 256), (356, 226), (356, 190)], 16, "mid"
    yield "line", [(276, 190), (270, 226)], 14, "dark"
    yield "grip", [(92, 168), (216, 190), (152, 396), (152, 428), (10, 428), (24, 388)]
    yield "mid", [(56, 126), (545, 126), (545, 162), (505, 196), (210, 196), (104, 172)]
    yield "deep", [(330, 146), (512, 146), (512, 160), (494, 178), (330, 178)]
    yield "light", [(68, 36), (186, 36), (500, 50), (545, 72), (545, 112), (500, 128), (68, 130)]
    for x in (84, 116, 148):
        yield "hole", slot(x, 70, 116, 15, 14)
    yield "accent", [(212, 78), (362, 78), (384, 100), (384, 112), (212, 112)]
    for x in (418, 458):
        yield "hole", slot(x, 76, 112, 17, 10)


def rifle():
    yield "mid", rect(1156, 96, 1194, 242)
    yield "dark", rect(1376, 74, 1490, 104)
    yield "light", rect(1436, 10, 1468, 84)
    yield "dark", rect(1820, 140, 1996, 190)
    yield "light", rect(1986, 126, 2098, 204)
    yield "hole", rect(2040, 154, 2098, 176)
    yield "line", [(1372, 230), (1372, 264), (1396, 284), (1462, 284), (1480, 262), (1480, 240)], 16, "mid"
    yield "grip", [(1258, 226), (1378, 226), (1320, 396), (1320, 426), (1202, 426), (1214, 390)]
    yield "mid", [(1496, 244), (1584, 244), (1610, 384), (1606, 402), (1518, 416), (1508, 398)]
    yield "accent", [(1524, 270), (1560, 264), (1576, 362), (1540, 368)]
    yield "dark", [(1650, 216), (1772, 216), (1746, 242), (1716, 272), (1684, 272), (1670, 242)]
    yield "deep", rect(1520, 110, 1812, 226)
    for i in range(4):
        yield "mid", rect(1546 + i * 62, 110, 1582 + i * 62, 226)
    yield "light", [(1788, 106), (1814, 106), (1828, 118), (1828, 216), (1814, 230), (1788, 230)]
    yield "mid", [(1190, 178), (1590, 178), (1590, 250), (1450, 250), (1396, 236), (1204, 236)]
    yield "light", [(1186, 98), (1500, 98), (1526, 112), (1526, 190), (1186, 190)]
    yield "hole", rect(1284, 126, 1440, 160)
    yield "accent", rect(1284, 140, 1384, 160)


def rail():
    def bx(x):  # the barrel is drawn a little shorter than it is, so that the picture is not a thin line
        return 568 + (x - 568) * 0.8

    def b(points):
        return [(bx(x), y) for x, y in points]

    # One solid stock, split at the same height as the receiver, with a rubber pad.
    yield "mid", [(54, 582), (180, 582), (180, 644), (140, 644), (54, 630)]
    yield "light", [(54, 538), (108, 532), (154, 524), (154, 592), (54, 592)]
    yield "dark", rect(34, 532, 62, 638)
    yield "line", [(302, 640), (302, 668), (320, 686), (390, 686), (408, 664), (408, 640)], 16, "mid"
    yield "grip", [(206, 636), (312, 636), (260, 796), (260, 826), (162, 826), (174, 790)]
    yield "deep", b(rect(560, 548, 760, 620))
    yield "accent", b([(752, 566), (800, 566), (824, 584), (800, 602), (752, 602)])
    for x in (606, 664, 722):
        yield "light", b(rect(x, 546, x + 30, 622))
    yield "light", b([(560, 512), (1040, 514), (1108, 546), (1108, 568), (1040, 546), (560, 546)])
    yield "mid", b([(560, 656), (1040, 654), (1108, 622), (1108, 600), (1040, 622), (560, 622)])
    for x in (848, 962):
        yield "light", b(rect(x, 504, x + 44, 664))
    yield "dark", rect(262, 500, 290, 532)
    yield "dark", rect(380, 500, 408, 532)
    yield "light", [(228, 456), (262, 470), (398, 470), (432, 452), (486, 452), (486, 518), (432, 518), (398, 504), (262, 504), (228, 514)]
    yield "dark", rect(186, 452, 232, 518)
    yield "mid", rect(298, 448, 374, 512)
    yield "mid", [(150, 580), (532, 580), (532, 634), (390, 638), (356, 650), (176, 650), (150, 622)]
    yield "light", rect(150, 524, 532, 592)
    yield "hole", rect(356, 540, 500, 630)
    for x in (366, 412, 458):
        yield "accent", rect(x, 546, x + 32, 624)
    yield "dark", rect(518, 514, 574, 654)


def nova():
    yield "accent", rect(1150, 506, 1186, 654)
    yield "mid", [(1206, 500), (1226, 464), (1562, 464), (1592, 504), (1560, 504), (1540, 486), (1332, 486), (1316, 504)]
    yield "light", rect(1528, 446, 1554, 470)
    yield "line", [(1362, 670), (1362, 702), (1382, 722), (1466, 722), (1488, 696), (1488, 664)], 16, "mid"
    yield "grip", [(1238, 672), (1362, 672), (1306, 842), (1306, 868), (1184, 868), (1198, 830)]
    yield "dark", [(1196, 648), (1596, 648), (1572, 670), (1440, 670), (1392, 686), (1212, 686)]
    yield "dark", rect(1610, 524, 1656, 632)
    yield "light", [(1646, 526), (1676, 498), (1742, 496), (1758, 512), (1758, 640), (1742, 656), (1676, 654), (1646, 628)]
    yield "hole", rect(1690, 516, 1728, 540)
    yield "hole", rect(1690, 562, 1728, 592)
    yield "hole", rect(1690, 614, 1728, 638)
    yield "deep", rect(1386, 512, 1606, 642)
    for i in range(4):
        yield "light" if i < 3 else "mid", rect(1408 + i * 52, 490, 1442 + i * 52, 664)
    yield "mid", [(1178, 494), (1368, 494), (1394, 514), (1394, 640), (1368, 662), (1200, 662), (1178, 642)]
    yield "light", [(1200, 526), (1364, 526), (1364, 598), (1338, 624), (1200, 624)]
    for x in (1262, 1296, 1330):
        yield "hole", slot(x - 14, 546, 604, 17, 12)
    yield "accent", rect(1380, 564, 1520, 590)


# painter, accent (shared/constants.ts), drawn height in CSS px (evens out the optical weight)
WEAPONS = {
    "blaster": (blaster, "#8FD3CA", 30.5),
    "rifle": (rifle, "#B9D58A", 32),
    "rail": (rail, "#C2AEEA", 32),
    "nova": (nova, "#E2C48F", 31.5),
}


def shifted(mask, dx, dy):
    return np.roll(np.roll(mask, dy, 0), dx, 1)


def paint(shapes, accent, height):
    shapes = list(shapes)
    pts = np.array([p for s in shapes for p in s[1]], float)
    lo, hi = pts.min(0), pts.max(0)
    k = min(height * DPR * SS / (hi[1] - lo[1]), (W - 6 * SS) / (hi[0] - lo[0]))
    ox, oy = W - 3 * SS - hi[0] * k, H - 2 * SS - hi[1] * k
    img, cover = np.zeros((H, W, 3)), np.zeros((H, W))
    cool = np.array([0.972, 0.992, 1.0])
    col = np.array([int(accent[i : i + 2], 16) / 255 for i in (1, 3, 5)])
    yy = np.arange(H)[:, None]
    edge = round(0.62 * DPR * SS)  # CSS px of the lit and shaded borders
    for kind, points, *rest in shapes:
        m = Image.new("L", (W, H))
        d = ImageDraw.Draw(m)
        q = [(x * k + ox, y * k + oy) for x, y in points]
        if kind == "line":
            width, kind = rest
            d.line(q, fill=255, width=round(width * k), joint="curve")
        else:
            d.polygon(q, fill=255)
        # Rounded corners.
        mask = np.asarray(m.filter(ImageFilter.GaussianBlur(0.26 * DPR * SS)), float) / 255
        mask = np.clip((mask - 0.5) * 6 + 0.5, 0, 1)
        rows = np.flatnonzero(mask.max(1) > 0.5)
        t = np.clip((yy - rows[0]) / max(1, rows[-1] - rows[0]), 0, 1)
        if kind != "hole":
            # A dark gap where the part lies on others: the parts stay apart even at 50 px.
            gap = np.asarray(Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(2 * round(0.42 * DPR * SS) + 1)), float) / 255
            img *= 1 - (gap * cover * 0.78)[..., None]
        up = np.clip(mask - shifted(mask, 0, edge), 0, 1)
        lowp = np.clip(mask - shifted(mask, 0, -edge), 0, 1)
        if kind == "accent":
            base = col * (1.04 - 0.22 * t)[..., None]
        else:
            tone = TONES[kind]
            base = np.ones((H, W, 1)) * cool * (tone * (1.08 - 0.34 * t))[..., None]
        if kind == "hole":
            shade = base + lowp[..., None] * 0.2
        else:
            shade = base + (up * 0.26)[..., None] * (1 - base) * 1.6 - (lowp * 0.30)[..., None] * base
        img = img * (1 - mask[..., None]) + shade.clip(0, 0.93) * mask[..., None]
        cover = np.maximum(cover, mask)
    # Average down (premultiplied).
    h, w = H // SS, W // SS
    a = cover.reshape(h, SS, w, SS).mean((1, 3))
    rgb = (img * cover[..., None]).reshape(h, SS, w, SS, 3).mean((1, 3)) / np.maximum(a, 1e-4)[..., None]
    return Image.fromarray((np.dstack([rgb, a]).clip(0, 1) * 255 + 0.5).astype(np.uint8), "RGBA")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("ids", nargs="*", help="weapon ids (default: all)")
    ap.add_argument("--out", help="output directory (default: client/src/assets/hud)")
    ap.add_argument("--debug", help="directory for hud.png: every picture on the panel colour, large and at panel size")
    args = ap.parse_args()
    out = Path(args.out) if args.out else OUT
    out.mkdir(parents=True, exist_ok=True)
    pics = []
    for i in args.ids or WEAPONS:
        shapes, accent, height = WEAPONS[i]
        pic = paint(shapes(), accent, height)
        file = out / f"{i}.webp"
        pic.save(file, "WEBP", quality=90, alpha_quality=95, method=6)
        print(f"{i}: {pic.width}x{pic.height}px, {os.path.getsize(file) / 1024:.1f} KB")
        pics.append(pic)
    if args.debug:
        Path(args.debug).mkdir(parents=True, exist_ok=True)
        w, h = pics[0].size
        sheet = Image.new("RGBA", (w * 3 + w + 40, (h * 3 + 12) * len(pics)), (32, 36, 39, 255))
        for n, p in enumerate(pics):
            y = n * (h * 3 + 12) + 6
            sheet.alpha_composite(p.resize((w * 3, h * 3), Image.BICUBIC), (6, y))
            for j, css in enumerate((88, 68, 50)):
                sheet.alpha_composite(p.resize((css * 2, round(css * 2 * h / w)), Image.LANCZOS), (w * 3 + 24, y + j * 90))
        sheet.convert("RGB").save(Path(args.debug) / "hud.png")


if __name__ == "__main__":
    main()
