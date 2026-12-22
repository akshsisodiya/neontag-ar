// Bonus target drawing (SPEC §6, ADR-0034): the local player's bonus target is a faceted octahedral crystal — Graphite
// (#57): matte graphite facets with crisp sand edges, line-art, no glow — and a thin countdown ring; it is told apart
// from the practice drones by shape (no rotors), not only by colour. A bonus shield is a hairline hex shell over the
// body.
//
// Subtle by design: no strobing, a slow 1 Hz ring pulse only in the last 3 s (reduced motion: a static colour step
// instead), no shadowBlur. Everything with gradients or paths is baked once, lazily, at the first spawn / shield, at
// the resolution the screen needs (device px, canvas DPR <= 2) so the crystal and the shell are never stretched
// much: 4 rotation frames + 1 grey fizzle frame cropped to the crystal (hull BONUS_HULL_CSS x DPR px wide), a hex
// shell of HEX_SHELL_CSS x DPR px and a 64 px pointer: about 3.8 MB at DPR 2, 1 MB at DPR 1.
// Per frame the crystal is 2 cross-faded drawImage calls and the ring one arc stroke (no allocation).

import type { BonusVisual, ScreenPointer } from '../types';
import type { CanvasFactory } from './canvas';
import { get2d } from './canvas';
import { clamp01, easeOutBack } from './easing';

/** Rotation frames over a quarter turn (the octahedron repeats every 90°; cross-faded while it spins). */
export const BONUS_FRAMES = 4;
/**
 * Hull width (CSS px) the crystal sprites are baked for: the screen-mode maximum, and above the usual world-mode size
 * (a 0.22 m crystal 3-4 m away is about 75-100 px). Larger (near / scoped) targets are upscaled at most 1.6x.
 */
export const BONUS_HULL_CSS = 140;
/** Hex shell width (CSS px) it is baked for: about a body's shell (1.2 x 2 x body scale) at mid range. */
export const HEX_SHELL_CSS = 256;
export const BONUS_CHEVRON = 64;
/** Crystal sprite span in hull widths: 1 hull width wide and 1.44 tall plus the outline (cropped, not square). */
export const BONUS_SPAN_X = 1.15;
export const BONUS_SPAN_Y = 1.55;

/** Device-px scale the sprites are baked for: the canvas DPR, 1..2. */
function bakeScale(dpr: number): number {
  return Number.isFinite(dpr) ? Math.min(2, Math.max(1, dpr)) : 1;
}

/** Crystal sprite size (device px) for a canvas DPR. */
export function crystalSpriteSize(dpr: number): { w: number; h: number; hull: number } {
  const hull = Math.ceil(BONUS_HULL_CSS * bakeScale(dpr));
  return { w: Math.ceil(hull * BONUS_SPAN_X), h: Math.ceil(hull * BONUS_SPAN_Y), hull };
}

/** Hex shell sprite size (device px, square) for a canvas DPR. */
export function hexShellSize(dpr: number): number {
  return Math.ceil(HEX_SHELL_CSS * bakeScale(dpr));
}
/** The countdown ring pulses during the last part of the life (ms at the default 10 s life → 3 s). */
export const RING_PULSE_FROM = 0.3;

/** Bonus colour (sand, = the Nova Cannon accent) and its lighter late-countdown step (reduced motion). */
export const BONUS_GOLD = '#E2C48F';
const BONUS_LIGHT = '#EFDDBA';
/** Bonus shield tone (historically "pearl"): the one accent, as on the nameplate's shield bar. */
export const PEARL = '#8FD3CA';

const QUARTER = Math.PI / 2;

/** Fractional frame position (0 .. BONUS_FRAMES) for a spin angle (radians): floor = frame, rest = cross-fade. */
export function spinPosition(spin: number): number {
  const q = Number.isFinite(spin) ? spin : 0;
  return ((((q % QUARTER) + QUARTER) % QUARTER) / QUARTER) * BONUS_FRAMES;
}

/** Countdown ring alpha: 60 %, pulsing 40-80 % at 1 Hz in the last 30 % (reduced motion: steady 80 %). */
export function ringAlpha(life: number, t: number, reducedMotion: boolean): number {
  if (life > RING_PULSE_FROM) return 0.6;
  if (reducedMotion) return 0.8;
  return 0.6 + 0.2 * Math.sin(t * Math.PI * 2);
}

export class BonusRenderer {
  private frames: HTMLCanvasElement[] = [];
  private grey: HTMLCanvasElement | null = null;
  private shell: HTMLCanvasElement | null = null;
  private chevron: HTMLCanvasElement | null = null;
  /** DPR the crystal / shell sprites were baked for (a different DPR rebakes them). */
  private crystalDpr = 0;
  private shellDpr = 0;
  /** Sprites created so far (tests check the cache and the memory budget). */
  created = 0;
  /** Bytes of canvas memory held by the baked sprites (RGBA). */
  bytes = 0;

  constructor(private readonly create: CanvasFactory) {}

  /** Bakes the crystal sprites for the canvas DPR (on the first spawn; draw() calls it too). */
  ensureCrystal(dpr: number): void {
    const k = bakeScale(dpr);
    if (this.frames.length > 0 && this.crystalDpr === k) return;
    if (this.frames.length > 0) this.dropCrystal();
    this.crystalDpr = k;
    for (let i = 0; i < BONUS_FRAMES; i++) this.frames.push(this.bakeCrystal((i / BONUS_FRAMES) * QUARTER, false, k));
    this.grey = this.bakeCrystal(0, true, k);
    this.chevron = this.bakeChevron();
  }

  /**
   * Draws the bonus target. The context transform must be (dpr, 0, 0, dpr, ox, oy) and is restored to it.
   * `t` = seconds (ring pulse).
   */
  draw(ctx: CanvasRenderingContext2D, b: BonusVisual, t: number, dpr: number, ox: number, oy: number, reducedMotion: boolean): void {
    if (!b.active || !(b.size > 0)) return;
    this.ensureCrystal(dpr);
    const warp = clamp01(b.warp);
    const fizz = b.state === 'fizzle' ? clamp01(b.fizzle) : 0;
    const grow = (warp >= 1 ? 1 : Math.max(0.02, easeOutBack(warp))) * (1 - 0.7 * fizz);
    const alpha = (warp >= 1 ? 1 : 0.3 + 0.7 * warp) * (1 - fizz);
    if (alpha <= 0.01) return;
    const s = b.size * grow;
    const sx = s * BONUS_SPAN_X;
    const sy = s * BONUS_SPAN_Y;
    const k = dpr;
    ctx.setTransform(k, 0, 0, k, k * b.x + ox, k * b.y + oy);
    ctx.globalCompositeOperation = 'source-over';

    if (fizz > 0) {
      ctx.globalAlpha = alpha;
      ctx.drawImage(this.grey!, -sx / 2, -sy / 2, sx, sy);
    } else {
      const pos = spinPosition(reducedMotion ? 0 : b.spin);
      const frame = Math.floor(pos) % BONUS_FRAMES;
      const mix = pos - Math.floor(pos);
      const a = this.frames[frame];
      const c = this.frames[(frame + 1) % BONUS_FRAMES];
      ctx.globalAlpha = alpha;
      ctx.drawImage(a, -sx / 2, -sy / 2, sx, sy);
      if (mix > 0.01) {
        ctx.globalAlpha = alpha * mix;
        ctx.drawImage(c, -sx / 2, -sy / 2, sx, sy);
      }
      // Countdown ring: one thin arc, clockwise from the top, shrinking as the life runs out.
      const life = clamp01(b.life);
      if (life > 0 && warp >= 1) {
        const r = s * 0.95;
        const late = life <= RING_PULSE_FROM;
        // Aimed / claiming: the ring firms up (no halo).
        const firm = b.state === 'claiming' ? 0.3 : b.aimed ? 0.15 : 0;
        ctx.globalAlpha = alpha * Math.min(1, ringAlpha(life, t, reducedMotion) + firm);
        ctx.strokeStyle = late && reducedMotion ? BONUS_LIGHT : BONUS_GOLD;
        ctx.lineWidth = b.aimed || b.state === 'claiming' ? 1.5 : 1;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 0, r, -QUARTER, -QUARTER + life * Math.PI * 2);
        ctx.stroke();
        ctx.lineCap = 'butt';
      }
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(dpr, 0, 0, dpr, ox, oy);
  }

  /** Sand chevron on a small dark panel at the screen edge pointing at an off-screen bonus target, with its life as a progress arc. */
  drawPointer(ctx: CanvasRenderingContext2D, p: ScreenPointer, t: number, dpr: number, ox: number, oy: number, reducedMotion: boolean): void {
    if (!p.active) return;
    this.ensureCrystal(dpr);
    const size = 30;
    const breathe = reducedMotion ? 1 : 0.85 + 0.15 * Math.sin(t * 3);
    const cos = Math.cos(p.angle) * dpr;
    const sin = Math.sin(p.angle) * dpr;
    ctx.setTransform(cos, sin, -sin, cos, dpr * p.x + ox, dpr * p.y + oy);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = clamp01(p.alpha) * (0.8 + 0.2 * breathe);
    ctx.drawImage(this.chevron!, -size / 2, -size / 2, size, size);
    const prog = clamp01(p.progress ?? 1);
    if (prog > 0) {
      ctx.setTransform(dpr, 0, 0, dpr, dpr * p.x + ox, dpr * p.y + oy);
      ctx.strokeStyle = BONUS_GOLD;
      ctx.globalAlpha = clamp01(p.alpha) * 0.8;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, size * 0.6, -QUARTER, -QUARTER + prog * Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(dpr, 0, 0, dpr, ox, oy);
  }

  /** Hairline hex-pattern shell in the shield tone, baked on the first shield for the canvas DPR (HEX_SHELL_CSS x DPR px). */
  hexShell(dpr = 1): HTMLCanvasElement {
    const k = bakeScale(dpr);
    if (this.shell && this.shellDpr === k) return this.shell;
    if (this.shell) this.bytes -= this.shell.width * this.shell.height * 4;
    this.shellDpr = k;
    const n = hexShellSize(k);
    const lw = n / 256; // line widths are given for a 256 px shell
    const c = this.make(n, n);
    const g = get2d(c);
    const cx = n / 2;
    const cy = n / 2;
    const rx = n * 0.46;
    const ry = n * 0.47;
    // A very faint flat fill (matte, no fresnel glow).
    g.save();
    g.beginPath();
    g.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    g.fillStyle = 'rgba(143,211,202,0.06)';
    g.fill();
    g.clip();
    // Hex grid hairlines.
    g.strokeStyle = 'rgba(143,211,202,0.32)';
    g.lineWidth = 1 * lw;
    const R = n / 14;
    const w = Math.sqrt(3) * R;
    for (let row = -1; row * 1.5 * R < n + R; row++) {
      for (let col = -1; col * w < n + w; col++) {
        const x = col * w + (row % 2 === 0 ? 0 : w / 2);
        const y = row * 1.5 * R;
        g.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = Math.PI / 6 + (k * Math.PI) / 3;
          const px = x + Math.cos(a) * R;
          const py = y + Math.sin(a) * R;
          if (k === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
        g.closePath();
        g.stroke();
      }
    }
    g.restore();
    // Rim.
    g.beginPath();
    g.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    g.strokeStyle = 'rgba(143,211,202,0.9)';
    g.lineWidth = 1.5 * lw;
    g.stroke();
    this.shell = c;
    return c;
  }

  clear(): void {
    this.frames = [];
    this.grey = null;
    this.shell = null;
    this.chevron = null;
    this.crystalDpr = 0;
    this.shellDpr = 0;
    this.bytes = 0;
  }

  /** Forgets the crystal sprites (rebaked for another DPR); the shell stays. */
  private dropCrystal(): void {
    for (const f of this.frames) this.bytes -= f.width * f.height * 4;
    if (this.grey) this.bytes -= this.grey.width * this.grey.height * 4;
    if (this.chevron) this.bytes -= this.chevron.width * this.chevron.height * 4;
    this.frames = [];
    this.grey = null;
    this.chevron = null;
  }

  // ---------------------------------------------------------------------------------------------------------
  // Baking (once)
  // ---------------------------------------------------------------------------------------------------------

  private make(w: number, h: number): HTMLCanvasElement {
    this.created++;
    this.bytes += w * h * 4;
    return this.create(w, h);
  }

  /** One frame of the octahedron at rotation `rot` about the vertical axis. */
  private bakeCrystal(rot: number, grey: boolean, dpr: number): HTMLCanvasElement {
    const size = crystalSpriteSize(dpr);
    const c = this.make(size.w, size.h);
    const g = get2d(c);
    const px = size.hull; // sprite px per hull width
    g.translate(size.w / 2, size.h / 2);
    g.scale(px, px);
    g.lineJoin = 'round';
    const R = 0.5; // equator radius
    const H = 0.72; // half height
    const tilt = 0.32; // view from slightly above: the equator is an ellipse
    // Equator vertices: x, screen y, depth.
    const ex = [0, 0, 0, 0];
    const ey = [0, 0, 0, 0];
    const ez = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      const a = rot + (k * Math.PI) / 2 + Math.PI / 4;
      ex[k] = Math.cos(a) * R;
      ez[k] = Math.sin(a);
      ey[k] = ez[k] * R * tilt;
    }
    const topY = -H;
    const botY = H * 0.92;
    // Silhouette: a soft dark underlay so the line art reads on bright camera images.
    let minX = 0;
    let maxX = 0;
    let li = 0;
    let ri = 0;
    for (let k = 0; k < 4; k++) {
      if (ex[k] < minX) {
        minX = ex[k];
        li = k;
      }
      if (ex[k] > maxX) {
        maxX = ex[k];
        ri = k;
      }
    }
    const hair = 1.25 / px; // ~1.25 sprite px
    g.beginPath();
    g.moveTo(0, topY);
    g.lineTo(ex[ri], ey[ri]);
    g.lineTo(0, botY);
    g.lineTo(ex[li], ey[li]);
    g.closePath();
    g.strokeStyle = 'rgba(12,14,16,0.6)';
    g.lineWidth = hair * 4;
    g.stroke();
    // Faces: upper and lower triangle per equator edge; back faces first (unseen, only their edges show through
    // faintly), then the front ones in two matte graphite tones by the light, with crisp edges.
    const light = { x: -0.45, y: -0.75, z: 0.5 };
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 0; k < 4; k++) {
        const j = (k + 1) % 4;
        const midZ = (ez[k] + ez[j]) / 2;
        const front = midZ > 0;
        if ((pass === 0) === front) continue;
        for (let half = 0; half < 2; half++) {
          const apexY = half === 0 ? topY : botY;
          const mx = (Math.cos(rot + (k * Math.PI) / 2 + Math.PI / 4) + Math.cos(rot + (j * Math.PI) / 2 + Math.PI / 4)) / 2;
          const ny = half === 0 ? -0.55 : 0.55;
          const len = Math.hypot(mx, ny, midZ) || 1;
          const shade = 0.5 + 0.5 * ((mx * light.x + ny * light.y + midZ * light.z) / len);
          g.beginPath();
          g.moveTo(0, apexY);
          g.lineTo(ex[k], ey[k]);
          g.lineTo(ex[j], ey[j]);
          g.closePath();
          if (front) {
            const v = Math.round(26 + 34 * shade);
            g.fillStyle = grey ? `rgb(${v},${v},${v + 2})` : `rgb(${v + 4},${v + 2},${v - 2})`;
            g.fill();
            g.strokeStyle = grey ? 'rgba(154,163,170,0.8)' : `rgba(226,196,143,${(0.7 + 0.3 * shade).toFixed(3)})`;
            g.lineWidth = hair;
            g.stroke();
          } else {
            g.strokeStyle = grey ? 'rgba(154,163,170,0.25)' : 'rgba(226,196,143,0.28)';
            g.lineWidth = hair;
            g.stroke();
          }
        }
      }
    }
    // One small sand facet mark on the upper-left face (the crystal's "accent detail").
    if (!grey) {
      g.beginPath();
      g.arc(-0.1, -0.3, 0.035, 0, Math.PI * 2);
      g.fillStyle = BONUS_GOLD;
      g.fill();
    }
    return c;
  }

  private bakeChevron(): HTMLCanvasElement {
    const n = BONUS_CHEVRON;
    const c = this.make(n, n);
    const g = get2d(c);
    g.translate(n / 2, n / 2);
    // Dark round panel with a hairline border (the progress arc is drawn around it per frame).
    g.beginPath();
    g.arc(0, 0, n * 0.4, 0, Math.PI * 2);
    g.fillStyle = 'rgba(12,14,16,0.72)';
    g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.12)';
    g.lineWidth = 2;
    g.stroke();
    g.lineJoin = 'round';
    g.lineCap = 'round';
    // A slim line chevron pointing along +x, with a small diamond (the bonus glyph) behind it.
    g.beginPath();
    g.moveTo(-n * 0.02, -n * 0.17);
    g.lineTo(n * 0.17, 0);
    g.lineTo(-n * 0.02, n * 0.17);
    g.strokeStyle = BONUS_GOLD;
    g.lineWidth = n * 0.05;
    g.stroke();
    g.beginPath();
    g.moveTo(-n * 0.18, -n * 0.08);
    g.lineTo(-n * 0.1, 0);
    g.lineTo(-n * 0.18, n * 0.08);
    g.lineTo(-n * 0.26, 0);
    g.closePath();
    g.lineWidth = n * 0.035;
    g.stroke();
    return c;
  }
}
