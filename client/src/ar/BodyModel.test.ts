import { describe, expect, it } from 'vitest';
import type { BodyShapes, Landmark } from '../types';
import { LM } from '../types';
import { anchorToScreen, buildBody, distToPolygon, distToSegment, hitTestBody, pointInPolygon, screenToAnchor, wireAnchor } from './BodyModel';
import { Viewport } from './Viewport';
import { rng, uprightPose } from './test-helpers';

// 1000×1000 screen showing a 1000×1000 video: screen px = normalized × 1000.
const VIEW = new Viewport({ screenW: 1000, screenH: 1000, videoW: 1000, videoH: 1000, zoom: 1, mirror: false });
const SPEC = { cx: 0.5, shoulderY: 0.3, shoulderW: 0.2, torsoH: 0.25, thighH: 0.18 };

function body(lms: Landmark[] = uprightPose(SPEC), view = VIEW): BodyShapes {
  const b = buildBody(lms, view);
  if (!b) throw new Error('body expected');
  return b;
}

function rotate(lms: Landmark[], deg: number): Landmark[] {
  const t = (deg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  return lms.map((l) => ({
    x: 0.5 + (l.x - 0.5) * c - (l.y - 0.5) * s,
    y: 0.5 + (l.x - 0.5) * s + (l.y - 0.5) * c,
    z: l.z,
    v: l.v,
  }));
}

function withVis(lms: Landmark[], over: Record<number, number>): Landmark[] {
  return lms.map((l, i) => (i in over ? { ...l, v: over[i] } : l));
}

describe('buildBody', () => {
  it('builds the expected frame and shapes for an upright person', () => {
    const b = body();
    expect(b.scale).toBeCloseTo(200);
    expect(b.origin.x).toBeCloseTo(500);
    expect(b.origin.y).toBeCloseTo(300);
    expect(b.down.x).toBeCloseTo(0);
    expect(b.down.y).toBeCloseTo(1);
    expect(b.right.x).toBeCloseTo(1);
    expect(b.right.y).toBeCloseTo(0);
    // Head centred between the ears, radius clamped to [0.26, 0.5]·scale.
    expect(b.head.c.x).toBeCloseTo(500);
    expect(b.head.c.y).toBeCloseTo(187.5);
    expect(b.head.r).toBeCloseTo(52); // 0.6·84 = 50.4 < 0.26·200
    expect(b.headTop.y).toBeCloseTo(187.5 - 52 * 1.35);
    expect(b.headTop.x).toBeCloseTo(500);
    // Torso quad: screen-left shoulder, screen-right shoulder, screen-right hip, screen-left hip (padded 8 %).
    expect(b.torso).toHaveLength(4);
    expect(b.torso[0].x).toBeLessThan(400);
    expect(b.torso[1].x).toBeGreaterThan(600);
    expect(b.torso[2].x).toBeGreaterThan(562);
    expect(b.torso[3].x).toBeLessThan(438);
    expect(b.torso[2].y).toBeGreaterThan(550);
    // Neck + 2×(upper arm, forearm) + 2×(thigh, shin).
    expect(b.limbs).toHaveLength(9);
    expect(b.limbs[0].zone).toBe('torso');
    expect(b.limbs[0].r).toBeCloseTo(40);
    expect(b.limbs.slice(1).every((c) => c.zone === 'limb')).toBe(true);
    expect(b.limbs.map((c) => Math.round(c.r))).toEqual([40, 28, 24, 28, 24, 38, 28, 38, 28]);
    // Hands at the wrists.
    expect(b.hands).toHaveLength(2);
    expect(b.hands[0].x).toBeCloseTo(620);
    expect(b.hands[0].y).toBeCloseTo(562.5);
  });

  it('bounds contain every shape', () => {
    const b = body();
    const inside = (x: number, y: number): boolean =>
      x >= b.bounds.x - 1e-9 && x <= b.bounds.x + b.bounds.w + 1e-9 && y >= b.bounds.y - 1e-9 && y <= b.bounds.y + b.bounds.h + 1e-9;
    expect(inside(b.head.c.x, b.head.c.y - b.head.r)).toBe(true);
    for (const p of b.torso) expect(inside(p.x, p.y)).toBe(true);
    for (const c of b.limbs) {
      expect(inside(c.a.x - c.r, c.a.y)).toBe(true);
      expect(inside(c.b.x + c.r, c.b.y + c.r)).toBe(true);
    }
  });

  it('requires both shoulders with v ≥ 0.2, or a clearly visible face', () => {
    expect(buildBody(withVis(uprightPose(SPEC), { [LM.LEFT_SHOULDER]: 0.15, [LM.NOSE]: 0.4 }), VIEW)).toBeNull();
    expect(buildBody(withVis(uprightPose(SPEC), { [LM.LEFT_SHOULDER]: 0.15, [LM.LEFT_EAR]: 0.4, [LM.RIGHT_EAR]: 0.4 }), VIEW)).toBeNull();
    expect(buildBody(withVis(uprightPose(SPEC), { [LM.LEFT_SHOULDER]: 0.15, [LM.LEFT_EAR]: 0.1 }), VIEW)).not.toBeNull();
    const closeUp = buildBody(withVis(uprightPose(SPEC), { [LM.LEFT_SHOULDER]: 0.03, [LM.RIGHT_SHOULDER]: 0.03 }), VIEW);
    expect(closeUp && hitTestBody(closeUp, closeUp.head.c, 0)?.zone).toBe('head');
    expect(buildBody(withVis(uprightPose(SPEC), { [LM.RIGHT_SHOULDER]: 0.2 }), VIEW)).not.toBeNull();
    expect(buildBody([], VIEW)).toBeNull();
  });

  it('estimates hips and uses the nose for "down" when hips are unreliable', () => {
    const b = body(withVis(uprightPose(SPEC), { [LM.LEFT_HIP]: 0.1, [LM.RIGHT_HIP]: 0.1 }));
    expect(b.down.y).toBeCloseTo(1);
    // Estimated hips: shoulders + down·1.45·scale (plus padding).
    expect(b.torso[2].y).toBeGreaterThan(300 + 1.45 * 200);
    // No thighs without reliable hips; shins remain.
    expect(b.limbs).toHaveLength(7);
  });

  it('falls back to screen-down and a default head without nose, ears or hips', () => {
    const lms = withVis(uprightPose(SPEC), {
      [LM.NOSE]: 0,
      [LM.LEFT_EAR]: 0,
      [LM.RIGHT_EAR]: 0,
      [LM.LEFT_HIP]: 0,
      [LM.RIGHT_HIP]: 0,
      [LM.LEFT_WRIST]: 0,
      [LM.RIGHT_WRIST]: 0,
    });
    const b = body(lms);
    expect(b.down).toEqual({ x: 0, y: 1 });
    expect(b.head.c.y).toBeCloseTo(300 - 0.75 * 200);
    expect(b.head.r).toBeCloseTo(0.36 * 200);
    expect(b.hands).toEqual([{ x: 500, y: 300 + 0.9 * 200 }]);
  });

  it('robustifies the scale for people turned sideways', () => {
    const lms = uprightPose(SPEC);
    lms[LM.LEFT_SHOULDER] = { ...lms[LM.LEFT_SHOULDER], x: 0.505 };
    lms[LM.RIGHT_SHOULDER] = { ...lms[LM.RIGHT_SHOULDER], x: 0.495 };
    // max(|LS−RS| = 10, 0.45·torso = 112.5, 1.5·|LE−RE| = 126)
    expect(body(lms).scale).toBeCloseTo(126);
    // Without reliable ears the shoulder → hip distance dominates.
    expect(body(withVis(lms, { [LM.LEFT_EAR]: 0.1 })).scale).toBeCloseTo(0.45 * 250);
    // Minimum scale with everything collapsed.
    const tiny = uprightPose({ cx: 0.5, shoulderY: 0.5, shoulderW: 0.001, torsoH: 0.002, thighH: 0.002 });
    expect(body(tiny).scale).toBe(10);
  });

  it('orders the torso left-to-right on screen when mirrored', () => {
    const mirror = new Viewport({ ...VIEW.config, mirror: true });
    const b = body(uprightPose(SPEC), mirror);
    expect(b.torso[0].x).toBeLessThan(b.torso[1].x);
    expect(b.torso[3].x).toBeLessThan(b.torso[2].x);
    expect(b.right.x).toBeCloseTo(1);
  });

  it('follows rotated bodies', () => {
    const b = body(rotate(uprightPose(SPEC), 90));
    // Rotating +90° maps image-down (0,1) to (-1,0).
    expect(b.down.x).toBeCloseTo(-1);
    expect(b.down.y).toBeCloseTo(0);
    expect(b.right.x).toBeCloseTo(0);
    expect(b.right.y).toBeCloseTo(1);
    expect(b.head.c.x).toBeCloseTo(812.5);
    expect(b.head.c.y).toBeCloseTo(500);
    expect(b.headTop.x).toBeGreaterThan(b.head.c.x);
    expect(hitTestBody(b, b.head.c, 0)?.zone).toBe('head');
  });
});

describe('hitTestBody', () => {
  const b = body();

  it('finds head, torso and limbs', () => {
    expect(hitTestBody(b, { x: 500, y: 187.5 }, 0)?.zone).toBe('head');
    const torso = hitTestBody(b, { x: 500, y: 425 }, 0);
    expect(torso?.zone).toBe('torso');
    expect(torso?.distance).toBe(0);
    expect(hitTestBody(b, { x: 617.5, y: 500 }, 0)?.zone).toBe('limb'); // left forearm
    expect(hitTestBody(b, { x: 540, y: 650 }, 0)?.zone).toBe('limb'); // left thigh
    // Neck counts as torso.
    expect(hitTestBody(b, { x: 500, y: 255 }, 0)?.zone).toBe('torso');
  });

  it('returns null when nothing is within tolerance', () => {
    expect(hitTestBody(b, { x: 50, y: 50 }, 30)).toBeNull();
    expect(hitTestBody(b, { x: 50, y: 50 }, Number.NaN)).toBeNull();
  });

  it('respects the tolerance and reports the distance', () => {
    const p = { x: 500, y: 187.5 - 52 - 10 }; // 10 px above the head
    const near = hitTestBody(b, p, 15);
    expect(near?.zone).toBe('head');
    expect(near?.distance).toBeCloseTo(10);
    expect(hitTestBody(b, p, 5)).toBeNull();
    // Outside everything but within tolerance of the torso's side.
    const side = { x: 500, y: 425 };
    const edgeX = Math.max(b.torso[1].x, b.torso[2].x);
    const q = { x: edgeX + 200, y: side.y };
    expect(hitTestBody(b, q, 5)).toBeNull();
  });

  it('prefers head > torso > limb on ties and the closest shape otherwise', () => {
    // Inside both head and neck capsule.
    expect(hitTestBody(b, { x: 500, y: 200 }, 0)?.zone).toBe('head');
    // Inside torso and upper arm at the shoulder.
    expect(hitTestBody(b, { x: 598, y: 310 }, 0)?.zone).toBe('torso');
    // Closest wins: a point just left of the right forearm, far from the torso.
    expect(hitTestBody(b, { x: 345, y: 530 }, 40)?.zone).toBe('limb');
  });

  it('returns the point and its anchor', () => {
    const p = { x: 520, y: 400 };
    const hit = hitTestBody(b, p, 0)!;
    expect(hit.point).toEqual(p);
    expect(hit.point).not.toBe(p);
    expect(hit.anchor.u).toBeCloseTo(0.1);
    expect(hit.anchor.v).toBeCloseTo(0.5);
  });
});

describe('anchors', () => {
  it('round-trips screen ↔ anchor for upright and rotated bodies', () => {
    const r = rng(5);
    for (const deg of [0, 37, 90, 180, -120]) {
      const bb = body(rotate(uprightPose(SPEC), deg));
      for (let i = 0; i < 50; i++) {
        const p = { x: r() * 1000, y: r() * 1000 };
        const back = anchorToScreen(bb, screenToAnchor(bb, p));
        expect(back.x).toBeCloseTo(p.x, 8);
        expect(back.y).toBeCloseTo(p.y, 8);
      }
    }
  });

  it('places the head around v = -0.6 and is invariant to rotation', () => {
    const a = screenToAnchor(body(), body().head.c);
    const rotated = body(rotate(uprightPose(SPEC), 63));
    const ar = screenToAnchor(rotated, rotated.head.c);
    expect(a.u).toBeCloseTo(0);
    expect(a.v).toBeCloseTo(-0.5625);
    expect(ar.u).toBeCloseTo(a.u, 6);
    expect(ar.v).toBeCloseTo(a.v, 6);
  });

  it('+u points to the shoulder on the right of the screen', () => {
    const bb = body();
    const rightShoulder = anchorToScreen(bb, { u: 0.5, v: 0 });
    expect(rightShoulder.x).toBeCloseTo(600);
  });
});

describe('geometry helpers', () => {
  it('distToSegment', () => {
    expect(distToSegment({ x: 0, y: 1 }, { x: -1, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(1);
    expect(distToSegment({ x: 3, y: 0 }, { x: -1, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(2);
    expect(distToSegment({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBeCloseTo(5);
  });

  it('pointInPolygon / distToPolygon', () => {
    const sq = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ];
    expect(pointInPolygon({ x: 5, y: 5 }, sq)).toBe(true);
    expect(pointInPolygon({ x: 15, y: 5 }, sq)).toBe(false);
    expect(distToPolygon({ x: 5, y: 5 }, sq)).toBe(0);
    expect(distToPolygon({ x: 13, y: 14 }, sq)).toBeCloseTo(5);
    expect(distToPolygon({ x: 0, y: 0 }, [])).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('anchors across devices (wire orientation, ADR-0024)', () => {
  // An asymmetric pose: the LEFT arm is raised sideways, the right arm hangs down.
  function pose(): Landmark[] {
    const lms = uprightPose(SPEC).map((l) => ({ ...l }));
    const ls = lms[LM.LEFT_SHOULDER];
    lms[LM.LEFT_ELBOW] = { ...lms[LM.LEFT_ELBOW], x: ls.x + 0.12 * Math.sign(ls.x - 0.5), y: ls.y };
    lms[LM.LEFT_WRIST] = { ...lms[LM.LEFT_WRIST], x: ls.x + 0.22 * Math.sign(ls.x - 0.5), y: ls.y };
    return lms;
  }
  const MIRRORED = new Viewport({ screenW: 1000, screenH: 1000, videoW: 1000, videoH: 1000, zoom: 1, mirror: true });

  it('a hit by a mirrored shooter on the left elbow lands on the left elbow of an unmirrored observer', () => {
    const lms = pose();
    const shooterBody = body(lms, MIRRORED);
    const observerBody = body(lms, VIEW);
    const elbowShooter = MIRRORED.toScreen(lms[LM.LEFT_ELBOW]);
    const elbowObserver = VIEW.toScreen(lms[LM.LEFT_ELBOW]);
    const hit = hitTestBody(shooterBody, elbowShooter, 5);
    expect(hit?.zone).toBe('limb');
    if (!hit) return;
    // Over the wire in camera-frame orientation, back to the observer's screen orientation.
    const onWire = wireAnchor(hit.anchor, true);
    const rendered = anchorToScreen(observerBody, wireAnchor(onWire, false));
    expect(Math.hypot(rendered.x - elbowObserver.x, rendered.y - elbowObserver.y)).toBeLessThan(1e-6);
    expect(hitTestBody(observerBody, rendered, 5)?.zone).toBe('limb');
    // ...and on another mirrored phone too.
    const mirroredObserver = anchorToScreen(shooterBody, wireAnchor(onWire, true));
    expect(Math.hypot(mirroredObserver.x - elbowShooter.x, mirroredObserver.y - elbowShooter.y)).toBeLessThan(1e-6);
  });

  it('is its own inverse and the identity for unmirrored views', () => {
    const a = { u: -0.625, v: 1.11 };
    expect(wireAnchor(a, false)).toEqual(a);
    expect(wireAnchor(a, true)).toEqual({ u: 0.625, v: 1.11 });
    expect(wireAnchor(wireAnchor(a, true), true)).toEqual(a);
  });
});
