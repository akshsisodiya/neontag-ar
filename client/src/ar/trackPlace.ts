// Where a person stands in the picture, for recognising that two tracks are the same person, and comparing outfits.
// Shared by the naming rules of both places.

import type { Landmark } from '../types';
import { LM } from '../types';
import { descriptorDistance } from './descriptor';

/** The app is landscape-only (ADR-0033): normalized y × this is in the same unit as normalized x. */
export const Y_TO_X = 9 / 16;
export const MIN_BODY_WIDTH = 0.03;
/** Two tracks closer than this (in body widths) are duplicate poses of one person. */
const DUPLICATE_DISTANCE = 0.5;

/** Middle of the shoulders and body (shoulder) width. */
export interface Place {
  x: number;
  y: number;
  w: number;
}

export function samePlace(a: Place, b: Place): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= DUPLICATE_DISTANCE * Math.max(a.w, b.w);
}

/** About the same spot and size: `distance` in body widths, `sizeRatio` between the larger and the smaller one. */
export function nearPlace(a: Place, b: Place, distance: number, sizeRatio: number): boolean {
  const big = Math.max(a.w, b.w);
  return big <= sizeRatio * Math.min(a.w, b.w) && Math.hypot(a.x - b.x, a.y - b.y) <= distance * big;
}

export function measurePlace(lms: readonly Landmark[], out: Place): void {
  const ls = lms[LM.LEFT_SHOULDER];
  const rs = lms[LM.RIGHT_SHOULDER];
  if (!ls || !rs) return;
  out.x = (ls.x + rs.x) / 2;
  out.y = ((ls.y + rs.y) / 2) * Y_TO_X;
  out.w = Math.max(MIN_BODY_WIDTH, Math.hypot(ls.x - rs.x, (ls.y - rs.y) * Y_TO_X));
}

/** Two views of one person are mostly nearer than this. */
const SAME_PERSON = 0.25;

/**
 * The user has just said that the person in `outfit` is somebody else: was the `look` of this player learned from that person by a wrong
 * pick? It would bring the wrong name back every time the person is seen again.
 */
export function wronglyTaught(pl: { scan: number[] | null; look: number[] | null }, outfit: number[] | null): boolean {
  const d = descriptorDistance(pl.look, outfit);
  return d !== null && d <= SAME_PERSON && d < (descriptorDistance(pl.scan, outfit) ?? 1);
}

export function sameOutfit(a: readonly number[] | null, b: readonly number[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
