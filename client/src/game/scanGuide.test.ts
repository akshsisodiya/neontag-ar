import { describe, expect, it } from 'vitest';
import { decodeOutfit, hasArea } from '../ar/outfit';
import { makeFrame, uprightPose, wear } from '../ar/test-helpers';
import { LM, type DetectedPose } from '../types';
import { ScanGuide, scanInstruction, shownSide, type ShownSide } from './scanGuide';

const W = 720;
const H = 1280;
const WORN = wear({ top: [190, 30, 40], legs: [70, 90, 130] });

interface How {
  x?: number;
  size?: number;
  light?: number;
  knees?: number;
  partial?: boolean;
}

/** Somebody 2 m away who shows this side. */
function shows(side: ShownSide, { x = 0.5, size = 1, light = 0.6, knees = 1, partial = false }: How = {}): DetectedPose {
  const landmarks = uprightPose({ cx: x, shoulderY: 0.3, shoulderW: 0.24 * size, torsoH: 0.2 * size, thighH: 0.15 * size, vis: { [LM.LEFT_KNEE]: knees, [LM.RIGHT_KNEE]: knees } });
  const turn = { front: 1, back: -1, left: 0.2, right: 0.2, between: 0.55 }[side];
  for (const l of landmarks) l.x = x + (l.x - x) * turn;
  landmarks[LM.NOSE].x = x + (side === 'left' ? -0.06 : side === 'right' ? 0.06 : 0);
  return { landmarks, descriptor: WORN.descriptor, descriptorPartial: partial, outfit: WORN.outfit, light };
}

function setup() {
  const guide = new ScanGuide();
  let at = 1000;
  const show = (ms: number, ...poses: DetectedPose[]) => {
    for (const end = at + ms; at < end; at += 100) guide.add(makeFrame(poses, at, W, H));
    return guide.state;
  };
  return { guide, show };
}

describe('shownSide', () => {
  it('tells the sides apart, also for somebody who leans', () => {
    for (const side of ['front', 'left', 'back', 'right', 'between'] as const) {
      const { landmarks } = shows(side);
      expect(shownSide(landmarks, W, H)).toBe(side);
      for (const l of landmarks) l.x += 0.2 * (l.y - 0.5);
      expect(shownSide(landmarks, W, H)).toBe(side);
    }
    expect(shownSide([], W, H)).toBeNull();
  });
});

it('does not tell somebody who still has to turn to hold still', () => {
  expect(scanInstruction({ step: 'side', turned: false, problem: 'hold_still' })).toBe('Turn to the side');
  expect(scanInstruction({ step: 'side', turned: true, problem: 'hold_still' })).toBe('Hold still');
});

describe('ScanGuide', () => {
  it('front, side, back, other side: twelve pictures, then one scan with both descriptions', () => {
    const { guide, show } = setup();
    expect(guide.state).toMatchObject({ step: 'front', fraction: 0, canFinish: false });
    expect(guide.result()).toBeNull();
    expect(show(700, shows('front'))).toMatchObject({ step: 'side', taken: [3, 0, 0, 0], fraction: 0.25, canFinish: true });
    expect(show(700, shows('left')).step).toBe('back');
    expect(show(700, shows('back')).step).toBe('other_side');
    expect(show(700, shows('right'))).toMatchObject({ step: null, fraction: 1, done: true });
    const scan = guide.result()!;
    expect(scan.samples).toBe(12);
    expect(scan.signature).toHaveLength(56);
    expect(hasArea(decodeOutfit(scan.outfit)!, 'shins')).toBe(true);
    guide.reset();
    expect(guide.state).toMatchObject({ step: 'front', fraction: 0, done: false });
  });

  it('waits for the side it asks for; the first side does not count as the other one', () => {
    const { guide, show } = setup();
    show(700, shows('front'));
    expect(show(5000, shows('front'))).toMatchObject({ step: 'side', turned: false, problem: null });
    expect(scanInstruction(guide.state)).toBe('Turn to the side');
    show(700, shows('right'));
    show(700, shows('back'));
    expect(show(1500, shows('right'))).toMatchObject({ step: 'other_side', turned: false, taken: [3, 3, 3, 0] });
  });

  it('nobody gets stuck when the detector takes the back for the front', () => {
    const { show } = setup();
    show(700, shows('front'));
    show(700, shows('left'));
    expect(show(2000, shows('front'))).toMatchObject({ step: 'back', turned: false });
    expect(show(1500, shows('front')).step).toBe('other_side');
    expect(show(4000, shows('left')).done).toBe(true);
  });

  it('can be finished after the front', () => {
    const { guide, show } = setup();
    show(700, shows('front'));
    expect(guide.result()?.samples).toBe(3);
  });

  it('says what is wrong with a picture, and takes none of them', () => {
    const problem = (...poses: DetectedPose[]) => {
      const { show } = setup();
      const s = show(900, ...poses);
      expect(s.fraction).toBe(0);
      return s.problem;
    };
    expect(problem()).toBe('no_person');
    expect(problem(shows('front', { x: 0.25 }), shows('front', { x: 0.75 }))).toBe('several_people');
    expect(problem(shows('front', { size: 0.3 }))).toBe('too_far');
    expect(problem(shows('front', { partial: true }))).toBe('too_close');
    expect(problem(shows('front', { light: 0.1 }))).toBe('too_dark');
    expect(problem(shows('front', { knees: 0.1 }))).toBe('legs_hidden');
  });

  it('somebody far behind is not in the way', () => {
    const { show } = setup();
    expect(show(700, shows('front', { x: 0.3 }), shows('front', { x: 0.8, size: 0.4 })).step).toBe('side');
  });

  it('a moving person: no picture until they stand still', () => {
    const { guide, show } = setup();
    for (let i = 0; i < 8; i++) show(100, shows('front', { x: 0.3 + i * 0.05 }));
    expect(guide.state).toMatchObject({ problem: 'hold_still', taken: [1, 0, 0, 0] });
    expect(show(900, shows('front', { x: 0.65 })).step).toBe('side');
  });

  it('poor light and hidden legs are accepted after a while', () => {
    for (const how of [{ light: 0.1 }, { knees: 0.1 }]) {
      const { show } = setup();
      expect(show(3500, shows('front', how)).fraction).toBe(0);
      expect(show(1500, shows('front', how)).step).toBe('side');
    }
  });
});
