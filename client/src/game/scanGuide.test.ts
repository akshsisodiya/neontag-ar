import { describe, expect, it } from 'vitest';
import { decodeOutfit, hasArea, outfitDistance } from '../ar/outfit';
import { makeFrame, uprightPose, wear } from '../ar/test-helpers';
import { LM, type DetectedPose } from '../types';
import { ScanGuide, scanInstruction, scanTakenText, shownSide, type ShownSide } from './scanGuide';

const W = 720;
const H = 1280;
const WORN = wear({ top: [190, 30, 40], legs: [70, 90, 130] });
const OTHER = wear({ top: [20, 160, 60], legs: [20, 20, 20] });

interface How {
  x?: number;
  size?: number;
  light?: number;
  knees?: number;
  partial?: boolean;
  clothes?: typeof WORN;
  /** How well the shoulder behind the body is seen. */
  farShoulder?: number;
  y?: number;
}

/** Somebody 2 m away who shows this side. */
function shows(side: ShownSide, { x = 0.5, size = 1, light = 0.6, knees = 1, partial = false, clothes = WORN, farShoulder = 1, y = 0 }: How = {}): DetectedPose {
  const landmarks = uprightPose({ cx: x, shoulderY: 0.3 + y, shoulderW: 0.24 * size, torsoH: 0.2 * size, thighH: 0.15 * size, vis: { [LM.LEFT_KNEE]: knees, [LM.RIGHT_KNEE]: knees } });
  const turn = { front: 1, back: -1, left: 0.2, right: 0.2, between: 0.55 }[side];
  for (const l of landmarks) l.x = x + (l.x - x) * turn;
  landmarks[LM.NOSE].x = x + (side === 'left' ? -0.06 : side === 'right' ? 0.06 : 0);
  landmarks[LM.RIGHT_SHOULDER].v = farShoulder;
  // Like the detector's side: no clothes without both shoulders.
  const read = farShoulder >= 0.5;
  return { landmarks, descriptor: read ? clothes.descriptor : null, descriptorPartial: partial, outfit: read ? clothes.outfit : null, light };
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

describe('people of the person detector', () => {
  it('are not scanned, and do not disturb the scan of somebody in front', () => {
    for (const how of ['guessed', 'cropped'] as const) {
      const alone = setup();
      alone.show(3000, { ...shows('front'), [how]: true });
      const nobody = setup();
      nobody.show(3000);
      expect(alone.guide.state).toEqual(nobody.guide.state);

      const both = setup();
      both.show(3000, shows('front'), { ...shows('front', { x: 0.8, size: 0.9, clothes: OTHER }), [how]: true });
      const one = setup();
      one.show(3000, shows('front'));
      expect(both.guide.state).toEqual(one.guide.state);
    }
  });
});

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

  it('nor when it takes the back for a side, but somebody who has not turned yet has more time', () => {
    const { show } = setup();
    show(700, shows('front'));
    show(700, shows('left'));
    expect(show(7000, shows('left'))).toMatchObject({ step: 'back', turned: false });
    expect(show(2000, shows('left')).step).toBe('other_side');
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

  it('somebody far behind is not in the way, whichever side is shown', () => {
    for (const size of [0.4, 0.5, 0.59]) {
      const { guide, show } = setup();
      const behind = shows('front', { x: 0.85, size, clothes: OTHER });
      for (const side of ['front', 'left', 'back', 'right'] as const) show(800, shows(side, { x: 0.35 }), behind);
      expect(guide.state).toMatchObject({ done: true, taken: [3, 3, 3, 3] });
      expect(outfitDistance(decodeOutfit(guide.result()!.outfit)!, WORN.outfit)).toBeLessThan(0.1);
    }
  });

  it('somebody of the same size in view all the time is accepted after a while', () => {
    const { show } = setup();
    const beside = shows('front', { x: 0.8, size: 0.9, clothes: OTHER });
    expect(show(7000, shows('front', { x: 0.3 }), beside)).toMatchObject({ fraction: 0, problem: 'several_people' });
    expect(show(2000, shows('front', { x: 0.3 }), beside)).toMatchObject({ step: 'side', problem: null });
    expect(show(900, shows('left', { x: 0.3 }), beside).step).toBe('back');
  });

  it('a passer-by nearer to the camera gets into no picture', () => {
    const { guide, show } = setup();
    const how = { size: 0.6, x: 0.3 };
    show(700, shows('front', how));
    expect(show(1500, shows('left', how), shows('left', { x: 0.75, size: 1.4, clothes: OTHER }))).toMatchObject({ problem: 'several_people', taken: [3, 0, 0, 0] });
    // In front of the player.
    show(1000, shows('left', { size: 1.4, clothes: OTHER }));
    expect(guide.state).toMatchObject({ problem: 'other_person', taken: [3, 0, 0, 0] });
    for (const side of ['left', 'back', 'right'] as const) show(800, shows(side, how));
    expect(guide.state.done).toBe(true);
    expect(outfitDistance(decodeOutfit(guide.result()!.outfit)!, WORN.outfit)).toBeLessThan(0.1);
  });

  it('somebody else steps in: no mixed scan, it begins again with them', () => {
    const { guide, show } = setup();
    show(700, shows('front'));
    show(500);
    for (const side of ['left', 'back'] as const) expect(show(4000, shows(side, { clothes: OTHER }))).toMatchObject({ step: 'side', problem: 'other_person', taken: [3, 0, 0, 0] });
    expect(scanInstruction(guide.state)).toBe('Face the camera again');
    expect(show(2000, shows('front', { clothes: OTHER })).taken).toEqual([3, 0, 0, 0]);
    expect(show(1500, shows('front', { clothes: OTHER }))).toMatchObject({ step: 'side', sides: 1 });
    for (const side of ['left', 'back', 'right'] as const) show(800, shows(side, { clothes: OTHER }));
    expect(outfitDistance(decodeOutfit(guide.result()!.outfit)!, OTHER.outfit)).toBeLessThan(0.1);
  });

  it('a back that looks different, after the player was out of sight: they show their face once and go on', () => {
    const { guide, show } = setup();
    show(700, shows('front'));
    show(700, shows('left'));
    show(600);
    expect(show(1000, shows('back', { clothes: OTHER }))).toMatchObject({ step: 'back', problem: 'other_person' });
    show(500, shows('front'));
    expect(guide.state).toMatchObject({ step: 'back', problem: null });
    show(600);
    expect(show(800, shows('back', { clothes: OTHER })).step).toBe('other_side');
    expect(show(800, shows('right')).done).toBe(true);
  });

  it('the player walks to the phone: somebody far behind does not take over the scan', () => {
    const { show } = setup();
    show(700, shows('front'));
    expect(show(10000, shows('front', { x: 0.85, size: 0.5, clothes: OTHER }))).toMatchObject({ step: 'side', taken: [3, 0, 0, 0], canFinish: true });
  });

  it('a moving person: no picture until they stand still', () => {
    const { guide, show } = setup();
    for (let i = 0; i < 8; i++) show(100, shows('front', { x: 0.3 + i * 0.05 }));
    expect(guide.state).toMatchObject({ problem: 'hold_still', taken: [1, 0, 0, 0] });
    expect(show(900, shows('front', { x: 0.65 })).step).toBe('side');
  });

  it('poor light and hidden legs are accepted after a while, and the result says so', () => {
    for (const [how, weak] of [
      [{ light: 0.1 }, 'dark'],
      [{ knees: 0.1 }, 'legs'],
    ] as const) {
      const { guide, show } = setup();
      expect(show(3500, shows('front', how)).fraction).toBe(0);
      // And then only the next side is asked for.
      expect(show(1500, shows('front', how))).toMatchObject({ step: 'side', problem: null });
      expect(guide.result()).toMatchObject({ weak });
      expect(guide.result()!.quality).toBeLessThan(0.55);
    }
    const { guide, show } = setup();
    show(700, shows('front'));
    expect(guide.result()).toMatchObject({ weak: null, quality: 1 });
  });

  it('points that jump in the dark, and a person missed now and then, do not hold it up', () => {
    for (const px of [4, 8, 14]) {
      const { guide, show } = setup();
      let seed = 1;
      const jump = (): number => (((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1) * px;
      for (let i = 0; i < 120; i++) {
        const pose = shows('front', { light: 0.1, size: 0.65, x: 0.5 + jump() / W, y: jump() / H });
        show(100, ...(i % 4 === 3 ? [] : [pose]));
      }
      expect(guide.state.canFinish).toBe(true);
    }
  });

  it('a side whose far shoulder cannot be seen is left out after a while', () => {
    const { guide, show } = setup();
    show(700, shows('front'));
    expect(show(5000, shows('left', { farShoulder: 0.4 }))).toMatchObject({ step: 'side', problem: 'shoulder_hidden' });
    expect(scanInstruction(guide.state)).toBe('Turn a little to the camera');
    expect(show(3500, shows('left', { farShoulder: 0.4 })).step).toBe('back');
    show(700, shows('back'));
    expect(show(700, shows('right'))).toMatchObject({ done: true, complete: false, taken: [3, 0, 3, 3] });
  });

  it('the match begins before the scan is saved: kept if it is better than what there is', () => {
    const { guide, show } = setup();
    expect(guide.unsaved(false)).toBeNull();
    expect(scanTakenText(false, false, guide.state)).toBeNull();
    show(700, shows('front'));
    expect([!!guide.unsaved(false), !!guide.unsaved(true)]).toEqual([true, false]);
    for (const side of ['left', 'back', 'right'] as const) show(700, shows(side));
    expect(guide.unsaved(true)).toMatchObject({ samples: 12 });
    expect([scanTakenText(true, true, guide.state), scanTakenText(false, true, guide.state)].map((t) => t?.slice(0, 18))).toEqual(['The match starts. ', 'The match starts. ']);
  });
});
