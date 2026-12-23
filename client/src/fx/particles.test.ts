import { describe, expect, it } from 'vitest';
import { ColorTable } from './color';
import { drawParticles, MAX_PARTICLES, ParticleSystem, particleAlpha, PK_EMBER, PK_PIXEL, PK_SMOKE, PK_SPARK } from './particles';
import { SpriteCache } from './sprites';
import { MockCanvas, mockCanvasFactory } from './test-helpers';
import type { MockContext2D } from './test-helpers';

function spawnSimple(ps: ParticleSystem, opts: Partial<{ vx: number; vy: number; life: number; drag: number; gravity: number; kind: number }> = {}): number {
  return ps.spawn(opts.kind ?? PK_SPARK, 0, 0, 0, opts.vx ?? 0, opts.vy ?? 0, opts.life ?? 10, 2, opts.drag ?? 0, opts.gravity ?? 0, 0.5);
}

describe('ParticleSystem integration', () => {
  it('moves with constant velocity when there is no drag or gravity', () => {
    const ps = new ParticleSystem(8);
    spawnSimple(ps, { vx: 100, vy: -50 });
    for (let i = 0; i < 10; i++) ps.update(0.1);
    expect(ps.x[0]).toBeCloseTo(100, 3);
    expect(ps.y[0]).toBeCloseTo(-50, 3);
  });

  it('applies gravity with semi-implicit Euler (v first, then x)', () => {
    const ps = new ParticleSystem(4);
    spawnSimple(ps, { gravity: 100 });
    const dt = 0.01;
    const n = 100;
    for (let i = 0; i < n; i++) ps.update(dt);
    // v_n = g n dt; x_n = g dt^2 n(n+1)/2
    expect(ps.vy[0]).toBeCloseTo(100 * n * dt, 3);
    expect(ps.y[0]).toBeCloseTo((100 * dt * dt * n * (n + 1)) / 2, 2);
  });

  it('applies exponential drag independent of the step size', () => {
    const a = new ParticleSystem(2);
    const b = new ParticleSystem(2);
    spawnSimple(a, { vx: 200, drag: 3 });
    spawnSimple(b, { vx: 200, drag: 3 });
    a.update(0.04);
    for (let i = 0; i < 4; i++) b.update(0.01);
    expect(a.vx[0]).toBeCloseTo(200 * Math.exp(-3 * 0.04), 3);
    expect(b.vx[0]).toBeCloseTo(a.vx[0], 3);
  });

  it('removes particles at the end of their life (swap-remove keeps the rest)', () => {
    const ps = new ParticleSystem(8);
    spawnSimple(ps, { life: 0.05, vx: 1 });
    spawnSimple(ps, { life: 1, vx: 2 });
    spawnSimple(ps, { life: 0.05, vx: 3 });
    spawnSimple(ps, { life: 1, vx: 4 });
    expect(ps.count).toBe(4);
    ps.update(0.1);
    expect(ps.count).toBe(2);
    const vxs = [ps.vx[0], ps.vx[1]].sort();
    expect(vxs).toEqual([2, 4]);
    expect(ps.t(0)).toBeCloseTo(0.1, 5);
  });

  it('never exceeds its capacity and recycles slots for new effects', () => {
    const ps = new ParticleSystem(MAX_PARTICLES);
    for (let i = 0; i < MAX_PARTICLES * 3; i++) spawnSimple(ps, { vx: i });
    expect(ps.count).toBe(MAX_PARTICLES);
    // The newest particles are present.
    let found = false;
    for (let i = 0; i < ps.count; i++) if (ps.vx[i] === MAX_PARTICLES * 3 - 1) found = true;
    expect(found).toBe(true);
  });

  it('ignores non-positive dt and clears', () => {
    const ps = new ParticleSystem(4);
    spawnSimple(ps, { vx: 10 });
    ps.update(0);
    ps.update(Number.NaN);
    ps.update(-1);
    expect(ps.x[0]).toBe(0);
    ps.clear();
    expect(ps.count).toBe(0);
  });

  it('guards against zero lifetimes', () => {
    const ps = new ParticleSystem(4);
    spawnSimple(ps, { life: 0 });
    expect(ps.life[0]).toBeGreaterThan(0);
    expect(ps.t(0)).toBe(0);
  });
});

describe('particleAlpha', () => {
  it('fades in quickly, then out to 0', () => {
    expect(particleAlpha(0)).toBe(0);
    expect(particleAlpha(0.06)).toBeCloseTo(0.94 * (0.5 + 0.5 * 0.94), 6);
    expect(particleAlpha(1)).toBe(0);
    for (let t = 0; t <= 1; t += 0.02) {
      const a = particleAlpha(t);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(1);
    }
    expect(particleAlpha(0.3)).toBeGreaterThan(particleAlpha(0.8));
  });
});

describe('drawParticles', () => {
  it('batches sparks and pixels into few draw calls and restores composite state', () => {
    const colors = new ColorTable();
    const cyan = colors.get('#00E5FF');
    const sprites = new SpriteCache(mockCanvasFactory);
    const canvas = new MockCanvas(400, 400);
    const ctx = canvas.getContext('2d') as MockContext2D;
    const ps = new ParticleSystem(MAX_PARTICLES);
    for (let i = 0; i < 300; i++) ps.spawn(PK_SPARK, i % 2 ? cyan.id : 0, 100, 100, 300, 50, 1, 1, 0, 0, i / 300);
    for (let i = 0; i < 200; i++) ps.spawn(PK_PIXEL, cyan.id, 200, 200, 0, -20, 1, 4, 0, 0, i / 200);
    ps.update(0.1);
    ctx.clearImages();
    drawParticles(ctx as unknown as CanvasRenderingContext2D, ps, colors, sprites);
    // 300 sparks: 2 colours x 4 alpha buckets = at most 8 strokes, not 300.
    // Pixels: 1 colour x 4 buckets fills; no per-particle sprites (Graphite: no glow halos).
    expect(ctx.ops).toBeLessThanOrEqual(8 + 4);
    expect(ctx.images.length).toBe(0);
    expect(ctx.globalCompositeOperation).toBe('source-over');
    expect(ctx.globalAlpha).toBe(1);
  });

  it('draws smoke with a sprite and embers as matte batched dots (no additive blending)', () => {
    const colors = new ColorTable();
    const sprites = new SpriteCache(mockCanvasFactory);
    const canvas = new MockCanvas(400, 400);
    const ctx = canvas.getContext('2d') as MockContext2D;
    const ps = new ParticleSystem(16);
    ps.spawn(PK_SMOKE, 0, 50, 50, 0, 0, 1, 10, 0, 0, 0.2);
    ps.spawn(PK_EMBER, 0, 80, 80, 0, 0, 1, 3, 0, 0, 0.7);
    ps.update(0.2);
    drawParticles(ctx as unknown as CanvasRenderingContext2D, ps, colors, sprites);
    expect(ctx.images.length).toBe(1);
    expect(ctx.images[0].composite).toBe('source-over');
    expect(ctx.ops).toBe(2); // smoke sprite + one fill for the ember
    expect(ctx.globalCompositeOperation).toBe('source-over');
  });
});
