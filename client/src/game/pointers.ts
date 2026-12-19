// Off-screen pointers for practice drones (SPEC §7.3): a chevron at the screen edge points towards a drone that is
// outside the view (or behind the camera). Pure math, allocation-free.

import type { ScreenPointer } from '../types';

export function createPointer(): ScreenPointer {
  return { active: false, x: 0, y: 0, angle: 0, color: '#FFFFFF', alpha: 1 };
}

/**
 * Places `out` on the rectangle inset by `inset` px from the screen edges, on the ray from the screen centre in
 * direction (dx, dy) (screen coordinates, y down), pointing along it. A zero direction points down.
 */
export function edgePointer(dx: number, dy: number, w: number, h: number, inset: number, out: ScreenPointer): ScreenPointer {
  let x = dx;
  let y = dy;
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) + Math.abs(y) < 1e-9) {
    x = 0;
    y = 1;
  }
  const hw = Math.max(1, w / 2 - inset);
  const hh = Math.max(1, h / 2 - inset);
  const tx = Math.abs(x) > 1e-9 ? hw / Math.abs(x) : Infinity;
  const ty = Math.abs(y) > 1e-9 ? hh / Math.abs(y) : Infinity;
  const t = Math.min(tx, ty);
  out.x = w / 2 + x * t;
  out.y = h / 2 + y * t;
  out.angle = Math.atan2(y, x);
  out.active = true;
  return out;
}
