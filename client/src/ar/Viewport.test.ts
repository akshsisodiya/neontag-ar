import { describe, expect, it } from 'vitest';
import { Viewport } from './Viewport';
import { rng } from './test-helpers';

function vp(screenW: number, screenH: number, videoW: number, videoH: number, zoom = 1, mirror = false): Viewport {
  return new Viewport({ screenW, screenH, videoW, videoH, zoom, mirror });
}

describe('Viewport', () => {
  it('maps the video centre to the screen centre (cover)', () => {
    const v = vp(390, 844, 1280, 720);
    const c = v.toScreen({ x: 0.5, y: 0.5 });
    expect(c.x).toBeCloseTo(195);
    expect(c.y).toBeCloseTo(422);
  });

  it('scales with object-fit: cover (fills the screen, crops the overflow)', () => {
    // Landscape video on a portrait phone: height fills, width overflows.
    const v = vp(390, 844, 1280, 720);
    expect(v.pxPerVideoPx).toBeCloseTo(844 / 720);
    expect(v.toScreen({ x: 0.5, y: 0 }).y).toBeCloseTo(0);
    expect(v.toScreen({ x: 0.5, y: 1 }).y).toBeCloseTo(844);
    const left = v.toScreen({ x: 0, y: 0.5 }).x;
    expect(left).toBeCloseTo((390 - 1280 * (844 / 720)) / 2);
    // Same aspect: exact fit.
    const w = vp(720, 1280, 720, 1280);
    expect(w.toScreen({ x: 1, y: 1 })).toEqual({ x: 720, y: 1280 });
    expect(w.pxPerVideoPx).toBe(1);
  });

  it('round-trips toScreen/toVideo for random configs (mirror, zoom)', () => {
    const r = rng(42);
    for (let i = 0; i < 200; i++) {
      const v = vp(200 + r() * 1200, 200 + r() * 1200, 320 + r() * 1600, 240 + r() * 1600, 1 + r() * 2, r() < 0.5);
      const p = { x: r() * 1.4 - 0.2, y: r() * 1.4 - 0.2 };
      const back = v.toVideo(v.toScreen(p));
      expect(back.x).toBeCloseTo(p.x, 9);
      expect(back.y).toBeCloseTo(p.y, 9);
      const s = { x: r() * 800, y: r() * 800 };
      const s2 = v.toScreen(v.toVideo(s));
      expect(s2.x).toBeCloseTo(s.x, 7);
      expect(s2.y).toBeCloseTo(s.y, 7);
    }
  });

  it('mirrors horizontally', () => {
    const plain = vp(400, 800, 720, 1280);
    const mirrored = vp(400, 800, 720, 1280, 1, true);
    const a = mirrored.toScreen({ x: 0.2, y: 0.3 });
    const b = plain.toScreen({ x: 0.8, y: 0.3 });
    expect(a.x).toBeCloseTo(b.x);
    expect(a.y).toBeCloseTo(b.y);
    // Screen-left point maps to the right side of the camera image.
    expect(mirrored.toVideo({ x: 10, y: 400 }).x).toBeGreaterThan(0.5);
  });

  it('zooms around the screen centre', () => {
    const v1 = vp(400, 800, 720, 1280, 1);
    const v2 = vp(400, 800, 720, 1280, 2);
    const p = { x: 0.7, y: 0.6 };
    const a = v1.toScreen(p);
    const b = v2.toScreen(p);
    expect(b.x - 200).toBeCloseTo(2 * (a.x - 200));
    expect(b.y - 400).toBeCloseTo(2 * (a.y - 400));
    expect(v2.toScreen({ x: 0.5, y: 0.5 })).toEqual(v1.toScreen({ x: 0.5, y: 0.5 }));
    expect(v2.pxPerVideoPx).toBeCloseTo(2 * v1.pxPerVideoPx);
  });

  it('computes the visible crop (cover overflow, zoom, mirror)', () => {
    const v = vp(390, 844, 720, 1280);
    const c = v.visibleCrop();
    const s0 = 844 / 1280;
    const overflow = (720 * s0 - 390) / 2 / (720 * s0);
    expect(c.x).toBeCloseTo(overflow);
    expect(c.w).toBeCloseTo(1 - 2 * overflow);
    expect(c.y).toBeCloseTo(0);
    expect(c.h).toBeCloseTo(1);

    v.configure({ ...v.config, zoom: 2 });
    const z = v.visibleCrop();
    expect(z.w).toBeCloseTo((1 - 2 * overflow) / 2);
    expect(z.x + z.w / 2).toBeCloseTo(0.5);
    expect(z.y).toBeCloseTo(0.25);
    expect(z.h).toBeCloseTo(0.5);

    v.configure({ ...v.config, mirror: true });
    const m = v.visibleCrop();
    expect(m.x).toBeCloseTo(z.x);
    expect(m.w).toBeCloseTo(z.w);
  });

  it('clamps the crop to the frame when zoomed out below cover', () => {
    const v = vp(400, 400, 400, 400, 0.5);
    expect(v.visibleCrop()).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('handles degenerate configs (video not loaded yet, bad zoom)', () => {
    const v = vp(400, 300, 0, 0, 0);
    expect(v.config.zoom).toBe(1);
    expect(v.config.videoW).toBe(400);
    const p = v.toScreen({ x: 0.25, y: 0.5 });
    expect(p).toEqual({ x: 100, y: 150 });
    expect(Number.isFinite(v.toVideo({ x: 10, y: 10 }).x)).toBe(true);
    const bad = vp(Number.NaN, -5, 640, 480, Number.POSITIVE_INFINITY);
    expect(Number.isFinite(bad.toScreen({ x: 0.5, y: 0.5 }).x)).toBe(true);
  });

  it('toScreenXY writes into the given object', () => {
    const v = vp(400, 800, 720, 1280, 1.5, true);
    const out = { x: 0, y: 0 };
    const ret = v.toScreenXY(0.3, 0.4, out);
    expect(ret).toBe(out);
    expect(out).toEqual(v.toScreen({ x: 0.3, y: 0.4 }));
  });
});
