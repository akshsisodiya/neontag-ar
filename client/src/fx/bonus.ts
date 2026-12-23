// Bonus target drawing (SPEC §6, ADR-0034): the local player's bonus target is a cut sand-gold crystal in a slim
// graphite cradle (assets/blender/models/crystal.py, #66) and a thin countdown ring, with a "BONUS" tag
// beside the ring while it is aimed at; it is told apart from the
// practice drones by shape (no rotors), not only by colour.
// (The shields are in shield.ts.)
//
// Subtle by design: no strobing, a slow 1 Hz ring pulse only in the last 3 s (reduced motion: a static colour step
// instead), no shadowBlur. The crystal repeats every 60 degrees: its rendered frames are one sixth of a turn, drawn as two
// cross-faded pictures plus the still cradle, straight from the decoded images (half-size copies for small targets).
// The pointer is baked once, lazily.
//
// Until the pictures are decoded (or when one is missing) the crystal is drawn as line art: BONUS_FRAMES rotation
// frames + 1 grey one, baked at the first spawn. Per frame nothing is allocated.

import type { BonusVisual, ScreenPointer } from '../types';
import type { CanvasFactory } from './canvas';
import { freeCanvas, get2d, roundRectPath } from './canvas';
import { clamp01, easeOutBack } from './easing';
import type { GfxSheet, GfxStore } from './gfx';
import { drawGfxSheet, gfxSheet } from './gfx';
import { PANEL_BG, PANEL_LINE, WARN } from './palette';
import { makeStyle, TextCache } from './text';

/** Line-art fallback: rotation frames over a quarter turn (the octahedron repeats every 90°; cross-faded while it spins). */
export const BONUS_FRAMES = 4;
/**
 * Hull width (CSS px) the crystal sprites are baked for: the screen-mode maximum, and above the usual world-mode size
 * (a 0.22 m crystal 3-4 m away is about 75-100 px). Larger (near / scoped) targets are upscaled at most 1.6x.
 */
export const BONUS_HULL_CSS = 140;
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

/** The countdown ring pulses during the last part of the life (ms at the default 10 s life → 3 s). */
export const RING_PULSE_FROM = 0.3;

/** Bonus colour (sand, = the Nova Cannon accent) and its lighter late-countdown step (reduced motion). */
export const BONUS_GOLD = '#E2C48F';
const BONUS_LIGHT = '#EFDDBA';
const RING_UNDER = 'rgba(12,14,16,0.7)';
/** Bonus shield tone (historically "pearl"): the one accent, as on the nameplate's shield bar. */
export const PEARL = '#8FD3CA';

const QUARTER = Math.PI / 2;
const SIXTH = Math.PI / 3;
/** Target width (device px) above which the full-size pictures are used; below, copies at half size (no shimmer). */
export const CRYSTAL_FULL_FROM = 130;

/** Radius of the countdown ring in hull widths; it encloses crystal and cradle. */
export const RING_R = 0.95;
/** The "BONUS" tag of an aimed target (CSS px): height, gap to the ring, and how far down the panels at the top reach. */
export const TAG_H = 18;
const TAG_GAP = 7;
const TAG_TOP = 72;
const TAG_KEEP = 6;
const TAG_EDGE = 12;

export type TagPlace = 'above' | 'left' | 'right' | 'corner';
const DIAGONAL = Math.SQRT1_2;

/**
 * Where the tag goes, clear of crystal, cradle and ring (`r` = ring radius, `w` = tag width): above the ring; beside it
 * when the match timer is there or the target is too large. `scoped`: at its upper right, off both lines of the reticle,
 * if there is room. `was` = the previous place, kept while it still fits
 * (nearly), so the tag does not jump to and fro. Writes the tag's centre to `out`.
 */
export function placeBonusTag(x: number, y: number, r: number, w: number, screenW: number, screenH: number, was: TagPlace, out: { x: number; y: number }, scoped = false): TagPlace {
  const top = y - r - TAG_GAP - TAG_H / 2;
  const slack = (p: TagPlace): number => (p === was ? TAG_KEEP : 0);
  const side = r + TAG_GAP + w / 2;
  const diag = (r + TAG_GAP) * DIAGONAL;
  let place: TagPlace;
  if (scoped && y - diag - TAG_H + slack('corner') >= TAG_TOP && x + diag + w <= screenW - TAG_EDGE) place = 'corner';
  else if (top - TAG_H / 2 + slack('above') >= TAG_TOP) place = 'above';
  else if (x - side - w / 2 + slack('left') >= TAG_EDGE && was !== 'right') place = 'left';
  else if (x + side + w / 2 + slack('right') <= screenW - TAG_EDGE) place = 'right';
  else if (x - side - w / 2 >= TAG_EDGE) place = 'left';
  else place = 'above';
  const cx = place === 'corner' ? x + diag + w / 2 : place === 'above' ? x : place === 'left' ? x - side : x + side;
  const cy = place === 'corner' ? y - diag - TAG_H / 2 : place === 'above' ? top : y;
  // A target that fills the screen: the tag stays readable on it.
  out.x = Math.max(TAG_EDGE + w / 2, Math.min(screenW - TAG_EDGE - w / 2, cx));
  out.y = Math.max(TAG_TOP - TAG_KEEP + TAG_H / 2, Math.min(screenH - TAG_EDGE - TAG_H / 2, cy));
  return place;
}

/** The rendered crystal in one size. */
interface CrystalSet {
  cradle: GfxSheet;
  spin: GfxSheet;
}

/** Fractional frame (0 .. count) of the rendered crystal, which repeats every 60 degrees. */
export function crystalFrame(spin: number, count: number): number {
  const q = Number.isFinite(spin) ? spin : 0;
  const pos = ((((q % SIXTH) + SIXTH) % SIXTH) / SIXTH) * count;
  return pos < count ? pos : 0;
}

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
  private chevron: HTMLCanvasElement | null = null;
  /** DPR the line-art crystal was baked for (a different DPR rebakes it). */
  private crystalDpr = 0;
  private full: CrystalSet | null = null;
  private half: CrystalSet | null = null;
  private seen = -1;
  /** Grey picture of the frame a target expired on (one canvas, repainted per target). */
  private ash: HTMLCanvasElement | null = null;
  private ashFrame = -1;
  /** The tag as one picture (panel + text), painted when a target is first aimed at. */
  private tag: { img: HTMLCanvasElement; w: number; dpr: number } | null = null;
  private tagPlace: TagPlace = 'above';
  private readonly tagAt = { x: 0, y: 0 };
  /** Sprites created so far (tests check the cache and the memory budget). */
  created = 0;
  /** Bytes of canvas memory held by the baked sprites (RGBA). */
  bytes = 0;

  constructor(
    private readonly create: CanvasFactory,
    private readonly gfx: GfxStore | null = null,
  ) {}

  /** Bakes the crystal sprites for the canvas DPR (on the first spawn; draw() calls it too). */
  ensureCrystal(dpr: number): void {
    const k = bakeScale(dpr);
    if (this.frames.length > 0 && this.crystalDpr === k) return;
    if (this.frames.length > 0) this.dropCrystal();
    this.crystalDpr = k;
    for (let i = 0; i < BONUS_FRAMES; i++) this.frames.push(this.bakeCrystal((i / BONUS_FRAMES) * QUARTER, false, k));
    this.grey = this.bakeCrystal(0, true, k);
  }

  /** Takes over the rendered pictures once all of them are decoded. */
  private prepare(): void {
    const store = this.gfx;
    if (!store || this.full || store.version === this.seen) return;
    this.seen = store.version;
    const m = store.ready('crystal') ? store.manifest('crystal') : null;
    const cradle = m?.layers.find((l) => l.name === 'cradle');
    const spin = m?.layers.find((l) => l.name === 'spin');
    const a = cradle && store.image(cradle);
    const b = spin && store.image(spin);
    if (!cradle || !spin || !a || !b) return;
    const make = (w: number, h: number): HTMLCanvasElement => this.make(w, h);
    this.full = { cradle: gfxSheet(make, a, cradle), spin: gfxSheet(make, b, spin) };
    this.half = { cradle: gfxSheet(make, a, cradle, 0.5), spin: gfxSheet(make, b, spin, 0.5) };
    if (this.frames.length > 0) this.dropCrystal();
  }

  private pointer(): HTMLCanvasElement {
    return (this.chevron ??= this.bakeChevron());
  }

  /** The rendered crystal, `s` CSS px wide; the context is at the target's centre. */
  private drawRendered(ctx: CanvasRenderingContext2D, set: CrystalSet, s: number, spin: number, fizz: boolean, alpha: number): void {
    ctx.scale(s, s);
    ctx.globalAlpha = alpha;
    const pos = crystalFrame(spin, set.spin.count);
    const frame = Math.floor(pos);
    if (fizz) {
      drawGfxSheet(ctx, set.cradle);
      const f = this.full!.spin;
      ctx.drawImage(this.ashOf(f, frame), f.x, f.y, f.w, f.h);
      return;
    }
    this.ashFrame = -1;
    drawGfxSheet(ctx, set.cradle);
    drawGfxSheet(ctx, set.spin, frame);
    const mix = pos - frame;
    if (mix > 0.02) {
      ctx.globalAlpha = alpha * mix;
      drawGfxSheet(ctx, set.spin, (frame + 1) % set.spin.count);
      ctx.globalAlpha = alpha;
    }
  }

  /** Burnt-out crystal: the frame the target expired on without its colour, painted once per target. */
  private ashOf(f: GfxSheet, frame: number): HTMLCanvasElement {
    if (this.ash && this.ashFrame >= 0) return this.ash;
    const c = (this.ash ??= this.make(f.cw, f.ch));
    this.ashFrame = frame;
    const g = get2d(c);
    const col = frame % f.cols;
    const put = (op: GlobalCompositeOperation): void => {
      g.globalCompositeOperation = op;
      g.drawImage(f.img, col * f.cw, ((frame - col) / f.cols) * f.ch, f.cw, f.ch, 0, 0, f.cw, f.ch);
    };
    put('copy');
    g.globalCompositeOperation = 'color';
    g.fillStyle = '#7F868B';
    g.fillRect(0, 0, f.cw, f.ch);
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = '#8B9196';
    g.fillRect(0, 0, f.cw, f.ch);
    put('destination-in'); // the fills also covered the empty part
    return c;
  }

  /**
   * Draws the bonus target. The context transform must be (dpr, 0, 0, dpr, ox, oy) and is restored to it.
   * `t` = seconds (ring pulse).
   */
  draw(ctx: CanvasRenderingContext2D, b: BonusVisual, t: number, dpr: number, ox: number, oy: number, reducedMotion: boolean): void {
    if (!b.active || !(b.size > 0)) return;
    this.prepare();
    if (!this.full) this.ensureCrystal(dpr);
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

    const set = s * dpr > CRYSTAL_FULL_FROM ? this.full : this.half;
    if (set) {
      this.drawRendered(ctx, set, s, reducedMotion ? 0 : b.spin, b.state === 'fizzle', alpha);
      ctx.setTransform(k, 0, 0, k, k * b.x + ox, k * b.y + oy);
    } else if (fizz > 0) {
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
    }
    if (fizz <= 0) {
      // Countdown ring: one thin arc, clockwise from the top, shrinking as the life runs out.
      const life = clamp01(b.life);
      if (life > 0 && warp >= 1) {
        const r = s * RING_R;
        const late = life <= RING_PULSE_FROM;
        // Aimed / claiming: the ring firms up (no halo).
        const firm = b.state === 'claiming' ? 0.3 : b.aimed ? 0.15 : 0;
        const ring = Math.min(1, ringAlpha(life, t, reducedMotion) + firm);
        ctx.globalAlpha = alpha * ring * 0.8;
        const width = b.aimed || b.state === 'claiming' ? 2.5 : 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 0, r, -QUARTER, -QUARTER + life * Math.PI * 2);
        // A dark line underneath keeps the pale ring visible on a bright wall.
        ctx.strokeStyle = RING_UNDER;
        ctx.lineWidth = width + 2;
        ctx.stroke();
        ctx.globalAlpha = alpha * Math.min(1, ring * 1.5);
        ctx.strokeStyle = late && reducedMotion ? BONUS_LIGHT : BONUS_GOLD;
        ctx.lineWidth = width;
        ctx.stroke();
        ctx.lineCap = 'butt';
      }
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(dpr, 0, 0, dpr, ox, oy);
  }

  /**
   * The "BONUS" tag of an aimed target. Separate from draw(): it belongs over the scope, whose lines and shading would
   * otherwise cross it. Same transform rules as draw().
   */
  drawTag(ctx: CanvasRenderingContext2D, b: BonusVisual, dpr: number, ox: number, oy: number, scoped: boolean): void {
    if (!b.active || !(b.size > 0) || b.state === 'fizzle' || !(b.aimed || b.state === 'claiming')) return;
    const warp = clamp01(b.warp);
    const tag = this.tag && this.tag.dpr === dpr ? this.tag : this.bakeTag(dpr);
    const { canvas } = ctx;
    this.tagPlace = placeBonusTag(b.x, b.y, b.size * RING_R, tag.w, canvas.width / dpr, canvas.height / dpr, this.tagPlace, this.tagAt, scoped);
    ctx.setTransform(dpr, 0, 0, dpr, ox, oy);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = warp >= 1 ? 1 : 0.3 + 0.7 * warp;
    ctx.drawImage(tag.img, this.tagAt.x - tag.w / 2, this.tagAt.y - TAG_H / 2, tag.w, TAG_H);
    ctx.globalAlpha = 1;
  }

  /** Sand chevron on a small dark panel at the screen edge pointing at an off-screen bonus target, with its life as a progress arc. */
  drawPointer(ctx: CanvasRenderingContext2D, p: ScreenPointer, t: number, dpr: number, ox: number, oy: number, reducedMotion: boolean): void {
    if (!p.active) return;
    const size = 30;
    const breathe = reducedMotion ? 1 : 0.85 + 0.15 * Math.sin(t * 3);
    const cos = Math.cos(p.angle) * dpr;
    const sin = Math.sin(p.angle) * dpr;
    ctx.setTransform(cos, sin, -sin, cos, dpr * p.x + ox, dpr * p.y + oy);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = clamp01(p.alpha) * (0.8 + 0.2 * breathe);
    ctx.drawImage(this.pointer(), -size / 2, -size / 2, size, size);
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

  /** Forgets every picture and frees its memory. */
  clear(): void {
    this.dropCrystal();
    // The other pictures of a size may be the decoded images themselves: only the half-size ones are copies.
    if (this.half) for (const s of [this.half.cradle, this.half.spin]) freeCanvas(s.img as HTMLCanvasElement);
    freeCanvas(this.ash);
    freeCanvas(this.chevron);
    freeCanvas(this.tag?.img);
    this.tag = null;
    this.full = null;
    this.half = null;
    this.ash = null;
    this.ashFrame = -1;
    this.seen = -1;
    this.chevron = null;
    this.crystalDpr = 0;
    this.bytes = 0;
  }

  /** Forgets the crystal sprites (rebaked for another DPR). */
  private dropCrystal(): void {
    if (this.grey) this.frames.push(this.grey);
    for (const f of this.frames) {
      this.bytes -= f.width * f.height * 4;
      freeCanvas(f);
    }
    this.frames = [];
    this.grey = null;
  }

  // ---------------------------------------------------------------------------------------------------------
  // Baking (once)
  // ---------------------------------------------------------------------------------------------------------

  private make(w: number, h: number): HTMLCanvasElement {
    this.created++;
    this.bytes += w * h * 4;
    return this.create(w, h);
  }

  /** The tag in the style of the crosshair's captions. */
  private bakeTag(dpr: number): { img: HTMLCanvasElement; w: number; dpr: number } {
    const text = new TextCache(this.create);
    text.setDpr(dpr);
    const t = text.get('tag', '◆ BONUS', makeStyle({ size: 9.5, weight: 600, letterSpacing: 1.1, stroke: null, strokeWidth: 0, fill: WARN }));
    const w = t.w + 8;
    freeCanvas(this.tag?.img);
    const img = this.create(Math.ceil(w * dpr), Math.ceil(TAG_H * dpr));
    const g = get2d(img);
    g.scale(img.width / w, img.height / TAG_H);
    g.beginPath();
    roundRectPath(g, 0.5, 0.5, w - 1, TAG_H - 1, 6);
    g.fillStyle = PANEL_BG;
    g.fill();
    g.strokeStyle = PANEL_LINE;
    g.lineWidth = 1;
    g.stroke();
    g.drawImage(t.canvas, (w - t.w) / 2, (TAG_H - t.h) / 2, t.w, t.h);
    freeCanvas(t.canvas);
    return (this.tag = { img, w, dpr });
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
