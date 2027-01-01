// Pictures with known descriptions (outfit.cases.json) for the tests of outfit.ts and of its C++ twin. Not in the apps.

import type { Landmark } from '../types';
import cases from './outfit.cases.json';
import { addNoise, fillRect, makeImage, uprightPose, type RGB, type SynthImage, type UprightPoseSpec } from './test-helpers';

export interface OutfitCase {
  name: string;
  /** Width and height, px. */
  size: [number, number];
  background: RGB;
  /** x0, y0, x1, y1 in parts of the picture, colour. */
  rects: Array<[number, number, number, number, RGB]>;
  noise: number;
  pose: UprightPoseSpec;
  /** What both must find: encodeOutfit(), and pictureLight(). */
  outfit: string | null;
  light: number | null;
}

export const OUTFIT_CASES = cases as unknown as OutfitCase[];

export function drawOutfitCase(c: Pick<OutfitCase, 'size' | 'background' | 'rects' | 'noise' | 'pose'>): { image: SynthImage; landmarks: Landmark[] } {
  const [w, h] = c.size;
  const image = makeImage(w, h, c.background);
  for (const [x0, y0, x1, y1, colour] of c.rects) fillRect(image, x0 * w, y0 * h, x1 * w, y1 * h, colour);
  addNoise(image, c.noise, 1);
  // The native detector has 32-bit numbers.
  const landmarks = uprightPose(c.pose).map((l) => ({ x: Math.fround(l.x), y: Math.fround(l.y), z: Math.fround(l.z), v: Math.fround(l.v) }));
  return { image, landmarks };
}
