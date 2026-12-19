// Synthetic hit shapes of a practice drone (SPEC §7.3, ADR-0031): a drone is drawn and hit-tested as a normal
// BodyShapes, so aiming, aim assist, hit zones, anchors, nameplates and every effect work unchanged.
//
//   head  = the glowing core (critical hit), a circle at the centre
//   torso = the hull, a convex quad
//   limbs = the 4 rotor arms (zone 'limb')
//
// `s` (CSS px) is the hull width and also `body.scale`, the unit of the body frame anchors.

import type { BodyShapes, Capsule, Vec2 } from '../types';

export const CORE_R = 0.24;
export const HULL_HALF_W = 0.5;
export const HULL_HALF_H = 0.28;
export const ARM_FROM = { u: 0.3, v: 0.12 } as const;
export const ARM_TO = { u: 0.75, v: 0.32 } as const;
export const ARM_R = 0.07;
/** Nameplate anchor above the centre, in hull widths. */
export const PLATE_V = -0.55;

/** A BodyShapes with every array preallocated for buildDroneBody() (no allocation per frame afterwards). */
export function createDroneBody(): BodyShapes {
  const v = (): Vec2 => ({ x: 0, y: 0 });
  const limb = (): Capsule => ({ a: v(), b: v(), r: 0, zone: 'limb' });
  return {
    head: { c: v(), r: 0 },
    torso: [v(), v(), v(), v()],
    limbs: [limb(), limb(), limb(), limb()],
    scale: 1,
    origin: v(),
    right: { x: 1, y: 0 },
    down: { x: 0, y: 1 },
    headTop: v(),
    bounds: { x: 0, y: 0, w: 0, h: 0 },
    hands: [v()],
  };
}

function place(out: Vec2, cx: number, cy: number, rx: number, ry: number, dx: number, dy: number, u: number, v: number, s: number): void {
  out.x = cx + (rx * u + dx * v) * s;
  out.y = cy + (ry * u + dy * v) * s;
}

/** Fills `out` (from createDroneBody) with a drone centred at (cx, cy), hull width `s` px, banked by `bank` radians. */
export function buildDroneBody(cx: number, cy: number, s: number, bank: number, out: BodyShapes): BodyShapes {
  const rx = Math.cos(bank);
  const ry = Math.sin(bank);
  const dx = -ry;
  const dy = rx;
  out.scale = s;
  out.origin.x = cx;
  out.origin.y = cy;
  out.right.x = rx;
  out.right.y = ry;
  out.down.x = dx;
  out.down.y = dy;
  out.head.c.x = cx;
  out.head.c.y = cy;
  out.head.r = CORE_R * s;
  const t = out.torso;
  place(t[0], cx, cy, rx, ry, dx, dy, -HULL_HALF_W, -HULL_HALF_H, s);
  place(t[1], cx, cy, rx, ry, dx, dy, HULL_HALF_W, -HULL_HALF_H, s);
  place(t[2], cx, cy, rx, ry, dx, dy, HULL_HALF_W, HULL_HALF_H, s);
  place(t[3], cx, cy, rx, ry, dx, dy, -HULL_HALF_W, HULL_HALF_H, s);
  for (let i = 0; i < 4; i++) {
    const su = i === 0 || i === 3 ? -1 : 1;
    const sv = i < 2 ? -1 : 1;
    const c = out.limbs[i];
    place(c.a, cx, cy, rx, ry, dx, dy, su * ARM_FROM.u, sv * ARM_FROM.v, s);
    place(c.b, cx, cy, rx, ry, dx, dy, su * ARM_TO.u, sv * ARM_TO.v, s);
    c.r = ARM_R * s;
    c.zone = 'limb';
  }
  place(out.headTop, cx, cy, rx, ry, dx, dy, 0, PLATE_V, s);
  out.hands[0].x = cx;
  out.hands[0].y = cy;
  // Bounds: every shape lies within the arm reach plus the arm radius in any bank.
  const reach = (Math.hypot(ARM_TO.u, ARM_TO.v) + ARM_R) * s;
  out.bounds.x = cx - reach;
  out.bounds.y = cy - reach;
  out.bounds.w = reach * 2;
  out.bounds.h = reach * 2;
  return out;
}
