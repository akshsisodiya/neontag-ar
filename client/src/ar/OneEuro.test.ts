import { describe, expect, it } from 'vitest';
import { DEFAULT_ONE_EURO, OneEuroFilter, OneEuroVector, smoothingAlpha } from './OneEuro';
import { rng } from './test-helpers';

function gaussian(r: () => number): () => number {
  return () => {
    const u = Math.max(1e-12, r());
    const v = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
}

function std(xs: number[]): number {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / xs.length);
}

describe('smoothingAlpha', () => {
  it('approaches 1 for long steps and 0 for tiny steps', () => {
    expect(smoothingAlpha(1, 100)).toBeGreaterThan(0.99);
    expect(smoothingAlpha(1, 1e-5)).toBeLessThan(1e-3);
    // tau = 1/(2π) s at 1 Hz; dt = tau → alpha = 0.5
    expect(smoothingAlpha(1, 1 / (2 * Math.PI))).toBeCloseTo(0.5, 9);
  });
});

describe('OneEuroFilter', () => {
  it('passes the first sample through and holds a constant signal', () => {
    const f = new OneEuroFilter();
    expect(f.filter(0.42, 1000)).toBe(0.42);
    for (let i = 1; i < 20; i++) expect(f.filter(0.42, 1000 + i * 33)).toBeCloseTo(0.42, 12);
  });

  it('strongly reduces the jitter of a still signal', () => {
    for (const fps of [15, 30]) {
      const noise = gaussian(rng(7));
      const f = new OneEuroFilter();
      const sigma = 0.015; // landmark jitter in shoulder widths
      const raw: number[] = [];
      const out: number[] = [];
      for (let i = 0; i < 600; i++) {
        const v = 0.5 + sigma * noise();
        const y = f.filter(v, (i * 1000) / fps);
        if (i > 30) {
          raw.push(v);
          out.push(y);
        }
      }
      const ratio = std(out) / std(raw);
      expect(ratio).toBeLessThan(fps === 15 ? 0.5 : 0.4);
    }
  });

  it('follows a walking-speed ramp with less than one frame of lag', () => {
    for (const fps of [15, 30]) {
      const f = new OneEuroFilter();
      const speed = 2.5; // shoulder widths per second (≈ 1 m/s)
      const dt = 1 / fps;
      let lag = 0;
      for (let i = 0; i < fps * 2; i++) {
        const t = i * dt;
        const y = f.filter(speed * t, t * 1000);
        lag = speed * t - y;
      }
      const perFrame = speed * dt;
      expect(lag).toBeGreaterThan(0);
      expect(lag / perFrame).toBeLessThan(1.1);
      if (fps === 15) expect(lag / perFrame).toBeLessThan(0.9);
    }
  });

  it('is scale invariant when the derivative is divided by the object size', () => {
    const a = new OneEuroFilter();
    const b = new OneEuroFilter();
    const noise = gaussian(rng(3));
    const k = 0.2; // e.g. shoulder width in normalized image units
    for (let i = 0; i < 200; i++) {
      const t = i * 66.7;
      const v = Math.sin(i / 10) + 0.02 * noise();
      const ya = a.filter(v, t, 1);
      const yb = b.filter(v * k, t, k);
      expect(yb).toBeCloseTo(ya * k, 9);
    }
  });

  it('ignores non-finite samples and survives repeated timestamps', () => {
    const f = new OneEuroFilter();
    f.filter(1, 0);
    expect(f.filter(Number.NaN, 33)).toBe(1);
    const y = f.filter(2, 33);
    const y2 = f.filter(3, 33); // same timestamp → treated as a 1 ms step: barely moves
    expect(Number.isFinite(y2)).toBe(true);
    expect(y2 - y).toBeLessThan(0.5);
    f.reset();
    expect(f.filter(5, 40)).toBe(5);
  });
});

describe('OneEuroVector', () => {
  it('matches independent scalar filters per channel', () => {
    const n = 6;
    const vec = new OneEuroVector(n, { minCutoff: 1.2, beta: 0.7 });
    const scalars = Array.from({ length: n }, () => new OneEuroFilter({ minCutoff: 1.2, beta: 0.7 }));
    const r = rng(11);
    const input = new Float64Array(n);
    const out = new Float64Array(n);
    for (let i = 0; i < 100; i++) {
      const t = i * 50 + r() * 10;
      for (let c = 0; c < n; c++) input[c] = Math.sin(i / (5 + c)) + r() * 0.01;
      const scale = 0.5 + r();
      vec.filter(input, t, scale, out);
      for (let c = 0; c < n; c++) expect(out[c]).toBeCloseTo(scalars[c].filter(input[c], t, scale), 9);
    }
  });

  it('keeps the previous value for non-finite channels and can filter in place', () => {
    const vec = new OneEuroVector(2);
    const buf = [1, 2];
    vec.filter(buf, 0, 1, buf);
    expect(buf).toEqual([1, 2]);
    const next = [Number.NaN, 2];
    vec.filter(next, 33, 1, next);
    expect(next[0]).toBe(1);
    expect(next[1]).toBeCloseTo(2, 12);
    vec.reset();
    const again = [7, 8];
    vec.filter(again, 50, 1, again);
    expect(again).toEqual([7, 8]);
  });

  it('exposes sane defaults', () => {
    expect(DEFAULT_ONE_EURO.minCutoff).toBeGreaterThan(0);
    expect(DEFAULT_ONE_EURO.beta).toBeGreaterThan(0);
    expect(Object.isFrozen(DEFAULT_ONE_EURO)).toBe(true);
  });
});
