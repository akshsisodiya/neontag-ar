import { describe, expect, it } from 'vitest';
import { anchorToScreen, hitTestBody, screenToAnchor } from '../ar/BodyModel';
import { isBodyUsable } from '../fx/anchor';
import { ARM_TO, buildDroneBody, CORE_R, createDroneBody, HULL_HALF_W, PLATE_V } from './droneBody';
import { pickAimedTarget } from './targeting';

describe('drone body', () => {
  it('core = head, hull = torso, arm tips = limb, outside = miss', () => {
    const b = buildDroneBody(200, 300, 100, 0, createDroneBody());
    expect(isBodyUsable(b)).toBe(true);
    expect(b.scale).toBe(100);
    expect(hitTestBody(b, { x: 200, y: 300 }, 0)?.zone).toBe('head');
    expect(hitTestBody(b, { x: 200 + CORE_R * 100 - 1, y: 300 }, 0)?.zone).toBe('head');
    expect(hitTestBody(b, { x: 200 + 0.4 * 100, y: 300 }, 0)?.zone).toBe('torso');
    expect(hitTestBody(b, { x: 200 + ARM_TO.u * 100, y: 300 + ARM_TO.v * 100 }, 0)?.zone).toBe('limb');
    expect(hitTestBody(b, { x: 200 - ARM_TO.u * 100, y: 300 - ARM_TO.v * 100 }, 0)?.zone).toBe('limb');
    expect(hitTestBody(b, { x: 200, y: 300 + 80 }, 5)).toBeNull();
    // Aim assist tolerance reaches it.
    expect(hitTestBody(b, { x: 200, y: 300 + 0.28 * 100 + 4 }, 5)?.zone).toBe('torso');
  });

  it('banks: shapes rotate with the frame and anchors round-trip', () => {
    const bank = 0.3;
    const b = buildDroneBody(100, 100, 80, bank, createDroneBody());
    expect(b.right.x).toBeCloseTo(Math.cos(bank), 12);
    expect(b.right.y).toBeCloseTo(Math.sin(bank), 12);
    const tip = anchorToScreen(b, { u: HULL_HALF_W * 0.9, v: 0 });
    expect(hitTestBody(b, tip, 0)?.zone).toBe('torso');
    const a = screenToAnchor(b, tip);
    expect(a.u).toBeCloseTo(HULL_HALF_W * 0.9, 9);
    expect(a.v).toBeCloseTo(0, 9);
    // Nameplate anchor above the centre (bank 0: straight up).
    const flat = buildDroneBody(100, 100, 80, 0, createDroneBody());
    expect(flat.headTop.x).toBeCloseTo(100, 9);
    expect(flat.headTop.y).toBeCloseTo(100 + PLATE_V * 80, 9);
  });

  it('bounds contain every shape', () => {
    const b = buildDroneBody(50, 60, 90, -0.35, createDroneBody());
    const pts = [...b.torso, ...b.limbs.flatMap((l) => [l.a, l.b])];
    for (const p of pts) {
      expect(p.x).toBeGreaterThanOrEqual(b.bounds.x);
      expect(p.x).toBeLessThanOrEqual(b.bounds.x + b.bounds.w);
      expect(p.y).toBeGreaterThanOrEqual(b.bounds.y);
      expect(p.y).toBeLessThanOrEqual(b.bounds.y + b.bounds.h);
    }
  });

  it('rebuilding reuses the same objects (no allocation per frame)', () => {
    const b = createDroneBody();
    buildDroneBody(10, 10, 50, 0, b);
    const torso0 = b.torso[0];
    const limb3 = b.limbs[3];
    buildDroneBody(300, 400, 120, 0.2, b);
    expect(b.torso[0]).toBe(torso0);
    expect(b.limbs[3]).toBe(limb3);
    expect(b.torso).toHaveLength(4);
    expect(b.limbs).toHaveLength(4);
  });

  it('the crosshair at a drone centre picks it (and its core)', () => {
    const drone = buildDroneBody(195, 422, 80, 0, createDroneBody());
    const aim = pickAimedTarget([null, drone], { x: 195, y: 422 }, 12);
    expect(aim?.index).toBe(1);
    expect(aim?.hit.zone).toBe('head');
  });
});
