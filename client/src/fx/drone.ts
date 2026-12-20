// Practice drone drawing (SPEC §6, ADR-0031): a hovering combat drone (dark hull, neon edge strips, glowing core,
// four blurred rotors) and the edge-of-screen chevrons that point at drones outside the view.
//
// Everything with gradients or paths is drawn ONCE per colour into small offscreen sprites; per frame a drone is
// ~7 drawImage calls positioned with setTransform numbers (no shadowBlur, no gradients, no allocation).

import type { RenderTarget, ScreenPointer } from '../types';
import type { CanvasFactory } from './canvas';
import { get2d } from './canvas';
import type { ColorEntry, ColorTable } from './color';
import { clamp01, easeOutBack } from './easing';
import type { SpriteCache } from './sprites';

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
const LOCK_COLOR = '#FF3B5C';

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
    private readonly sprites: SpriteCache,
  ) {
    this.lock = colors.get(LOCK_COLOR);
  }

  /**
   * Draws every target that is a drone. The context's current transform must be (dpr, 0, 0, dpr, ox, oy): it is
   * restored to that on return.
   */
  draw(ctx: CanvasRenderingContext2D, targets: readonly RenderTarget[], now: number, dpr: number, ox: number, oy: number): void {
    const t = now / 1000;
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

      // Engine glow under the hull.
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = alpha * (0.45 + 0.15 * Math.sin(t * 9 + i));
      ctx.setTransform(k, 0, 0, k, ex, ey);
      const glow = this.sprites.glow(col);
      ctx.drawImage(glow, -0.9, -0.55, 1.8, 1.4);

      // Hull.
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = alpha;
      ctx.setTransform(k * cos, k * sin, -k * sin, k * cos, ex, ey);
      const half = DRONE_SPAN / 2;
      ctx.drawImage(this.hull(col, k * DRONE_SPAN > DRONE_LARGE_FROM), -half, -half, DRONE_SPAN, DRONE_SPAN);

      // Rotor blur discs at the arm tips (flicker with the spin).
      const rotor = this.rotorSprite();
      ctx.globalCompositeOperation = 'lighter';
      for (let r = 0; r < 4; r++) {
        const su = r === 0 || r === 3 ? -1 : 1;
        const sv = r < 2 ? -1 : 1;
        ctx.globalAlpha = alpha * (0.5 + 0.3 * Math.sin(t * 47 + r * 1.9));
        ctx.drawImage(rotor, su * ROTOR_U - 0.24, sv * ROTOR_V - 0.075, 0.48, 0.15);
      }

      // Core glow (red-tinted while the crosshair locks onto it).
      ctx.setTransform(k, 0, 0, k, ex, ey);
      ctx.globalAlpha = alpha * (0.75 + 0.25 * Math.sin(t * 6 + i * 2));
      ctx.drawImage(this.sprites.glow(tg.aimed ? this.lock : col), -0.36, -0.36, 0.72, 0.72);

      // Warp-in ring.
      if (warp < 1) {
        const rr = 0.6 + 1.4 * warp;
        ctx.globalAlpha = (1 - warp) * clamp01(tg.alpha);
        ctx.drawImage(this.sprites.ring(col), -rr, -rr, rr * 2, rr * 2);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.setTransform(dpr, 0, 0, dpr, ox, oy);
  }

  /** Edge chevrons for off-screen drones. Same transform contract as draw(). */
  drawPointers(ctx: CanvasRenderingContext2D, pointers: readonly ScreenPointer[], now: number, dpr: number, ox: number, oy: number): void {
    const t = now / 1000;
    for (let i = 0; i < pointers.length; i++) {
      const p = pointers[i];
      if (!p.active || p.kind === 'bonus') continue; // bonus pointers: BonusRenderer
      const col = this.colors.get(p.color);
      const pulse = 0.75 + 0.25 * Math.sin(t * 5 + i);
      const size = 30 * (0.9 + 0.1 * pulse);
      const cos = Math.cos(p.angle) * dpr;
      const sin = Math.sin(p.angle) * dpr;
      ctx.setTransform(cos, sin, -sin, cos, dpr * p.x + ox, dpr * p.y + oy);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = clamp01(p.alpha) * 0.55 * pulse;
      ctx.drawImage(this.sprites.glow(col), -size * 0.9, -size * 0.9, size * 1.8, size * 1.8);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = clamp01(p.alpha) * (0.7 + 0.3 * pulse);
      ctx.drawImage(this.chevron(col), -size / 2, -size / 2, size, size);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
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
    g.translate(size / 2, size / 2);
    g.scale(px, px);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    // Rotor arms.
    for (let r = 0; r < 4; r++) {
      const su = r === 0 || r === 3 ? -1 : 1;
      const sv = r < 2 ? -1 : 1;
      g.strokeStyle = '#1B1F27';
      g.lineWidth = 0.13;
      g.beginPath();
      g.moveTo(su * 0.3, sv * 0.12);
      g.lineTo(su * ROTOR_U, sv * ROTOR_V);
      g.stroke();
      g.strokeStyle = c.rgba(0.85);
      g.lineWidth = 0.025;
      g.beginPath();
      g.moveTo(su * 0.34, sv * 0.13);
      g.lineTo(su * (ROTOR_U - 0.06), sv * (ROTOR_V - 0.025));
      g.stroke();
      // Motor hub.
      g.fillStyle = '#2A303B';
      g.beginPath();
      g.arc(su * ROTOR_U, sv * ROTOR_V, 0.075, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = c.rgba(0.9);
      g.lineWidth = 0.02;
      g.stroke();
    }
    // Hull: elongated hexagon, gunmetal gradient.
    const hullGrad = g.createLinearGradient(0, -0.3, 0, 0.3);
    hullGrad.addColorStop(0, '#4A5262');
    hullGrad.addColorStop(0.45, '#252A34');
    hullGrad.addColorStop(1, '#0E1117');
    g.fillStyle = hullGrad;
    g.beginPath();
    g.moveTo(-0.5, 0);
    g.lineTo(-0.3, -0.28);
    g.lineTo(0.3, -0.28);
    g.lineTo(0.5, 0);
    g.lineTo(0.3, 0.28);
    g.lineTo(-0.3, 0.28);
    g.closePath();
    g.fill();
    g.strokeStyle = c.rgba(1);
    g.lineWidth = 0.03;
    g.stroke();
    // Neon edge strips.
    g.strokeStyle = c.hotRgba(0.9);
    g.lineWidth = 0.022;
    g.beginPath();
    g.moveTo(-0.44, -0.04);
    g.lineTo(-0.28, -0.22);
    g.moveTo(0.44, -0.04);
    g.lineTo(0.28, -0.22);
    g.moveTo(-0.2, 0.22);
    g.lineTo(0.2, 0.22);
    g.stroke();
    // Eye ring + core.
    const eye = g.createRadialGradient(0, 0, 0, 0, 0, 0.2);
    eye.addColorStop(0, '#FFFFFF');
    eye.addColorStop(0.3, c.hotRgba(1));
    eye.addColorStop(0.65, c.rgba(0.9));
    eye.addColorStop(1, 'rgba(10,12,16,1)');
    g.fillStyle = eye;
    g.beginPath();
    g.arc(0, 0, 0.19, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = 'rgba(230,240,255,0.85)';
    g.lineWidth = 0.02;
    g.beginPath();
    g.arc(0, 0, 0.215, 0, Math.PI * 2);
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
    g.scale(ROTOR_W / 2, ROTOR_H / 2);
    const grad = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    grad.addColorStop(0, 'rgba(255,255,255,0.55)');
    grad.addColorStop(0.6, 'rgba(200,215,235,0.28)');
    grad.addColorStop(0.92, 'rgba(220,230,245,0.42)');
    grad.addColorStop(1, 'rgba(220,230,245,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(0, 0, 1, 0, Math.PI * 2);
    g.fill();
    // Blade streaks.
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.lineWidth = 0.05;
    for (let k = 0; k < 3; k++) {
      const a = (k * Math.PI) / 3;
      g.beginPath();
      g.moveTo(-Math.cos(a) * 0.95, -Math.sin(a) * 0.95);
      g.lineTo(Math.cos(a) * 0.95, Math.sin(a) * 0.95);
      g.stroke();
    }
    this.rotor = s;
    return s;
  }

  private chevron(c: ColorEntry): HTMLCanvasElement {
    let s = this.chevrons[c.id];
    if (s) return s;
    s = this.create(CHEVRON, CHEVRON);
    this.created++;
    const g = get2d(s);
    const h = CHEVRON / 2;
    g.translate(h, h);
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(h * 0.8, 0);
    g.lineTo(-h * 0.5, -h * 0.7);
    g.lineTo(-h * 0.15, 0);
    g.lineTo(-h * 0.5, h * 0.7);
    g.closePath();
    g.fillStyle = c.rgba(0.95);
    g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.9)';
    g.lineWidth = 2.5;
    g.stroke();
    this.chevrons[c.id] = s;
    return s;
  }
}
