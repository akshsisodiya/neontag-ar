// The result of an outfit scan (SPEC §5.8). Which pictures are used: game/scanGuide.ts.

import type { SignatureResult } from '../types';
import { averageDescriptors, descriptorDistance, descriptorSwatch } from './descriptor';
import { encodeOutfit, mergeOutfits } from './outfit';

/** Averages the collected descriptors into a signature (null when nothing usable was collected), and joins the newer descriptions. */
export function summarizeSamples(samples: readonly number[][], outfits: readonly Uint8Array[] = []): SignatureResult | null {
  const signature = averageDescriptors(samples);
  if (!signature) return null;
  let sum = 0;
  let n = 0;
  for (const s of samples) {
    const d = descriptorDistance(s, signature);
    if (d === null) continue;
    sum += d;
    n++;
  }
  const meanDistance = n > 0 ? sum / n : 1;
  const outfit = mergeOutfits(outfits);
  return {
    signature,
    outfit: outfit && encodeOutfit(outfit),
    swatch: descriptorSwatch(signature),
    quality: Math.min(1, Math.max(0, 1 - 2 * meanDistance)),
    samples: samples.length,
  };
}
