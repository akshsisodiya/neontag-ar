// The lobby characters (ADR-0056): which look a player has, which picture shows it, and the colour of the top. No DOM: the native app
// uses the same module. The pictures are client/src/assets/lobby/lobby-*.webp, made by assets/blender/lobby/.

import { LOOK_COUNT } from '../../../../shared/constants';
import type { PlayerState } from '../../../../shared/protocol';
import { isValidLook } from '../../../../shared/rules';

export type FigurePose = 'idle' | 'ready';

export interface Look {
  /** What a screen reader says in the picker. */
  name: string;
  /** Upper end of the head as a part of the picture height, per pose (printed by assets/blender/lobby/pictures.py). */
  top: Record<FigurePose, number>;
  /** A small tilt in degrees and a small difference in height, so that a row of players does not look stamped. */
  lean: number;
  tall: number;
}

/** In the order of the `look` numbers. Only ever append. */
export const LOOKS: readonly Look[] = [
  { name: 'Wavy bob, freckles', top: { idle: 0.1362, ready: 0.1362 }, lean: -0.8, tall: 1 },
  { name: 'Short coils, round glasses', top: { idle: 0.125, ready: 0.125 }, lean: 1.4, tall: 1 },
  { name: 'Headscarf', top: { idle: 0.1225, ready: 0.1225 }, lean: -1.8, tall: 0.985 },
  { name: 'Full beard', top: { idle: 0.1788, ready: 0.1788 }, lean: 0.8, tall: 1 },
  { name: 'Quiff, stubble', top: { idle: 0.1013, ready: 0.11 }, lean: 1.6, tall: 1.015 },
  { name: 'Cap', top: { idle: 0.1338, ready: 0.1338 }, lean: -1.6, tall: 0.99 },
  { name: 'Straight fringe', top: { idle: 0.135, ready: 0.1362 }, lean: 1.2, tall: 0.975 },
  { name: 'Silver hair, moustache', top: { idle: 0.1088, ready: 0.11 }, lean: -1.2, tall: 1.01 },
  { name: 'Afro', top: { idle: 0.055, ready: 0.055 }, lean: 1.8, tall: 1 },
  { name: 'Top knot, beard', top: { idle: 0.0588, ready: 0.0562 }, lean: -1.4, tall: 1 },
];

/** Somebody who has not scanned yet has no face. */
export const GREY_TOP: Record<FigurePose, number> = { idle: 0.175, ready: 0.175 };

/** Every figure picture is 4:5; the soles stand at this part of its height, a head without tall hair ends at STANDARD_TOP. */
export const FIGURE_ASPECT = 4 / 5;
export const FIGURE_GROUND = 0.915;
export const STANDARD_TOP = 0.135;

/** The player's character. `index` = place in the join order: what a server without looks would have given. */
export function lookOf(p: Pick<PlayerState, 'look'>, index: number): number {
  return isValidLook(p.look) ? p.look : ((index % LOOK_COUNT) + LOOK_COUNT) % LOOK_COUNT;
}

/** Tell the server about the character picked on this phone? Not one that knows no characters. */
export function wantsOtherLook(me: Pick<PlayerState, 'look'>, picked: number | null): picked is number {
  return isValidLook(picked) && me.look !== undefined && me.look !== picked;
}

export interface Figure {
  /** File name without folder and ending. */
  picture: string;
  /** The top is drawn in `topColor` under this grey picture ("hard light", its alpha is the shape); null for a grey figure. */
  topPicture: string | null;
  topColor: string;
  pose: FigurePose;
  /** Upper end of the head as a part of the picture height. */
  headTop: number;
  lean: number;
  tall: number;
}

/** The picture of a player: grey without a scan, thumbs up when ready. */
export function figureFor(look: number, scanned: boolean, pose: FigurePose, swatch: string | null): Figure {
  const { top, lean, tall } = LOOKS[look] ?? LOOKS[0];
  return scanned
    ? { picture: `lobby-${look}-${pose}`, topPicture: `lobby-top-${pose}`, topColor: topColor(swatch), pose, headTop: top[pose], lean, tall }
    : { picture: `lobby-grey-${pose}`, topPicture: null, topColor: topColor(null), pose, headTop: GREY_TOP[pose], lean, tall };
}

const NO_COLOR = '#8a9299';

/** The scanned colour for the top. Dark ones are lifted, so that a black shirt keeps its folds on the dark stage. */
export function topColor(swatch: string | null): string {
  if (!swatch || !/^#[0-9a-f]{6}$/i.test(swatch)) return NO_COLOR;
  const rgb = [1, 3, 5].map((i) => parseInt(swatch.slice(i, i + 2), 16) / 255);
  const lift = Math.max(0, 1 - Math.max(...rgb) / 0.45);
  return `#${rgb
    .map((v, i) => {
      const floor = 0.17 + i * 0.012;
      return Math.round(255 * (v * (1 - lift) + (floor + (1 - floor) * v) * lift))
        .toString(16)
        .padStart(2, '0');
    })
    .join('')}`;
}
