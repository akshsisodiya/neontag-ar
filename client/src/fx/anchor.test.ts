import { describe, expect, it } from 'vitest';
import type { BodyAnchor, Vec2 } from '../types';
import {
  anchorToScreen,
  copyBodyInto,
  createBodyShapes,
  defaultAnchor,
  isBodyUsable,
  pickGunHand,
  plateScale,
  sampleBodyPoint,
  screenToAnchor,
  torsoCentre,
} from './anchor';
import { Rng } from './rng';
import { makeBody } from './test-helpers';

describe('anchor <-> screen mapping', () => {
  it('maps the body frame: origin, right shoulder, hips', () => {
    const body = makeBody({ x: 200, y: 300, scale: 100 });
    const p: Vec2 = { x: 0, y: 0 };
    expect(anchorToScreen(body, 0, 0, p)).toEqual({ x: 200, y: 300 });
    expect(anchorToScreen(body, 0.5, 0, p)).toEqual({ x: 250, y: 300 });
    expect(anchorToScreen(body, 0, 1, p)).toEqual({ x: 200, y: 400 });
  });

  it('round-trips for rotated and scaled bodies', () => {
    const a: BodyAnchor = { u: 0, v: 0 };
    const p: Vec2 = { x: 0, y: 0 };
    for (const angle of [-1.2, -0.3, 0, 0.4, 2.5]) {
      const body = makeBody({ x: 123, y: 456, scale: 37 + angle * 10, angle });
      for (const [u, v] of [
        [0.3, -0.8],
        [-1.2, 2.5],
        [0, 0],
        [3.9, -3.9],
      ]) {
        anchorToScreen(body, u, v, p);
        screenToAnchor(body, p.x, p.y, a);
        expect(a.u).toBeCloseTo(u, 9);
        expect(a.v).toBeCloseTo(v, 9);
      }
    }
  });

  it('follows the person: the same anchor moves with translation and rotation', () => {
    const before = makeBody({ x: 100, y: 200, scale: 80 });
    const after = makeBody({ x: 160, y: 230, scale: 80, angle: Math.PI / 2 });
    const p0 = anchorToScreen(before, 0.25, 0.5, { x: 0, y: 0 });
    const p1 = anchorToScreen(after, 0.25, 0.5, { x: 0, y: 0 });
    expect(p0).toEqual({ x: 120, y: 240 });
    // Rotated 90° clockwise: +u points down the screen, +v points left.
    expect(p1.x).toBeCloseTo(160 - 0.5 * 80, 9);
    expect(p1.y).toBeCloseTo(230 + 0.25 * 80, 9);
  });

  it('handles a degenerate frame without NaN', () => {
    const body = makeBody({ x: 0, y: 0, scale: 50 });
    body.right = { x: 0, y: 0 };
    const a = screenToAnchor(body, 10, 10, { u: 1, v: 1 });
    expect(a).toEqual({ u: 0, v: 0 });
  });
});

describe('body helpers', () => {
  it('plateScale follows SPEC clamp(scale/90, 0.6, 1.35)', () => {
    expect(plateScale(90)).toBe(1);
    expect(plateScale(10)).toBe(0.6);
    expect(plateScale(500)).toBe(1.35);
    expect(plateScale(Number.NaN)).toBe(1);
  });

  it('copyBodyInto deep-copies and reuses the destination objects', () => {
    const src = makeBody({ x: 10, y: 20, scale: 60, angle: 0.2 });
    const dst = createBodyShapes();
    copyBodyInto(dst, src);
    expect(dst).toEqual(src);
    expect(dst.head.c).not.toBe(src.head.c);
    expect(dst.limbs[1].a).not.toBe(src.limbs[1].a);
    const keepLimb = dst.limbs[1];
    const keepTorso0 = dst.torso[0];
    src.limbs[1].a.x = 999;
    expect(dst.limbs[1].a.x).not.toBe(999);
    const src2 = makeBody({ x: 50, y: 60, scale: 70 });
    copyBodyInto(dst, src2);
    expect(dst.limbs[1]).toBe(keepLimb);
    expect(dst.torso[0]).toBe(keepTorso0);
    expect(dst).toEqual(src2);
    // Shrinking arrays (fewer limbs / hands) works too.
    src2.limbs.length = 2;
    src2.hands.length = 1;
    copyBodyInto(dst, src2);
    expect(dst.limbs.length).toBe(2);
    expect(dst.hands.length).toBe(1);
  });

  it('isBodyUsable rejects non-finite frames', () => {
    const b = makeBody({ x: 1, y: 2, scale: 30 });
    expect(isBodyUsable(b)).toBe(true);
    b.origin.x = Number.NaN;
    expect(isBodyUsable(b)).toBe(false);
    const c = makeBody({ x: 1, y: 2, scale: 30 });
    c.scale = 0;
    expect(isBodyUsable(c)).toBe(false);
  });

  it('torsoCentre is the quad centroid', () => {
    const body = makeBody({ x: 100, y: 100, scale: 100 });
    const c = torsoCentre(body, { x: 0, y: 0 });
    expect(c.x).toBeCloseTo(100, 9);
    expect(c.y).toBeCloseTo(172.5, 9);
    body.torso = [];
    expect(torsoCentre(body, { x: 0, y: 0 })).toEqual({ x: 100, y: 170 });
  });

  it('defaultAnchor lands in the right zone', () => {
    const body = makeBody({ x: 200, y: 300, scale: 100 });
    const rng = new Rng(7);
    const a: BodyAnchor = { u: 0, v: 0 };
    defaultAnchor(body, 'head', rng, a);
    expect(Math.abs(a.u)).toBeLessThan(0.1);
    expect(a.v).toBeGreaterThan(-0.95);
    expect(a.v).toBeLessThan(-0.75);
    defaultAnchor(body, 'torso', rng, a);
    expect(Math.abs(a.u)).toBeLessThan(0.2);
    expect(a.v).toBeGreaterThan(0.4);
    expect(a.v).toBeLessThan(0.9);
    for (let i = 0; i < 20; i++) {
      defaultAnchor(body, 'limb', rng, a);
      // Arms are beyond |u| 0.5, legs below the hips.
      expect(Math.abs(a.u) > 0.45 || a.v > 1.45).toBe(true);
    }
    body.limbs = [];
    defaultAnchor(body, 'limb', rng, a);
    expect(Math.abs(a.u)).toBe(0.75);
  });

  it('pickGunHand chooses the highest hand on the body', () => {
    const body = makeBody({ x: 200, y: 300, scale: 100 });
    body.hands = [
      { x: 150, y: 450 },
      { x: 260, y: 330 },
    ];
    expect(pickGunHand(body)).toBe(1);
    body.hands = [];
    expect(pickGunHand(body)).toBe(-1);
  });

  it('sampleBodyPoint stays within the body bounds', () => {
    const body = makeBody({ x: 200, y: 300, scale: 80, angle: 0.3 });
    const rng = new Rng(3);
    const p: Vec2 = { x: 0, y: 0 };
    const b = body.bounds;
    for (let i = 0; i < 500; i++) {
      sampleBodyPoint(body, rng, p);
      expect(p.x).toBeGreaterThanOrEqual(b.x - 1e-6);
      expect(p.x).toBeLessThanOrEqual(b.x + b.w + 1e-6);
      expect(p.y).toBeGreaterThanOrEqual(b.y - 1e-6);
      expect(p.y).toBeLessThanOrEqual(b.y + b.h + 1e-6);
    }
  });
});
