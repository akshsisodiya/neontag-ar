import { describe, expect, it } from 'vitest';
import { BONUS_CLIENT_MIN_CLAIM_MS, BONUS_LIFETIME_MS, WEAPONS } from '../../../shared/constants';
import { aimTolerancePx } from './targeting';
import {
  BONUS_SIDE_MAX_DEG,
  BONUS_SIDE_MIN_DEG,
  BONUS_WARP_MS,
  BonusTarget,
  SCREEN_BAND_BOTTOM,
  SCREEN_BAND_TOP,
  SCREEN_BAND_X,
  SCREEN_FIRST_PASS_MAX_S,
  bonusDistance,
  bonusWinsAim,
  createAvoidBoxes,
  pushAvoidBox,
} from './bonusTarget';

const W = 844;
const H = 390;

describe('BonusTarget spawn bounds', () => {
  it('world mode: 20-60° to either side of the heading, small elevation band', () => {
    const b = new BonusTarget(1);
    const sides = new Set<number>();
    for (let i = 0; i < 200; i++) {
      b.spawn(i, 0, 10_000, 'world', 40, 0, W, H);
      let d = b.baseAz - 40;
      d = ((d + 540) % 360) - 180;
      expect(Math.abs(d)).toBeGreaterThanOrEqual(BONUS_SIDE_MIN_DEG - 1e-9);
      expect(Math.abs(d)).toBeLessThanOrEqual(BONUS_SIDE_MAX_DEG + 1e-9);
      expect(b.baseEl).toBeGreaterThanOrEqual(-5);
      expect(b.baseEl).toBeLessThanOrEqual(12);
      expect(b.dist).toBeGreaterThanOrEqual(3);
      expect(b.dist).toBeLessThanOrEqual(4);
      sides.add(Math.sign(d));
    }
    expect(sides).toEqual(new Set([-1, 1]));
  });

  it('screen mode: stays inside the play band, never under the top bar or the bottom controls', () => {
    const b = new BonusTarget(2);
    for (let i = 0; i < 200; i++) {
      b.spawn(i, 0, 10_000, 'screen', 0, 0, W, H);
      for (let t = 0; t < 10_000; t += 100) {
        b.update(t, 0.1, W, H, null, false);
        expect(b.x).toBeGreaterThanOrEqual(W * SCREEN_BAND_X - 1e-9);
        expect(b.x).toBeLessThanOrEqual(W * (1 - SCREEN_BAND_X) + 1e-9);
        expect(b.y).toBeGreaterThan(H * SCREEN_BAND_TOP);
        expect(b.y).toBeLessThan(H * SCREEN_BAND_BOTTOM);
      }
    }
  });
});

describe('BonusTarget screen mode can be claimed (the crosshair is fixed at the centre)', () => {
  // Every spawn, sampled every 16 ms over its life with nobody in view: it starts away from the crosshair and
  // passes under it (within the weakest weapon's aim tolerance) long enough to aim and fire.
  const sizes: Array<[number, number]> = [
    [844, 390],
    [568, 320],
    [932, 430],
    [1280, 720],
  ];
  for (const reduced of [false, true]) {
    it(`every spawn becomes claimable within its life${reduced ? ' (reduced motion)' : ''}`, () => {
      for (const [w, h] of sizes) {
        const tol = Math.min(...Object.keys(WEAPONS).map((k) => aimTolerancePx(k as keyof typeof WEAPONS, w, h)));
        for (let seed = 1; seed <= 300; seed++) {
          const b = new BonusTarget(seed * 7919);
          b.spawn(1, 0, BONUS_LIFETIME_MS, 'screen', 0, 0, w, h);
          b.update(0, 0, w, h, null, reduced);
          // Not under the crosshair when it appears.
          expect(bonusDistance(b.x, b.y, b.size(w, h, 1), w / 2, h / 2)).toBeGreaterThan(tol);
          let first = -1;
          let inside = 0;
          for (let t = 0; t < BONUS_LIFETIME_MS; t += 16) {
            b.update(t, 0.016, w, h, null, reduced);
            if (!b.hittable(t)) continue;
            if (bonusDistance(b.x, b.y, b.size(w, h, 1), w / 2, h / 2) <= tol) {
              if (first < 0) first = t;
              inside += 16;
            }
          }
          expect(first, `seed ${seed} at ${w}x${h}`).toBeGreaterThan(0);
          expect(first).toBeLessThanOrEqual(((SCREEN_FIRST_PASS_MAX_S * 1000) / (reduced ? 0.75 : 1)) + 100);
          expect(inside, `seed ${seed} at ${w}x${h}: time under the crosshair`).toBeGreaterThanOrEqual(600);
        }
      }
    });
  }

  it('a screen mounted after the spawn starts the sweep then (still claimable)', () => {
    const b = new BonusTarget(11);
    b.spawn(1, 0, BONUS_LIFETIME_MS, 'screen', 0, 0, W, H, 6000);
    let first = -1;
    for (let t = 6000; t < BONUS_LIFETIME_MS && first < 0; t += 16) {
      b.update(t, 0.016, W, H, null, false);
      if (bonusDistance(b.x, b.y, b.size(W, H, 1), W / 2, H / 2) <= 12) first = t;
    }
    expect(first).toBeGreaterThan(6000);
  });
});

describe('BonusTarget hittable gate (A1)', () => {
  it('needs warp >= 0.6 and the client min claim time, and ends at expiry', () => {
    const b = new BonusTarget(3);
    b.spawn(7, 1000, 11_000, 'screen', 0, 0, W, H);
    expect(b.hittable(1000 + BONUS_WARP_MS * 0.6)).toBe(false); // warped, but before the client minimum
    expect(b.hittable(1000 + BONUS_CLIENT_MIN_CLAIM_MS - 1)).toBe(false);
    expect(b.hittable(1000 + BONUS_CLIENT_MIN_CLAIM_MS)).toBe(true);
    expect(b.hittable(10_999)).toBe(true);
    expect(b.hittable(11_000)).toBe(false);
    expect(b.life(6000)).toBeCloseTo(0.5);
    expect(b.warp(1000)).toBe(0);
    expect(b.warp(1000 + BONUS_WARP_MS)).toBe(1);
    b.clear();
    expect(b.hittable(5000)).toBe(false);
  });
});

describe('BonusTarget repulsion', () => {
  it('drifts out of a person box and stays clear of it', () => {
    const b = new BonusTarget(4);
    b.spawn(1, 0, 60_000, 'screen', 0, 0, W, H);
    const avoid = createAvoidBoxes();
    // A person box right where the cache starts.
    b.update(0, 0, W, H, null, false);
    const bx = b.x - 60;
    const by = b.y - 80;
    pushAvoidBox(avoid, bx, by, 120, 160);
    let t = 0;
    for (; t < 4000; t += 16) b.update(t, 0.016, W, H, avoid, false);
    const r = b.size(W, H, 1) * 0.5;
    const inside = b.x > bx - r && b.x < bx + 120 + r && b.y > by - r && b.y < by + 160 + r;
    expect(inside).toBe(false);
  });

  it('allocates nothing per update (same objects, finite values)', () => {
    const b = new BonusTarget(5);
    const avoid = createAvoidBoxes(4);
    pushAvoidBox(avoid, 100, 100, 50, 50);
    for (let i = 0; i < 10; i++) pushAvoidBox(avoid, 0, 0, 1, 1); // capacity respected
    expect(avoid.count).toBe(4);
    b.spawn(1, 0, 10_000, 'screen', 0, 0, W, H);
    for (let t = 0; t < 1000; t += 16) b.update(t, 0.016, W, H, avoid, true);
    expect(Number.isFinite(b.x) && Number.isFinite(b.y)).toBe(true);
  });

  it('centre() pins it under the crosshair (tests)', () => {
    const b = new BonusTarget(6);
    b.spawn(1, 0, 10_000, 'world', 0, 0, W, H);
    b.centre();
    b.update(1000, 0.016, W, H, null, false);
    expect(b.mode).toBe('screen');
    expect(b.x).toBeCloseTo(W / 2);
    expect(b.y).toBeCloseTo(H / 2);
  });

  it('setMode re-places it in the new frame, keeping id and times', () => {
    const b = new BonusTarget(7);
    b.spawn(9, 100, 10_100, 'screen', 0, 0, W, H);
    b.setMode('world', 500, 90, 0);
    expect(b.mode).toBe('world');
    expect(b.id).toBe(9);
    expect(b.expiresAt).toBe(10_100);
    b.update(2000, 0.016, W, H, null, true);
    expect(Math.abs(((b.az - b.baseAz + 540) % 360) - 180)).toBeLessThanOrEqual(1.01);
  });

  it('a world → screen → world round trip (sensor stall) keeps the world direction', () => {
    const b = new BonusTarget(8);
    b.spawn(3, 0, 10_000, 'world', 40, 0, W, H);
    const az = b.baseAz;
    const el = b.baseEl;
    b.setMode('screen', 1000, 0, 0);
    expect(b.mode).toBe('screen');
    b.setMode('world', 1200, 120, 5); // the player turned meanwhile
    expect(b.baseAz).toBe(az);
    expect(b.baseEl).toBe(el);
    // A new target rolls a new direction.
    b.spawn(4, 2000, 12_000, 'world', 40, 0, W, H);
    b.spawn(5, 3000, 13_000, 'world', 40, 0, W, H);
    expect(b.baseAz === az && b.baseEl === el).toBe(false);
  });
});

describe('bonus aim rule (A7): a person always wins', () => {
  it('bonusDistance is 0 inside the core circle', () => {
    expect(bonusDistance(100, 100, 80, 120, 100)).toBe(0);
    expect(bonusDistance(100, 100, 80, 150, 100)).toBe(10);
  });

  it('person inside -> person; ties -> person; strictly closer bonus -> bonus', () => {
    expect(bonusWinsAim(0, 10, 0)).toBe(false); // crosshair inside both
    expect(bonusWinsAim(0, 10, null)).toBe(true);
    expect(bonusWinsAim(5, 10, 5)).toBe(false); // tie
    expect(bonusWinsAim(2, 10, 6)).toBe(true);
    expect(bonusWinsAim(12, 10, null)).toBe(false); // outside the tolerance
    expect(bonusWinsAim(null, 10, null)).toBe(false);
  });
});
