// How far two outfits are apart when one of them may come from an older app (docs/design/recognition.md, "Old and new versions together").
//
// Every phone measures both descriptions of a person in view: the two histograms (descriptor.ts) and the newer one (outfit.ts). Two outfits
// are compared by the newer one when both have it, else by the histograms. The two distances do not mean the same, so the newer one is
// converted: equal results are equally good evidence. All limits of the tracker and the naming rules hold for the result.

import { descriptorDistance } from './descriptor';
import { OutfitScan, OutfitView } from './outfit';

/** What a distance says: fit = slope * (neutral - distance) = log of how much more likely it is for the same person than for somebody else. */
export interface Scale {
  neutral: number;
  slope: number;
}

/** The histograms. Distances in this project are on this scale unless they say otherwise. */
export const OLD_SCALE: Readonly<Scale> = Object.freeze({ neutral: 0.66, slope: 5 });
/** The newer description. Both measured on real pictures (docs/design/recognition.md). */
export const NEW_SCALE: Readonly<Scale> = Object.freeze({ neutral: 0.47, slope: 7.6 });

/** The distance of two histograms that says the same as this distance of two newer descriptions. Can be above 1. */
export function toOldScale(distance: number): number {
  return Math.max(0, OLD_SCALE.neutral - (NEW_SCALE.slope / OLD_SCALE.slope) * (NEW_SCALE.neutral - distance));
}

/** What the camera sees of somebody right now. Reusable: one per person. */
export class SeenClothes {
  private descriptor: readonly number[] | null = null;
  private outfit = false;
  private readonly view = new OutfitView();

  set(descriptor: readonly number[] | null, outfit: Uint8Array | null | undefined): void {
    this.descriptor = descriptor;
    this.outfit = !!outfit;
    if (outfit) this.view.set(outfit);
  }

  /** To somebody else, or the same person, in the same picture or the one before: the light is the same. Null = cannot be compared. */
  distanceTo(other: SeenClothes): number | null {
    const d = this.outfit && other.outfit ? this.view.compare(other.view) : null;
    return d === null ? descriptorDistance(this.descriptor, other.descriptor) : toOldScale(d);
  }

  /** @internal */
  distanceFrom(descriptor: readonly number[] | null, outfit: OutfitScan | null): number | null {
    const d = outfit && this.outfit ? outfit.compare(this.view) : null;
    return d === null ? descriptorDistance(descriptor, this.descriptor) : toOldScale(d);
  }
}

/** Clothes to recognise somebody by, perhaps in another light: a scan, or how this camera saw them earlier. */
export class Clothes {
  private readonly outfit: OutfitScan | null;

  /** Keeps `descriptor`, but not `outfit`. */
  constructor(
    private readonly descriptor: readonly number[] | null,
    outfit: Uint8Array | null | undefined,
  ) {
    this.outfit = outfit ? new OutfitScan(outfit) : null;
  }

  /** Null = cannot be compared. */
  distance(seen: SeenClothes): number | null {
    return seen.distanceFrom(this.descriptor, this.outfit);
  }
}

/** The smaller of two distances, either of which may be unknown. */
export function nearest(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : Math.min(a, b);
}
