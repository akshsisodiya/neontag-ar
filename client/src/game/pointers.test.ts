import { describe, expect, it } from 'vitest';
import { createPointer, edgePointer } from './pointers';

describe('edgePointer', () => {
  const W = 400;
  const H = 800;
  const inset = 20;

  it('clamps to each side of the inset rectangle', () => {
    const p = createPointer();
    edgePointer(1, 0, W, H, inset, p);
    expect(p).toMatchObject({ active: true, x: W - inset, y: H / 2 });
    expect(p.angle).toBeCloseTo(0, 12);
    edgePointer(-1, 0, W, H, inset, p);
    expect(p.x).toBeCloseTo(inset, 9);
    expect(p.angle).toBeCloseTo(Math.PI, 12);
    edgePointer(0, -1, W, H, inset, p);
    expect(p.y).toBeCloseTo(inset, 9);
    expect(p.x).toBeCloseTo(W / 2, 9);
    edgePointer(0, 5, W, H, inset, p);
    expect(p.y).toBeCloseTo(H - inset, 9);
  });

  it('diagonal directions stop at the first edge they reach', () => {
    const p = createPointer();
    edgePointer(1, 1, W, H, inset, p);
    expect(p.x).toBeCloseTo(W - inset, 9); // the narrow side is reached first in portrait
    expect(p.y).toBeCloseTo(H / 2 + (W / 2 - inset), 9);
    expect(p.angle).toBeCloseTo(Math.PI / 4, 12);
  });

  it('a zero or invalid direction (straight behind) points down', () => {
    const p = createPointer();
    edgePointer(0, 0, W, H, inset, p);
    expect(p.y).toBeCloseTo(H - inset, 9);
    edgePointer(Number.NaN, 1, W, H, inset, p);
    expect(p.y).toBeCloseTo(H - inset, 9);
  });
});
