// Colour utilities for the overlay renderer: parsing, mixing, health ramps and cached rgba()
// strings (so per-frame drawing never builds colour strings).

import { clamp01 } from './easing';

export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** Number of discrete alpha levels cached per colour (alpha is quantised to 1/ALPHA_STEPS). */
export const ALPHA_STEPS = 64;

const WHITE: Readonly<RGB> = { r: 255, g: 255, b: 255 };

function hexByte(s: string, i: number): number {
  return parseInt(s.substr(i, 2), 16);
}

/**
 * Parses `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb(r,g,b)` and `rgba(r,g,b,a)` (alpha ignored).
 * Unparseable input yields white so a bad colour never breaks rendering.
 */
export function parseColor(css: string, out: RGB = { r: 0, g: 0, b: 0 }): RGB {
  const s = css.trim();
  let r = NaN;
  let g = NaN;
  let b = NaN;
  if (s.charCodeAt(0) === 35 /* # */) {
    const hex = s.slice(1);
    if (/^[0-9a-f]+$/i.test(hex)) {
      if (hex.length === 3 || hex.length === 4) {
        r = parseInt(hex[0] + hex[0], 16);
        g = parseInt(hex[1] + hex[1], 16);
        b = parseInt(hex[2] + hex[2], 16);
      } else if (hex.length === 6 || hex.length === 8) {
        r = hexByte(hex, 0);
        g = hexByte(hex, 2);
        b = hexByte(hex, 4);
      }
    }
  } else {
    const m = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i.exec(s);
    if (m) {
      r = Number(m[1]);
      g = Number(m[2]);
      b = Number(m[3]);
    }
  }
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    out.r = WHITE.r;
    out.g = WHITE.g;
    out.b = WHITE.b;
    return out;
  }
  out.r = Math.max(0, Math.min(255, r));
  out.g = Math.max(0, Math.min(255, g));
  out.b = Math.max(0, Math.min(255, b));
  return out;
}

function hex2(n: number): string {
  const v = Math.max(0, Math.min(255, Math.round(n)));
  return (v < 16 ? '0' : '') + v.toString(16);
}

export function rgbToHex(c: RGB): string {
  return '#' + hex2(c.r) + hex2(c.g) + hex2(c.b);
}

/** Linear blend of two colours (t = 0 -> a, 1 -> b). */
export function mixRgb(a: RGB, b: RGB, t: number, out: RGB = { r: 0, g: 0, b: 0 }): RGB {
  const k = clamp01(t);
  out.r = a.r + (b.r - a.r) * k;
  out.g = a.g + (b.g - a.g) * k;
  out.b = a.b + (b.b - a.b) * k;
  return out;
}

/** Blend towards white. */
export function lighten(c: RGB, amount: number, out: RGB = { r: 0, g: 0, b: 0 }): RGB {
  return mixRgb(c, WHITE, amount, out);
}

/** Scale brightness (0 = black, 1 = unchanged). */
export function shade(c: RGB, k: number, out: RGB = { r: 0, g: 0, b: 0 }): RGB {
  out.r = Math.max(0, Math.min(255, c.r * k));
  out.g = Math.max(0, Math.min(255, c.g * k));
  out.b = Math.max(0, Math.min(255, c.b * k));
  return out;
}

export function rgbaString(c: RGB, alpha: number): string {
  const a = Math.round(clamp01(alpha) * 1000) / 1000;
  return `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${a})`;
}

/** Relative luminance (0..1, sRGB approximation) — used to pick readable outline colours. */
export function luminance(c: RGB): number {
  return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
}

/** Quantises alpha to the cache grid (0..ALPHA_STEPS). */
export function quantizeAlpha(alpha: number): number {
  return Math.round(clamp01(alpha) * ALPHA_STEPS);
}

/**
 * A colour with lazily cached rgba() strings for every quantised alpha. Use `rgba(alpha)` in
 * hot paths: after warm-up it returns the same string instances and allocates nothing.
 */
export class ColorEntry {
  readonly rgb: RGB;
  /** Brighter "white-hot" variant (cores of glows, sparks). */
  readonly hot: RGB;
  private readonly cache: Array<string | undefined>;
  private readonly hotCache: Array<string | undefined>;

  constructor(
    readonly id: number,
    readonly css: string,
  ) {
    this.rgb = parseColor(css);
    this.hot = lighten(this.rgb, 0.6);
    this.cache = new Array<string | undefined>(ALPHA_STEPS + 1);
    this.hotCache = new Array<string | undefined>(ALPHA_STEPS + 1);
  }

  rgba(alpha: number): string {
    const q = quantizeAlpha(alpha);
    let s = this.cache[q];
    if (s === undefined) {
      s = rgbaString(this.rgb, q / ALPHA_STEPS);
      this.cache[q] = s;
    }
    return s;
  }

  hotRgba(alpha: number): string {
    const q = quantizeAlpha(alpha);
    let s = this.hotCache[q];
    if (s === undefined) {
      s = rgbaString(this.hot, q / ALPHA_STEPS);
      this.hotCache[q] = s;
    }
    return s;
  }
}

/**
 * Registry of colours used by effects; maps CSS colour strings to small integer ids so particle
 * buffers can store a colour in one byte. Id 0 is always white.
 */
export class ColorTable {
  static readonly MAX = 255;
  private readonly map = new Map<string, ColorEntry>();
  private readonly list: ColorEntry[] = [];

  constructor() {
    this.get('#FFFFFF');
  }

  get size(): number {
    return this.list.length;
  }

  get(css: string): ColorEntry {
    const hit = this.map.get(css);
    if (hit) return hit;
    if (this.list.length >= ColorTable.MAX) {
      // Practically unreachable (palettes are small); degrade gracefully to white.
      return this.list[0];
    }
    const entry = new ColorEntry(this.list.length, css);
    this.list.push(entry);
    this.map.set(css, entry);
    return entry;
  }

  byId(id: number): ColorEntry {
    return this.list[id] ?? this.list[0];
  }
}

// ---------------------------------------------------------------------------
// Health colour ramp: green (full) -> yellow -> red (empty)
// ---------------------------------------------------------------------------

interface Stop {
  t: number;
  c: RGB;
}

const HEALTH_STOPS: readonly Stop[] = [
  { t: 0.0, c: parseColor('#FF2D55') },
  { t: 0.25, c: parseColor('#FF5A36') },
  { t: 0.5, c: parseColor('#FFC93C') },
  { t: 0.7, c: parseColor('#3DFF8B') },
  { t: 1.0, c: parseColor('#3DFF8B') },
];

/** Health bar fill colour for a health fraction (1 = full = green, 0 = red). */
export function healthColor(fraction: number, out: RGB = { r: 0, g: 0, b: 0 }): RGB {
  const f = clamp01(Number.isFinite(fraction) ? fraction : 0);
  for (let i = 1; i < HEALTH_STOPS.length; i++) {
    const b = HEALTH_STOPS[i];
    if (f <= b.t) {
      const a = HEALTH_STOPS[i - 1];
      return mixRgb(a.c, b.c, (f - a.t) / (b.t - a.t), out);
    }
  }
  const last = HEALTH_STOPS[HEALTH_STOPS.length - 1].c;
  out.r = last.r;
  out.g = last.g;
  out.b = last.b;
  return out;
}

const HEALTH_CSS_STEPS = 50;
const healthCssCache: Array<string | undefined> = new Array<string | undefined>(HEALTH_CSS_STEPS + 1);
const scratchRgb: RGB = { r: 0, g: 0, b: 0 };

/** Cached CSS string of healthColor (fraction quantised to 2 %). */
export function healthColorCss(fraction: number): string {
  const q = Math.round(clamp01(Number.isFinite(fraction) ? fraction : 0) * HEALTH_CSS_STEPS);
  let s = healthCssCache[q];
  if (s === undefined) {
    s = rgbToHex(healthColor(q / HEALTH_CSS_STEPS, scratchRgb));
    healthCssCache[q] = s;
  }
  return s;
}
