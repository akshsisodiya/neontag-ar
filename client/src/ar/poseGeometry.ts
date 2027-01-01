// Small pose measurements shared by the Tracker and the outfit scan (aspect-corrected, pure).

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

/** A measured detection, in the same aspect-corrected units for every item of one frame. */
export interface MeasuredDetection {
  cx: number;
  cy: number;
  size: number;
  quality: number;
}

/**
 * MediaPipe (numPoses > 1) sometimes returns near-duplicate poses of one person. Two detections are duplicates
 * when their centres are closer than 0.3 × the larger size and their sizes differ by less than 40 %. Returns the
 * kept items, best first (higher quality, then larger size); of each duplicate group the best one is kept.
 * Used by the Tracker and by the outfit scan (which must not see one person as "multiple people").
 */
export function suppressNearDuplicates<T extends MeasuredDetection>(items: readonly T[]): T[] {
  const sorted = [...items].sort((a, b) => b.quality - a.quality || b.size - a.size);
  if (sorted.length < 2) return sorted;
  const kept: T[] = [];
  for (const d of sorted) {
    const dup = kept.some((k) => {
      const big = Math.max(k.size, d.size);
      return Math.hypot(k.cx - d.cx, k.cy - d.cy) < 0.3 * big && Math.min(k.size, d.size) / big > 0.6;
    });
    if (!dup) kept.push(d);
  }
  return kept;
}

function vis(l: Landmark): number {
  return Number.isFinite(l.v) ? l.v : 0;
}
