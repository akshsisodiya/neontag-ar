// Cached text sprites: labels are rasterised once (at the current device pixel ratio, so they stay crisp) and then
// blitted with drawImage. Text is drawn with fillText into a canvas only — user-provided names can never inject
// markup. Graphite (#57): the bundled Inter Tight (display: names, numbers) and Inter (UI captions), a thin dark
// underlay stroke at most, no glow.

import type { CanvasFactory } from './canvas';
import { get2d } from './canvas';

const FALLBACK = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
/** Display face (names, big numbers): bundled by the app shell (@fontsource-variable/inter-tight). */
export const DISPLAY_STACK = `'Inter Tight Variable', ${FALLBACK}`;
/** UI face (captions, small labels): bundled by the app shell (@fontsource-variable/inter). */
export const UI_STACK = `'Inter Variable', ${FALLBACK}`;

export type FontFamily = 'display' | 'ui';

export interface TextStyle {
  /** Font size in CSS px. */
  size: number;
  weight: number;
  fill: string;
  /** Outline colour (drawn under the fill) or null. */
  stroke: string | null;
  /** Outline width in CSS px. */
  strokeWidth: number;
  /** Extra spacing between letters in CSS px. */
  letterSpacing: number;
  family: FontFamily;
}

export interface TextSprite {
  canvas: HTMLCanvasElement;
  /** Size in CSS px. */
  w: number;
  h: number;
}

export function fontString(size: number, weight: number, family: FontFamily = 'ui'): string {
  return `${weight} ${Math.round(size * 10) / 10}px ${family === 'display' ? DISPLAY_STACK : UI_STACK}`;
}

export function makeStyle(partial: Partial<TextStyle> & Pick<TextStyle, 'size'>): TextStyle {
  return {
    weight: 600,
    fill: '#F1F3F4',
    stroke: 'rgba(12,14,16,0.7)',
    strokeWidth: 1.5,
    letterSpacing: 0,
    family: 'ui',
    ...partial,
  };
}

/**
 * FIFO-bounded cache of text sprites keyed by caller-provided strings. Call sites that draw the
 * same label every frame should keep the returned sprite and only call get() when their text,
 * style or the DPR changes.
 */
export class TextCache {
  private readonly map = new Map<string, TextSprite>();
  private dpr = 1;
  private measureCtx: CanvasRenderingContext2D | null = null;
  /** Bumped whenever the cache is flushed so holders of sprites know to refresh them. */
  generation = 0;

  constructor(
    private readonly create: CanvasFactory,
    private readonly capacity = 160,
  ) {}

  setDpr(dpr: number): void {
    if (dpr !== this.dpr) {
      this.dpr = dpr;
      this.clear();
    }
  }

  clear(): void {
    this.map.clear();
    this.generation++;
  }

  get size(): number {
    return this.map.size;
  }

  get(key: string, text: string, style: TextStyle): TextSprite {
    const hit = this.map.get(key);
    if (hit) return hit;
    const sprite = this.render(text, style);
    if (this.map.size >= this.capacity) {
      const oldest = this.map.keys().next();
      if (!oldest.done) this.map.delete(oldest.value);
    }
    this.map.set(key, sprite);
    return sprite;
  }

  /** Width in CSS px the text would take (for layout without rasterising). */
  measure(text: string, style: TextStyle): number {
    const ctx = this.getMeasureCtx();
    ctx.font = fontString(style.size, style.weight, style.family);
    return this.textWidth(ctx, text, style.letterSpacing);
  }

  private getMeasureCtx(): CanvasRenderingContext2D {
    if (!this.measureCtx) this.measureCtx = get2d(this.create(4, 4));
    return this.measureCtx;
  }

  private hasLetterSpacing(ctx: CanvasRenderingContext2D): boolean {
    return 'letterSpacing' in ctx;
  }

  private textWidth(ctx: CanvasRenderingContext2D, text: string, spacing: number): number {
    if (spacing !== 0 && this.hasLetterSpacing(ctx)) {
      ctx.letterSpacing = `${spacing}px`;
      const w = ctx.measureText(text).width;
      ctx.letterSpacing = '0px';
      // Canvas adds the spacing after the last glyph too; remove it so text stays centred.
      return Math.max(0, w - spacing);
    }
    const base = ctx.measureText(text).width;
    return base + Math.max(0, text.length - 1) * spacing;
  }

  private render(text: string, style: TextStyle): TextSprite {
    const dpr = this.dpr;
    const font = fontString(style.size, style.weight, style.family);
    const mctx = this.getMeasureCtx();
    mctx.font = font;
    const textW = this.textWidth(mctx, text, style.letterSpacing);
    const pad = Math.ceil((style.stroke ? style.strokeWidth : 0) + 2);
    const w = Math.ceil(textW + pad * 2);
    const h = Math.ceil(style.size * 1.3 + pad * 2);
    const canvas = this.create(w * dpr, h * dpr);
    const ctx = get2d(canvas);
    ctx.scale(dpr, dpr);
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    const x = pad;
    const y = h / 2 + style.size * 0.04;
    const native = style.letterSpacing !== 0 && this.hasLetterSpacing(ctx);
    if (native) ctx.letterSpacing = `${style.letterSpacing}px`;

    const drawPass = (mode: 'stroke' | 'fill'): void => {
      if (native || style.letterSpacing === 0) {
        if (mode === 'stroke') ctx.strokeText(text, x, y);
        else ctx.fillText(text, x, y);
        return;
      }
      // Manual letter spacing (browsers without ctx.letterSpacing).
      let cx = x;
      for (const ch of text) {
        if (mode === 'stroke') ctx.strokeText(ch, cx, y);
        else ctx.fillText(ch, cx, y);
        cx += ctx.measureText(ch).width + style.letterSpacing;
      }
    };

    if (style.stroke && style.strokeWidth > 0) {
      ctx.strokeStyle = style.stroke;
      ctx.lineWidth = style.strokeWidth * 2;
      drawPass('stroke');
    }
    ctx.fillStyle = style.fill;
    drawPass('fill');
    return { canvas, w, h };
  }
}
