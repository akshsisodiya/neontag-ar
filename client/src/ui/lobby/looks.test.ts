import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOOK_COUNT } from '../../../../shared/constants';
import { GREY_TOP, LOOKS, figureFor, lookOf, topColor, wantsOtherLook } from './looks';

const root = new URL('../../../../', import.meta.url);
const tops = JSON.parse(readFileSync(new URL('assets/blender/lobby/tops.json', root), 'utf8')) as Record<string, number>;

describe('lobby characters', () => {
  it('one entry per look number, with the head heights the picture script measured', () => {
    expect(LOOKS).toHaveLength(LOOK_COUNT);
    LOOKS.forEach((l, i) => {
      for (const pose of ['idle', 'ready'] as const) expect(l.top[pose], `${i}-${pose}`).toBeCloseTo(tops[`${i}-${pose}`], 3);
    });
    for (const pose of ['idle', 'ready'] as const) expect(GREY_TOP[pose]).toBeCloseTo(tops[`grey-${pose}`], 3);
    expect(new Set(LOOKS.map((l) => l.name)).size).toBe(LOOK_COUNT);
  });

  it('every picture exists', () => {
    for (let look = 0; look < LOOK_COUNT; look++)
      for (const scanned of [true, false])
        for (const pose of ['idle', 'ready'] as const) {
          const f = figureFor(look, scanned, pose, null);
          for (const name of [f.picture, f.topPicture]) if (name) expect(existsSync(new URL(`client/src/assets/lobby/${name}.webp`, root)), name).toBe(true);
        }
  });

  it('a server without characters: by place in the room; a wrong number likewise', () => {
    expect(lookOf({ look: 7 }, 2)).toBe(7);
    expect(lookOf({}, 2)).toBe(2);
    expect(lookOf({}, 12)).toBe(2);
    expect(lookOf({ look: 99 }, 3)).toBe(3);
  });

  it('sends the picked character only to a server that knows characters, and only when it differs', () => {
    expect(wantsOtherLook({ look: 1 }, 4)).toBe(true);
    expect(wantsOtherLook({ look: 4 }, 4)).toBe(false);
    expect(wantsOtherLook({}, 4)).toBe(false);
    expect(wantsOtherLook({ look: 1 }, null)).toBe(false);
  });

  it('the top has the scanned colour; a dark one is lifted, a wrong one is grey', () => {
    expect(topColor('#a63d30')).toBe('#a63d30');
    expect(parseInt(topColor('#050505').slice(1, 3), 16)).toBeGreaterThan(35);
    expect(topColor('red')).toBe(topColor(null));
  });
});
