// The one look of every shield (#66): small bevelled glass plates in a hex grid, in the shield tone, with a dark gap
// around each so they read on bright walls and on dark clothing alike. Three uses:
//
//   ShieldShell  a dome over another player (spawn protection, bonus shield), fitted to head, trunk and legs: a
//                segmented rim with a narrow band of plates inside it, nothing over the body. A hit lights up plates of
//                the same grid, running outwards. An outstretched arm reaches out of it.
//   ShieldFrame  the same plates along the edges and corners of the screen while the local player has a shield. The
//                middle of the picture keeps its colours.
//
// Plates are painted once (lazily, at the canvas DPR) into cached canvases. Per frame: drawImage, plus a few plain
// polygons for a moment after a hit. No allocations, no gradients, no glow.

import type { BodyShapes } from '../types';
import type { CanvasFactory } from './canvas';
import { get2d } from './canvas';
import { clamp, clamp01 } from './easing';
import { ACCENT } from './palette';

const RGB = '143,211,202'; // ACCENT
const LIGHT = '226,246,242';
const MID = '88,168,160'; // the same tone in the glass itself: visible on a pale wall
const DEEP = '34,84,80';
const DARK = '12,14,16';
const ink = (rgb: string, a: number): string => `rgba(${rgb},${clamp01(a).toFixed(3)})`;

/** Fixed pattern, no random source. */
function hash(a: number, b: number): number {
  return Math.abs(Math.sin(a * 12.9898 + b * 78.233) * 43758.5453) % 1;
}

/** Appends the polygon pts[at .. at + 12] (x, y pairs), moved towards its centre by `inset` (0 = as is). */
function trace(g: CanvasRenderingContext2D, pts: ArrayLike<number>, at: number, cx: number, cy: number, inset: number): void {
  const k = 1 - inset;
  g.moveTo(cx + (pts[at] - cx) * k, cy + (pts[at + 1] - cy) * k);
  for (let i = 2; i < 12; i += 2) g.lineTo(cx + (pts[at + i] - cx) * k, cy + (pts[at + i + 1] - cy) * k);
  g.closePath();
}

/**
 * One glass plate: dark gap, body lit from the upper left, a bevel per edge. `e` = strength 0..1, `lw` = px per line
 * unit (1 = half a CSS px at DPR 2), `mark` 0..1 picks a few darker plates.
 */
function plate(g: CanvasRenderingContext2D, pts: ArrayLike<number>, at: number, cx: number, cy: number, size: number, e: number, lw: number, mark: number): void {
  g.beginPath();
  trace(g, pts, at, cx, cy, 0);
  g.strokeStyle = ink(DARK, 0.62 * e);
  g.lineWidth = 2.6 * lw;
  g.stroke();
  const body = g.createLinearGradient(cx - size * 0.5, cy - size * 0.8, cx + size * 0.5, cy + size * 0.8);
  const tint = mark > 0.78 ? 1.5 : 1;
  body.addColorStop(0, ink(RGB, 0.36 * e * tint));
  body.addColorStop(0.45, ink(MID, 0.4 * e * tint));
  body.addColorStop(1, ink(DEEP, 0.42 * e));
  g.beginPath();
  trace(g, pts, at, cx, cy, 0.07);
  g.fillStyle = body;
  g.fill();
  // Bevel: each edge is a narrow facet, light or dark by the way it faces.
  const outer = 0.07;
  const inner = 0.2;
  for (let i = 0; i < 12; i += 2) {
    const j = (i + 2) % 12;
    const ax = pts[at + i] - cx;
    const ay = pts[at + i + 1] - cy;
    const bx = pts[at + j] - cx;
    const by = pts[at + j + 1] - cy;
    const mx = ax + bx;
    const my = ay + by;
    const facing = (mx * -0.5 + my * -0.86) / (Math.hypot(mx, my) || 1);
    g.beginPath();
    g.moveTo(cx + ax * (1 - outer), cy + ay * (1 - outer));
    g.lineTo(cx + bx * (1 - outer), cy + by * (1 - outer));
    g.lineTo(cx + bx * (1 - inner), cy + by * (1 - inner));
    g.lineTo(cx + ax * (1 - inner), cy + ay * (1 - inner));
    g.closePath();
    g.fillStyle = facing > 0 ? ink(LIGHT, e * (0.35 + 0.6 * facing)) : ink(MID, e * (0.75 + 0.2 * facing));
    g.fill();
  }
}

// --- Shell ------------------------------------------------------------------------------------------------------

/** Width : height of the painted shell; a standing person's shell is close to it. */
export const SHELL_ASPECT = 0.48;
/** Shell height (CSS px) it is painted for: a player about 3 m away on a phone in landscape. */
export const SHELL_CSS_H = 380;
const PAD = 1.03; // room outside the rim for the dark hairline, in half widths
/** Outline exponent: 2 = ellipse; a little squarer leaves room for shoulders and feet. */
const SQUARE = 2.9;
const CELL = 0.17;
/** How long the plates around a hit stay lit (ms). */
export const SHELL_HIT_MS = 420;

/** Pushes a point of the unit disc out to the squarer outline. */
function outline(x: number, y: number): number {
  const d = Math.hypot(x, y);
  if (d < 1e-6) return 1;
  return Math.pow(Math.pow(Math.abs(x / d), SQUARE) + Math.pow(Math.abs(y / d), SQUARE), -1 / SQUARE);
}

/** Flat lattice position (angles on the dome) to the shell plane: -1..1 across and down, narrowing at the rim. */
function wrap(x: number, y: number, out: number[]): void {
  const ang = Math.hypot(x, y);
  const f = ang > 1e-6 ? (Math.sin(Math.min(Math.PI / 2, ang)) / ang) * outline(x, y) : 1;
  out.push(x * f, y * f);
}

/** Every plate: centre x, y, strength, detail, then 6 corners (x, y), in the shell plane. */
const STRIDE = 16;
function buildCells(): Float32Array {
  const out: number[] = [];
  const step = Math.sqrt(3) * CELL;
  const p: number[] = [];
  for (let row = -16; row <= 16; row++) {
    for (let col = -9; col <= 9; col++) {
      const x = (col + (row & 1 ? 0.5 : 0)) * step;
      const y = row * 1.5 * CELL * SHELL_ASPECT;
      const ang = Math.hypot(x, y);
      if (ang > 1.5) continue;
      p.length = 0;
      wrap(x, y, p);
      for (let i = 0; i < 6; i++) {
        const a = Math.PI / 6 + (i * Math.PI) / 3;
        wrap(x + Math.cos(a) * CELL, y + Math.sin(a) * CELL * SHELL_ASPECT, p);
      }
      const h = hash(row, col);
      // Only the outermost plates are there at rest: the body stays as the camera sees it.
      const lean = Math.abs(Math.sin(Math.atan2(y, x))); // the shell is taller than wide: a thinner band above the head and at the feet
      const rest = Math.pow(Math.sin(ang), 10 + 16 * lean * lean) * (0.7 + 0.3 * h);
      out.push(p[0], p[1], rest < 0.05 ? 0 : clamp01(rest), ang < 1.2 ? hash(col, row + 40) : 0.5, ...p.slice(2));
    }
  }
  return new Float32Array(out);
}
let cells: Float32Array | null = null;

/** Smoothed placement of one body's shell, in body units (shoulder widths). Kept per track. */
export interface ShellFit {
  at: number;
  u: number;
  v: number;
  rx: number;
  ry: number;
}

export function createShellFit(): ShellFit {
  return { at: -Infinity, u: 0, v: 0, rx: 0, ry: 0 };
}

const FIT_TAU_MS = 140;
/** Where the feet are when the legs are not visible (shoulder widths below the shoulders). */
const FEET_V = 3.3;

/** Limb ends lower than this count for the width: knees and ankles, not hands (shoulder widths below the shoulders). */
const LEGS_V = 1.75;

/** Fits the shell around head, trunk and legs; follows changes of the pose softly. */
export function fitShell(b: BodyShapes, now: number, fit: ShellFit): ShellFit {
  let u0 = Infinity;
  let u1 = -Infinity;
  let v0 = Infinity;
  let v1 = -Infinity;
  const s = b.scale > 1e-6 ? b.scale : 1e-6;
  const n = b.limbs.length;
  // Shapes in turn: head, trunk corners, both ends of every limb.
  for (let i = -1 - b.torso.length; i < n * 2; i++) {
    let p = b.head.c;
    let r = b.head.r;
    if (i >= 0) {
      const l = b.limbs[i >> 1];
      p = i & 1 ? l.b : l.a;
      r = l.r;
    } else if (i > -1 - b.torso.length) {
      p = b.torso[-1 - i];
      r = 0;
    }
    const dx = p.x - b.origin.x;
    const dy = p.y - b.origin.y;
    const u = (dx * b.right.x + dy * b.right.y) / s;
    const v = (dx * b.down.x + dy * b.down.y) / s;
    if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
    if (i < 0 || v > LEGS_V) {
      u0 = Math.min(u0, u - r / s);
      u1 = Math.max(u1, u + r / s);
    }
    v0 = Math.min(v0, v - r / s);
    v1 = Math.max(v1, v + r / s);
  }
  if (!(u1 > u0) || !(v1 > v0)) {
    u0 = -0.7;
    u1 = 0.7;
    v0 = -1.2;
    v1 = FEET_V;
  }
  if (v1 < 1.9) v1 = FEET_V; // only the upper body is visible
  const top = v0 - 0.22;
  const bottom = v1 + 0.42; // the feet reach below the ankles
  const ry = clamp((bottom - top) / 2, 1.2, 3.4);
  const rx = clamp((u1 - u0) / 2 + 0.35, Math.max(0.86, ry * 0.34), ry * 0.6);
  const u = clamp((u0 + u1) / 2, -0.5, 0.5);
  const v = (top + bottom) / 2;
  const dt = now - fit.at;
  const k = dt >= 0 && dt < 500 ? 1 - Math.exp(-dt / FIT_TAU_MS) : 1;
  fit.at = now;
  fit.u += (u - fit.u) * k;
  fit.v += (v - fit.v) * k;
  fit.rx += (rx - fit.rx) * k;
  fit.ry += (ry - fit.ry) * k;
  return fit;
}

/** Shell picture size (device px) for a canvas DPR. */
export function shellSize(dpr: number): { w: number; h: number } {
  const k = Number.isFinite(dpr) ? clamp(dpr, 1, 2) : 1;
  return { w: Math.ceil(SHELL_CSS_H * SHELL_ASPECT * PAD * k), h: Math.ceil(SHELL_CSS_H * PAD * k) };
}

export class ShieldShell {
  private picture: HTMLCanvasElement | null = null;
  private bakedDpr = 0;

  constructor(private readonly create: CanvasFactory) {}

  clear(): void {
    this.picture = null;
  }

  /** The resting shell, painted once per DPR. */
  sprite(dpr: number): HTMLCanvasElement {
    if (this.picture && this.bakedDpr === dpr) return this.picture;
    this.bakedDpr = dpr;
    const { w, h } = shellSize(dpr);
    const c = this.create(w, h);
    const g = get2d(c);
    const rx = w / 2 / PAD;
    const ry = h / 2 / PAD;
    const lw = h / PAD / (SHELL_CSS_H * 2);
    g.translate(w / 2, h / 2);
    g.lineJoin = 'round';
    const list = (cells ??= buildCells());
    const px = new Float32Array(12);
    for (let i = 0; i < list.length; i += STRIDE) {
      if (list[i + 2] <= 0) continue;
      for (let j = 0; j < 12; j += 2) {
        px[j] = list[i + 4 + j] * rx;
        px[j + 1] = list[i + 5 + j] * ry;
      }
      plate(g, px, 0, list[i] * rx, list[i + 1] * ry, CELL * rx, list[i + 2], lw, list[i + 3]);
    }
    // Rim: a band of short segments, each lit by the way it faces, between dark hairlines.
    const N = 72;
    const at = (a: number, r: number): [number, number] => {
      const x = Math.cos(a);
      const y = Math.sin(a);
      const k = outline(x, y) * r;
      return [x * k * rx, y * k * ry];
    };
    const line = (r: number, style: string, width: number): void => {
      g.beginPath();
      for (let i = 0; i <= 180; i++) {
        const [x, y] = at((i / 180) * Math.PI * 2, r);
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.closePath();
      g.strokeStyle = style;
      g.lineWidth = width * lw;
      g.stroke();
    };
    line(1, ink(DARK, 0.75), 9);
    for (let i = 0; i < N; i++) {
      const a0 = ((i + 0.05) / N) * Math.PI * 2;
      const a1 = ((i + 0.95) / N) * Math.PI * 2;
      const mid = (a0 + a1) / 2;
      const facing = Math.cos(mid) * -0.5 + Math.sin(mid) * -0.86;
      // Every sixth segment is a slimmer dark joint.
      const joint = i % 6 === 0;
      g.beginPath();
      for (let j = 0; j <= 3; j++) {
        const [x, y] = at(a0 + ((a1 - a0) * j) / 3, 1);
        if (j === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.strokeStyle = joint ? ink(DEEP, 0.95) : facing > 0 ? ink(LIGHT, 0.6 + 0.4 * facing) : ink(MID, 0.98 + 0.15 * facing);
      g.lineWidth = (joint ? 3 : 5) * lw;
      g.stroke();
    }
    this.picture = c;
    return c;
  }

  /**
   * Draws the shell on a body. The context's transform must map CSS px; it is restored. `hitAge` = ms since a hit at
   * body anchor (hu, hv), or a negative / infinite value.
   */
  draw(ctx: CanvasRenderingContext2D, b: BodyShapes, fit: ShellFit, alpha: number, dpr: number, hitAge: number, hu: number, hv: number): void {
    const s = b.scale;
    const rx = fit.rx * s;
    const ry = fit.ry * s;
    const a = clamp01(alpha);
    if (!(rx > 1) || !(ry > 1) || a <= 0) return;
    const pic = this.sprite(dpr);
    ctx.save();
    ctx.translate(b.origin.x + (b.right.x * fit.u + b.down.x * fit.v) * s, b.origin.y + (b.right.y * fit.u + b.down.y * fit.v) * s);
    ctx.rotate(Math.atan2(-b.down.x, b.down.y));
    ctx.globalAlpha = a;
    ctx.drawImage(pic, -rx * PAD, -ry * PAD, rx * 2 * PAD, ry * 2 * PAD);
    if (hitAge >= 0 && hitAge < SHELL_HIT_MS) this.drawHit(ctx, rx, ry, a, hitAge / SHELL_HIT_MS, (hu - fit.u) / fit.rx, (hv - fit.v) / fit.ry, s);
    ctx.restore();
  }

  /** Plates around the hit light up in a wave. `x`, `y` = hit in the shell plane; `s` = shoulder width (px). */
  private drawHit(ctx: CanvasRenderingContext2D, rx: number, ry: number, alpha: number, k: number, x: number, y: number, s: number): void {
    const list = (cells ??= buildCells());
    const hx = clamp(Number.isFinite(x) ? x : 0, -0.9, 0.9);
    const hy = clamp(Number.isFinite(y) ? y : 0, -0.9, 0.9);
    const front = 1.15 * s * Math.sqrt(k);
    const width = 0.5 * s;
    ctx.scale(rx, ry);
    ctx.lineJoin = 'round';
    for (let i = 0; i < list.length; i += STRIDE) {
      const d = Math.hypot((list[i] - hx) * rx, (list[i + 1] - hy) * ry);
      const lit = (1 - Math.abs(d - front) / width) * (1 - k);
      if (lit <= 0.04) continue;
      const cx = list[i];
      const cy = list[i + 1];
      ctx.beginPath();
      trace(ctx, list, i + 4, cx, cy, 0.06);
      ctx.globalAlpha = alpha * Math.min(0.4, lit * 0.55);
      ctx.fillStyle = ACCENT;
      ctx.fill();
      // Bright bevel (the ring between two insets), without a stroke: the plane is scaled unevenly.
      ctx.beginPath();
      trace(ctx, list, i + 4, cx, cy, 0.06);
      trace(ctx, list, i + 4, cx, cy, 0.19);
      ctx.globalAlpha = alpha * Math.min(0.95, lit * 1.5);
      ctx.fillStyle = '#E2F6F2';
      ctx.fill('evenodd');
    }
  }
}

// --- Screen frame -----------------------------------------------------------------------------------------------

/** Plate size (centre to corner), CSS px. The outermost plates are cut in half by the edge: they end before the panels. */
const FRAME_CELL = 12;
/** Room of the HUD in every corner and of the timer in the middle of a side (CSS px, with a little air). */
const HUD_CORNER_W = 292;
const HUD_CORNER_H = 116;
const HUD_MIDDLE_W = 62;
const HUD_MIDDLE_H = 50;

/** 0 behind the HUD panels, 1 clear of them; (dx, dy) = distance to the side and to the upper / lower edge, x from the middle. */
export function frameRoom(x: number, dx: number, dy: number): number {
  const corner = Math.max((dx - HUD_CORNER_W) / 40, (dy - HUD_CORNER_H) / 26);
  const middle = Math.max((x - HUD_MIDDLE_W) / 40, (dy - HUD_MIDDLE_H) / 20);
  return clamp01(Math.min(corner, middle));
}

export class ShieldFrame {
  /**
   * Lower right quarter of the screen (lit from the middle), without its empty middle: a strip along the bottom and the
   * rest of the right side. The other quarters are mirrored.
   */
  private bottom: HTMLCanvasElement | null = null;
  private side: HTMLCanvasElement | null = null;
  /** Height of the bottom strip and width of the side strip (CSS px). */
  private stripH = 0;
  private sideW = 0;
  private w = 0;
  private h = 0;
  private dpr = 0;

  constructor(private readonly create: CanvasFactory) {}

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number, alpha: number): void {
    const a = clamp01(alpha);
    if (a <= 0 || !(w > 0) || !(h > 0)) return;
    this.prepare(w, h, dpr);
    const { bottom, side, stripH, sideW } = this;
    ctx.globalAlpha = a;
    ctx.save();
    ctx.translate(w / 2, h / 2);
    for (let i = 0; i < 4; i++) {
      ctx.scale(i & 1 ? 1 : -1, i & 1 ? -1 : 1);
      if (bottom) ctx.drawImage(bottom, 0, h / 2 - stripH, w / 2, stripH);
      if (side) ctx.drawImage(side, w / 2 - sideW, 0, sideW, h / 2 - stripH);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  /** Paints the strips for a screen size, once. Called ahead of the match so that no frame has to wait for it. */
  prepare(w: number, h: number, dpr: number): void {
    if (this.w === w && this.h === h && this.dpr === dpr) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    const R = FRAME_CELL;
    const rise = 1.5 * R;
    const band = clamp(Math.min(w, h) * 0.13, 36, 64);
    const reach = R + 2;
    // Every visible plate: centre, strength, darkness, 1 = one of the side. Both edges have their own grid, laid along
    // the edge with the outermost plates centred on it, and stretched a little so that it is even in the middle.
    const plates: number[] = [];
    let stripH = reach;
    let sideW = reach;
    for (let side = 0; side < 2; side++) {
      const length = (side ? h : w) / 2;
      const cols = Math.max(2, Math.round(length / (Math.sqrt(3) * R)));
      const step = length / cols;
      for (let row = 0; row * rise < band; row++) {
        for (let col = 0; col <= cols; col++) {
          const d = row * rise; // distance to this edge
          const along = (col + (row & 1 ? 0.5 : 0)) * step;
          const x = side ? w / 2 - d : along;
          const y = side ? along : h / 2 - d;
          const other = length - along; // ... to the other one
          if (other < 0 || (side ? other <= d : other < d)) continue;
          const n = hash(row + 3 + side * 7, col);
          // A quiet rim all around; further in only where no panel is, thinning out, with a few plates missing.
          const rim = row === 0 ? 0.74 * (0.75 + 0.25 * n) : 0;
          const inner = Math.pow(1 - d / band, 1.3) * frameRoom(x, w / 2 - x, h / 2 - y) * (0.55 + 0.3 * n);
          const e = Math.max(rim, inner);
          if (e < 0.06 || (e < 0.25 && n < 0.35)) continue;
          plates.push(x, y, e, hash(col + 9, row), side);
          if (side) sideW = Math.max(sideW, d + reach);
          else stripH = Math.max(stripH, d + reach);
        }
      }
    }
    stripH = Math.min(h / 2, Math.ceil(stripH * dpr) / dpr);
    sideW = Math.min(w / 2, Math.ceil(sideW * dpr) / dpr);
    this.stripH = stripH;
    this.sideW = sideW;
    this.bottom = this.paint(plates, R, 0, h / 2 - stripH, w / 2, stripH, dpr);
    this.side = this.paint(plates, R, w / 2 - sideW, 0, sideW, h / 2 - stripH, dpr);
  }

  /** Paints the plates into a picture of one rectangle; the screen centre is the origin of all coordinates. */
  private paint(plates: readonly number[], R: number, x0: number, y0: number, w: number, h: number, dpr: number): HTMLCanvasElement | null {
    if (w <= 0 || h <= 0) return null;
    const c = this.create(Math.ceil(w * dpr), Math.ceil(h * dpr));
    const g = get2d(c);
    g.scale(c.width / w, c.height / h);
    g.translate(-x0, -y0);
    g.lineJoin = 'round';
    const p = new Float32Array(12);
    for (let i = 0; i < plates.length; i += 5) {
      const x = plates[i];
      const y = plates[i + 1];
      if (y + R + 2 < y0 || y - R - 2 > y0 + h || x + R + 2 < x0) continue;
      for (let j = 0; j < 6; j++) {
        const a = (plates[i + 4] ? 0 : Math.PI / 6) + (j * Math.PI) / 3;
        p[j * 2] = x + Math.cos(a) * R;
        p[j * 2 + 1] = y + Math.sin(a) * R;
      }
      plate(g, p, 0, x, y, R, plates[i + 2], 0.5, plates[i + 3]);
    }
    return c;
  }
}
