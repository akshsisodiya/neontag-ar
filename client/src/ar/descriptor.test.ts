import { describe, expect, it } from 'vitest';
import { DESCRIPTOR_LENGTH } from '../../../shared/constants';
import { LM } from '../types';
import {
  averageDescriptors,
  binColor,
  blendDescriptors,
  computeDescriptor,
  descriptorDistance,
  descriptorSampleBounds,
  descriptorSwatch,
  isDescriptor,
  isPartialView,
  rgbToHsv,
  SHIRT_OFFSET,
  TROUSERS_OFFSET,
  unionRect,
  type PixelRect,
} from './descriptor';
import { addNoise, fillRect, makeImage, paintPerson, type RGB, syntheticDescriptor, uprightPose } from './test-helpers';

const WALL: RGB = [205, 203, 200];
const BLACK: RGB = [18, 18, 20];
const CHARCOAL: RGB = [38, 36, 40];
const RED: RGB = [196, 22, 28];
const DARK_RED: RGB = [130, 18, 22];
const BLUE: RGB = [30, 64, 205];
const NAVY: RGB = [26, 40, 120];
const JEANS: RGB = [52, 78, 140];
const KHAKI: RGB = [190, 170, 120];

const POSE = uprightPose({ cx: 0.5, shoulderY: 0.3, shoulderW: 0.3, torsoH: 0.25, thighH: 0.18 });

function person(shirt: RGB, trousers: RGB | null = JEANS, noise = 6, seed = 1): number[] {
  const img = makeImage(240, 400, WALL);
  paintPerson(img, POSE, shirt, trousers);
  addNoise(img, noise, seed);
  const d = computeDescriptor(img, POSE);
  if (!d) throw new Error('descriptor expected');
  return d;
}

function regionSum(d: readonly number[], off: number): number {
  let s = 0;
  for (let i = 0; i < 28; i++) s += d[off + i];
  return s;
}

function dist(a: number[], b: number[]): number {
  const d = descriptorDistance(a, b);
  if (d === null) throw new Error('distance expected');
  return d;
}

describe('rgbToHsv / binColor', () => {
  it('converts primaries', () => {
    expect(rgbToHsv(255, 0, 0)).toEqual({ h: 0, s: 1, v: 1 });
    expect(rgbToHsv(0, 255, 0).h).toBeCloseTo(120);
    expect(rgbToHsv(0, 0, 255).h).toBeCloseTo(240);
    expect(rgbToHsv(0, 0, 0)).toEqual({ h: 0, s: 0, v: 0 });
    expect(rgbToHsv(255, 0, 128).h).toBeCloseTo(330, 0);
  });

  it('puts dark pixels into the black bin and greys into achromatic bins by value', () => {
    const out = new Array<number>(28).fill(0);
    binColor(20, 30, 10, out, 0); // v < 0.2 → black even though it has a hue
    binColor(90, 90, 95, out, 0); // grey v≈0.37 → bin 1
    binColor(150, 150, 150, out, 0); // v≈0.59 → bin 2
    binColor(240, 240, 235, out, 0); // v≈0.94 → bin 3
    expect(out.slice(24)).toEqual([1, 1, 1, 1]);
    expect(out.slice(0, 24).every((v) => v === 0)).toBe(true);
  });

  it('soft-assigns hue to the two nearest bin centres (circular)', () => {
    const out = new Array<number>(28).fill(0);
    binColor(255, 0, 0, out, 0); // hue 0 → halfway between bin 11 (345°) and bin 0 (15°), high saturation
    expect(out[12 + 11]).toBeCloseTo(0.5);
    expect(out[12 + 0]).toBeCloseTo(0.5);
    const out2 = new Array<number>(28).fill(0);
    // hue 30° (between the bin-0 and bin-1 centres), saturation 0.4 → low-saturation level
    binColor(200, 160, 120, out2, 0);
    const h = rgbToHsv(200, 160, 120).h; // 30°: between bin 0 (15°) and bin 1 (45°)
    expect(h).toBeCloseTo(30);
    expect(out2[0]).toBeCloseTo(0.5);
    expect(out2[1]).toBeCloseTo(0.5);
  });

  it('writes at the given offset', () => {
    const out = new Array<number>(56).fill(0);
    binColor(0, 0, 0, out, TROUSERS_OFFSET);
    expect(out[TROUSERS_OFFSET + 24]).toBe(1);
    expect(regionSum(out, SHIRT_OFFSET)).toBe(0);
  });
});

describe('computeDescriptor', () => {
  it('produces two L1-normalised regions with the expected dominant bins', () => {
    const d = person(RED, JEANS);
    expect(d).toHaveLength(DESCRIPTOR_LENGTH);
    expect(regionSum(d, SHIRT_OFFSET)).toBeCloseTo(1, 6);
    expect(regionSum(d, TROUSERS_OFFSET)).toBeCloseTo(1, 6);
    // Red (hue ≈ 358°) lands in high-saturation bins 11/0.
    expect(d[12 + 11] + d[12 + 0]).toBeGreaterThan(0.9);
    // Jeans (hue ≈ 221°, s ≈ 0.63) → high-sat bins 6/7.
    expect(d[TROUSERS_OFFSET + 12 + 6] + d[TROUSERS_OFFSET + 12 + 7]).toBeGreaterThan(0.9);
    expect(isDescriptor(d)).toBe(true);
  });

  it('black shirts go to the black bin', () => {
    const d = person(BLACK, JEANS);
    expect(d[24]).toBeGreaterThan(0.95);
  });

  it('orders black vs red vs blue shirts correctly', () => {
    const black = person(BLACK, JEANS, 6, 1);
    const red = person(RED, JEANS, 6, 2);
    const blue = person(BLUE, JEANS, 6, 3);
    // Same outfit, different noise → near zero.
    expect(dist(black, person(BLACK, JEANS, 6, 9))).toBeLessThan(0.08);
    expect(dist(red, person(RED, JEANS, 6, 9))).toBeLessThan(0.08);
    // Different shirts → far apart (shirt weight 0.65; same jeans contribute ~0).
    expect(dist(black, red)).toBeGreaterThan(0.55);
    expect(dist(black, blue)).toBeGreaterThan(0.55);
    expect(dist(red, blue)).toBeGreaterThan(0.55);
    // Similar shades are nearest to their family.
    const queries: Array<[RGB, number[]]> = [
      [CHARCOAL, black],
      [DARK_RED, red],
      [NAVY, blue],
    ];
    for (const [shade, expected] of queries) {
      const q = person(shade, JEANS, 6, 5);
      const ranked = [black, red, blue].map((ref) => ({ ref, d: dist(q, ref) })).sort((a, b) => a.d - b.d);
      expect(ranked[0].ref).toBe(expected);
      expect(ranked[0].d).toBeLessThan(ranked[1].d - 0.2);
    }
  });

  it('trousers break ties between identical shirts', () => {
    const a = person(BLACK, JEANS);
    const b = person(BLACK, KHAKI);
    const d = dist(a, b);
    expect(d).toBeGreaterThan(0.25);
    expect(d).toBeLessThan(0.65); // only the trousers differ: at most sqrt(0.35)
  });

  it('returns null when the shoulders are unreliable', () => {
    const img = makeImage(240, 400, WALL);
    const pose = uprightPose({
      cx: 0.5,
      shoulderY: 0.3,
      shoulderW: 0.3,
      torsoH: 0.25,
      thighH: 0.18,
      vis: { [LM.LEFT_SHOULDER]: 0.4 },
    });
    paintPerson(img, pose, RED, JEANS);
    expect(computeDescriptor(img, pose)).toBeNull();
  });

  it('returns null when the shirt region is (almost) outside the image', () => {
    const img = makeImage(240, 400, WALL);
    const pose = uprightPose({ cx: 0.5, shoulderY: 1.05, shoulderW: 0.3, torsoH: 0.25, thighH: 0.18 });
    expect(computeDescriptor(img, pose)).toBeNull();
    const pose2 = uprightPose({ cx: -0.4, shoulderY: 0.3, shoulderW: 0.3, torsoH: 0.25, thighH: 0.18 });
    expect(computeDescriptor(img, pose2)).toBeNull();
  });

  it('still recognises the shirt when the camera frames the face, and calls that a partial view', () => {
    const SKIN: RGB = [205, 150, 125];
    const reference = person(BLUE, JEANS);
    for (const shoulderY of [0.6, 0.75, 0.85]) {
      const img = makeImage(640, 360, WALL);
      const spec = { cx: 0.5, shoulderY, shoulderW: 0.35, torsoH: 0.9, thighH: 0.7 };
      const pose = uprightPose({ ...spec, vis: { [LM.LEFT_HIP]: 0, [LM.RIGHT_HIP]: 0, [LM.LEFT_KNEE]: 0, [LM.RIGHT_KNEE]: 0 } });
      paintPerson(img, pose, BLUE, null);
      // Open collar: bare skin between the strips, down to the lower edge of the picture.
      fillRect(img, 0.43 * 640, 0, 0.57 * 640, 360, SKIN);
      const d = computeDescriptor(img, pose);
      expect(d, `shoulders at ${shoulderY}`).not.toBeNull();
      expect(dist(d!, reference)).toBeLessThan(0.5);
      expect(isPartialView(pose, 640, 360)).toBe(true);
    }
    expect(isPartialView(uprightPose({ cx: 0.5, shoulderY: 0.3, shoulderW: 0.2, torsoH: 0.3, thighH: 0.2 }), 640, 360)).toBe(false);
  });

  it('takes no outfit from a body squeezed into a face', () => {
    const img = makeImage(640, 360, WALL);
    const pose = uprightPose({ cx: 0.5, shoulderY: 0.4, shoulderW: 0.1, torsoH: 0.05, thighH: 0.05 });
    expect(computeDescriptor(img, pose)).toBeNull();
    // Same shoulders, but the face is not visible (seen from behind): nothing speaks against it.
    for (const i of [LM.NOSE, LM.LEFT_EAR, LM.RIGHT_EAR]) pose[i] = { ...pose[i], v: 0.1 };
    expect(computeDescriptor(img, pose)).not.toBeNull();
  });

  it('reads the outfit of a person standing sideways with the face to the camera', () => {
    const img = makeImage(640, 360, WALL);
    const pose = uprightPose({ cx: 0.5, shoulderY: 0.3, shoulderW: 0.03, torsoH: 0.3, thighH: 0.25 });
    // Turning the body narrows the shoulders, not the head.
    pose[LM.LEFT_EAR].x = 0.525;
    pose[LM.RIGHT_EAR].x = 0.475;
    paintPerson(img, pose, BLUE, JEANS);
    expect(dist(computeDescriptor(img, pose)!, person(BLUE, JEANS))).toBeLessThan(0.3);
  });

  it('leaves the trousers region empty when the knees are not visible', () => {
    const img = makeImage(240, 400, WALL);
    const pose = uprightPose({
      cx: 0.5,
      shoulderY: 0.3,
      shoulderW: 0.3,
      torsoH: 0.25,
      thighH: 0.18,
      vis: { [LM.LEFT_KNEE]: 0.1 },
    });
    paintPerson(img, pose, BLUE, JEANS);
    const d = computeDescriptor(img, pose);
    expect(d).not.toBeNull();
    expect(regionSum(d!, TROUSERS_OFFSET)).toBe(0);
    // Distance then only uses the shirt.
    const full = person(BLUE, KHAKI);
    expect(dist(d!, full)).toBeLessThan(0.08);
  });

  it('estimates the hips from the shoulders when they are not visible', () => {
    const img = makeImage(240, 400, WALL);
    const pose = uprightPose({
      cx: 0.5,
      shoulderY: 0.3,
      shoulderW: 0.3,
      torsoH: 0.25,
      thighH: 0.18,
      vis: { [LM.LEFT_HIP]: 0.1, [LM.RIGHT_HIP]: 0.1, [LM.LEFT_KNEE]: 0.1 },
    });
    // Corrupt the hip coordinates: they must be ignored.
    pose[LM.LEFT_HIP] = { x: 0.95, y: 0.05, z: 0, v: 0.1 };
    pose[LM.RIGHT_HIP] = { x: 0.02, y: 0.02, z: 0, v: 0.1 };
    paintPerson(img, uprightPose({ cx: 0.5, shoulderY: 0.3, shoulderW: 0.3, torsoH: 0.25, thighH: 0.18 }), RED, JEANS);
    const d = computeDescriptor(img, pose);
    expect(d).not.toBeNull();
    // The estimated patch (down to 0.6·1.3 shoulder widths) stays on the red shirt.
    expect(d![12 + 11] + d![12 + 0]).toBeGreaterThan(0.9);
  });

  it('estimates hips pointing away from the nose for an upside-down person', () => {
    // Person upside down (e.g. phone held rotated): nose below the shoulders.
    const W = 240;
    const H = 400;
    const img = makeImage(W, H, WALL);
    const pose = uprightPose({ cx: 0.5, shoulderY: 0.7, shoulderW: 0.3, torsoH: 0.25, thighH: 0.18 });
    const flipped = pose.map((l) => ({ ...l, y: 1 - l.y + 0.4 }));
    // Shoulders at y = 0.7 → flipped to 0.7, nose below them; shirt painted ABOVE the shoulders.
    for (const i of [LM.LEFT_HIP, LM.RIGHT_HIP, LM.LEFT_KNEE, LM.RIGHT_KNEE]) flipped[i] = { ...flipped[i], v: 0 };
    const sy = flipped[LM.LEFT_SHOULDER].y * H;
    const x0 = 0.35 * W;
    const x1 = 0.65 * W;
    for (let y = Math.floor(sy - 0.3 * W * 1.3); y < sy; y++) {
      for (let x = Math.floor(x0); x < x1; x++) {
        const i = (y * W + x) * 4;
        img.data[i] = BLUE[0];
        img.data[i + 1] = BLUE[1];
        img.data[i + 2] = BLUE[2];
      }
    }
    const d = computeDescriptor(img, flipped);
    expect(d).not.toBeNull();
    expect(d![12 + 7] + d![12 + 8]).toBeGreaterThan(0.85); // blue hue ≈ 229°: bins 7 (225°) / 8 (255°)
  });

  it('works for tiny people (single-pixel samples)', () => {
    const img = makeImage(320, 240, WALL);
    const pose = uprightPose({ cx: 0.5, shoulderY: 0.4, shoulderW: 0.05, torsoH: 0.09, thighH: 0.07 });
    paintPerson(img, pose, RED, JEANS);
    const d = computeDescriptor(img, pose);
    expect(d).not.toBeNull();
    expect(d![12 + 11] + d![12 + 0]).toBeGreaterThan(0.8);
  });

  it('rejects malformed input', () => {
    expect(computeDescriptor({ data: new Uint8ClampedArray(0), width: 0, height: 0 }, POSE)).toBeNull();
    expect(computeDescriptor({ data: new Uint8ClampedArray(16), width: 10, height: 10 }, POSE)).toBeNull();
    const img = makeImage(100, 100, WALL);
    expect(computeDescriptor(img, [])).toBeNull();
    const nanPose = POSE.map((l) => ({ ...l, x: Number.NaN }));
    expect(computeDescriptor(img, nanPose)).toBeNull();
  });
});

describe('descriptorDistance', () => {
  it('is 0 for identical and 1 for disjoint descriptors', () => {
    const a = syntheticDescriptor(24, 6, 0);
    const b = syntheticDescriptor(3, 20, 0);
    expect(descriptorDistance(a, a)).toBeCloseTo(0, 9);
    expect(descriptorDistance(a, b)).toBeCloseTo(1, 9);
  });

  it('is the root mean square of shirt (weight 0.65) and trousers (0.35)', () => {
    const a = syntheticDescriptor(24, 6, 0);
    const shirtDiff = syntheticDescriptor(3, 6, 0);
    const trousersDiff = syntheticDescriptor(24, 20, 0);
    expect(descriptorDistance(a, shirtDiff)).toBeCloseTo(Math.sqrt(0.65), 9);
    expect(descriptorDistance(a, trousersDiff)).toBeCloseTo(Math.sqrt(0.35), 9);
  });

  it('skips trousers missing in either descriptor, and needs both shirts', () => {
    const a = syntheticDescriptor(24, null, 0);
    const b = syntheticDescriptor(3, 20, 0);
    expect(descriptorDistance(a, b)).toBeCloseTo(1, 9);
    const c = syntheticDescriptor(24, 20, 0);
    expect(descriptorDistance(a, c)).toBeCloseTo(0, 9);
  });

  it('returns null without a common region or for invalid input', () => {
    const shirtOnly = syntheticDescriptor(24, null, 0);
    const trousersOnly = new Array<number>(56).fill(0);
    trousersOnly[30] = 1;
    expect(descriptorDistance(shirtOnly, trousersOnly)).toBeNull();
    expect(descriptorDistance(shirtOnly, null)).toBeNull();
    expect(descriptorDistance(shirtOnly, [1, 2, 3])).toBeNull();
  });

  it('is symmetric and within [0,1]', () => {
    const a = person(RED);
    const b = person(BLUE, KHAKI);
    const ab = dist(a, b);
    expect(ab).toBeCloseTo(dist(b, a), 12);
    expect(ab).toBeGreaterThanOrEqual(0);
    expect(ab).toBeLessThanOrEqual(1);
  });
});

describe('averageDescriptors / blendDescriptors', () => {
  it('averages per bin and renormalises per region', () => {
    const a = syntheticDescriptor(0, 5, 0);
    const b = syntheticDescriptor(1, null, 0);
    const avg = averageDescriptors([a, b, null])!;
    expect(avg[0]).toBeCloseTo(0.5);
    expect(avg[1]).toBeCloseTo(0.5);
    expect(avg[28 + 5]).toBeCloseTo(1); // only `a` had trousers → renormalised to 1
    expect(regionSum(avg, 0)).toBeCloseTo(1);
  });

  it('returns null for empty input', () => {
    expect(averageDescriptors([])).toBeNull();
    expect(averageDescriptors([null, undefined])).toBeNull();
    expect(averageDescriptors([new Array<number>(56).fill(0)])).toBeNull();
  });

  it('blends 0.8·old + 0.2·new per region and handles empty regions', () => {
    const old = syntheticDescriptor(0, null, 0);
    const next = syntheticDescriptor(2, 7, 0);
    const out = blendDescriptors(old, next, 0.2)!;
    expect(out[0]).toBeCloseTo(0.8);
    expect(out[2]).toBeCloseTo(0.2);
    expect(out[28 + 7]).toBeCloseTo(1); // old had no trousers → take new
    expect(blendDescriptors(null, next, 0.2)).toEqual(next);
    expect(blendDescriptors(old, null, 0.2)).toEqual(old);
    expect(blendDescriptors(null, null, 0.2)).toBeNull();
  });
});

describe('descriptorSwatch', () => {
  it('returns a saturated hue for chromatic shirts', () => {
    const red = descriptorSwatch(person(RED));
    expect(red).toMatch(/^#[0-9a-f]{6}$/);
    const r = parseInt(red.slice(1, 3), 16);
    const g = parseInt(red.slice(3, 5), 16);
    const b = parseInt(red.slice(5, 7), 16);
    expect(r).toBeGreaterThan(180);
    expect(g).toBeLessThan(70);
    expect(b).toBeLessThan(70);
    const blue = descriptorSwatch(person(BLUE));
    expect(parseInt(blue.slice(5, 7), 16)).toBeGreaterThan(180);
    expect(parseInt(blue.slice(1, 3), 16)).toBeLessThan(90);
  });

  it('uses s = 0.45 when the low-saturation level dominates', () => {
    const d = new Array<number>(56).fill(0);
    d[4] = 1; // low-sat bin at 135° (green)
    expect(descriptorSwatch(d)).toBe('#77d990'); // hsv(135°, 0.45, 0.85): the bin-4 centre
  });

  it('maps achromatic outfits to the fixed greys', () => {
    expect(descriptorSwatch(person(BLACK))).toBe('#141414');
    const d = new Array<number>(56).fill(0);
    d[24 + 3] = 0.9;
    d[0] = 0.1;
    expect(descriptorSwatch(d)).toBe('#e6e6e6');
    d.fill(0);
    d[24 + 1] = 1;
    expect(descriptorSwatch(d)).toBe('#555555');
    d.fill(0);
    d[24 + 2] = 1;
    expect(descriptorSwatch(d)).toBe('#9a9a9a');
  });

  it('returns a neutral colour for unusable descriptors', () => {
    expect(descriptorSwatch(null)).toMatch(/^#[0-9a-f]{6}$/);
    expect(descriptorSwatch(new Array<number>(56).fill(0))).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('descriptor from a window of the frame (only the sampled pixels are read back)', () => {
  /** Copies `r` out of `img` as a window ImageDataLike (what readPixels(rect) returns). */
  function crop(img: { data: Uint8ClampedArray; width: number; height: number }, r: PixelRect) {
    const data = new Uint8ClampedArray(r.w * r.h * 4);
    for (let y = 0; y < r.h; y++) {
      const src = ((r.y + y) * img.width + r.x) * 4;
      data.set(img.data.subarray(src, src + r.w * 4), y * r.w * 4);
    }
    return { data, width: r.w, height: r.h, x: r.x, y: r.y, frameWidth: img.width, frameHeight: img.height };
  }

  it('gives exactly the full-frame descriptor, from a rectangle much smaller than the frame', () => {
    for (const pose of [POSE, uprightPose({ cx: 0.15, shoulderY: 0.7, shoulderW: 0.3, torsoH: 0.25, thighH: 0.18 })]) {
      const img = makeImage(240, 400, WALL);
      paintPerson(img, pose, RED, JEANS);
      addNoise(img, 12, 3);
      const full = computeDescriptor(img, pose);
      const r = descriptorSampleBounds(pose, img.width, img.height);
      expect(r).not.toBeNull();
      if (!r) continue;
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y + r.h).toBeLessThanOrEqual(img.height);
      expect(r.w * r.h).toBeLessThan(img.width * img.height * 0.5);
      expect(computeDescriptor(crop(img, r), pose)).toEqual(full);
    }
  });

  it('has no bounds when no descriptor is possible, and unions rectangles', () => {
    const hidden = POSE.map((l, i) => (i === LM.LEFT_SHOULDER ? { ...l, v: 0.1 } : l));
    expect(descriptorSampleBounds(hidden, 240, 400)).toBeNull();
    expect(unionRect(null, { x: 1, y: 2, w: 3, h: 4 })).toEqual({ x: 1, y: 2, w: 3, h: 4 });
    expect(unionRect({ x: 0, y: 0, w: 2, h: 2 }, { x: 5, y: 1, w: 1, h: 4 })).toEqual({ x: 0, y: 0, w: 6, h: 5 });
  });
});
