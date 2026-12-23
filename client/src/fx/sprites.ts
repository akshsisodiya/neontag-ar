// Effect sprites (Graphite, #57 / #66). The rendered sheets (assets/blender/effects.py, manifest "fx") are stored without
// a colour: each frame is a tint mask plus a ready-coloured overlay (darker rim, hot core). They are put together ONCE per
// colour in a small offscreen canvas and then blitted with drawImage: no shadowBlur, no gradients and no additive
// blending in the render loop. While the sheets are loading, or when they failed, simple vector marks stand in.

import { WEAPONS } from '../../../shared/constants';
import type { AnyWeaponId } from '../../../shared/constants';
import type { CanvasFactory } from './canvas';
import { freeCanvas, get2d } from './canvas';
import type { ColorEntry } from './color';
import type { GfxStore } from './gfx';

type SpriteSlot = Array<HTMLCanvasElement | undefined>;

/** Size of the small square sprites (hit mark, muzzle burst, smoke). */
export const MARK_SIZE = 64;
export const VIGNETTE_SIZE = 256;

export type ImpactSheetName = `impact-${AnyWeaponId}`;
export type FxSheetName = `muzzle-${AnyWeaponId}` | ImpactSheetName | 'bolt' | 'beam' | 'mark' | 'ring' | 'shield' | 'smoke' | 'shard' | 'derez';
/** Sheets whose cells are ready to use (no tint / overlay pairs). */
const PLAIN: ReadonlySet<FxSheetName> = new Set<FxSheetName>(['smoke']);

/** Drawn width of the kill line's picture (CSS px at 90 px shoulder width). */
export const DEREZ_WIDTH = 256;
/** Spacing and width of the hatch over a dissolving body (CSS px). */
export const HATCH_STEP = 4.2;
export const HATCH_LINE = 1.5;

/**
 * The Rail Lance beam leaves the prongs in the weapon's colour, like the muzzle burst around it, and is wholly in the
 * player's colour from BEAM_BLEND[1] of its length on: the far part, where it is seen against the target, tells who fired.
 */
export const BEAM_BLEND = [0.12, 0.5] as const;

/** A row of frames in one colour (the beam: blended from the weapon's colour). */
export interface FxSheet {
  canvas: HTMLCanvasElement;
  count: number;
  /** Frame size in px. */
  w: number;
  h: number;
  /** Effect origin inside a frame (px): the muzzle, or the middle. */
  ox: number;
  oy: number;
}

/**
 * Draws one frame with its origin at (x, y); `width` = drawn width of the frame, `rot` in radians, `flip` mirrors it
 * across its own axis (cheap variation). Uses the context's globalAlpha.
 */
export function drawSheet(ctx: CanvasRenderingContext2D, s: FxSheet, frame: number, x: number, y: number, width: number, rot = 0, flip = false): void {
  const k = width / s.w;
  const f = frame < 0 ? 0 : frame >= s.count ? s.count - 1 : frame | 0;
  if (rot === 0 && !flip) {
    ctx.drawImage(s.canvas, f * s.w, 0, s.w, s.h, x - s.ox * k, y - s.oy * k, s.w * k, s.h * k);
    return;
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  if (flip) ctx.scale(1, -1);
  ctx.drawImage(s.canvas, f * s.w, 0, s.w, s.h, -s.ox * k, -s.oy * k, s.w * k, s.h * k);
  ctx.restore();
}

/**
 * Draws one frame of a shot (bolt, beam) stretched from (x0, y0) to (x1, y1), `height` = drawn height of the frame. A
 * frame reaches from its left edge to its origin (bolt: the head) or right edge (beam); `to` < 1 draws only the first
 * part of both the picture and the line.
 */
export function drawStrip(ctx: CanvasRenderingContext2D, s: FxSheet, frame: number, x0: number, y0: number, x1: number, y1: number, height: number, to = 1): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  const end = s.ox > 0 ? s.ox : s.w;
  if (len < 0.5 || !(to > 0)) return;
  ctx.save();
  ctx.transform(dx / len, dy / len, -dy / len, dx / len, x0, y0);
  ctx.drawImage(s.canvas, frame * s.w, 0, end * to, s.h, 0, -height / 2, len * to, height);
  ctx.restore();
}

export class SpriteCache {
  private readonly marks: SpriteSlot = [];
  private readonly bursts: SpriteSlot = [];
  private readonly vignettes: SpriteSlot = [];
  private smokeSprite: HTMLCanvasElement | undefined;

  private readonly sheets = new Map<FxSheetName, Array<FxSheet | undefined>>();

  constructor(
    private readonly create: CanvasFactory,
    private readonly store: GfxStore | null = null,
  ) {}

  /** The frames of an effect in a colour, or null while they are not loaded (callers then draw the vector marks). */
  sheet(name: FxSheetName, c: ColorEntry | null): FxSheet | null {
    let list = this.sheets.get(name);
    if (!list) {
      list = [];
      this.sheets.set(name, list);
    }
    const id = c ? c.id : 0;
    const s = list[id];
    if (s) return s;
    const baked = this.bake(name, c);
    if (baked) list[id] = baked;
    return baked;
  }

  private bake(name: FxSheetName, c: ColorEntry | null): FxSheet | null {
    const layer = this.store?.manifest('fx')?.layers.find((l) => l.name === name);
    const img = layer && this.store?.image(layer);
    if (!layer || !img) return null;
    const [w, h] = layer.px;
    const cells = layer.frames?.count ?? 1;
    const cols = layer.frames?.cols ?? 1;
    const step = PLAIN.has(name) ? 1 : 2;
    const count = cells / step;
    const canvas = this.create(w * count, h);
    const g = get2d(canvas);
    const put = (cell: number, frame: number): void => {
      g.drawImage(img, (cell % cols) * w, Math.floor(cell / cols) * h, w, h, frame * w, 0, w, h);
    };
    for (let f = 0; f < count; f++) put(f * step, f);
    if (step === 2) {
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = c ? c.css : '#FFFFFF';
      if (name === 'beam' && c) {
        for (let f = 0; f < count; f++) {
          const blend = g.createLinearGradient(f * w, 0, (f + 1) * w, 0);
          blend.addColorStop(BEAM_BLEND[0], WEAPONS.rail.accent);
          blend.addColorStop(BEAM_BLEND[1], c.css);
          g.fillStyle = blend;
          // One fill per frame: "source-in" would clear the others, so each is clipped to its own.
          g.save();
          g.beginPath();
          g.rect(f * w, 0, w, h);
          g.clip();
          g.fillRect(f * w, 0, w, h);
          g.restore();
        }
      } else {
        g.fillRect(0, 0, w * count, h);
      }
      g.globalCompositeOperation = 'source-over';
      for (let f = 0; f < count; f++) put(f * 2 + 1, f);
    }
    if (name === 'derez' && count > 1) {
      // Frame 1 is the fade above the line: cut the gaps of the hatch out of it.
      const px = w / DEREZ_WIDTH;
      g.save();
      g.beginPath();
      g.rect(w, 0, w, h);
      g.clip();
      g.globalCompositeOperation = 'destination-out';
      g.strokeStyle = '#000';
      g.lineWidth = (HATCH_STEP * Math.SQRT1_2 - HATCH_LINE) * px;
      g.beginPath();
      for (let x = w - h; x < w * 2; x += HATCH_STEP * px) {
        g.moveTo(x, h);
        g.lineTo(x + h, 0);
      }
      g.stroke();
      g.restore();
    }
    return { canvas, count, w, h, ox: (-layer.x / layer.w) * w, oy: (-layer.y / layer.h) * h };
  }

  /**
   * Crisp hit mark (64x64): a thin ring with a centre dot in the colour, over a faint dark underlay ring so it reads
   * on light clothing. Used for hits on bodies, impacts and remote muzzle fire.
   */
  mark(c: ColorEntry): HTMLCanvasElement {
    let s = this.marks[c.id];
    if (!s) {
      s = this.create(MARK_SIZE, MARK_SIZE);
      const g = get2d(s);
      const h = MARK_SIZE / 2;
      g.beginPath();
      g.arc(h, h, h * 0.62, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(12,14,16,0.45)';
      g.lineWidth = 8;
      g.stroke();
      g.strokeStyle = c.rgba(0.95);
      g.lineWidth = 3.5;
      g.stroke();
      g.beginPath();
      g.arc(h, h, h * 0.16, 0, Math.PI * 2);
      g.fillStyle = 'rgba(12,14,16,0.45)';
      g.fill();
      g.beginPath();
      g.arc(h, h, h * 0.11, 0, Math.PI * 2);
      g.fillStyle = c.rgba(1);
      g.fill();
      this.marks[c.id] = s;
    }
    return s;
  }

  /** Short muzzle burst (64x64): four thin tapering rays and a small core, colour fading to the tips. */
  burst(c: ColorEntry): HTMLCanvasElement {
    let s = this.bursts[c.id];
    if (!s) {
      s = this.create(MARK_SIZE, MARK_SIZE);
      const g = get2d(s);
      const h = MARK_SIZE / 2;
      g.translate(h, h);
      for (let k = 0; k < 4; k++) {
        g.save();
        g.rotate((k * Math.PI) / 2 + Math.PI / 4);
        const lg = g.createLinearGradient(0, 0, h * 0.95, 0);
        lg.addColorStop(0, 'rgba(241,243,244,0.95)');
        lg.addColorStop(0.35, c.rgba(0.8));
        lg.addColorStop(1, c.rgba(0));
        g.fillStyle = lg;
        g.beginPath();
        g.moveTo(0, -2.2);
        g.lineTo(h * 0.95, 0);
        g.lineTo(0, 2.2);
        g.closePath();
        g.fill();
        g.restore();
      }
      g.beginPath();
      g.arc(0, 0, h * 0.14, 0, Math.PI * 2);
      g.fillStyle = 'rgba(241,243,244,0.95)';
      g.fill();
      g.strokeStyle = c.rgba(0.9);
      g.lineWidth = 2;
      g.stroke();
      this.bursts[c.id] = s;
    }
    return s;
  }

  /** Screen-edge vignette in a colour (transparent centre). Stretch over the whole screen. */
  vignette(c: ColorEntry): HTMLCanvasElement {
    let s = this.vignettes[c.id];
    if (!s) {
      s = this.create(VIGNETTE_SIZE, VIGNETTE_SIZE);
      const g = get2d(s);
      const h = VIGNETTE_SIZE / 2;
      const grad = g.createRadialGradient(h, h, 0, h, h, h * Math.SQRT2);
      grad.addColorStop(0, c.rgba(0));
      grad.addColorStop(0.55, c.rgba(0));
      grad.addColorStop(0.72, c.rgba(0.16));
      grad.addColorStop(0.86, c.rgba(0.48));
      grad.addColorStop(1, c.rgba(0.8));
      g.fillStyle = grad;
      g.fillRect(0, 0, VIGNETTE_SIZE, VIGNETTE_SIZE);
      this.vignettes[c.id] = s;
    }
    return s;
  }

  /** Soft matte puff for smoke particles (normal blending). */
  smoke(): HTMLCanvasElement {
    let s = this.smokeSprite;
    if (!s) {
      s = this.create(MARK_SIZE, MARK_SIZE);
      const g = get2d(s);
      const h = MARK_SIZE / 2;
      const grad = g.createRadialGradient(h, h, 0, h, h, h);
      grad.addColorStop(0, 'rgba(36,40,44,0.5)');
      grad.addColorStop(0.5, 'rgba(36,40,44,0.22)');
      grad.addColorStop(1, 'rgba(36,40,44,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, MARK_SIZE, MARK_SIZE);
      this.smokeSprite = s;
    }
    return s;
  }

  /** Forgets every picture in every colour and frees its memory. */
  clear(): void {
    for (const slot of [this.marks, this.bursts, this.vignettes]) slot.forEach(freeCanvas);
    freeCanvas(this.smokeSprite);
    for (const list of this.sheets.values()) list.forEach((s) => freeCanvas(s?.canvas));
    this.marks.length = 0;
    this.bursts.length = 0;
    this.vignettes.length = 0;
    this.smokeSprite = undefined;
    this.sheets.clear();
  }
}
