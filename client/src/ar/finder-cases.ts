// Pictures with known results (personFinder.cases.json) for the tests of personFinder.ts and of its C++ twin. Not in the apps.

import type { Landmark } from '../types';
import { FinderPace, PersonFinder, type Box, type ScoredBox } from './personFinder';
import cases from './personFinder.cases.json';

/** Middle (x), top of the head (y), height, all px; 1 = faces the camera, -1 = seen from behind; visibility. */
export type Figure = [number, number, number, number, number];
/** tile, x0, y0, x1, y1, score. */
export type BoxRow = [number, number, number, number, number, number];

export interface FinderPicture {
  /** The detector runs; its boxes count only for the tiles that were asked for. */
  run: boolean;
  boxes?: BoxRow[];
  /** Skeletons of the pose model in the whole picture. */
  skeletons?: Figure[];
  /** Skeletons in the closer look, if there is one. */
  crop?: Figure[];
  /** Before this picture: ax, bx, ay, by of move(). */
  move?: [number, number, number, number];
  reset?: boolean;
}

export interface FinderResult {
  /** nextTiles(), 0 when the detector does not run. */
  tiles: number;
  /** nextCrop(): x, y, size. */
  crop: number[] | null;
  /** by, readable, box (x0, y0, x1, y1), then x and y of nose, left and right shoulder, left and right hip, in px. */
  people: Array<[string, boolean, number[], number[]]>;
}

export interface FinderCase {
  name: string;
  size: [number, number];
  pictures: FinderPicture[];
  results: FinderResult[];
}

/** [pictures, ms from one to the next, ms without the finder, ms of the detector per tile, ms of the crop, `every` after them] */
export type PaceStep = [number, number, number, number, number, number];

export const FINDER_CASES = cases.finder as unknown as FinderCase[];
export const PACE_CASES = cases.pace as unknown as Array<{ name: string; steps: PaceStep[] }>;

/** x (in parts of the height, from the middle) and y of an upright person; joints that are left out lie at the hips and are not seen. */
const BODY: Record<number, readonly [number, number]> = {
  0: [0, 0.09], 7: [0.04, 0.085], 8: [-0.04, 0.085], 11: [0.1, 0.2], 12: [-0.1, 0.2], 13: [0.13, 0.34], 14: [-0.13, 0.34], 15: [0.14, 0.47], 16: [-0.14, 0.47],
  23: [0.06, 0.5], 24: [-0.06, 0.5], 25: [0.06, 0.73], 26: [-0.06, 0.73], 27: [0.06, 0.95], 28: [-0.06, 0.95],
};

/** 33 landmarks, 0..1 of a W x H picture whose corner is at (x0, y0). 32-bit numbers, as the native detector has. */
export function drawFigure([cx, top, h, side, v]: Figure, W: number, H: number, x0 = 0, y0 = 0): Landmark[] {
  return Array.from({ length: 33 }, (_, i) => {
    const [x, y] = BODY[i] ?? [0, 0.5];
    return { x: Math.fround((cx + side * x * h - x0) / W), y: Math.fround((top + y * h - y0) / H), z: 0, v: BODY[i] ? Math.fround(v) : 0 };
  });
}

const round = (v: number): number => Math.round(v * 100) / 100 + 0;
const corners = (b: Box): number[] => [b.x0, b.y0, b.x1, b.y1].map(round);

export function playFinder(c: Pick<FinderCase, 'size' | 'pictures'>): FinderResult[] {
  const [W, H] = c.size;
  const finder = new PersonFinder();
  return c.pictures.map((p) => {
    if (p.reset) finder.reset();
    if (p.move) finder.move(...p.move);
    finder.begin(W, H);
    const tiles = p.run ? finder.nextTiles() : 0;
    const boxes: ScoredBox[] = (p.boxes ?? []).filter((b) => tiles & (1 << b[0])).map(([tile, x0, y0, x1, y1, score]) => ({ tile, x0, y0, x1, y1, score }));
    finder.look(boxes, (p.skeletons ?? []).map((f) => drawFigure(f, W, H)));
    const at = finder.nextCrop();
    if (at) finder.takeCrop((p.crop ?? []).map((f) => drawFigure(f, at.size, at.size, at.x, at.y)));
    return {
      tiles,
      crop: at && [at.x, at.y, at.size],
      people: finder.finish().map((f) => [f.by, f.readable, corners(f.box), [0, 11, 12, 23, 24].flatMap((i) => [round(f.landmarks[i].x * W), round(f.landmarks[i].y * H)])]),
    };
  });
}

/** `every` after each step. */
export function playPace(steps: readonly PaceStep[]): number[] {
  const pace = new FinderPace();
  let now = 1000;
  return steps.map(([pictures, gap, base, detector, crop]) => {
    for (let i = 0; i < pictures; i++) {
      now += gap;
      const runs = pace.next(now);
      pace.add(now, base, runs ? detector : 0, runs ? 1 : 0, pace.every > 0 ? crop : 0);
    }
    return pace.every;
  });
}
