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
import { buildDroneBody, createDroneBody } from '../game/droneBody';
import { clearOfPanels, clearPointer, type ClearPlace } from './plate';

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

describe('clearOfPanels', () => {
  // A phone in landscape, 844 wide, with the match clock in the middle.
  const clock = { x: 376, y: 14, w: 92, h: 32 };
  const place = (): ClearPlace => ({ cx: 0, bottom: 0, side: 0, floor: -Infinity });
  const over = (o: ClearPlace, w: number, h: number, p = clock): boolean => o.cx + w / 2 > p.x && o.cx - w / 2 < p.x + p.w && o.bottom > p.y && o.bottom - h < p.y + p.h;

  it('leaves a plate alone that is in nobody’s way', () => {
    const o = place();
    clearOfPanels(o, 200, 90, 70, 24, 200, 120, 18, 21, [clock], 844);
    expect([o.cx, o.bottom, o.side]).toEqual([200, 90, 0]);
    clearOfPanels(o, 422, 40, 70, 24, 422, 70, 18, 21, [], 844);
    expect([o.cx, o.bottom, o.side]).toEqual([422, 40, 0]);
  });

  it('moves it from under the clock to the side of the head, and the face stays free', () => {
    const o = place();
    clearOfPanels(o, 422, 40, 70, 24, 422, 60, 18, 21, [clock], 844);
    expect(Math.abs(o.side)).toBe(1);
    expect(over(o, 70, 24)).toBe(false);
    expect(Math.abs(o.cx - 422)).toBeGreaterThan(35 + 18);
  });

  it('takes the other side at the edge of the screen, and stays on the side it has', () => {
    const o = place();
    const corner = { x: 0, y: 0, w: 120, h: 50 };
    clearOfPanels(o, 50, 44, 70, 24, 50, 70, 18, 21, [corner], 844);
    expect(o.side).toBe(1);
    // In the middle the left side comes first, but the plate is already on the right.
    clearOfPanels(o, 422, 40, 70, 24, 422, 60, 18, 21, [clock], 844);
    expect(o.side).toBe(1);
  });

  it('goes straight below the panel when the head itself is behind it', () => {
    const o = place();
    clearOfPanels(o, 422, 30, 70, 24, 422, 20, 18, 21, [clock], 844);
    expect(o.side).toBe(2);
    expect(o.cx).toBe(422);
    expect(over(o, 70, 24)).toBe(false);
  });

  it('goes below a second panel that hangs under the first', () => {
    const o = place();
    const banner = { x: 344, y: 52, w: 156, h: 28 };
    clearOfPanels(o, 422, 40, 70, 24, 422, 58, 12, 14, [clock, banner], 844);
    expect([over(o, 70, 24), over(o, 70, 24, banner)]).toEqual([false, false]);
  });

  it('stands beside the rotors of a drone, not on them', () => {
    const b = buildDroneBody(422, 80, 90, 0, createDroneBody());
    const o = place();
    clearOfPanels(o, 422, 62, 92, 33, b.head.c.x, b.head.c.y, b.head.r, b.bounds.w / 2, [{ ...clock, h: 40 }], 844);
    expect(Math.abs(o.side)).toBe(1);
    const rotors = Math.max(...b.limbs.map((l) => Math.abs(l.b.x - 422) + l.r));
    expect(Math.abs(o.cx - 422) - 46).toBeGreaterThan(rotors);
  });

  it('arrows at the edge leave the panels by the shorter way', () => {
    const status = { x: 14, y: 14, w: 180, h: 72 };
    const at = (x: number, y: number): { x: number; y: number } => {
      const p = { x, y };
      clearPointer(p, 18, [status, { x: 736, y: 14, w: 94, h: 44 }], 844);
      return p;
    };
    expect(at(28, 80)).toEqual({ x: 28, y: 104 });
    expect(at(190, 28)).toEqual({ x: 212, y: 28 });
    expect(at(740, 28)).toEqual({ x: 718, y: 28 });
    expect(at(28, 200)).toEqual({ x: 28, y: 200 });
  });

  it('two plates below a panel part downwards', () => {
    const box = (bottom: number): PlateBox => ({ cx: 422, bottom, w: 70, h: 24, dy: 0, floor: 75, active: true });
    const [a, b] = [box(75), box(80)];
    declutterPlates([a, b], 2);
    expect(a.bottom + a.dy).toBeGreaterThanOrEqual(75);
    expect(b.bottom + b.dy - (a.bottom + a.dy)).toBeGreaterThanOrEqual(26);
  });
});
