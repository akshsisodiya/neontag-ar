// Small pose measurements shared by the Tracker and Calibration (aspect-corrected, pure).

import type { Landmark } from '../types';
import { LM } from '../types';

export interface PoseMeasure {
  /** Shoulder midpoint. */
  cx: number;
  cy: number;
  /** Shoulder width. */
  shoulderW: number;
  /** Robust body size: max(shoulder width, 0.45 · shoulder→hip distance when the hips are visible). */
  size: number;
  /** Mean visibility of shoulders and hips (detection quality). */
  quality: number;
}

/**
 * Measures a pose in aspect-corrected units: x is scaled by videoW/unit and y by videoH/unit, where `unit`
 * is a frame dimension in px (e.g. the longest or shortest side), so distances are isotropic.
 * Returns null for unusable input (missing / non-finite shoulders).
 */
export function measurePose(lms: readonly Landmark[], videoW: number, videoH: number, unit: number): PoseMeasure | null {
  const ls = lms[LM.LEFT_SHOULDER];
  const rs = lms[LM.RIGHT_SHOULDER];
  if (!ls || !rs) return null;
  const W = videoW > 0 ? videoW : 1;
  const H = videoH > 0 ? videoH : 1;
  const u = unit > 0 ? unit : Math.max(W, H);
  const ax = W / u;
  const ay = H / u;
  const lsx = ls.x * ax;
  const lsy = ls.y * ay;
  const rsx = rs.x * ax;
  const rsy = rs.y * ay;
  const cx = (lsx + rsx) / 2;
  const cy = (lsy + rsy) / 2;
  const shoulderW = Math.hypot(rsx - lsx, rsy - lsy);
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(shoulderW)) return null;
  let size = shoulderW;
  const lh = lms[LM.LEFT_HIP];
  const rh = lms[LM.RIGHT_HIP];
  let quality = (vis(ls) + vis(rs)) / 2;
  if (lh && rh) {
    quality = (vis(ls) + vis(rs) + vis(lh) + vis(rh)) / 4;
    if (vis(lh) >= 0.3 && vis(rh) >= 0.3) {
      const hx = ((lh.x + rh.x) / 2) * ax;
      const hy = ((lh.y + rh.y) / 2) * ay;
      const torso = Math.hypot(hx - cx, hy - cy);
      if (Number.isFinite(torso)) size = Math.max(size, 0.45 * torso);
    }
  }
  return { cx, cy, shoulderW, size, quality };
}

function vis(l: Landmark): number {
  return Number.isFinite(l.v) ? l.v : 0;
}
