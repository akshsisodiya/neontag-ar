import { describe, expect, it } from 'vitest';
import {
  clamp,
  clamp01,
  damp,
  easeInCubic,
  easeInOutCubic,
  easeInQuad,
  easeOutBack,
  easeOutCubic,
  easeOutExpo,
  easeOutQuad,
  fadeEnvelope,
  heartbeatPulse,
  invLerp,
  lerp,
  progress,
  smoothstep,
  springStep,
  wobble,
} from './easing';
import type { Spring } from './easing';

describe('basic helpers', () => {
  it('clamps and interpolates', () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-1, 0, 3)).toBe(0);
    expect(clamp01(0.4)).toBe(0.4);
    expect(lerp(10, 20, 0.25)).toBe(12.5);
    expect(invLerp(10, 20, 15)).toBe(0.5);
    expect(invLerp(3, 3, 7)).toBe(0);
    expect(smoothstep(0, 1, -1)).toBe(0);
    expect(smoothstep(0, 1, 2)).toBe(1);
    expect(smoothstep(0, 1, 0.5)).toBeCloseTo(0.5, 9);
  });

  it('computes normalised effect progress', () => {
    expect(progress(150, 100, 100)).toBe(0.5);
    expect(progress(50, 100, 100)).toBe(0);
    expect(progress(500, 100, 100)).toBe(1);
    expect(progress(100, 100, 0)).toBe(1);
  });
});

describe('easing curves', () => {
  const curves = { easeInQuad, easeOutQuad, easeInCubic, easeOutCubic, easeInOutCubic, easeOutExpo, easeOutBack };
  for (const [name, f] of Object.entries(curves)) {
    it(`${name} maps 0 -> 0 and 1 -> 1`, () => {
      expect(f(0)).toBeCloseTo(0, 6);
      expect(f(1)).toBeCloseTo(1, 6);
    });
  }

  it('monotonic curves are monotonic', () => {
    for (const f of [easeInQuad, easeOutQuad, easeInCubic, easeOutCubic, easeInOutCubic, easeOutExpo]) {
      let prev = -Infinity;
      for (let t = 0; t <= 1.0001; t += 0.01) {
        const v = f(Math.min(1, t));
        expect(v).toBeGreaterThanOrEqual(prev - 1e-12);
        prev = v;
      }
    }
  });

  it('easeOutBack overshoots before settling', () => {
    let max = 0;
    for (let t = 0; t <= 1; t += 0.01) max = Math.max(max, easeOutBack(t));
    expect(max).toBeGreaterThan(1.05);
  });

  it('fadeEnvelope rises, holds and falls', () => {
    expect(fadeEnvelope(0, 0.1, 0.2)).toBe(0);
    expect(fadeEnvelope(0.05, 0.1, 0.2)).toBeCloseTo(0.5, 9);
    expect(fadeEnvelope(0.5, 0.1, 0.2)).toBe(1);
    expect(fadeEnvelope(0.9, 0.1, 0.2)).toBeCloseTo(0.5, 9);
    expect(fadeEnvelope(1, 0.1, 0.2)).toBe(0);
  });
});

describe('damp (frame-rate independent smoothing)', () => {
  it('converges towards the target', () => {
    let x = 0;
    for (let i = 0; i < 200; i++) x = damp(x, 10, 12, 1 / 60);
    expect(x).toBeCloseTo(10, 6);
  });

  it('gives the same result for one big step or many small ones', () => {
    const one = damp(0, 100, 8, 0.1);
    let many = 0;
    for (let i = 0; i < 10; i++) many = damp(many, 100, 8, 0.01);
    expect(many).toBeCloseTo(one, 9);
  });
});

describe('springStep', () => {
  it('settles exactly at the target', () => {
    const s: Spring = { x: 0, v: 50 };
    for (let i = 0; i < 300; i++) springStep(s, 1 / 60, 300, 25);
    expect(s.x).toBe(0);
    expect(s.v).toBe(0);
  });

  it('is stable for very large time steps', () => {
    const s: Spring = { x: 1, v: 0 };
    springStep(s, 0.5, 900, 30, 0);
    expect(Number.isFinite(s.x)).toBe(true);
    expect(Math.abs(s.x)).toBeLessThan(1);
  });

  it('moves towards a non-zero target and ignores dt <= 0', () => {
    const s: Spring = { x: 0, v: 0 };
    springStep(s, 0, 100, 10, 1);
    expect(s.x).toBe(0);
    for (let i = 0; i < 240; i++) springStep(s, 1 / 60, 100, 20, 1);
    expect(s.x).toBeCloseTo(1, 4);
  });

  it('a velocity impulse produces a bounded kick that returns to rest', () => {
    const s: Spring = { x: 0, v: 10 };
    let peak = 0;
    for (let i = 0; i < 120; i++) {
      springStep(s, 1 / 60, 340, 24);
      peak = Math.max(peak, s.x);
    }
    expect(peak).toBeGreaterThan(0.2);
    expect(peak).toBeLessThan(1);
    expect(Math.abs(s.x)).toBeLessThan(1e-3);
  });
});

describe('periodic helpers', () => {
  it('heartbeatPulse stays in 0..1, is periodic and has two beats', () => {
    let max = 0;
    let beats = 0;
    let prev = 0;
    let rising = false;
    for (let i = 0; i <= 1000; i++) {
      const t = i / 1000;
      const v = heartbeatPulse(t, 1);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      if (v < prev && rising && prev > 0.3) beats++;
      rising = v > prev;
      prev = v;
      max = Math.max(max, v);
    }
    expect(max).toBeGreaterThan(0.9);
    expect(beats).toBe(2);
    expect(heartbeatPulse(0.3, 1)).toBeCloseTo(heartbeatPulse(2.3, 1), 9);
    expect(heartbeatPulse(-0.7, 1)).toBeCloseTo(heartbeatPulse(0.3, 1), 9);
  });

  it('wobble is bounded and deterministic', () => {
    for (let t = 0; t < 20; t += 0.37) {
      const w = wobble(t, 3);
      expect(Math.abs(w)).toBeLessThanOrEqual(1);
      expect(wobble(t, 3)).toBe(w);
    }
  });
});
