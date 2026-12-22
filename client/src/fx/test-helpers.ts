// Test-only helpers for the fx module (imported by *.test.ts only, never by the app):
// a recording mock of CanvasRenderingContext2D (node has no DOM) and a synthetic BodyShapes builder.

import type { BodyShapes, Capsule, Vec2 } from '../types';

export interface DrawImageCall {
  /** Source canvas size (device px of the sprite). */
  srcW: number;
  srcH: number;
  /** Centre of the destination rectangle in canvas device px (current transform applied). */
  cx: number;
  cy: number;
  /** Destination size in device px (scale of the transform applied, rotation ignored). */
  w: number;
  h: number;
  alpha: number;
  composite: string;
}

interface State {
  m: [number, number, number, number, number, number];
  globalAlpha: number;
  globalCompositeOperation: string;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  font: string;
}

const noopGradient = { addColorStop(): void {} };

/** Minimal 2D context: implements what the fx renderer uses and records drawImage calls. */
export class MockContext2D {
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  fillStyle: unknown = '#000';
  strokeStyle: unknown = '#000';
  lineWidth = 1;
  lineCap = 'butt';
  lineJoin = 'miter';
  miterLimit = 10;
  font = '10px sans-serif';
  textAlign = 'start';
  textBaseline = 'alphabetic';
  shadowColor = 'transparent';
  shadowBlur = 0;
  readonly images: DrawImageCall[] = [];
  /** Number of draw operations (fill / stroke / drawImage / fillRect / text). */
  ops = 0;
  private m: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
  private readonly stack: State[] = [];

  constructor(readonly canvas: MockCanvas) {}

  save(): void {
    this.stack.push({
      m: [...this.m],
      globalAlpha: this.globalAlpha,
      globalCompositeOperation: this.globalCompositeOperation,
      fillStyle: this.fillStyle,
      strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth,
      font: this.font,
    });
  }

  restore(): void {
    const s = this.stack.pop();
    if (!s) return;
    this.m = s.m;
    this.globalAlpha = s.globalAlpha;
    this.globalCompositeOperation = s.globalCompositeOperation;
    this.fillStyle = s.fillStyle;
    this.strokeStyle = s.strokeStyle;
    this.lineWidth = s.lineWidth;
    this.font = s.font;
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.m = [a, b, c, d, e, f];
  }

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    const [m0, m1, m2, m3, m4, m5] = this.m;
    this.m = [m0 * a + m2 * b, m1 * a + m3 * b, m0 * c + m2 * d, m1 * c + m3 * d, m0 * e + m2 * f + m4, m1 * e + m3 * f + m5];
  }

  translate(x: number, y: number): void {
    this.transform(1, 0, 0, 1, x, y);
  }

  scale(x: number, y: number): void {
    this.transform(x, 0, 0, y, 0, 0);
  }

  rotate(a: number): void {
    const c = Math.cos(a);
    const s = Math.sin(a);
    this.transform(c, s, -s, c, 0, 0);
  }

  /** Maps a point through the current transform. */
  apply(x: number, y: number): Vec2 {
    const [a, b, c, d, e, f] = this.m;
    return { x: a * x + c * y + e, y: b * x + d * y + f };
  }

  clearImages(): void {
    this.images.length = 0;
    this.ops = 0;
  }

  drawImage(img: { width: number; height: number }, ...args: number[]): void {
    let dx: number;
    let dy: number;
    let dw: number;
    let dh: number;
    if (args.length >= 8) [, , , , dx, dy, dw, dh] = args;
    else if (args.length >= 4) [dx, dy, dw, dh] = args;
    else {
      [dx, dy] = args;
      dw = img.width;
      dh = img.height;
    }
    for (const v of [dx, dy, dw, dh]) if (!Number.isFinite(v)) throw new Error(`drawImage with non-finite value ${v}`);
    const c = this.apply(dx + dw / 2, dy + dh / 2);
    const sx = Math.hypot(this.m[0], this.m[1]);
    const sy = Math.hypot(this.m[2], this.m[3]);
    this.composites.add(this.globalCompositeOperation);
    this.images.push({
      srcW: img.width,
      srcH: img.height,
      cx: c.x,
      cy: c.y,
      w: dw * sx,
      h: dh * sy,
      alpha: this.globalAlpha,
      composite: this.globalCompositeOperation,
    });
    this.ops++;
  }

  // Path / drawing operations: validated for finite numbers, otherwise no-ops.
  private check(...v: number[]): void {
    for (const x of v) if (!Number.isFinite(x)) throw new Error(`non-finite canvas argument ${x}`);
  }
  beginPath(): void {}
  closePath(): void {}
  moveTo(x: number, y: number): void {
    this.check(x, y);
  }
  lineTo(x: number, y: number): void {
    this.check(x, y);
  }
  arc(x: number, y: number, r: number, a0: number, a1: number): void {
    this.check(x, y, r, a0, a1);
    if (r < 0) throw new Error('negative radius');
  }
  arcTo(x1: number, y1: number, x2: number, y2: number, r: number): void {
    this.check(x1, y1, x2, y2, r);
    if (r < 0) throw new Error('negative radius');
  }
  ellipse(): void {}
  rect(x: number, y: number, w: number, h: number): void {
    this.check(x, y, w, h);
  }
  quadraticCurveTo(): void {}
  bezierCurveTo(): void {}
  /** Composite operations and fonts used by any draw call / text rasterised so far (style checks). */
  readonly composites = new Set<string>();
  readonly fonts = new Set<string>();
  fill(): void {
    this.composites.add(this.globalCompositeOperation);
    this.ops++;
  }
  stroke(): void {
    this.composites.add(this.globalCompositeOperation);
    this.ops++;
  }
  clip(): void {}
  /** Current dash pattern (the renderer must always reset it to solid). */
  lineDash: number[] = [];
  lineDashOffset = 0;
  setLineDash(d: number[]): void {
    this.lineDash = d.slice();
  }
  getLineDash(): number[] {
    return this.lineDash.slice();
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.check(x, y, w, h);
    this.composites.add(this.globalCompositeOperation);
    this.ops++;
  }
  strokeRect(): void {
    this.ops++;
  }
  clearRect(): void {}
  fillText(): void {
    this.fonts.add(this.font);
    this.ops++;
  }
  strokeText(): void {
    this.ops++;
  }
  measureText(text: string): { width: number } {
    const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
    const px = m ? Number(m[1]) : 10;
    return { width: text.length * px * 0.6 };
  }
  createRadialGradient(): typeof noopGradient {
    return noopGradient;
  }
  createLinearGradient(): typeof noopGradient {
    return noopGradient;
  }
  createPattern(): object {
    return {};
  }
}

export class MockCanvas {
  width: number;
  height: number;
  readonly style: Record<string, string> = {};
  clientWidth = 0;
  clientHeight = 0;
  private ctx: MockContext2D | null = null;

  constructor(width = 300, height = 150) {
    this.width = width;
    this.height = height;
  }

  getContext(kind: string): MockContext2D | null {
    if (kind !== '2d') return null;
    if (!this.ctx) this.ctx = new MockContext2D(this);
    return this.ctx;
  }
}

/** Canvas factory for FxEngine / sprite caches in tests. */
export function mockCanvasFactory(width: number, height: number): HTMLCanvasElement {
  return new MockCanvas(Math.max(1, Math.ceil(width)), Math.max(1, Math.ceil(height))) as unknown as HTMLCanvasElement;
}

export interface BodyPose {
  /** Shoulder midpoint (screen px). */
  x: number;
  y: number;
  /** Shoulder width (px). */
  scale: number;
  /** Clockwise body tilt in radians (0 = upright). */
  angle?: number;
}

/**
 * Builds a plausible upright (or tilted) BodyShapes from a body frame: every point is defined in
 * body units (u along the shoulders, v towards the hips) like the vision module's anchors.
 */
export function makeBody(pose: BodyPose): BodyShapes {
  const a = pose.angle ?? 0;
  const down: Vec2 = { x: -Math.sin(a), y: Math.cos(a) };
  const right: Vec2 = { x: down.y, y: -down.x };
  const s = pose.scale;
  const P = (u: number, v: number): Vec2 => ({
    x: pose.x + (right.x * u + down.x * v) * s,
    y: pose.y + (right.y * u + down.y * v) * s,
  });
  const origin = P(0, 0);
  const headC = P(0, -0.85);
  const headR = 0.3 * s;
  const headTop = { x: headC.x - down.x * headR * 1.35, y: headC.y - down.y * headR * 1.35 };
  const torso = [P(-0.5, 0), P(0.5, 0), P(0.42, 1.45), P(-0.42, 1.45)];
  const cap = (u0: number, v0: number, u1: number, v1: number, r: number, zone: Capsule['zone'] = 'limb'): Capsule => ({
    a: P(u0, v0),
    b: P(u1, v1),
    r: r * s,
    zone,
  });
  const limbs: Capsule[] = [
    { a: origin, b: headC, r: 0.2 * s, zone: 'torso' },
    cap(-0.5, 0, -0.66, 0.75, 0.14),
    cap(-0.66, 0.75, -0.72, 1.4, 0.12),
    cap(0.5, 0, 0.66, 0.75, 0.14),
    cap(0.66, 0.75, 0.72, 1.4, 0.12),
    cap(-0.42, 1.45, -0.42, 2.4, 0.19),
    cap(-0.42, 2.4, -0.42, 3.3, 0.14),
    cap(0.42, 1.45, 0.42, 2.4, 0.19),
    cap(0.42, 2.4, 0.42, 3.3, 0.14),
  ];
  const hands = [P(-0.72, 1.4), P(0.72, 1.4)];
  let minX = headC.x - headR;
  let maxX = headC.x + headR;
  let minY = headC.y - headR;
  let maxY = headC.y + headR;
  const grow = (p: Vec2, r: number): void => {
    minX = Math.min(minX, p.x - r);
    maxX = Math.max(maxX, p.x + r);
    minY = Math.min(minY, p.y - r);
    maxY = Math.max(maxY, p.y + r);
  };
  for (const p of torso) grow(p, 0);
  for (const c of limbs) {
    grow(c.a, c.r);
    grow(c.b, c.r);
  }
  return {
    head: { c: headC, r: headR },
    torso,
    limbs,
    scale: s,
    origin,
    right,
    down,
    headTop,
    bounds: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
    hands,
  };
}
