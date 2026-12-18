import { describe, expect, it } from 'vitest';
import type { Landmark } from '../types';
import { RollingStats, cropGeometry, isFullFrame, mapToFullFrame, MIN_CROP_SIZE, normalizeCrop, toLandmark } from './frameMath';

describe('normalizeCrop', () => {
  it('keeps valid crops and returns frozen copies', () => {
    const c = normalizeCrop({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
    expect(c).toEqual({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
    expect(Object.isFrozen(c)).toBe(true);
  });

  it('clamps to the frame and handles negative sizes', () => {
    const clamped = normalizeCrop({ x: -0.2, y: 0.5, w: 0.7, h: 0.8 });
    expect(clamped.x).toBe(0);
    expect(clamped.y).toBe(0.5);
    expect(clamped.w).toBeCloseTo(0.5, 12);
    expect(clamped.h).toBeCloseTo(0.5, 12);
    const flipped = normalizeCrop({ x: 0.8, y: 0.6, w: -0.4, h: -0.2 });
    expect(flipped.x).toBeCloseTo(0.4, 12);
    expect(flipped.w).toBeCloseTo(0.4, 12);
    expect(flipped.y).toBeCloseTo(0.4, 12);
    expect(flipped.h).toBeCloseTo(0.2, 12);
  });

  it('grows degenerate crops to the minimum size inside the frame', () => {
    const c = normalizeCrop({ x: 0.99, y: 0.5, w: 0, h: 0.01 });
    expect(c.w).toBeCloseTo(MIN_CROP_SIZE, 12);
    expect(c.h).toBeCloseTo(MIN_CROP_SIZE, 12);
    expect(c.x + c.w).toBeLessThanOrEqual(1 + 1e-12);
    expect(c.y).toBeCloseTo(0.5 + 0.005 - MIN_CROP_SIZE / 2, 12);
  });

  it('falls back to the full frame for missing / non-finite input', () => {
    expect(normalizeCrop(null)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(normalizeCrop({ x: Number.NaN, y: 0, w: 1, h: 1 })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(isFullFrame(normalizeCrop(undefined))).toBe(true);
    expect(isFullFrame({ x: 0.1, y: 0, w: 0.9, h: 1 })).toBe(false);
  });
});

describe('cropGeometry', () => {
  it('scales the full frame so the longest side is detectMaxSize', () => {
    expect(cropGeometry({ x: 0, y: 0, w: 1, h: 1 }, 1280, 720, 640)).toEqual({ sx: 0, sy: 0, sw: 1280, sh: 720, dw: 640, dh: 360 });
    const portrait = cropGeometry({ x: 0, y: 0, w: 1, h: 1 }, 720, 1280, 640);
    expect([portrait.dw, portrait.dh]).toEqual([360, 640]);
  });

  it('reads the crop region and never upscales', () => {
    const g = cropGeometry({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, 1280, 720, 640);
    expect(g).toEqual({ sx: 320, sy: 180, sw: 640, sh: 360, dw: 640, dh: 360 });
    const small = cropGeometry({ x: 0.3, y: 0.3, w: 0.2, h: 0.2 }, 1280, 720, 640);
    expect([small.dw, small.dh]).toEqual([256, 144]);
  });

  it('keeps the aspect ratio of the crop', () => {
    // 0.37·1920 = 710 px wide, 0.61·1080 = 659 px tall: the width is the longest side.
    const g = cropGeometry({ x: 0.1, y: 0.2, w: 0.37, h: 0.61 }, 1920, 1080, 512);
    expect(g.dw).toBe(512);
    expect(g.dh).toBe(475);
    expect(g.dw / g.dh).toBeCloseTo(g.sw / g.sh, 2);
  });
});

describe('toLandmark / mapToFullFrame', () => {
  it('uses min(visibility, presence) with missing scores counting as 1', () => {
    expect(toLandmark({ x: 0.1, y: 0.2, z: -0.3, visibility: 0.9, presence: 0.4 })).toEqual({ x: 0.1, y: 0.2, z: -0.3, v: 0.4 });
    expect(toLandmark({ x: 0.1, y: 0.2, z: 0, visibility: 0.7 }).v).toBe(0.7);
    expect(toLandmark({ x: 0.1, y: 0.2, z: 0 }).v).toBe(1);
    expect(toLandmark({ x: 0, y: 0, z: Number.NaN, visibility: Number.NaN, presence: 2 }).v).toBe(1);
    expect(toLandmark({ x: 0, y: 0, z: Number.NaN, visibility: -1 }).z).toBe(0);
    expect(toLandmark({ x: 0, y: 0, z: 0, visibility: -1 }).v).toBe(0);
  });

  it('maps crop-relative landmarks into full-frame coordinates', () => {
    const lms: Landmark[] = [
      { x: 0, y: 0, z: 0.5, v: 1 },
      { x: 1, y: 1, z: -0.2, v: 1 },
      { x: 0.5, y: 0.25, z: 0, v: 0.5 },
    ];
    mapToFullFrame(lms, { x: 0.25, y: 0.2, w: 0.5, h: 0.4 });
    expect(lms[0]).toEqual({ x: 0.25, y: 0.2, z: 0.25, v: 1 });
    expect(lms[1].x).toBeCloseTo(0.75, 12);
    expect(lms[1].y).toBeCloseTo(0.6, 12);
    expect(lms[1].z).toBeCloseTo(-0.1, 12);
    expect(lms[2].x).toBeCloseTo(0.5, 12);
    expect(lms[2].y).toBeCloseTo(0.3, 12);
    expect(lms[2].v).toBe(0.5);
  });

  it('is the identity for the full frame', () => {
    const lms: Landmark[] = [{ x: 0.3, y: 0.7, z: 0.1, v: 1 }];
    mapToFullFrame(lms, { x: 0, y: 0, w: 1, h: 1 });
    expect(lms[0]).toEqual({ x: 0.3, y: 0.7, z: 0.1, v: 1 });
  });
});

describe('RollingStats', () => {
  it('measures fps over the window and EMAs of inference and latency', () => {
    const s = new RollingStats(2000, 0.5);
    expect(s.snapshot(0)).toEqual({ fps: 0, inferenceMs: 0, latencyMs: 0 });
    for (let i = 0; i <= 20; i++) s.record(1000 + i * 100, 40, 60);
    const snap = s.snapshot(3000);
    expect(snap.fps).toBeCloseTo(10, 6);
    expect(snap.inferenceMs).toBeCloseTo(40, 9);
    expect(snap.latencyMs).toBeCloseTo(60, 9);
    s.record(3100, 80, 100);
    expect(s.snapshot(3100).inferenceMs).toBeCloseTo(60, 9);
  });

  it('reports 0 fps when frames stopped and only counts recent frames', () => {
    const s = new RollingStats(1000);
    for (let i = 0; i < 10; i++) s.record(i * 50, 10, 10); // 20 fps burst
    for (let i = 1; i <= 5; i++) s.record(450 + i * 200, 10, 10); // then 5 fps
    expect(s.snapshot(1500).fps).toBeCloseTo(5, 6);
    expect(s.snapshot(5000).fps).toBe(0);
    s.reset();
    expect(s.snapshot(5000)).toEqual({ fps: 0, inferenceMs: 0, latencyMs: 0 });
  });

  it('wraps around its ring buffer', () => {
    const s = new RollingStats(10_000, 0.15, 8);
    for (let i = 0; i < 30; i++) s.record(i * 40, 1, 1);
    expect(s.snapshot(29 * 40).fps).toBeCloseTo(25, 6);
  });
});
