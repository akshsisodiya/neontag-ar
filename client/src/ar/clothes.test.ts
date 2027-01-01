import { describe, expect, it } from 'vitest';
import { Clothes, NEW_SCALE, OLD_SCALE, SeenClothes, nearest, toOldScale } from './clothes';
import { descriptorDistance } from './descriptor';
import { wear } from './test-helpers';

const red = wear({ top: [190, 30, 40], legs: [70, 90, 130] });
const green = wear({ top: [40, 130, 60], legs: [25, 25, 28], seed: 3 });
const seen = (descriptor: readonly number[] | null, outfit: Uint8Array | null): SeenClothes => {
  const s = new SeenClothes();
  s.set(descriptor, outfit);
  return s;
};

describe('clothes', () => {
  it('equal results are equally good evidence on both scales', () => {
    for (const d of [0.1, 0.3, 0.47, 0.6, 0.9]) {
      const fit = NEW_SCALE.slope * (NEW_SCALE.neutral - d);
      expect(OLD_SCALE.slope * (OLD_SCALE.neutral - toOldScale(d))).toBeCloseTo(fit, 9);
    }
    expect(toOldScale(0)).toBe(0);
  });

  it('the newer description when both have it, else the histograms', () => {
    const histograms = descriptorDistance(red.descriptor, green.descriptor);
    expect(new Clothes(red.descriptor, null).distance(seen(green.descriptor, green.outfit))).toBe(histograms);
    expect(new Clothes(red.descriptor, red.outfit).distance(seen(green.descriptor, null))).toBe(histograms);
    expect(seen(red.descriptor, red.outfit).distanceTo(seen(green.descriptor, null))).toBe(histograms);
    expect(new Clothes(red.descriptor, red.outfit).distance(seen(green.descriptor, green.outfit))).not.toBe(histograms);
    // An outfit without anything in common with what is in view.
    expect(new Clothes(red.descriptor, new Uint8Array(72)).distance(seen(green.descriptor, green.outfit))).toBe(histograms);
  });

  it('nothing to compare', () => {
    expect(new Clothes(null, red.outfit).distance(seen(green.descriptor, null))).toBeNull();
    expect(new Clothes(red.descriptor, red.outfit).distance(seen(null, null))).toBeNull();
    expect([nearest(null, null), nearest(null, 1.4), nearest(0.2, null), nearest(0.3, 0.2)]).toEqual([null, 1.4, 0.2, 0.2]);
  });
});
