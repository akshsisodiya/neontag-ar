import { describe, expect, it } from 'vitest';
import { createShellFit, fitShell, SHELL_HIT_MS, shellSize, ShieldFrame, ShieldShell } from './shield';
import { makeBody, MockCanvas, mockCanvasFactory, type MockContext2D } from './test-helpers';

function context(): { mock: MockContext2D; ctx: CanvasRenderingContext2D } {
  const mock = new MockCanvas(844, 390).getContext('2d') as MockContext2D;
  return { mock, ctx: mock as unknown as CanvasRenderingContext2D };
}

describe('fitShell', () => {
  const body = makeBody({ x: 400, y: 120, scale: 60 });

  it('covers head, trunk and legs, and hands within reach', () => {
    const f = fitShell(body, 1000, createShellFit());
    const v = (y: number): number => (y - body.origin.y) / body.scale;
    expect(f.v - f.ry).toBeLessThan(v(body.head.c.y - body.head.r));
    for (const l of body.limbs) expect(f.v + f.ry).toBeGreaterThan(v(Math.max(l.a.y, l.b.y) + l.r));
    for (const q of body.torso) expect(Math.abs((q.x - body.origin.x) / body.scale - f.u)).toBeLessThan(f.rx);
    expect(f.rx).toBeLessThan(f.ry);
  });

  it('follows a new pose softly, jumps after a gap, and survives broken numbers', () => {
    const f = fitShell(body, 1000, createShellFit());
    const wide = { ...body, limbs: [...body.limbs, { a: { x: 400, y: 130 }, b: { x: 700, y: 130 }, r: 7, zone: 'limb' as const }] };
    const rest = f.rx;
    fitShell(wide, 1016, f);
    const next = f.rx;
    expect(next).toBeGreaterThan(rest);
    fitShell(wide, 5000, f);
    expect(f.rx).toBeGreaterThan(next);
    expect(f.rx).toBeLessThanOrEqual(f.ry * 0.73);
    fitShell({ ...body, head: { c: { x: NaN, y: NaN }, r: NaN }, torso: [], limbs: [] }, 9000, f);
    for (const n of [f.u, f.v, f.rx, f.ry]) expect(Number.isFinite(n)).toBe(true);
  });
});

describe('ShieldShell', () => {
  it('is painted once per DPR, lights up plates only for a moment after a hit, and restores the context', () => {
    let made = 0;
    const shell = new ShieldShell((w, h) => {
      made++;
      return mockCanvasFactory(w, h);
    });
    const { mock, ctx } = context();
    const body = makeBody({ x: 400, y: 120, scale: 60 });
    const fit = fitShell(body, 0, createShellFit());
    for (let i = 0; i < 5; i++) shell.draw(ctx, body, fit, 0.7, 2, -1, 0, 0);
    expect(made).toBe(1);
    expect(mock.images).toHaveLength(5);
    expect(mock.images[0].srcW).toBe(shellSize(2).w);
    const rest = mock.ops;
    shell.draw(ctx, body, fit, 0.7, 2, 100, 0, 0.6);
    expect(mock.ops - rest).toBeGreaterThan(8);
    const after = mock.ops;
    shell.draw(ctx, body, fit, 0.7, 2, SHELL_HIT_MS + 1, NaN, 0.6);
    expect(mock.ops - after).toBe(1);
    expect(made).toBe(1);
    const { w, h } = shellSize(2);
    expect(w * h * 4).toBeLessThan(1.6 * 1024 * 1024);
  });
});

describe('ShieldFrame', () => {
  it('draws one cached quarter mirrored into the four corners', () => {
    let made = 0;
    const frame = new ShieldFrame((w, h) => {
      made++;
      return mockCanvasFactory(w, h);
    });
    const { mock, ctx } = context();
    frame.draw(ctx, 844, 390, 1, 0.5);
    frame.draw(ctx, 844, 390, 1, 0.5);
    expect(made).toBe(1);
    expect(mock.images).toHaveLength(8);
    const at = new Set(mock.images.slice(0, 4).map((c) => `${Math.round(c.cx)},${Math.round(c.cy)}`));
    expect(at).toEqual(new Set(['211,98', '633,98', '211,293', '633,293']));
    expect(ctx.globalAlpha).toBe(1);
    frame.draw(ctx, 844, 390, 1, 0);
    expect(mock.images).toHaveLength(8);
    frame.draw(ctx, 390, 844, 1, 0.5); // turned phone
    expect(made).toBe(2);
  });
});
