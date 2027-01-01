import { describe, expect, it } from 'vitest';
import { summarizeSamples } from './Calibration';
import { descriptorSwatch } from './descriptor';
import { syntheticDescriptor } from './test-helpers';

const RED = syntheticDescriptor(0, 26);

describe('summarizeSamples', () => {
  it('averages the samples, reports quality from their spread and the swatch', () => {
    const res = summarizeSamples([RED, RED, RED]);
    expect(res).not.toBeNull();
    expect(res?.samples).toBe(3);
    expect(res?.quality).toBeCloseTo(1, 9);
    expect(res?.swatch).toBe(descriptorSwatch(RED));
    res?.signature.forEach((v, i) => expect(v).toBeCloseTo(RED[i], 9));
    const mixed = summarizeSamples([RED, syntheticDescriptor(16, 26)]);
    expect(mixed?.quality).toBeLessThan(0.6);
    expect(summarizeSamples([])).toBeNull();
  });
});
