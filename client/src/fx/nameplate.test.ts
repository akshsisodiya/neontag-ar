import { describe, expect, it } from 'vitest';
import {
  confidenceAlpha,
  confidenceDots,
  declutterPlates,
  GHOST_DRAIN_MS,
  GHOST_HOLD_MS,
  HealthMeter,
  healthTicks,
} from './nameplate';
import type { PlateBox } from './nameplate';

describe('HealthMeter (damage ghost)', () => {
  it('starts at the first value without a ghost', () => {
    const m = new HealthMeter();
    m.update(0.8, 0);
    expect(m.value).toBe(0.8);
    expect(m.ghost).toBe(0.8);
  });

  it('drops immediately, holds the ghost, then drains it within ~400 ms', () => {
    const m = new HealthMeter();
    m.update(1, 0);
    m.update(0.8, 1000);
    expect(m.value).toBe(0.8);
    expect(m.ghost).toBe(1);
    expect(m.hitAt).toBe(1000);
    m.update(0.8, 1000 + GHOST_HOLD_MS);
    expect(m.ghost).toBe(1);
    m.update(0.8, 1000 + GHOST_HOLD_MS + GHOST_DRAIN_MS / 2);
    expect(m.ghost).toBeGreaterThan(0.8);
    expect(m.ghost).toBeLessThan(1);
    m.update(0.8, 1000 + GHOST_HOLD_MS + GHOST_DRAIN_MS + 1);
    expect(m.ghost).toBeCloseTo(0.8, 9);
  });

  it('stacks consecutive hits from the current ghost position', () => {
    const m = new HealthMeter();
    m.update(1, 0);
    m.update(0.9, 100);
    m.update(0.75, 150);
    expect(m.value).toBe(0.75);
    expect(m.ghost).toBe(1);
  });

  it('snaps up on heal / respawn without a ghost', () => {
    const m = new HealthMeter();
    m.update(0.2, 0);
    m.update(1, 50);
    expect(m.value).toBe(1);
    expect(m.ghost).toBe(1);
  });

  it('clamps garbage input', () => {
    const m = new HealthMeter();
    m.update(Number.NaN, 0);
    expect(m.value).toBe(0);
    m.reset(3);
    expect(m.value).toBe(1);
  });
});

describe('health bar ticks', () => {
  it('places a tick every 25 HP', () => {
    expect(healthTicks(100, [])).toEqual([0.25, 0.5, 0.75]);
    expect(healthTicks(150, []).length).toBe(5);
    expect(healthTicks(200, [])).toEqual([0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]);
    expect(healthTicks(25, [])).toEqual([]);
    expect(healthTicks(0, [])).toEqual([]);
  });

  it('reuses the output array', () => {
    const out = [9, 9, 9, 9, 9, 9];
    expect(healthTicks(100, out)).toBe(out);
    expect(out.length).toBe(3);
  });
});

describe('identity confidence', () => {
  it('maps confidence to 0..3 dots', () => {
    expect(confidenceDots(0)).toBe(0);
    expect(confidenceDots(Number.NaN)).toBe(0);
    expect(confidenceDots(0.2)).toBe(1);
    expect(confidenceDots(0.5)).toBe(2);
    expect(confidenceDots(0.9)).toBe(3);
  });

  it('dims unsure identities', () => {
    expect(confidenceAlpha(1)).toBe(1);
    expect(confidenceAlpha(0)).toBeCloseTo(0.55, 9);
    expect(confidenceAlpha(0.3)).toBeGreaterThan(confidenceAlpha(0.1));
  });
});

describe('declutterPlates', () => {
  const box = (cx: number, bottom: number, w = 100, h = 30): PlateBox => ({ cx, bottom, w, h, dy: 0, active: true });

  it('pushes the higher of two overlapping plates up until they no longer overlap', () => {
    const a = box(100, 200);
    const b = box(120, 210);
    declutterPlates([a, b], 4);
    expect(b.dy).toBe(0);
    expect(a.dy).toBeLessThan(0);
    const aBottom = a.bottom + a.dy;
    const bTop = b.bottom + b.dy - b.h;
    expect(aBottom).toBeLessThanOrEqual(bTop - 4 + 1e-9);
  });

  it('leaves separated or inactive plates alone', () => {
    const a = box(100, 200);
    const b = box(400, 200);
    const c = { ...box(110, 205), active: false };
    declutterPlates([a, b, c], 4);
    expect(a.dy).toBe(0);
    expect(b.dy).toBe(0);
    expect(c.dy).toBe(0);
  });

  it('resolves a stack of three', () => {
    const boxes = [box(100, 200), box(105, 205), box(110, 210)];
    declutterPlates(boxes, 2);
    const spans = boxes.map((b) => [b.bottom + b.dy - b.h, b.bottom + b.dy]).sort((p, q) => p[0] - q[0]);
    for (let i = 1; i < spans.length; i++) expect(spans[i][0]).toBeGreaterThanOrEqual(spans[i - 1][1] + 2 - 1e-9);
  });
});
