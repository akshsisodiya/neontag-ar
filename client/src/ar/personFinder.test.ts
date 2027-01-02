import { describe, expect, it } from 'vitest';
import type { Landmark } from '../types';
import { FINDER_CASES, PACE_CASES, drawFigure, playFinder, playPace } from './finder-cases';
import { FinderPace, KEEP_PICTURES, MAX_PEOPLE, PersonFinder, SLOWEST_MS, type ScoredBox } from './personFinder';
import { rng } from './test-helpers';

// The same cases are for the C++ twin of the native apps. After a deliberate change: write the results of playFinder() / playPace() into the file.
describe('personFinder.cases.json', () => {
  for (const c of FINDER_CASES) it(c.name, () => expect(playFinder(c)).toEqual(c.results));
  for (const c of PACE_CASES) it(c.name, () => expect(playPace(c.steps)).toEqual(c.steps.map((s) => s[5])));
});

describe('PersonFinder', () => {
  it('hands on every skeleton of the pose model as it is, whatever the boxes say', () => {
    const random = rng(5);
    const finder = new PersonFinder();
    for (let k = 0; k < 300; k++) {
      finder.begin(640, 360);
      const skeletons: Landmark[][] = Array.from({ length: Math.floor(random() * 5) }, () => drawFigure([random() * 640, random() * 200, 60 + random() * 250, random() < 0.5 ? 1 : -1, random()], 640, 360));
      const boxes: ScoredBox[] = Array.from({ length: Math.floor(random() * 12) }, () => {
        const x0 = random() * 600;
        const y0 = random() * 300;
        return { x0, y0, x1: x0 + random() * 120, y1: y0 + random() * 250, score: random(), tile: random() < 0.5 ? 0 : 1 };
      });
      const before = JSON.stringify(skeletons);
      finder.look(boxes, skeletons);
      const people = finder.finish();
      expect(JSON.stringify(skeletons)).toBe(before);
      for (const s of skeletons) expect(people.filter((p) => p.landmarks === s)).toHaveLength(1);
      expect(people.length).toBeLessThanOrEqual(MAX_PEOPLE);
      for (const p of people) for (const l of p.landmarks) expect(Number.isFinite(l.x + l.y + l.v)).toBe(true);
    }
  });

  it('works without any box like the pose model alone, except that people stay for a moment', () => {
    const finder = new PersonFinder();
    const counts: number[] = [];
    for (let k = 0; k < 6; k++) {
      finder.begin(640, 360);
      finder.look([], k === 0 ? [drawFigure([200, 80, 200, 1, 0.9], 640, 360)] : []);
      counts.push(finder.finish().length);
    }
    expect(counts).toEqual([1, 1, 1, 1, 0, 0]);
    expect(KEEP_PICTURES).toBe(3);
  });
});

describe('FinderPace', () => {
  it('never keeps running when the work leaves less than 6 pictures a second', () => {
    for (const base of [20, 60, 100, 140, 180]) {
      for (const detector of [10, 40, 80, 160]) {
        for (const crop of [5, 30, 60]) {
          const every = playPace([[60, 100, base, detector, crop, 0]])[0];
          if (every > 0) expect(base + detector / every + crop).toBeLessThanOrEqual(SLOWEST_MS);
          else expect(base + detector / 3 + crop).toBeGreaterThan(SLOWEST_MS);
        }
      }
    }
  });

  it('a slow phone pays little for the tries', () => {
    const pace = new FinderPace();
    let runs = 0;
    for (let now = 0; now < 600_000; now += 150) {
      const run = pace.next(now);
      if (run) runs++;
      pace.add(now, 140, run ? 120 : 0, run ? 1 : 0, 30);
    }
    expect(runs).toBeLessThan(30);
  });
});
