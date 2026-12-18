import { describe, expect, it } from 'vitest';
import {
  ALPHA_STEPS,
  ColorEntry,
  ColorTable,
  healthColor,
  healthColorCss,
  lighten,
  luminance,
  mixRgb,
  parseColor,
  quantizeAlpha,
  rgbToHex,
  shade,
} from './color';

describe('parseColor', () => {
  it('parses hex forms', () => {
    expect(parseColor('#00E5FF')).toEqual({ r: 0, g: 229, b: 255 });
    expect(parseColor('#f0a')).toEqual({ r: 255, g: 0, b: 170 });
    expect(parseColor('#FF2BD680')).toEqual({ r: 255, g: 43, b: 214 });
    expect(parseColor('  #b6ff00 ')).toEqual({ r: 182, g: 255, b: 0 });
  });

  it('parses rgb()/rgba() and ignores alpha', () => {
    expect(parseColor('rgb(10, 20, 30)')).toEqual({ r: 10, g: 20, b: 30 });
    expect(parseColor('rgba(255,59,92,0.5)')).toEqual({ r: 255, g: 59, b: 92 });
  });

  it('falls back to white for garbage instead of throwing', () => {
    expect(parseColor('not a colour')).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseColor('#12')).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseColor('#zzzzzz')).toEqual({ r: 255, g: 255, b: 255 });
  });

  it('writes into the provided output object', () => {
    const out = { r: 0, g: 0, b: 0 };
    expect(parseColor('#010203', out)).toBe(out);
    expect(out).toEqual({ r: 1, g: 2, b: 3 });
  });
});

describe('colour maths', () => {
  it('mixes, lightens and shades', () => {
    const a = { r: 0, g: 100, b: 200 };
    const b = { r: 200, g: 100, b: 0 };
    expect(mixRgb(a, b, 0.5)).toEqual({ r: 100, g: 100, b: 100 });
    expect(mixRgb(a, b, 2)).toEqual(b); // t is clamped
    expect(lighten({ r: 0, g: 0, b: 0 }, 1)).toEqual({ r: 255, g: 255, b: 255 });
    expect(shade({ r: 200, g: 100, b: 50 }, 0.5)).toEqual({ r: 100, g: 50, b: 25 });
    expect(rgbToHex({ r: 255, g: 16.4, b: 0 })).toBe('#ff1000');
  });

  it('computes luminance in 0..1', () => {
    expect(luminance({ r: 0, g: 0, b: 0 })).toBe(0);
    expect(luminance({ r: 255, g: 255, b: 255 })).toBeCloseTo(1, 6);
    expect(luminance({ r: 0, g: 255, b: 0 })).toBeGreaterThan(luminance({ r: 0, g: 0, b: 255 }));
  });

  it('quantises alpha onto the cache grid', () => {
    expect(quantizeAlpha(0)).toBe(0);
    expect(quantizeAlpha(1)).toBe(ALPHA_STEPS);
    expect(quantizeAlpha(-3)).toBe(0);
    expect(quantizeAlpha(7)).toBe(ALPHA_STEPS);
  });
});

describe('ColorEntry / ColorTable', () => {
  it('returns identical cached rgba strings (no per-frame allocation)', () => {
    const e = new ColorEntry(3, '#FF3B5C');
    const s1 = e.rgba(0.5);
    const s2 = e.rgba(0.5);
    expect(s1).toBe(s2);
    expect(s1).toBe('rgba(255,59,92,0.5)');
    expect(e.rgba(1)).toBe('rgba(255,59,92,1)');
    expect(e.rgba(0)).toBe('rgba(255,59,92,0)');
    // The hot variant is brighter.
    expect(luminance(e.hot)).toBeGreaterThan(luminance(e.rgb));
    expect(e.hotRgba(0.25)).toBe(e.hotRgba(0.25));
  });

  it('assigns stable small ids with white at 0', () => {
    const t = new ColorTable();
    expect(t.byId(0).css).toBe('#FFFFFF');
    const a = t.get('#00E5FF');
    const b = t.get('#FF2BD6');
    expect(a.id).toBe(1);
    expect(b.id).toBe(2);
    expect(t.get('#00E5FF')).toBe(a);
    expect(t.byId(2)).toBe(b);
    expect(t.byId(250)).toBe(t.byId(0));
    expect(t.size).toBe(3);
  });

  it('degrades to white when the table is full', () => {
    const t = new ColorTable();
    for (let i = 0; i < 300; i++) t.get(`#${i.toString(16).padStart(6, '0')}`);
    expect(t.size).toBe(ColorTable.MAX);
    expect(t.get('#123456').id).toBe(0);
  });
});

describe('health colour ramp', () => {
  it('is green when full, yellow in the middle, red when empty', () => {
    const full = healthColor(1);
    const mid = healthColor(0.5);
    const empty = healthColor(0);
    expect(full.g).toBeGreaterThan(200);
    expect(full.r).toBeLessThan(100);
    expect(mid.r).toBeGreaterThan(200);
    expect(mid.g).toBeGreaterThan(150);
    expect(mid.b).toBeLessThan(100);
    expect(empty.r).toBeGreaterThan(200);
    expect(empty.g).toBeLessThan(80);
  });

  it('gets monotonically "redder" (red - green) as health drops', () => {
    let prev = -Infinity;
    for (let f = 1; f >= 0; f -= 0.05) {
      const c = healthColor(f);
      const redness = c.r - c.g;
      expect(redness).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = redness;
    }
  });

  it('clamps and handles non-finite input', () => {
    expect(healthColor(5)).toEqual(healthColor(1));
    expect(healthColor(-1)).toEqual(healthColor(0));
    expect(healthColor(Number.NaN)).toEqual(healthColor(0));
  });

  it('caches CSS strings per 2 % step', () => {
    expect(healthColorCss(0.5)).toBe(healthColorCss(0.505));
    expect(healthColorCss(1)).toMatch(/^#[0-9a-f]{6}$/);
    expect(healthColorCss(1)).toBe(rgbToHex(healthColor(1)));
    expect(healthColorCss(0)).not.toBe(healthColorCss(1));
  });
});
