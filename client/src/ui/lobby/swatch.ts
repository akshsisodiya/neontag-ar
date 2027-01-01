// The colour field of a scan as a CSS background: the top above, the legs below, each with its colours side by side.

import { decodeOutfit, outfitColours, type OutfitColour } from '../../ar/outfit';

const COLOUR = /^#[0-9a-f]{6}$/i;
/** A colour narrower than this cannot be seen in a small field. */
const MIN_PART = 0.18;

function bands(colours: readonly OutfitColour[]): string {
  const parts = colours.map((c) => ({ ...c, share: Math.max(MIN_PART, c.share) }));
  const sum = parts.reduce((n, c) => n + c.share, 0);
  let at = 0;
  const stops = parts.map((c) => {
    const from = at;
    at += (c.share / sum) * 100;
    return `${c.colour} ${from.toFixed(0)}% ${at.toFixed(0)}%`;
  });
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

/** `swatch`: the one colour that every scan has; alone where there is no newer description. 'none' without a scan. */
export function swatchBackground(swatch: string | null | undefined, outfit: unknown): string {
  const base = swatch && COLOUR.test(swatch) ? swatch : null;
  const bytes = decodeOutfit(outfit);
  const { top, legs } = bytes ? outfitColours(bytes) : { top: [], legs: [] };
  if (top.length === 0) return base ?? 'none';
  const last = base ?? top[0].colour;
  return legs.length === 0 ? `${bands(top)}, ${last}` : `${bands(top)} 0 0 / 100% 58% no-repeat, ${bands(legs)} 0 100% / 100% 42% no-repeat, ${last}`;
}
