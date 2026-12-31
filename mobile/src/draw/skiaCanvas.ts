// The part of the browser's Canvas 2D that the web app's match graphics (client/src/fx) draw with, on Skia (ADR-0055): the native app runs
// that code unchanged. types/web-only.d.ts lists exactly what there is; anything else does not compile.
//
// Every call into the library costs time on the JS thread. So the matrix, the styles and the paths stay in JavaScript: shapes reach Skia in
// pixels of the canvas, pictures that are only moved, turned and scaled go in one call per picture sheet (drawAtlas), and a paint changes only
// when its value does.

import { font as fonts } from '../theme/tokens';
import type { SkCanvas, SkiaModule, SkImage, SkPaint, SkPath, SkPathEffect, SkRSXform, SkShader, SkSurface } from './skia';

const MAX_COLORS = 512;
const MAX_DASHES = 32;
const HALF_PI = Math.PI / 2;
const NO_DASH: number[] = [];
// Verbs of Path.MakeFromCmds().
const MOVE = 0;
const LINE = 1;
const QUAD = 2;
const CONIC = 3;
const CLOSE = 5;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** Holds native objects until free(). */
interface Owned {
  free(): void;
}

/** A decoded picture. */
export class SkiaPicture implements Owned {
  constructor(
    private readonly owner: SkiaGraphics,
    readonly width: number,
    readonly height: number,
    public sk: SkImage | null,
  ) {
    owner.keep(this);
  }
  close(): void {
    this.owner.release(this);
  }
  free(): void {
    if (this.sk) this.owner.discard(this.sk);
    this.sk = null;
  }
}

/** A paint that remembers what it was set to. */
class Ink {
  readonly paint: SkPaint;
  private css = '';
  private alpha = -1;
  private blend: number;
  private shaded = false;
  private width = -1;
  private cap = '';
  private join = '';
  private miter = -1;
  private dash: SkPathEffect | null = null;

  constructor(private readonly g: SkiaGraphics, stroke: boolean) {
    const { Skia, BlendMode, PaintStyle } = g.skia;
    this.paint = Skia.Paint();
    this.paint.setAntiAlias(true);
    if (stroke) this.paint.setStyle(PaintStyle.Stroke);
    this.blend = BlendMode.SrcOver;
  }

  opacity(alpha: number): SkPaint {
    if (this.css !== '' || this.alpha !== alpha) {
      this.css = '';
      this.alpha = alpha;
      this.paint.setAlphaf(alpha);
    }
    return this.paint;
  }

  style(style: unknown, alpha: number, ctx: SkiaContext): SkPaint {
    if (style instanceof SkiaGradient) {
      const shader = style.shader(ctx);
      this.paint.setShader(shader);
      shader.dispose(); // the paint keeps its own reference
      this.shaded = true;
      return this.opacity(alpha);
    }
    if (this.shaded) {
      this.shaded = false;
      this.paint.setShader(null);
    }
    const css = String(style);
    if (this.css !== css || this.alpha !== alpha) {
      this.css = css;
      this.alpha = alpha;
      const c = this.g.rgba(css);
      const t = this.g.tone;
      t[0] = c[0];
      t[1] = c[1];
      t[2] = c[2];
      t[3] = c[3] * alpha;
      this.paint.setColor(t);
    }
    return this.paint;
  }

  mode(blend: number): void {
    if (this.blend === blend) return;
    this.blend = blend;
    this.paint.setBlendMode(blend);
  }

  line(width: number, cap: string, join: string, miter: number, dash: SkPathEffect | null): void {
    const { StrokeCap, StrokeJoin } = this.g.skia;
    const { paint } = this;
    if (this.width !== width) paint.setStrokeWidth((this.width = width));
    if (this.cap !== cap) {
      this.cap = cap;
      paint.setStrokeCap(cap === 'round' ? StrokeCap.Round : cap === 'square' ? StrokeCap.Square : StrokeCap.Butt);
    }
    if (this.join !== join) {
      this.join = join;
      paint.setStrokeJoin(join === 'round' ? StrokeJoin.Round : join === 'bevel' ? StrokeJoin.Bevel : StrokeJoin.Miter);
    }
    if (this.miter !== miter) paint.setStrokeMiter((this.miter = miter));
    if (this.dash !== dash) paint.setPathEffect((this.dash = dash));
  }
}

class SkiaGradient {
  private readonly stops: Array<{ at: number; css: string }> = [];
  /** `r1` < 0: from (x0, y0) to (x1, y1). Else circles around (x0, y0) from r0 to r1. */
  constructor(private readonly g: SkiaGraphics, private readonly x0: number, private readonly y0: number, private readonly x1: number, private readonly y1: number, private readonly r0: number, private readonly r1: number) {}

  addColorStop(at: number, css: string): void {
    this.stops.push({ at, css });
  }

  /** In pixels of the canvas, like the shapes. */
  shader(ctx: SkiaContext): SkShader {
    const { Skia, TileMode } = this.g.skia;
    const { a, b, c, d, e, f } = ctx;
    const from = Skia.Point(a * this.x0 + c * this.y0 + e, b * this.x0 + d * this.y0 + f);
    const colors = this.stops.map((s) => this.g.rgba(s.css));
    const radial = this.r1 >= 0;
    const inner = radial && this.r1 > 0 ? this.r0 / this.r1 : 0;
    const at = this.stops.map((s) => inner + s.at * (1 - inner));
    if (radial) return Skia.Shader.MakeRadialGradient(from, this.r1 * ctx.scaleOf(), colors, at, TileMode.Clamp);
    return Skia.Shader.MakeLinearGradient(from, Skia.Point(a * this.x1 + c * this.y1 + e, b * this.x1 + d * this.y1 + f), colors, at, TileMode.Clamp);
  }
}

/** Pictures of the same sheet in a row, for one drawAtlas. The library reads the numbers at once: everything here is used again. */
class Batch {
  image: SkImage | null = null;
  private n = 0;
  private readonly src: Box[] = [];
  private readonly forms: SkRSXform[] = [];
  private readonly colors: Float32Array[] = [];
  private readonly srcPool: Box[] = [];
  private readonly formPool: Array<{ scos: number; ssin: number; tx: number; ty: number }> = [];
  private readonly colorPool: Float32Array[] = [];
  private alpha = 1;
  private mixed = false;

  add(image: SkImage, sx: number, sy: number, sw: number, sh: number, scos: number, ssin: number, tx: number, ty: number, alpha: number): void {
    const i = this.n++;
    if (i === 0) {
      this.image = image;
      this.alpha = alpha;
      this.mixed = false;
    } else if (alpha !== this.alpha) this.mixed = true;
    if (i === this.srcPool.length) {
      this.srcPool.push({ x: 0, y: 0, width: 0, height: 0 });
      this.formPool.push({ scos: 0, ssin: 0, tx: 0, ty: 0 });
      this.colorPool.push(new Float32Array([1, 1, 1, 1]));
    }
    const s = this.srcPool[i];
    s.x = sx;
    s.y = sy;
    s.width = sw;
    s.height = sh;
    const f = this.formPool[i];
    f.scos = scos;
    f.ssin = ssin;
    f.tx = tx;
    f.ty = ty;
    this.colorPool[i][3] = alpha;
    this.src[i] = s;
    this.forms[i] = f as unknown as SkRSXform;
    this.colors[i] = this.colorPool[i];
  }

  draw(to: SkCanvas, g: SkiaGraphics): void {
    const { image, n } = this;
    if (!image) return;
    this.image = null;
    this.n = 0;
    this.src.length = this.forms.length = this.colors.length = n;
    const { BlendMode } = g.skia;
    g.picture.mode(BlendMode.SrcOver);
    if (this.mixed) to.drawAtlas(image, this.src, this.forms, g.picture.opacity(1), BlendMode.Modulate, this.colors);
    else to.drawAtlas(image, this.src, this.forms, g.picture.opacity(this.alpha));
  }

  drop(): void {
    this.image = null;
    this.n = 0;
  }
}

interface State {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  globalAlpha: number;
  globalCompositeOperation: string;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: string;
  font: string;
  letterSpacing: string;
  textAlign: string;
  textBaseline: string;
  dash: number[];
  clips: number;
}

export class SkiaContext implements State {
  // The matrix, with the canvas's own scale in it: maps to units of the Skia canvas.
  a = 1;
  b = 0;
  c = 0;
  d = 1;
  e = 0;
  f = 0;
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  fillStyle: unknown = '#000';
  strokeStyle: unknown = '#000';
  lineWidth = 1;
  lineCap = 'butt';
  lineJoin = 'miter';
  miterLimit = 10;
  imageSmoothingEnabled = true;
  imageSmoothingQuality = 'low';
  font = '10px sans-serif';
  letterSpacing = '0px';
  textAlign = 'left';
  textBaseline = 'alphabetic';
  dash = NO_DASH;
  /** save() calls on the Skia canvas that belong to clips of the current state. */
  clips = 0;

  private readonly stack: State[] = [];
  private depth = 0;
  // The path, already in units of the Skia canvas.
  private readonly path: number[][] = [];
  private readonly pools: number[][][] = [[], [], [], [], [], []];
  private readonly used = [0, 0, 0, 0, 0, 0];
  private px = 0;
  private py = 0;
  private startX = 0;
  private startY = 0;
  /** The whole path is this circle or rectangle: one call instead of four. */
  private shape: 'circle' | 'rect' | null = null;
  private cx = 0;
  private cy = 0;
  private cr = 0;
  private readonly box: Box = { x: 0, y: 0, width: 0, height: 0 };
  private readonly src: Box = { x: 0, y: 0, width: 0, height: 0 };
  private readonly dst: Box = { x: 0, y: 0, width: 0, height: 0 };
  private readonly matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  private readonly batch = new Batch();

  constructor(readonly canvas: SkiaCanvas, private readonly g: SkiaGraphics) {
    this.reset();
  }

  /** As after setting the size of a canvas. */
  reset(): void {
    const k = this.canvas.unit;
    this.a = this.d = k;
    this.b = this.c = this.e = this.f = 0;
    this.globalAlpha = 1;
    this.globalCompositeOperation = 'source-over';
    this.fillStyle = this.strokeStyle = '#000';
    this.lineWidth = 1;
    this.lineCap = 'butt';
    this.lineJoin = 'miter';
    this.miterLimit = 10;
    this.imageSmoothingEnabled = true;
    this.imageSmoothingQuality = 'low';
    this.dash = NO_DASH;
    this.clips = 0;
    this.depth = 0;
    this.beginPath();
    this.batch.drop();
    this.g.waiting.delete(this);
  }

  /** Draws what is still waiting. */
  flush(): void {
    if (!this.batch.image) return;
    this.g.waiting.delete(this);
    const to = this.canvas.target;
    if (to) this.batch.draw(to, this.g);
    else this.batch.drop();
  }

  /** Is this picture still to be drawn here? */
  waitsFor(image: SkImage): boolean {
    return this.batch.image === image;
  }

  /** The end of a frame: also undoes clips that an exception left behind. */
  finish(): void {
    this.flush();
    while (this.depth > 0) this.restore();
    this.unclip();
  }

  // --- state -----------------------------------------------------------------------------------------------------------

  save(): void {
    if (this.depth === this.stack.length) this.stack.push({} as State);
    copyState(this, this.stack[this.depth++]);
    this.clips = 0;
  }

  restore(): void {
    if (this.depth === 0) return;
    this.unclip();
    copyState(this.stack[--this.depth], this);
  }

  private unclip(): void {
    if (this.clips === 0) return;
    this.flush();
    for (; this.clips > 0; this.clips--) this.canvas.target?.restore();
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    const k = this.canvas.unit;
    this.a = a * k;
    this.b = b * k;
    this.c = c * k;
    this.d = d * k;
    this.e = e * k;
    this.f = f * k;
  }

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    const { a: a0, b: b0, c: c0, d: d0 } = this;
    this.e += a0 * e + c0 * f;
    this.f += b0 * e + d0 * f;
    this.a = a0 * a + c0 * b;
    this.b = b0 * a + d0 * b;
    this.c = a0 * c + c0 * d;
    this.d = b0 * c + d0 * d;
  }

  translate(x: number, y: number): void {
    this.e += this.a * x + this.c * y;
    this.f += this.b * x + this.d * y;
  }

  scale(x: number, y: number): void {
    this.a *= x;
    this.b *= x;
    this.c *= y;
    this.d *= y;
  }

  rotate(angle: number): void {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const { a, b, c, d } = this;
    this.a = a * cos + c * sin;
    this.b = b * cos + d * sin;
    this.c = c * cos - a * sin;
    this.d = d * cos - b * sin;
  }

  setLineDash(dash: number[]): void {
    this.dash = dash.length > 0 ? dash : NO_DASH;
  }

  /** How much larger the matrix draws (the mean, when it stretches). */
  scaleOf(): number {
    return Math.sqrt(Math.abs(this.a * this.d - this.b * this.c));
  }

  // --- path ------------------------------------------------------------------------------------------------------------

  beginPath(): void {
    this.path.length = 0;
    this.used.fill(0);
    this.shape = null;
  }

  private push(verb: number, size: number): number[] {
    const pool = this.pools[verb];
    const i = this.used[verb]++;
    let cmd = pool[i];
    if (!cmd) {
      cmd = new Array<number>(size).fill(0);
      cmd[0] = verb;
      pool.push(cmd);
    }
    this.path.push(cmd);
    this.shape = null;
    return cmd;
  }

  moveTo(x: number, y: number): void {
    const p = this.push(MOVE, 3);
    this.px = this.startX = p[1] = this.a * x + this.c * y + this.e;
    this.py = this.startY = p[2] = this.b * x + this.d * y + this.f;
  }

  lineTo(x: number, y: number): void {
    if (this.path.length === 0) return this.moveTo(x, y);
    const p = this.push(LINE, 3);
    this.px = p[1] = this.a * x + this.c * y + this.e;
    this.py = p[2] = this.b * x + this.d * y + this.f;
  }

  quadraticCurveTo(x1: number, y1: number, x: number, y: number): void {
    if (this.path.length === 0) this.moveTo(x1, y1);
    const p = this.push(QUAD, 5);
    p[1] = this.a * x1 + this.c * y1 + this.e;
    p[2] = this.b * x1 + this.d * y1 + this.f;
    this.px = p[3] = this.a * x + this.c * y + this.e;
    this.py = p[4] = this.b * x + this.d * y + this.f;
  }

  closePath(): void {
    if (this.path.length === 0) return;
    const { shape } = this;
    this.push(CLOSE, 1);
    if (shape === 'circle') this.shape = shape;
    this.px = this.startX;
    this.py = this.startY;
  }

  rect(x: number, y: number, w: number, h: number): void {
    const only = this.path.length === 0 && this.b === 0 && this.c === 0;
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
    if (only) {
      this.setBox(this.box, x, y, w, h);
      this.shape = 'rect';
    }
  }

  /** Without a turn in the matrix. */
  private setBox(box: Box, x: number, y: number, w: number, h: number): Box {
    const x0 = this.a * x + this.e;
    const y0 = this.d * y + this.f;
    const dx = this.a * w;
    const dy = this.d * h;
    box.x = dx < 0 ? x0 + dx : x0;
    box.y = dy < 0 ? y0 + dy : y0;
    box.width = Math.abs(dx);
    box.height = Math.abs(dy);
    return box;
  }

  arc(x: number, y: number, r: number, from: number, to: number, ccw = false): void {
    this.ellipse(x, y, r, r, 0, from, to, ccw);
  }

  ellipse(x: number, y: number, rx: number, ry: number, turn: number, from: number, to: number, ccw = false): void {
    const TAU = 2 * Math.PI;
    let sweep = to - from;
    if (ccw ? sweep <= -TAU : sweep >= TAU) sweep = ccw ? -TAU : TAU;
    else sweep = ccw ? -mod(-sweep, TAU) : mod(sweep, TAU);
    const only = this.path.length === 0 && Math.abs(sweep) === TAU && rx === ry && this.even();
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    const at = (angle: number, k: number, out: 'move' | number[], i = 0): void => {
      const u = Math.cos(angle) * rx * k;
      const v = Math.sin(angle) * ry * k;
      const ux = x + u * cos - v * sin;
      const uy = y + u * sin + v * cos;
      if (out === 'move') this.lineTo(ux, uy);
      else {
        out[i] = this.a * ux + this.c * uy + this.e;
        out[i + 1] = this.b * ux + this.d * uy + this.f;
      }
    };
    at(from, 1, 'move');
    const n = Math.ceil(Math.abs(sweep) / HALF_PI - 1e-9);
    const step = sweep / n;
    const w = Math.cos(step / 2);
    for (let i = 0; i < n; i++) {
      const p = this.push(CONIC, 6);
      at(from + step * (i + 0.5), 1 / w, p, 1);
      at(from + step * (i + 1), 1, p, 3);
      p[5] = w;
      this.px = p[3];
      this.py = p[4];
    }
    if (only) {
      this.shape = 'circle';
      this.cx = this.a * x + this.c * y + this.e;
      this.cy = this.b * x + this.d * y + this.f;
      this.cr = rx * this.scaleOf();
    }
  }

  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void {
    if (this.path.length === 0) this.moveTo(x1, y1);
    // The tangent points in the caller's units.
    const det = this.a * this.d - this.b * this.c;
    if (det === 0) return;
    const x0 = (this.d * (this.px - this.e) - this.c * (this.py - this.f)) / det;
    const y0 = (this.a * (this.py - this.f) - this.b * (this.px - this.e)) / det;
    const l0 = Math.hypot(x0 - x1, y0 - y1);
    const l2 = Math.hypot(x2 - x1, y2 - y1);
    const ux = (x0 - x1) / l0;
    const uy = (y0 - y1) / l0;
    const vx = (x2 - x1) / l2;
    const vy = (y2 - y1) / l2;
    const cos = ux * vx + uy * vy;
    if (!(r > 0) || !(l0 > 0) || !(l2 > 0) || Math.abs(cos) > 0.999999) return this.lineTo(x1, y1);
    const half = Math.acos(cos) / 2;
    const t = r / Math.tan(half);
    this.lineTo(x1 + ux * t, y1 + uy * t);
    const p = this.push(CONIC, 6);
    p[1] = this.a * x1 + this.c * y1 + this.e;
    p[2] = this.b * x1 + this.d * y1 + this.f;
    const ex = x1 + vx * t;
    const ey = y1 + vy * t;
    this.px = p[3] = this.a * ex + this.c * ey + this.e;
    this.py = p[4] = this.b * ex + this.d * ey + this.f;
    p[5] = Math.sin(half);
  }

  private even(): boolean {
    const { a, b, c, d } = this;
    const near = 1e-6 * (Math.abs(a) + Math.abs(b));
    return (Math.abs(a - d) <= near && Math.abs(b + c) <= near) || (Math.abs(a + d) <= near && Math.abs(b - c) <= near);
  }

  // --- shapes ----------------------------------------------------------------------------------------------------------

  fill(rule?: string): void {
    this.paintPath(this.g.fill, this.fillStyle, rule === 'evenodd', false);
  }

  stroke(): void {
    if (!(this.lineWidth > 0)) return;
    const k = this.scaleOf();
    this.g.stroke.line(this.lineWidth * k, this.lineCap, this.lineJoin, this.miterLimit, this.g.dashes(this.dash, k));
    this.paintPath(this.g.stroke, this.strokeStyle, false, true);
  }

  private paintPath(ink: Ink, style: unknown, evenOdd: boolean, stroked: boolean): void {
    if (this.path.length === 0 || !(this.globalAlpha > 0)) return;
    const to = this.begin(ink);
    if (!to) return;
    const paint = ink.style(style, this.globalAlpha, this);
    const dashed = stroked && this.dash.length > 0;
    if (this.shape === 'circle' && !dashed) to.drawCircle(this.cx, this.cy, this.cr, paint);
    else if (this.shape === 'rect' && !dashed) to.drawRect(this.box, paint);
    else if (stroked && !dashed && this.path.length === 2 && this.path[1][0] === LINE) to.drawLine(this.path[0][1], this.path[0][2], this.path[1][1], this.path[1][2], paint);
    else {
      const path = this.makePath(evenOdd);
      to.drawPath(path, paint);
      path.dispose();
    }
    this.end(to);
  }

  private makePath(evenOdd: boolean): SkPath {
    const { Skia, FillType } = this.g.skia;
    const path = Skia.Path.MakeFromCmds(this.path);
    if (!path) throw new Error('Skia refused a path');
    if (!evenOdd) return path;
    const builder = Skia.PathBuilder.MakeFromPath(path);
    const other = builder.setFillType(FillType.EvenOdd).build();
    builder.dispose();
    path.dispose();
    return other;
  }

  clip(rule?: string): void {
    const to = this.open();
    if (!to) return;
    to.save();
    this.clips++;
    const { ClipOp } = this.g.skia;
    if (this.shape === 'rect') {
      to.clipRect(this.box, ClipOp.Intersect, true);
      return;
    }
    const path = this.makePath(rule === 'evenodd');
    to.clipPath(path, ClipOp.Intersect, true);
    path.dispose();
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    if (!(this.globalAlpha > 0)) return;
    this.rectangle(this.g.fill, this.fillStyle, this.globalAlpha, x, y, w, h);
  }

  clearRect(x: number, y: number, w: number, h: number): void {
    // A frame begins empty.
    if (this.canvas.blank) return;
    const op = this.globalCompositeOperation;
    this.globalCompositeOperation = 'clear';
    this.rectangle(this.g.fill, '#000', 1, x, y, w, h);
    this.globalCompositeOperation = op;
  }

  private rectangle(ink: Ink, style: unknown, alpha: number, x: number, y: number, w: number, h: number): void {
    const to = this.begin(ink);
    if (!to) return;
    const paint = ink.style(style, alpha, this);
    if (this.b === 0 && this.c === 0) to.drawRect(this.setBox(this.dst, x, y, w, h), paint);
    else {
      const { a, b, c, d, e, f } = this;
      const corner = (u: number, v: number, verb: number): number[] => [verb, a * u + c * v + e, b * u + d * v + f];
      const path = this.g.skia.Skia.Path.MakeFromCmds([corner(x, y, MOVE), corner(x + w, y, LINE), corner(x + w, y + h, LINE), corner(x, y + h, LINE), [CLOSE]]);
      if (path) to.drawPath(path, paint);
      path?.dispose();
    }
    this.end(to);
  }

  createLinearGradient(x0: number, y0: number, x1: number, y1: number): SkiaGradient {
    return new SkiaGradient(this.g, x0, y0, x1, y1, 0, -1);
  }

  /** Only circles around the same point. */
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): SkiaGradient {
    if (x0 !== x1 || y0 !== y1) throw new Error('gradient between circles with different centres');
    return new SkiaGradient(this.g, x0, y0, x1, y1, r0, r1);
  }

  /** The Skia canvas for the next call, after what waits. null: nowhere to draw. */
  private open(): SkCanvas | null {
    this.flush();
    return this.canvas.open();
  }

  /** As open(), with the blend mode on the ink. "source-in" and the like also clear what the shape does not cover: a layer does that. */
  private begin(ink: Ink): SkCanvas | null {
    const to = this.open();
    if (!to) return null;
    const { mode, everywhere } = this.g.blend(this.globalCompositeOperation);
    if (everywhere) {
      this.g.layer.mode(mode);
      to.saveLayer(this.g.layer.paint);
    }
    ink.mode(everywhere ? this.g.skia.BlendMode.SrcOver : mode);
    return to;
  }

  private end(to: SkCanvas): void {
    if (this.g.blend(this.globalCompositeOperation).everywhere) to.restore();
  }

  // --- pictures --------------------------------------------------------------------------------------------------------

  drawImage(img: unknown, p1: number, p2: number, p3?: number, p4?: number, p5?: number, p6?: number, p7?: number, p8?: number): void {
    const from = img as SkiaCanvas | SkiaPicture;
    const alpha = this.globalAlpha;
    if (!(alpha > 0)) return;
    const image = from.sk;
    if (!image) return;
    let sx = 0;
    let sy = 0;
    let sw = from.width;
    let sh = from.height;
    let x = p1;
    let y = p2;
    let w = p3 ?? sw;
    let h = p4 ?? sh;
    if (p5 !== undefined && p6 !== undefined && p7 !== undefined && p8 !== undefined) {
      sx = p1;
      sy = p2;
      sw = w;
      sh = h;
      x = p5;
      y = p6;
      w = p7;
      h = p8;
    }
    if (!(sw > 0) || !(sh > 0) || !(w > 0) || !(h > 0)) return;
    const { a, b, c, d } = this;
    const straight = b === 0 && c === 0 && a > 0 && d > 0;
    const plain = this.globalCompositeOperation === 'source-over' && this.imageSmoothingEnabled && this.imageSmoothingQuality === 'low';
    // Not mirrored, and stretched by less than a pixel: drawAtlas can do it.
    const kx = w / sw;
    const ky = h / sh;
    const k = (kx + ky) / 2;
    if (plain && a * d - b * c > 0 && Math.abs(kx - ky) * Math.max(sw, sh) < 1 && this.even() && (!straight || this.batch.image === image)) {
      if (this.batch.image !== image) this.flush();
      if (!this.canvas.open()) return;
      this.g.waiting.add(this);
      this.batch.add(image, sx, sy, sw, sh, a * k, b * k, a * x + c * y + this.e, b * x + d * y + this.f, alpha);
      return;
    }
    const ink = this.g.picture;
    const to = this.begin(ink);
    if (!to) return;
    const paint = ink.opacity(alpha);
    const { src, dst } = this;
    src.x = sx;
    src.y = sy;
    src.width = sw;
    src.height = sh;
    if (straight) this.setBox(dst, x, y, w, h);
    else {
      dst.x = x;
      dst.y = y;
      dst.width = w;
      dst.height = h;
      const m = this.matrix;
      m[0] = a;
      m[1] = c;
      m[2] = this.e;
      m[3] = b;
      m[4] = d;
      m[5] = this.f;
      to.save();
      to.concat(m);
    }
    const { FilterMode, MipmapMode } = this.g.skia;
    const high = this.imageSmoothingQuality === 'high';
    if (high && k * this.scaleOf() > 1) to.drawImageRectCubic(image, src, dst, 1 / 3, 1 / 3, paint);
    else to.drawImageRectOptions(image, src, dst, this.imageSmoothingEnabled ? FilterMode.Linear : FilterMode.Nearest, high ? MipmapMode.Linear : MipmapMode.None, paint);
    if (!straight) to.restore();
    this.end(to);
  }

  // --- text ------------------------------------------------------------------------------------------------------------

  measureText(text: string): { width: number } {
    const p = this.g.paragraph(text, this.font, this.spacing, null);
    const { width } = p.getLineMetrics()[0] ?? { width: 0 };
    p.dispose();
    return { width };
  }

  private get spacing(): number {
    return Number.parseFloat(this.letterSpacing) || 0;
  }

  fillText(text: string, x: number, y: number): void {
    this.drawText(text, x, y, this.g.fill, this.fillStyle);
  }

  strokeText(text: string, x: number, y: number): void {
    // Letters keep the size of the matrix, the line too: both go through it.
    this.g.stroke.line(this.lineWidth, this.lineCap, this.lineJoin, this.miterLimit, null);
    this.drawText(text, x, y, this.g.stroke, this.strokeStyle);
  }

  private drawText(text: string, x: number, y: number, ink: Ink, style: unknown): void {
    if (!(this.globalAlpha > 0)) return;
    const to = this.begin(ink);
    if (!to) return;
    const down = this.textBaseline === 'middle' ? this.g.middle(this.font) : 0;
    const p = this.g.paragraph(text, this.font, this.spacing, ink.style(style, this.globalAlpha, this));
    const line = p.getLineMetrics()[0];
    if (line) {
      const m = this.matrix;
      m[0] = this.a;
      m[1] = this.c;
      m[2] = this.e;
      m[3] = this.b;
      m[4] = this.d;
      m[5] = this.f;
      to.save();
      to.concat(m);
      const left = this.textAlign === 'center' ? line.width / 2 : this.textAlign === 'right' ? line.width : 0;
      p.paint(to, x - left, y + down - line.baseline);
      to.restore();
    }
    p.dispose();
    this.end(to);
  }
}

function copyState(from: State, to: State): void {
  to.a = from.a;
  to.b = from.b;
  to.c = from.c;
  to.d = from.d;
  to.e = from.e;
  to.f = from.f;
  to.globalAlpha = from.globalAlpha;
  to.globalCompositeOperation = from.globalCompositeOperation;
  to.fillStyle = from.fillStyle;
  to.strokeStyle = from.strokeStyle;
  to.lineWidth = from.lineWidth;
  to.lineCap = from.lineCap;
  to.lineJoin = from.lineJoin;
  to.miterLimit = from.miterLimit;
  to.imageSmoothingEnabled = from.imageSmoothingEnabled;
  to.imageSmoothingQuality = from.imageSmoothingQuality;
  to.font = from.font;
  to.letterSpacing = from.letterSpacing;
  to.textAlign = from.textAlign;
  to.textBaseline = from.textBaseline;
  to.dash = from.dash;
  to.clips = from.clips;
}

const mod = (x: number, m: number): number => ((x % m) + m) % m;

/**
 * An offscreen canvas in the phone's memory (not the GPU's: it is painted on the JS thread and drawn on the UI thread, which have separate
 * GPU contexts). Setting its size to 0 frees it at once, as freeCanvas() does on the web.
 */
export class SkiaCanvas implements Owned {
  /** Units of the Skia canvas per pixel of this canvas. */
  unit = 1;
  private context: SkiaContext | null = null;
  private surface: SkSurface | null = null;
  protected drawing: SkCanvas | null = null;
  private image: SkImage | null = null;
  /** Drawn on again after it was shown: it keeps its surface. */
  private busy = false;

  constructor(protected readonly g: SkiaGraphics, protected w: number, protected h: number) {
    g.keep(this);
  }

  get width(): number {
    return this.w;
  }
  set width(w: number) {
    this.resize(w, this.h);
  }
  get height(): number {
    return this.h;
  }
  set height(h: number) {
    this.resize(this.w, h);
  }

  protected resize(w: number, h: number): void {
    this.w = Math.max(0, Math.floor(w));
    this.h = Math.max(0, Math.floor(h));
    this.free();
    this.context?.reset();
    if (this.w > 0 && this.h > 0) this.g.keep(this);
    else this.g.forget(this);
  }

  /** This canvas under the name that the web code knows. It has no page around it, only what types/web-only.d.ts lists. */
  get web(): HTMLCanvasElement {
    return this as unknown as HTMLCanvasElement;
  }

  getContext(_kind: '2d'): SkiaContext {
    this.context ??= new SkiaContext(this, this.g);
    return this.context;
  }

  /** Where the current drawing goes, or null when there is none. */
  get target(): SkCanvas | null {
    return this.drawing;
  }
  /** Nothing has been drawn yet. */
  get blank(): boolean {
    return !this.drawing && !this.image;
  }

  /** Ready for one more shape. */
  open(): SkCanvas | null {
    if (this.w === 0 || this.h === 0 || this.g.disposed) return null;
    if (!this.surface) {
      this.surface = this.g.skia.Skia.Surface.Make(this.w, this.h);
      if (!this.surface) throw new Error(`no memory for a picture of ${this.w} x ${this.h}`);
      this.drawing = this.surface.getCanvas();
      if (this.image) this.drawing.drawImage(this.image, 0, 0);
    }
    if (this.image) {
      this.g.discard(this.image);
      this.image = null;
      this.busy = true;
    }
    return this.drawing;
  }

  /** What was drawn so far. */
  get sk(): SkImage | null {
    if (this.image || !this.surface) return this.image;
    this.context?.flush();
    this.image = this.surface.makeImageSnapshot();
    // Nearly every canvas is painted once and then only shown.
    if (!this.busy && this.context?.clips === 0) {
      this.surface.dispose();
      this.surface = null;
      this.drawing = null;
    }
    return this.image;
  }

  free(): void {
    if (this.image) this.g.discard(this.image);
    this.surface?.dispose();
    this.image = null;
    this.surface = null;
    this.drawing = null;
  }
}

/** The canvas on the screen: drawn anew in every frame. The view counts in dp, FxEngine in pixels of at most twice that density. */
export class ScreenCanvas extends SkiaCanvas {
  /** Set it before the frame's first setTransform(). */
  override unit = 1;
  private touched = false;

  constructor(g: SkiaGraphics) {
    super(g, 1, 1);
  }

  begin(canvas: SkCanvas): void {
    this.drawing = canvas;
    this.touched = false;
    this.getContext('2d').reset();
  }

  end(): void {
    try {
      this.getContext('2d').finish();
    } finally {
      this.drawing = null;
    }
  }

  override get blank(): boolean {
    return !this.touched;
  }
  override open(): SkCanvas | null {
    this.touched = true;
    return this.g.disposed ? null : this.drawing;
  }
  override get sk(): null {
    return null;
  }
  protected override resize(w: number, h: number): void {
    this.w = w;
    this.h = h;
  }
  override free(): void {
    this.drawing = null;
  }
}

/** Everything native that belongs to one drawing: paints, canvases, pictures. dispose() frees it all. */
export class SkiaGraphics {
  readonly fill: Ink;
  readonly stroke: Ink;
  readonly picture: Ink;
  readonly layer: Ink;
  /** Used again for every colour with an opacity. */
  readonly tone = new Float32Array(4);
  disposed = false;
  /** Canvases that have collected pictures and not drawn them yet. */
  readonly waiting = new Set<SkiaContext>();
  private readonly colors = new Map<string, Float32Array>();
  private readonly effects = new Map<string, SkPathEffect>();
  private readonly middles = new Map<string, number>();
  private readonly modes: ReadonlyMap<string, { mode: number; everywhere: boolean }>;
  // Weak: a text that the web code forgets without freeing it goes with the garbage collector.
  private readonly refs = new Set<WeakRef<Owned>>();
  private readonly refOf = new WeakMap<Owned, WeakRef<Owned>>();
  private sweepAt = 256;

  constructor(readonly skia: SkiaModule) {
    const { BlendMode: B } = skia;
    const some = (mode: number) => ({ mode, everywhere: false });
    const all = (mode: number) => ({ mode, everywhere: true });
    this.modes = new Map([
      ['source-over', some(B.SrcOver)],
      ['source-in', all(B.SrcIn)],
      ['destination-in', all(B.DstIn)],
      ['copy', all(B.Src)],
      ['destination-out', some(B.DstOut)],
      ['destination-over', some(B.DstOver)],
      ['multiply', some(B.Multiply)],
      ['color', some(B.Color)],
      ['color-dodge', some(B.ColorDodge)],
      ['hard-light', some(B.HardLight)],
      ['clear', some(B.Clear)],
    ]);
    this.fill = new Ink(this, false);
    this.stroke = new Ink(this, true);
    this.picture = new Ink(this, false);
    this.layer = new Ink(this, false);
  }

  /** For FxEngine: as large as asked, rounded up. */
  readonly createCanvas = (w: number, h: number): HTMLCanvasElement => new SkiaCanvas(this, Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h))).web;

  /** A picture file, decoded now, on this thread. */
  decode(data: Parameters<SkiaModule['Skia']['Image']['MakeImageFromEncoded']>[0]): SkiaPicture {
    const { Skia } = this.skia;
    const encoded = Skia.Image.MakeImageFromEncoded(data);
    if (!encoded) throw new Error('not a picture');
    const w = encoded.width();
    const h = encoded.height();
    const surface = Skia.Surface.Make(w, h);
    if (!surface) {
      encoded.dispose();
      throw new Error(`no memory for a picture of ${w} x ${h}`);
    }
    surface.getCanvas().drawImage(encoded, 0, 0);
    const image = surface.makeImageSnapshot();
    surface.dispose();
    encoded.dispose();
    return new SkiaPicture(this, w, h, image);
  }

  blend(op: string): { mode: number; everywhere: boolean } {
    const m = this.modes.get(op);
    if (!m) throw new Error(`no such composite operation here: ${op}`);
    return m;
  }

  rgba(css: string): Float32Array {
    let c = this.colors.get(css);
    if (!c) {
      if (this.colors.size >= MAX_COLORS) this.colors.clear();
      c = this.skia.Skia.Color(css) as Float32Array;
      this.colors.set(css, c);
    }
    return c;
  }

  dashes(dash: readonly number[], k: number): SkPathEffect | null {
    if (dash.length === 0) return null;
    const lengths = dash.map((d) => d * k);
    const key = lengths.join();
    let e = this.effects.get(key);
    if (!e) {
      // Lengths that change with an animated size must not pile up. The paint that uses one keeps its own reference.
      if (this.effects.size >= MAX_DASHES) {
        for (const old of this.effects.values()) old.dispose();
        this.effects.clear();
      }
      e = this.skia.Skia.PathEffect.MakeDash(lengths, 0);
      this.effects.set(key, e);
    }
    return e;
  }

  /** One line of text. Letters that the app's fonts do not have come from the phone's. */
  paragraph(text: string, font: string, spacing: number, paint: SkPaint | null) {
    const { Skia, FontWeight, fonts: provider } = this.skia;
    const size = Number(/([\d.]+)px/.exec(font)?.[1] ?? 10);
    const style = {
      color: this.rgba('#000'),
      fontFamilies: [font.includes("'Inter Tight") ? fonts.display : fonts.semibold],
      fontSize: size,
      fontStyle: { weight: FontWeight.SemiBold },
      letterSpacing: spacing,
    };
    const builder = Skia.ParagraphBuilder.Make({ maxLines: 1, textStyle: style }, provider);
    // On phones a builder has no dispose(), although the types say so: the garbage collector frees it.
    if (paint) builder.pushStyle(style, paint);
    const p = builder.addText(text).build();
    p.layout(1e5);
    return p;
  }

  /** From the middle of the letters down to the line they stand on. */
  middle(font: string): number {
    let m = this.middles.get(font);
    if (m === undefined) {
      const p = this.paragraph('H', font, 0, null);
      const line = p.getLineMetrics()[0];
      m = line ? (Math.abs(line.ascent) - line.descent) / 2 : 0;
      p.dispose();
      this.middles.set(font, m);
    }
    return m;
  }

  keep(o: Owned): void {
    if (this.refOf.has(o)) return;
    if (this.refs.size >= this.sweepAt) {
      for (const r of this.refs) if (!r.deref()) this.refs.delete(r);
      this.sweepAt = Math.max(256, 2 * this.refs.size);
    }
    const ref = new WeakRef(o);
    this.refOf.set(o, ref);
    this.refs.add(ref);
  }

  forget(o: Owned): void {
    const ref = this.refOf.get(o);
    if (!ref) return;
    this.refOf.delete(o);
    this.refs.delete(ref);
  }

  /** Frees a picture. Where it was collected and not drawn yet, it is drawn first: the library must not see it afterwards. */
  discard(image: SkImage): void {
    if (!this.disposed) for (const ctx of this.waiting) if (ctx.waitsFor(image)) ctx.flush();
    image.dispose();
  }

  release(o: Owned): void {
    o.free();
    this.forget(o);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.waiting.clear();
    for (const r of this.refs) r.deref()?.free();
    this.refs.clear();
    for (const e of this.effects.values()) e.dispose();
    this.effects.clear();
    for (const ink of [this.fill, this.stroke, this.picture, this.layer]) ink.paint.dispose();
  }
}
