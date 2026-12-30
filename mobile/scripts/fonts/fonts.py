# Called by make-fonts.mjs: fonts.py <node_modules/@fontsource-variable> <output folder>, the icons as JSON on standard input.
import json
import sys
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.recordingPen import RecordingPen
from fontTools.pens.reverseContourPen import ReverseContourPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

source, out = Path(sys.argv[1]), Path(sys.argv[2])
# The same bytes at every run.
CREATED = 3_850_000_000


def save(font: TTFont, name: str) -> None:
    font["head"].created = font["head"].modified = CREATED
    font.recalcTimestamp = False
    font.flavor = None
    font.save(out / f"{name}.ttf")
    print(f"{name}.ttf: {(out / f'{name}.ttf').stat().st_size / 1000:.0f} kB")


def instance(package: str, family: str, style: str, weight: int) -> None:
    font = TTFont(source / package / "files" / f"{package}-latin-wght-normal.woff2")
    font = instancer.instantiateVariableFont(font, {"wght": weight})
    name = f"{family}-{style}"
    names = font["name"]
    for old in (2, 3, 4, 6, 16, 17, 21, 22, 25):
        names.removeNames(nameID=old)
    # Android finds an app font by its file name, iOS by its family or PostScript name: all are the same here.
    for name_id, text in {1: name, 2: "Regular", 3: f"{name};Light Ops", 4: name, 6: name}.items():
        names.removeNames(nameID=name_id)
        names.setName(text, name_id, 3, 1, 0x409)
    # Each file is a family of its own with one style. The true weight keeps the drawing library from making it bolder.
    font["OS/2"].usWeightClass = weight
    font["OS/2"].fsSelection = (font["OS/2"].fsSelection & ~0b100001) | 0b1000000
    font["head"].macStyle = 0
    if "STAT" in font:
        del font["STAT"]
    save(font, name)


def inside(point: tuple[float, float], polygon: list[tuple[float, float]]) -> bool:
    x, y = point
    hit = False
    for (x0, y0), (x1, y1) in zip(polygon, polygon[1:] + polygon[:1]):
        if (y0 > y) != (y1 > y) and x < x0 + (y - y0) * (x1 - x0) / (y1 - y0):
            hit = not hit
    return hit


def with_holes(recording: RecordingPen) -> TTGlyphPen:
    """Turns the contours of holes the other way round: a font fills by direction."""
    contours = []
    for command in recording.value:
        if command[0] == "moveTo":
            contours.append([])
        contours[-1].append(command)
    corners = [[c[1][-1] for c in contour if c[1]] for contour in contours]
    pen = TTGlyphPen(None)
    for i, (contour, points) in enumerate(zip(contours, corners)):
        depth = sum(inside(points[0], other) for j, other in enumerate(corners) if j != i)
        area = sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(points, points[1:] + points[:1]))
        # Clockwise (negative) outside, anticlockwise for a hole.
        target = ReverseContourPen(pen) if (area < 0) == (depth % 2 == 1) else pen
        for operator, arguments in contour:
            getattr(target, operator)(*arguments)
    return pen


def icons() -> None:
    em = 1200
    glyphs = {".notdef": TTGlyphPen(None).glyph()}
    codes = {}
    for icon in json.load(sys.stdin):
        name = f"u{icon['code']:X}"
        recording = RecordingPen()
        scale = em / icon["box"]
        # SVG: y down; font: y up.
        parse_path(icon["svg"], TransformPen(Cu2QuPen(recording, 1.0), (scale, 0, 0, -scale, 0, em - scale * icon["down"])))
        glyphs[name] = with_holes(recording).glyph()
        codes[icon["code"]] = name
    order = list(glyphs)
    builder = FontBuilder(em, isTTF=True)
    builder.setupGlyphOrder(order)
    builder.setupCharacterMap(codes)
    builder.setupGlyf(glyphs)
    table = builder.font["glyf"]
    builder.setupHorizontalMetrics({n: (em, getattr(table[n], "xMin", 0) or 0) for n in order})
    # The line is exactly as high as the icon, so an icon sits in the middle of its box on both platforms.
    builder.setupHorizontalHeader(ascent=em, descent=0)
    name = "LightOpsIcons"
    builder.setupNameTable({"familyName": name, "styleName": "Regular", "uniqueFontIdentifier": name, "fullName": name, "psName": name})
    builder.setupOS2(version=4, sTypoAscender=em, sTypoDescender=0, sTypoLineGap=0, usWinAscent=em, usWinDescent=0, fsSelection=0b11000000)
    builder.setupPost(keepGlyphNames=False)
    save(builder.font, name)


for style, weight in (("Regular", 400), ("Medium", 500), ("SemiBold", 600)):
    instance("inter", "Inter", style, weight)
instance("inter-tight", "InterTight", "SemiBold", 600)
icons()
