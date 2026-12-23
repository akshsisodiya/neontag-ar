// Practice drone drawing (SPEC §6, ADR-0031): a rendered graphite quad (assets/blender/models/drone.py, #66) with a
// gimballed sensor eye and smeared rotor blades, and the edge-of-screen chevrons that point at drones outside the
// view. No glow.
//
// The drone's colour: the `tint` and `iris` layers are neutral grey and multiplied with the colour ONCE per colour and
// size bucket; hull + tint and eye + iris then are one cached canvas each. Per frame a drone is 6-7 drawImage calls
// positioned with setTransform numbers (no shadowBlur, no gradients, no allocation). Until the images are decoded (or
// when one is missing) the drone is drawn with the line-art sprites below.

import type { RenderTarget, ScreenPointer } from '../types';
import type { CanvasFactory } from './canvas';
import { freeCanvas, get2d } from './canvas';
import type { ColorEntry, ColorTable } from './color';
import { clamp01, easeOutBack } from './easing';
import type { GfxLayer, GfxSheet, GfxStore } from './gfx';
import { drawGfxSheet, gfxSheet } from './gfx';
import { ACCENT, PANEL_BG, PANEL_LINE } from './palette';

/** Hull sprite size (px) and the span it covers in hull widths (arms + rotor discs included). */
export const DRONE_SPRITE = 192;
/** Larger hull sprite for drones drawn big (close to the camera, in the scope): built on first need. */
export const DRONE_SPRITE_LARGE = 512;
/** Above this drawn size (device px of the sprite span, i.e. the small sprite magnified 2×) the large one is used. */
export const DRONE_LARGE_FROM = DRONE_SPRITE * 2;
export const DRONE_SPAN = 1.9;
const ROTOR_W = 128;
const ROTOR_H = 40;
const CHEVRON = 48;
/** Rotor disc centres (hull widths) — the arm tips of droneBody.ts. */
const ROTOR_U = 0.75;
const ROTOR_V = 0.32;
/** Sensor eye colour while the crosshair is on the drone (the lock accent). */
const LOCK_COLOR = ACCENT;

/** Hull width (device px) above which the full-size pictures are used; below, copies at half size (no shimmer). */
export const DRONE_FULL_FROM = 200;
const HALF = 0.5;
/** Bank (radians) at which the eye looks fully to the side; it turns towards the direction of motion. */
const GAZE_BANK = 0.24;
/** Blade phases per second. */
const ROTOR_RATE = 24;
const DRONE_LAYERS = ['hull', 'tint', 'eye', 'iris', 'rotor_top', 'rotor_low'] as const;

/** The rendered drone in one size: the shared rotors plus the coloured pictures per colour id. */
interface DroneSet {
  scale: number;
  rotors: readonly [GfxSheet, GfxSheet];
  bodies: Array<GfxSheet | undefined>;
  eyes: Array<GfxSheet | undefined>;
}

/**
 * How a drone hangs in the air: a fixed lean (radians) and nod (vertical stretch) per drone, plus a slow sway, so that
 * several on screen are not copies of one picture. Drawing only, on top of the bank that moves the hit shapes; small
 * enough that an arm tip stays within its hit capsule (ARM_R, droneBody.ts).
 */
export const LEAN_MAX = 0.08;
const NOD_MAX = 0.08;
const SWAY = 0.012;
/** Resting look of the eye to one side, as a bank angle. */
const LOOK = 0.16;

/** Fixed value in -1..1 for a track; neighbouring drones (4096 track ids apart) come out far apart. */
export function poseOf(trackId: number, salt: number): number {
  const slot = Math.floor(trackId / 4096) % 1024;
  const life = trackId % 4096;
  return (((slot * 0.618034 + life * 0.381966 + salt) % 1) + 1) % 1 * 2 - 1;
}

/** Drawn lean of a drone (radians, |lean| <= LEAN_MAX); `t` = seconds, 0 for reduced motion. */
export function leanOf(trackId: number, t: number): number {
  return poseOf(trackId, 0.17) * (LEAN_MAX - SWAY) + (t > 0 ? SWAY * Math.sin(t * 1.3 + trackId * 1.7) : 0);
}

/** Sideways look of the eye for a bank angle, as a fractional frame number. */
export function gazeFrame(bank: number, count: number): number {
  const k = Number.isFinite(bank) ? Math.max(-1, Math.min(1, bank / GAZE_BANK)) : 0;
  return ((k + 1) / 2) * (count - 1);
}

type Slot = Array<HTMLCanvasElement | undefined>;

export class DroneRenderer {
  private readonly hulls: Slot = [];
  private readonly hullsLarge: Slot = [];
  private readonly chevrons: Slot = [];
  private rotor: HTMLCanvasElement | undefined;
  private readonly lock: ColorEntry;
  private full: DroneSet | null = null;
  private half: DroneSet | null = null;
  private seen = -1;
  /** Every canvas of the current pictures (freed by clear()). */
  private readonly owned: HTMLCanvasElement[] = [];
  /** Reused while tinting; empty in between. */
  private mask: HTMLCanvasElement | null = null;
  /** Sprites created so far (tests check the cache). */
  created = 0;

  constructor(
    private readonly factory: CanvasFactory,
    private readonly colors: ColorTable,
    private readonly gfx: GfxStore | null = null,
  ) {
    this.lock = colors.get(LOCK_COLOR);
  }

  private readonly create: CanvasFactory = (w, h) => {
    const c = this.factory(w, h);
    this.owned.push(c);
    return c;
  };

  /** The work of the first frames with a drone of this colour, in steps short enough for one frame each. */
  jobs(c: ColorEntry): Array<() => void> {
    const each = (fn: (set: DroneSet) => void, size: 'full' | 'half') => (): void => {
      this.prepare();
      const set = this[size];
      if (set) fn(set);
    };
    const body = (set: DroneSet): unknown => set.bodies[c.id] ?? this.bakeBody(set, c);
    const eye = (set: DroneSet): unknown => set.eyes[c.id] ?? this.bakeEye(set, c);
    const lock = (set: DroneSet): unknown => set.eyes[this.lock.id] ?? this.bakeEye(set, this.lock);
    return (['half', 'full'] as const).flatMap((size) => [() => this.prepare(), ...[body, eye, lock].map((fn) => each(fn, size))]);
  }

  /**
   * Draws every target that is a drone. The context's current transform must be (dpr, 0, 0, dpr, ox, oy): it is
   * restored to that on return.
   */
  draw(ctx: CanvasRenderingContext2D, targets: readonly RenderTarget[], now: number, dpr: number, ox: number, oy: number, reducedMotion = false): void {
    const t = now / 1000;
    this.prepare();
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < targets.length; i++) {
      const tg = targets[i];
      const dv = tg.drone;
      if (!dv || !tg.label) continue;
      const col = this.colors.get(tg.label.color);
      const b = tg.body;
      const warp = clamp01(dv.warp);
      const grow = warp >= 1 ? 1 : Math.max(0.01, easeOutBack(warp));
      const s = b.scale * grow;
      const alpha = clamp01(tg.alpha) * (warp >= 1 ? 1 : 0.35 + 0.65 * warp);
      const tilt = dv.bank + leanOf(tg.trackId, reducedMotion ? 0 : t);
      const nod = 1 + NOD_MAX * poseOf(tg.trackId, 0.61);
      const cos = Math.cos(tilt);
      const sin = Math.sin(tilt);
      const cx = b.origin.x;
      const cy = b.origin.y;
      // Unit transform: 1 unit = 1 hull width, rotated by the bank, centred on the drone.
      const k = dpr * s;
      const ex = dpr * cx + ox;
      const ey = dpr * cy + oy;

      const set = k > DRONE_FULL_FROM ? this.full : this.half;
      if (set) this.drawRendered(ctx, set, col, tg.aimed ? this.lock : col, alpha, dv.bank + LOOK * poseOf(tg.trackId, 0.39), reducedMotion ? 0 : t, k * cos, k * sin, nod, ex, ey);
      else this.drawFallback(ctx, col, tg.aimed, alpha, t, k, cos, sin, ex, ey);

      // Warp-in ring: one thin outline opening out.
      if (warp < 1) {
        ctx.setTransform(dpr, 0, 0, dpr, ex, ey);
        const rr = (0.6 + 1.4 * warp) * s;
        ctx.globalAlpha = (1 - warp) * clamp01(tg.alpha) * 0.8;
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(1, rr), 0, Math.PI * 2);
        ctx.strokeStyle = col.css;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(dpr, 0, 0, dpr, ox, oy);
  }

  /** Pictures from the renderer. (a, b) = the hull's unit vector to the right in device px, `look` = eye direction as
   *  a bank angle. */
  private drawRendered(ctx: CanvasRenderingContext2D, set: DroneSet, col: ColorEntry, eyeCol: ColorEntry, alpha: number, look: number, t: number, a: number, b: number, nod: number, ex: number, ey: number): void {
    const c = -b * nod;
    const d = a * nod;
    ctx.globalAlpha = alpha;
    ctx.setTransform(a, b, c, d, ex, ey);
    drawGfxSheet(ctx, set.bodies[col.id] ?? this.bakeBody(set, col));
    // Sensor eye (in the lock accent while the crosshair is on the drone), turned towards the motion.
    const eye = set.eyes[eyeCol.id] ?? this.bakeEye(set, eyeCol);
    const pos = gazeFrame(look, eye.count);
    const frame = Math.min(eye.count - 1, Math.floor(pos));
    const mix = pos - frame;
    drawGfxSheet(ctx, eye, frame);
    if (mix > 0.02) {
      ctx.globalAlpha = alpha * mix;
      drawGfxSheet(ctx, eye, frame + 1);
      ctx.globalAlpha = alpha;
    }
    // Rotors: the right-hand ones and their mirror images, turning against each other.
    const phase = Math.floor(t * ROTOR_RATE);
    for (let r = 0; r < 2; r++) {
      const s = set.rotors[r];
      const f = (phase + r) % s.count;
      drawGfxSheet(ctx, s, f);
      ctx.setTransform(-a, -b, c, d, ex, ey);
      drawGfxSheet(ctx, s, (f + 1) % s.count);
      ctx.setTransform(a, b, c, d, ex, ey);
    }
  }

  /** Line-art drone while the pictures are not there. */
  private drawFallback(ctx: CanvasRenderingContext2D, col: ColorEntry, aimed: boolean, alpha: number, t: number, k: number, cos: number, sin: number, ex: number, ey: number): void {
    // Hull.
    ctx.globalAlpha = alpha;
    ctx.setTransform(k * cos, k * sin, -k * sin, k * cos, ex, ey);
    const half = DRONE_SPAN / 2;
    ctx.drawImage(this.hull(col, k * DRONE_SPAN > DRONE_LARGE_FROM), -half, -half, DRONE_SPAN, DRONE_SPAN);

    // Rotor discs at the arm tips (a faint shimmer with the spin).
    const rotor = this.rotorSprite();
    for (let r = 0; r < 4; r++) {
      const su = r === 0 || r === 3 ? -1 : 1;
      const sv = r < 2 ? -1 : 1;
      ctx.globalAlpha = alpha * (0.75 + 0.1 * Math.sin(t * 47 + r * 1.9));
      ctx.drawImage(rotor, su * ROTOR_U - 0.24, sv * ROTOR_V - 0.075, 0.48, 0.15);
    }

    // Sensor eye: a small dot in the drone colour (the lock accent while the crosshair is on it).
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(0, 0, aimed ? 0.085 : 0.065, 0, Math.PI * 2);
    ctx.fillStyle = (aimed ? this.lock : col).css;
    ctx.fill();
  }

  /** Builds the two size buckets once all pictures of the drone are decoded. */
  private prepare(): void {
    const store = this.gfx;
    if (!store || this.full || store.version === this.seen) return;
    this.seen = store.version;
    if (!store.ready('drone') || !DRONE_LAYERS.every((n) => this.layer(n))) return;
    this.dropLineArt();
    this.full = this.set(1);
    this.half = this.set(HALF);
  }

  private dropLineArt(): void {
    this.hulls.forEach(freeCanvas);
    this.hullsLarge.forEach(freeCanvas);
    freeCanvas(this.rotor);
    this.hulls.length = 0;
    this.hullsLarge.length = 0;
    this.rotor = undefined;
  }

  private layer(name: (typeof DRONE_LAYERS)[number]): GfxLayer | null {
    return this.gfx?.manifest('drone')?.layers.find((l) => l.name === name) ?? null;
  }

  private sheet(name: (typeof DRONE_LAYERS)[number], scale: number): GfxSheet {
    const l = this.layer(name)!;
    return gfxSheet(this.create, this.gfx!.image(l)!, l, scale);
  }

  private set(scale: number): DroneSet {
    return { scale, rotors: [this.sheet('rotor_top', scale), this.sheet('rotor_low', scale)], bodies: [], eyes: [] };
  }

  private bakeBody(set: DroneSet, c: ColorEntry): GfxSheet {
    return (set.bodies[c.id] = this.tinted('hull', 'tint', set.scale, c));
  }

  private bakeEye(set: DroneSet, c: ColorEntry): GfxSheet {
    return (set.eyes[c.id] = this.tinted('eye', 'iris', set.scale, c));
  }

  /** `base` with the neutral `grey` layer on top, multiplied with the colour: one canvas with every frame. */
  private tinted(baseName: (typeof DRONE_LAYERS)[number], greyName: (typeof DRONE_LAYERS)[number], scale: number, c: ColorEntry): GfxSheet {
    const base = this.sheet(baseName, 1);
    const grey = this.sheet(greyName, 1);
    // The result covers both rectangles.
    const px = (base.cw / base.w) * scale;
    const x = Math.min(base.x, grey.x);
    const y = Math.min(base.y, grey.y);
    const cw = Math.ceil((Math.max(base.x + base.w, grey.x + grey.w) - x) * px);
    const ch = Math.ceil((Math.max(base.y + base.h, grey.y + grey.h) - y) * px);
    const { count, cols } = base;
    const w = cw * cols;
    const h = ch * Math.ceil(count / cols);
    const lay = (g: CanvasRenderingContext2D, s: GfxSheet): void => {
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      for (let i = 0; i < count; i++) {
        const col = i % cols;
        g.setTransform(px, 0, 0, px, col * cw - x * px, ((i - col) / cols) * ch - y * px);
        drawGfxSheet(g, s, i);
      }
      g.setTransform(1, 0, 0, 1, 0, 0);
    };
    const mask = (this.mask ??= this.factory(1, 1));
    mask.width = w;
    mask.height = h;
    lay(get2d(mask), grey);
    const out = this.create(w, h);
    this.created++;
    const g = get2d(out);
    lay(g, grey);
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = c.css;
    g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'destination-in'; // the fill also covered the empty part
    g.drawImage(mask, 0, 0);
    g.globalCompositeOperation = 'destination-over'; // the base goes underneath
    lay(g, base);
    freeCanvas(mask);
    return { img: out, cw, ch, cols, count, x, y, w: cw / px, h: ch / px };
  }

  /** Edge chevrons for off-screen drones. Same transform contract as draw(). */
  drawPointers(ctx: CanvasRenderingContext2D, pointers: readonly ScreenPointer[], now: number, dpr: number, ox: number, oy: number): void {
    const t = now / 1000;
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < pointers.length; i++) {
      const p = pointers[i];
      if (!p.active || p.kind === 'bonus') continue; // bonus pointers: BonusRenderer
      const col = this.colors.get(p.color);
      const pulse = 0.85 + 0.15 * Math.sin(t * 3 + i);
      const size = 28;
      const cos = Math.cos(p.angle) * dpr;
      const sin = Math.sin(p.angle) * dpr;
      ctx.setTransform(cos, sin, -sin, cos, dpr * p.x + ox, dpr * p.y + oy);
      ctx.globalAlpha = clamp01(p.alpha) * pulse;
      ctx.drawImage(this.chevron(col), -size / 2, -size / 2, size, size);
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(dpr, 0, 0, dpr, ox, oy);
  }

  /** Forgets every picture in every colour and frees its memory. */
  clear(): void {
    this.dropLineArt();
    this.owned.forEach(freeCanvas);
    this.owned.length = 0;
    this.full = null;
    this.half = null;
    this.seen = -1;
    this.chevrons.length = 0;
  }

  // ---------------------------------------------------------------------------------------------------------
  // Sprites (created once per colour and size bucket)
  // ---------------------------------------------------------------------------------------------------------

  private hull(c: ColorEntry, large: boolean): HTMLCanvasElement {
    const slot = large ? this.hullsLarge : this.hulls;
    let s = slot[c.id];
    if (s) return s;
    const size = large ? DRONE_SPRITE_LARGE : DRONE_SPRITE;
    s = this.create(size, size);
    this.created++;
    const g = get2d(s);
    const px = size / DRONE_SPAN; // sprite px per hull width
    // Line widths in hull widths that come out at ~1-1.5 sprite px.
    const hair = 1.25 / px;
    g.translate(size / 2, size / 2);
    g.scale(px, px);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    // Rotor arms: matte graphite struts with a hairline highlight, motor hubs outlined in the drone colour.
    for (let r = 0; r < 4; r++) {
      const su = r === 0 || r === 3 ? -1 : 1;
      const sv = r < 2 ? -1 : 1;
      g.strokeStyle = '#22272B';
      g.lineWidth = 0.1;
      g.beginPath();
      g.moveTo(su * 0.3, sv * 0.12);
      g.lineTo(su * ROTOR_U, sv * ROTOR_V);
      g.stroke();
      g.strokeStyle = 'rgba(241,243,244,0.18)';
      g.lineWidth = hair;
      g.stroke();
      g.fillStyle = '#2A3035';
      g.beginPath();
      g.arc(su * ROTOR_U, sv * ROTOR_V, 0.07, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = c.rgba(0.9);
      g.lineWidth = hair;
      g.stroke();
    }
    // Hull: elongated hexagon, two matte tones (upper facet lighter), outlined in the drone colour.
    g.beginPath();
    g.moveTo(-0.5, 0);
    g.lineTo(-0.3, -0.28);
    g.lineTo(0.3, -0.28);
    g.lineTo(0.5, 0);
    g.lineTo(0.3, 0.28);
    g.lineTo(-0.3, 0.28);
    g.closePath();
    g.fillStyle = '#1A1E21';
    g.fill();
    g.save();
    g.clip();
    g.fillStyle = '#262B30';
    g.fillRect(-0.6, -0.4, 1.2, 0.4);
    g.restore();
    g.strokeStyle = c.rgba(1);
    g.lineWidth = hair * 1.4;
    g.stroke();
    // Panel lines.
    g.strokeStyle = '#3A4248';
    g.lineWidth = hair;
    g.beginPath();
    g.moveTo(-0.5, 0);
    g.lineTo(-0.26, 0);
    g.moveTo(0.26, 0);
    g.lineTo(0.5, 0);
    g.moveTo(-0.18, 0.22);
    g.lineTo(0.18, 0.22);
    g.stroke();
    // Sensor housing: dark disc with a hairline ring in the drone colour.
    g.beginPath();
    g.arc(0, 0, 0.17, 0, Math.PI * 2);
    g.fillStyle = '#0D0F11';
    g.fill();
    g.strokeStyle = c.rgba(0.85);
    g.lineWidth = hair;
    g.stroke();
    g.beginPath();
    g.arc(0, 0, 0.12, 0, Math.PI * 2);
    g.strokeStyle = '#3A4248';
    g.stroke();
    slot[c.id] = s;
    return s;
  }

  private rotorSprite(): HTMLCanvasElement {
    if (this.rotor) return this.rotor;
    const s = this.create(ROTOR_W, ROTOR_H);
    this.created++;
    const g = get2d(s);
    g.translate(ROTOR_W / 2, ROTOR_H / 2);
    // A faint disc with a crisp rim and two blade lines (line art, no blur).
    g.beginPath();
    g.ellipse(0, 0, ROTOR_W / 2 - 1.5, ROTOR_H / 2 - 1.5, 0, 0, Math.PI * 2);
    g.fillStyle = 'rgba(201,208,212,0.1)';
    g.fill();
    g.strokeStyle = 'rgba(201,208,212,0.55)';
    g.lineWidth = 1.5;
    g.stroke();
    g.strokeStyle = 'rgba(201,208,212,0.35)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(-ROTOR_W * 0.42, -ROTOR_H * 0.12);
    g.lineTo(ROTOR_W * 0.42, ROTOR_H * 0.12);
    g.moveTo(-ROTOR_W * 0.3, ROTOR_H * 0.3);
    g.lineTo(ROTOR_W * 0.3, -ROTOR_H * 0.3);
    g.stroke();
    this.rotor = s;
    return s;
  }

  /** Off-screen pointer: a small dark round panel with a line chevron in the colour. */
  private chevron(c: ColorEntry): HTMLCanvasElement {
    let s = this.chevrons[c.id];
    if (s) return s;
    s = this.create(CHEVRON, CHEVRON);
    this.created++;
    const g = get2d(s);
    const h = CHEVRON / 2;
    g.translate(h, h);
    g.beginPath();
    g.arc(0, 0, h - 2, 0, Math.PI * 2);
    g.fillStyle = PANEL_BG;
    g.fill();
    g.strokeStyle = PANEL_LINE;
    g.lineWidth = 1.5;
    g.stroke();
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(-h * 0.22, -h * 0.42);
    g.lineTo(h * 0.3, 0);
    g.lineTo(-h * 0.22, h * 0.42);
    g.strokeStyle = c.rgba(1);
    g.lineWidth = 3;
    g.stroke();
    this.chevrons[c.id] = s;
    return s;
  }
}
