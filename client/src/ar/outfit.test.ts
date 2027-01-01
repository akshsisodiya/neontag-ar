import { describe, expect, it } from 'vitest';
import { OUTFIT_BYTES } from '../../../shared/constants';
import { descriptorDistance } from './descriptor';
import { OUTFIT_CASES, drawOutfitCase } from './outfit-cases';
import {
  OutfitScan,
  OutfitView,
  blendOutfit,
  decodeOutfit,
  describeOutfit,
  encodeOutfit,
  hasArea,
  mergeOutfits,
  outfitColours,
  outfitDistance,
  outfitSampleBounds,
  pictureLight,
} from './outfit';
import { uprightPose, wear, type SynthImage } from './test-helpers';

const RED = { top: [190, 30, 40], legs: [70, 90, 130] } as const;
const STRIPED = { top: [30, 40, 90], middle: [235, 235, 230], legs: [25, 25, 28] } as const;
const NAVY = { top: [30, 40, 90], legs: [25, 25, 28] } as const;
const GREEN = { top: [40, 130, 60], legs: [25, 25, 28] } as const;

/** Only a part of a picture, as the camera code reads it. */
function part(img: SynthImage, x: number, y: number, w: number, h: number) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) data.set(img.data.subarray(((y + j) * img.width + x) * 4, ((y + j) * img.width + x + w) * 4), j * w * 4);
  return { data, width: w, height: h, x, y, frameWidth: img.width, frameHeight: img.height };
}

describe('describing an outfit', () => {
  it.each(OUTFIT_CASES)('known description: $name', (c) => {
    const { image, landmarks } = drawOutfitCase(c);
    const outfit = describeOutfit(image, landmarks);
    expect(outfit && encodeOutfit(outfit)).toBe(c.outfit);
    expect(pictureLight(image, landmarks)).toBe(c.light);
  });

  it('needs nothing outside outfitSampleBounds', () => {
    for (const c of OUTFIT_CASES) {
      const { image, landmarks } = drawOutfitCase(c);
      const r = outfitSampleBounds(landmarks, image.width, image.height);
      expect(r === null).toBe(c.outfit === null);
      if (!r) continue;
      const window = part(image, r.x, r.y, r.w, r.h);
      expect(encodeOutfit(describeOutfit(window, landmarks)!)).toBe(c.outfit);
      expect(pictureLight(window, landmarks)).toBe(c.light);
    }
  });

  it('a partial view: areas that are not seen stay empty, and the rest can be compared', () => {
    const hidden = OUTFIT_CASES.find((c) => c.name === 'knees hidden')!;
    const outfit = decodeOutfit(hidden.outfit)!;
    expect([hasArea(outfit, 'chest'), hasArea(outfit, 'thighs'), hasArea(outfit, 'shins')]).toEqual([true, false, false]);
    expect(outfitColours(outfit).legs).toEqual([]);
    expect(outfitDistance(outfit, wear({ top: [40, 130, 60], legs: [190, 30, 40] }).outfit)).toBeLessThan(0.3);
  });

  it('survives broken landmarks', () => {
    const { image } = drawOutfitCase(OUTFIT_CASES[0]);
    for (const bad of [NaN, Infinity, -1e30, 1e30]) {
      for (let i = 11; i < 29; i++) {
        const lms = uprightPose(OUTFIT_CASES[0].pose);
        lms[i].x = bad;
        const r = outfitSampleBounds(lms, image.width, image.height);
        if (r) expect([r.x, r.y, r.w, r.h].every(Number.isInteger)).toBe(true);
        expect(() => [describeOutfit(image, lms), pictureLight(image, lms)]).not.toThrow();
      }
    }
    expect(describeOutfit(image, [])).toBeNull();
  });
});

describe('comparing', () => {
  const d = (a: Parameters<typeof wear>[0], b: Parameters<typeof wear>[0]): number => outfitDistance(wear(a).outfit, wear(b).outfit)!;

  it('the same clothes are near in another light, other clothes are far', () => {
    for (const clothes of [RED, STRIPED, NAVY, GREEN]) {
      expect(d(clothes, { ...clothes, seed: 2 })).toBeLessThan(0.1);
      expect(d(clothes, { ...clothes, light: [0.85, 0.7, 0.5], seed: 2 })).toBeLessThan(0.38);
    }
    expect(d(RED, STRIPED)).toBeGreaterThan(0.7);
    expect(d(RED, GREEN)).toBeGreaterThan(0.6);
  });

  it('an open jacket over a white shirt: near to its back, far from another jacket over a white shirt', () => {
    const red = { ...STRIPED, top: [190, 30, 40] } as const;
    expect(d(STRIPED, NAVY)).toBeLessThan(0.2);
    expect(d(STRIPED, red)).toBeGreaterThan(0.45);
    // The histograms had it the other way round.
    const old = (a: Parameters<typeof wear>[0], b: Parameters<typeof wear>[0]): number => descriptorDistance(wear(a).descriptor, wear(b).descriptor)!;
    expect(old(STRIPED, NAVY)).toBeGreaterThan(old(STRIPED, red));
  });

  it('in the same light without the search over lights', () => {
    const [a, b] = [new OutfitView(), new OutfitView()];
    a.set(wear(RED).outfit);
    b.set(wear({ ...RED, seed: 5 }).outfit);
    expect(a.compare(b)).toBeLessThan(0.1);
    b.set(wear(GREEN).outfit);
    expect(a.compare(b)).toBeGreaterThan(0.6);
    // Another light is allowed for somebody seen earlier, so that distance is never larger.
    expect(new OutfitScan(wear(RED).outfit).compare(b)).toBeLessThanOrEqual(a.compare(b)! + 1e-9);
  });

  it('nothing in common: no distance', () => {
    const none = new Uint8Array(OUTFIT_BYTES);
    expect([outfitDistance(none, none), outfitDistance(wear(RED).outfit, none)]).toEqual([null, null]);
  });
});

describe('joining and sending', () => {
  it('joined views keep the colours of each; one view is not changed', () => {
    const one = wear(RED).outfit;
    expect(outfitDistance(mergeOutfits([one])!, one)).toBeLessThan(0.02);
    expect(mergeOutfits([])).toBeNull();
    const both = mergeOutfits([wear(NAVY).outfit, wear({ ...NAVY, top: [235, 235, 230] }).outfit])!;
    const shades = outfitColours(both).top.map((c) => Number.parseInt(c.colour.slice(1, 3), 16));
    expect([Math.min(...shades) < 60, Math.max(...shades) > 200]).toEqual([true, true]);
  });

  it('the running average follows what is seen', () => {
    const into = wear(RED).outfit.slice();
    const green = wear(GREEN).outfit;
    blendOutfit(into, green, 0.2);
    expect(outfitDistance(into, wear(RED).outfit)).toBeLessThan(0.38);
    for (let i = 0; i < 30; i++) blendOutfit(into, green, 0.2);
    expect(outfitDistance(into, green)).toBeLessThan(0.1);
  });

  it('text and back; anything else is no outfit', () => {
    const { outfit, text } = wear(RED);
    expect(text).toMatch(/^1:[A-Za-z0-9+/]{96}$/);
    expect(decodeOutfit(text)).toEqual(outfit);
    for (const bad of [null, undefined, 5, '', text.slice(1), `${text}A`, text.replace('1:', '2:'), {}, [text]]) expect(decodeOutfit(bad)).toBeNull();
  });
});
