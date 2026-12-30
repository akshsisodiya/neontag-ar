// A stand-in for src/draw/skiaPackage.ts: jest.mock('../src/draw/skiaPackage', () => require('./helpers/fakeSkia')). It counts native objects, so a
// test sees leaks, and refuses to use one that was freed, as the library does.

import { readFileSync } from 'fs';
import { Component, createElement } from 'react';

/** Of a WebP file (with VP8X, lossless or lossy data). */
function pictureSize(file: string): [number, number] {
  const b = readFileSync(file);
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
  if (kind === 'VP8L') return [1 + (b.readUInt32LE(21) & 0x3fff), 1 + ((b.readUInt32LE(21) >> 14) & 0x3fff)];
  return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
}

class Native {
  static alive = new Set<Native>();
  private freed = false;
  constructor() {
    Native.alive.add(this);
  }
  use(): void {
    if (this.freed) throw new Error('Attempted to access a disposed object.');
  }
  dispose(): void {
    this.freed = true;
    Native.alive.delete(this);
  }
}

/** Skia draws nothing at all, or everything, at NaN. */
function finite(...numbers: number[]): void {
  if (!numbers.every(Number.isFinite)) throw new Error(`not a number: ${numbers.join(' ')}`);
}

/** Four numbers like the real one, and where they came from. */
type Color = number[] & { css: string };
function toColor(css: string): Color {
  const alpha = /rgba\([^)]*,\s*([\d.]+)\)/.exec(css);
  return Object.assign([0, 0, 0, alpha ? Number(alpha[1]) : 1], { css });
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

class Paint extends Native {
  setAntiAlias(): void {}
  setColorFilter(filter: Native): void {
    filter.use();
  }
  css = '';
  alpha = 1;
  setColor(css: Color): void {
    this.use();
    this.css = css.css;
    this.alpha = css[3];
  }
  setAlphaf(a: number): void {
    this.use();
    if (!(a >= 0 && a <= 1)) throw new Error(`alpha ${a}`);
    this.alpha = a;
  }
  setStyle(): void {}
  width = 0;
  setStrokeWidth(w: number): void {
    this.width = w;
  }
  setStrokeCap(): void {}
  setStrokeJoin(): void {}
  setStrokeMiter(): void {}
  setBlendMode(): void {}
  setPathEffect(e: Native | null): void {
    e?.use();
  }
  setShader(shader: Native | null): void {
    this.use();
    shader?.use();
  }
}
class Paragraph extends Native {
  constructor(readonly text: string) {
    super();
  }
  layout(): void {}
  getLongestLine(): number {
    this.use();
    return 7 * this.text.length;
  }
  getLineMetrics(): object[] {
    this.use();
    return [{ width: this.getLongestLine(), ascent: 10, descent: 4, baseline: 10 }];
  }
  getHeight(): number {
    this.use();
    return 14;
  }
  paint(canvas: Canvas, x: number, y: number): void {
    this.use();
    finite(x, y);
    canvas.commands.push(`text ${this.text}`);
    canvas.textAt(x, y, this.getLongestLine(), this.getHeight());
  }
}
/** Has no dispose() on phones, although the library's types say so. */
class ParagraphBuilder {
  private text = '';
  pushStyle(_style: object, ink: Paint): this {
    ink.use();
    return this;
  }
  addText(t: string): this {
    this.text += t;
    return this;
  }
  build(): Paragraph {
    return new Paragraph(this.text);
  }
}
export class Canvas {
  readonly commands: string[] = [];
  /** The same, with colour and opacity. */
  readonly inks: string[] = [];
  /** save / saveLayer without restore. */
  depth = 0;
  /** Places of the open layers: x0, y0, x1, y1. */
  private readonly layers: number[][] = [];
  /** Skia may cut off what a layer draws outside its place. */
  private inside(x0: number, y0: number, x1: number, y1: number, line = 0): void {
    const at = this.layers[this.layers.length - 1];
    if (!at) return;
    const m = line / 2;
    if (x0 - m < at[0] || y0 - m < at[1] || x1 + m > at[2] || y1 + m > at[3]) throw new Error(`outside its layer: ${[x0, y0, x1, y1, line].join(' ')}, layer ${at.join(' ')}`);
  }
  private draw(name: string, paint: Paint, ...numbers: number[]): void {
    paint.use();
    finite(...numbers);
    this.commands.push(name);
    this.inks.push(`${name} ${paint.css} ${paint.alpha.toFixed(2)}`);
  }
  /** What a picture shows was written into it before: it counts as text of this canvas. */
  private shows(image: Image): void {
    image.use();
    for (const t of image.texts) this.commands.push(t);
  }
  textAt(x: number, y: number, w: number, h: number): void {
    this.inside(x, y, x + w, y + h);
  }
  drawLine(x0: number, y0: number, x1: number, y1: number, p: Paint): void {
    this.draw('line', p, x0, y0, x1, y1);
    this.inside(Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1), p.width);
  }
  drawRRect({ rect: r }: { rect: Rect }, p: Paint): void {
    this.draw('rrect', p);
    this.inside(r.x, r.y, r.x + r.width, r.y + r.height, p.width);
  }
  drawRect(r: Rect, p: Paint): void {
    this.draw('rect', p, r.x, r.y, r.width, r.height);
    this.inside(r.x, r.y, r.x + r.width, r.y + r.height, p.width);
  }
  drawArc(r: { x: number; y: number }, from: number, sweep: number, _center: boolean, p: Paint): void {
    this.draw('arc', p, r.x, r.y, from, sweep);
  }
  drawCircle(x: number, y: number, r: number, p: Paint): void {
    this.draw('circle', p, x, y, r);
    this.inside(x - r, y - r, x + r, y + r, p.width);
  }
  drawPath(path: Path, p: Paint): void {
    path.use();
    this.draw('path', p, ...path.numbers);
  }
  drawImage(image: Image, x: number, y: number): void {
    finite(x, y);
    this.commands.push('image');
    this.shows(image);
  }
  drawImageRectOptions(image: Image, from: Rect, to: Rect, _filter: number, _mipmap: number, p: Paint): void {
    if (from.x < -0.01 || from.y < -0.01 || from.x + from.width > image.w + 0.01 || from.y + from.height > image.h + 0.01) throw new Error('outside the picture');
    this.draw('image', p, to.x, to.y, to.width, to.height);
    this.shows(image);
  }
  drawImageRectCubic(image: Image, from: Rect, to: Rect, _b: number, _c: number, p: Paint): void {
    this.drawImageRectOptions(image, from, to, 0, 0, p);
  }
  drawAtlas(image: Image, from: Rect[], forms: Array<{ scos: number; ssin: number; tx: number; ty: number }>, p: Paint, _mode?: number, colors?: Float32Array[]): void {
    if (from.length !== forms.length || (colors && colors.length !== from.length)) throw new Error('lists of different lengths');
    for (const f of forms) finite(f.scos, f.ssin, f.tx, f.ty);
    this.draw('atlas', p);
    this.shows(image);
  }
  clipRect(r: Rect): void {
    finite(r.x, r.y, r.width, r.height);
  }
  clipPath(path: Path): void {
    path.use();
  }
  concat(m: number[]): void {
    finite(...m);
  }
  save(): void {
    this.layers.push([-1e9, -1e9, 1e9, 1e9]);
    this.depth++;
  }
  /** Without a place the library makes a layer as large as the screen: too slow for each plate. */
  saveLayer(p: Paint, at: Rect = { x: -1e9, y: -1e9, width: 2e9, height: 2e9 }): void {
    p.use();
    finite(at.x, at.y, at.width, at.height);
    this.layers.push([at.x, at.y, at.x + at.width, at.y + at.height]);
    this.depth++;
  }
  restore(): void {
    if (this.depth-- <= 0) throw new Error('restore without save');
    this.layers.pop();
  }
}
class Image extends Native {
  constructor(readonly w: number, readonly h: number, readonly texts: readonly string[] = []) {
    super();
  }
  width(): number {
    return this.w;
  }
  height(): number {
    return this.h;
  }
  encodeToBase64(): string {
    this.use();
    return 'AAAA';
  }
}
class Surface extends Native {
  private readonly canvas = new Canvas();
  constructor(readonly w: number, readonly h: number) {
    super();
    if (!(w > 0 && h > 0 && Number.isInteger(w) && Number.isInteger(h))) throw new Error(`surface of ${w} x ${h}`);
  }
  getCanvas(): Canvas {
    this.use();
    return this.canvas;
  }
  makeImageSnapshot(): Image {
    this.use();
    return new Image(this.w, this.h, [...new Set(this.canvas.commands.filter((c) => c.startsWith('text ')))]);
  }
}
class Path extends Native {
  constructor(readonly numbers: number[]) {
    super();
  }
}
class PathBuilder extends Native {
  constructor(private readonly path: Path) {
    super();
  }
  setFillType(): this {
    return this;
  }
  build(): Path {
    return new Path(this.path.numbers);
  }
}
/** A file: its address. */
class Data extends Native {
  constructor(readonly uri: string) {
    super();
  }
}
class Picture extends Native {
  constructor(readonly commands: readonly string[]) {
    super();
  }
}
class PictureRecorder extends Native {
  private canvas: Canvas | null = null;
  beginRecording(): Canvas {
    this.use();
    this.canvas = new Canvas();
    return this.canvas;
  }
  finishRecordingAsPicture(): Picture {
    this.use();
    const p = new Picture(this.canvas?.commands ?? []);
    this.canvas = null;
    return p;
  }
}

export const fake = {
  /** Native objects that nobody freed. */
  alive: Native.alive,
  /** What each view shows: view id and the commands of its picture. */
  shown: [] as Array<{ view: number; commands: readonly string[] }>,
  /** Files that cannot be read (part of their name). */
  missing: null as string | null,
  reset(): void {
    Native.alive.clear();
    fake.missing = null;
    fake.shown.length = 0;
  },
};

let nextId = 1000;
export class SkiaPictureView extends Component<object> {
  readonly nativeId = nextId++;
  override render() {
    return createElement('SkiaPictureView', this.props);
  }
}
export const PaintStyle = { Fill: 0, Stroke: 1 };
export const FontWeight = { SemiBold: 600 };
// Not import: that would check the types of the library's sources.
export const { BlendMode, ClipOp, FillType, FilterMode, ImageFormat, MipmapMode, StrokeCap, StrokeJoin, TileMode } = require('react-native-skia/src/skia/types') as Record<string, object>;
export const fonts = {};
export const Skia = {
  Paint: () => new Paint(),
  Color: toColor,
  PictureRecorder: () => new PictureRecorder(),
  ParagraphBuilder: { Make: () => new ParagraphBuilder() },
  Surface: { Make: (w: number, h: number) => new Surface(w, h) },
  Data: {
    fromURI: async (uri: string) => {
      if (fake.missing !== null && uri.includes(fake.missing)) throw new Error('no such file');
      return new Data(uri);
    },
  },
  Image: {
    MakeImageFromEncoded: (data: Data) => {
      data.use();
      const [w, h] = pictureSize(data.uri);
      return new Image(w, h);
    },
  },
  Path: { MakeFromCmds: (cmds: number[][]) => new Path(cmds.flat()) },
  PathBuilder: { MakeFromPath: (p: Path) => new PathBuilder(p) },
  ColorFilter: { MakeMatrix: () => new Native() },
  PathEffect: { MakeDash: () => new Native() },
  Point: (x: number, y: number) => ({ x, y }),
  Shader: { MakeLinearGradient: () => new Native(), MakeRadialGradient: () => new Native() },
};

Object.assign(globalThis, {
  SkiaViewApi: {
    setJsiProperty: (view: number, name: string, picture: Picture) => {
      if (name !== 'picture') throw new Error(`unexpected property ${name}`);
      picture.use();
      fake.shown.push({ view, commands: picture.commands });
    },
  },
});
