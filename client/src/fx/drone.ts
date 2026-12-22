// Practice drone drawing (SPEC §6, ADR-0031): a hovering drone in the Graphite look (#57) — matte graphite hull
// with a crisp outline in the drone colour, line-art arms and rotor discs, a small sensor eye — and the
// edge-of-screen chevrons that point at drones outside the view. No glow.
//
// Everything with paths is drawn ONCE per colour into small offscreen sprites; per frame a drone is 5 drawImage
// calls positioned with setTransform numbers plus one small arc (no shadowBlur, no gradients, no allocation).

import type { RenderTarget, ScreenPointer } from '../types';
import type { CanvasFactory } from './canvas';
import { get2d } from './canvas';
import type { ColorEntry, ColorTable } from './color';
import { clamp01, easeOutBack } from './easing';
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

type Slot = Array<HTMLCanvasElement | undefined>;

export class DroneRenderer {
  private readonly hulls: Slot = [];
  private readonly hullsLarge: Slot = [];
  private readonly chevrons: Slot = [];
  private rotor: HTMLCanvasElement | undefined;
  private readonly lock: ColorEntry;
  /** Sprites created so far (tests check the cache). */
  created = 0;

  constructor(
    private readonly create: CanvasFactory,
    private readonly colors: ColorTable,
  ) {
    this.lock = colors.get(LOCK_COLOR);
  }

  /**
   * Draws every target that is a drone. The context's current transform must be (dpr, 0, 0, dpr, ox, oy): it is
   * restored to that on return.
   */
  draw(ctx: CanvasRenderingContext2D, targets: readonly RenderTarget[], now: number, dpr: number, ox: number, oy: number): void {
    const t = now / 1000;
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
      const cos = Math.cos(dv.bank);
      const sin = Math.sin(dv.bank);
      const cx = b.origin.x;
      const cy = b.origin.y;
      // Unit transform: 1 unit = 1 hull width, rotated by the bank, centred on the drone.
      const k = dpr * s;
      const ex = dpr * cx + ox;
      const ey = dpr * cy + oy;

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
      ctx.arc(0, 0, tg.aimed ? 0.085 : 0.065, 0, Math.PI * 2);
      ctx.fillStyle = (tg.aimed ? this.lock : col).css;
      ctx.fill();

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

  clear(): void {
    this.hulls.length = 0;
    this.hullsLarge.length = 0;
    this.chevrons.length = 0;
    this.rotor = undefined;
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
