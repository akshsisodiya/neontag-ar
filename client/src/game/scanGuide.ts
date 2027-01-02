// The guided outfit scan (docs/design/recognition.md, 3b): front, side, back, other side, three good pictures each, joined into one
// description. No DOM and no camera: the screens of both apps hand in the detector's pictures and show what it says.
//
//   const guide = new ScanGuide();
//   const stop = pipeline.onFrame((frame) => show(guide.add(frame)));   // scanInstruction(state), state.fraction, state.taken
//   ... state.done, or the player taps Done while state.canFinish: save guide.result()
//
// Nobody who stands at the right distance gets stuck: what may not get better (light, hidden legs, a shaking picture, company) is only waited
// out, a side the detector takes for another one counts after a while (from behind it takes about one person in five for somebody facing the
// camera), and a side that cannot be read is left out.
//
// One scan is of one person: they are followed from picture to picture. Whoever is there after a gap has to wear the same clothes.

import type { DetectedPose, DetectionFrame, Landmark, SignatureResult } from '../types';
import { LM } from '../types';
import { summarizeSamples } from '../ar/Calibration';
import { Clothes, SeenClothes } from '../ar/clothes';
import { mergeOutfits } from '../ar/outfit';
import { measurePose, suppressNearDuplicates, type PoseMeasure } from '../ar/poseGeometry';

/** What the player is asked to show, in this order. */
export const SCAN_STEPS = ['front', 'side', 'back', 'other_side'] as const;
export type ScanStep = (typeof SCAN_STEPS)[number];

/** What a picture shows of the person; 'left' = their left side. 'between' = half turned. */
export type ShownSide = 'front' | 'left' | 'back' | 'right' | 'between';

/** What is wrong with a picture, the most important thing first. 'other_person': perhaps not the one whose front was scanned. */
export type ScanProblem =
  | 'no_person'
  | 'other_person'
  | 'several_people'
  | 'shoulder_hidden'
  | 'too_far'
  | 'too_close'
  | 'hold_still'
  | 'too_dark'
  | 'legs_hidden';

/** Accepted after a while (ms): it may not get better. */
const WAIT_MS: Partial<Record<ScanProblem, number>> = { too_dark: 4000, legs_hidden: 4000, hold_still: 6000, several_people: 8000 };

export interface ScanGuideOptions {
  perStep: number;
  /** Two pictures of one side are at least this far apart (ms): the same moment twice says nothing new. */
  gapMs: number;
  /** A side that could be the one asked for is accepted after this long (ms). */
  turnMs: number;
  /** Somebody else faces the camera for this long (ms): the scan begins again, with them. */
  swapMs: number;
  /** A side that is shown but cannot be read for this long (ms) is left out. Not the front. */
  skipMs: number;
  /** Shoulders to hips, as a part of the shorter side of the picture. */
  minTorso: number;
  /** Shoulders or hips move faster than this (torso lengths per second): the picture is blurred. */
  maxSpeed: number;
  /** pictureLight() below this is too dark. */
  minLight: number;
  /** Another person this large, compared with the one being scanned, is in the way. */
  otherPerson: number;
}

export const DEFAULT_SCAN_OPTIONS: Readonly<ScanGuideOptions> = Object.freeze({
  perStep: 3,
  gapMs: 200,
  turnMs: 2500,
  swapMs: 2500,
  skipMs: 8000,
  minTorso: 0.12,
  maxSpeed: 0.8,
  minLight: 0.235,
  otherPerson: 0.6,
});

export interface ScanState {
  /** What to show now; null when all sides are done. */
  step: ScanStep | null;
  /** Sides that are finished. Falls to 0 when the scan begins again with somebody else. */
  sides: number;
  /** The picture shows that side, so nothing is left to do but to hold still. */
  turned: boolean;
  problem: ScanProblem | null;
  /** Good pictures per step, in the order of SCAN_STEPS. */
  taken: readonly number[];
  /** 0..1 */
  fraction: number;
  /** The front is done: the scan can be saved, if the player does not want to turn. */
  canFinish: boolean;
  done: boolean;
  /** Pictures of all sides were taken. */
  complete: boolean;
  /** The person being scanned, for the skeleton. */
  pose: DetectedPose | null;
}

/** Shoulder width of a person, as a part of shoulders to hips: from here on it is the front or the back, and up to here a side. */
const WIDE = 0.4;
const NARROW = 0.33;
const KNEE_MIN_V = 0.5;
const HIP_MIN_V = 0.3;
/** A scan that could be better has no more than this, and the result says why (qualityHint). */
const WEAK_QUALITY = 0.5;
/** Two pictures closer than this (ms) would make the detector's jitter look like movement. */
const MIN_DT_MS = 80;
/** An older picture says nothing about movement. */
const MAX_DT_MS = 500;
/** Unseen for longer than this (ms), somebody else may stand there. */
const MAX_GAP_MS = 400;
/** The same person, in torso lengths from one picture to the next, and as ratio of the sizes. */
const MAX_STEP = 0.7;
const MAX_RESIZE = 1.4;
/** Farther from the clothes scanned so far (see clothes.ts): perhaps somebody else. 9 of 10 people from behind are nearer to their front. */
const SAME_CLOTHES = 0.52;
/** Widths of a person whose hips cannot be seen: shoulders to hips, in shoulder widths. */
const TORSO_PER_WIDTH = 1.2;

/** Which side of a person a picture shows. Null without shoulders and hips. W, H: size of the picture. */
export function shownSide(lms: readonly Landmark[], W: number, H: number): ShownSide | null {
  const [ls, rs, lh, rh] = [lms[LM.LEFT_SHOULDER], lms[LM.RIGHT_SHOULDER], lms[LM.LEFT_HIP], lms[LM.RIGHT_HIP]];
  if (!ls || !rs || !lh || !rh) return null;
  const ax = ((lh.x + rh.x - ls.x - rs.x) / 2) * W;
  const ay = ((lh.y + rh.y - ls.y - rs.y) / 2) * H;
  const l2 = ax * ax + ay * ay;
  if (!(l2 > 0)) return null;
  // Across the body, towards the left hand of somebody who faces the camera; in lengths of the torso.
  const across = (x: number, y: number): number => (x * W * ay - y * H * ax) / l2;
  const width = across(ls.x - rs.x, ls.y - rs.y);
  if (width >= WIDE) return 'front';
  if (width <= -WIDE) return 'back';
  if (Math.abs(width) > NARROW) return 'between';
  const nose = lms[LM.NOSE];
  const ahead = across(nose.x - (ls.x + rs.x) / 2, nose.y - (ls.y + rs.y) / 2);
  // Who looks to the left of the picture shows their left side.
  return ahead < 0 ? 'left' : 'right';
}

interface Spot {
  at: number;
  sx: number;
  sy: number;
  hx: number;
  hy: number;
  /** Shoulders to hips. Unlike the width of the shoulders it stays when somebody turns. */
  torso: number;
}

interface Somebody extends PoseMeasure {
  pose: DetectedPose;
  spot: Spot;
}

interface Sample {
  descriptor: number[];
  outfit: Uint8Array | null;
  /** What was wrong with the picture, but waited out. */
  weak: ScanProblem | null;
}

/** Collects the pictures of one scan. */
export class ScanGuide {
  private readonly opts: ScanGuideOptions;
  private samples: Sample[][] = SCAN_STEPS.map(() => []);
  private step = 0;
  private lastTaken = Number.NEGATIVE_INFINITY;
  /** Where the person was last. */
  private before: Spot | null = null;
  /** Since when a problem that is only waited out is there; and since when a side is shown that could be the right one. */
  private readonly since = new Map<ScanProblem, number>();
  private unsureSince: number | null = null;
  /** The side is shown, but cannot be read. */
  private unreadSince: number | null = null;
  /**
   * The person was out of sight: first compare the clothes. `strange`: those of the nearest person do not fit, and since `facingSince` they
   * face the camera. `misfit`: that happened since the person was lost.
   */
  private doubt = false;
  private strange = false;
  private misfit = false;
  private facingSince: number | null = null;
  /** From behind this person looks like somebody else. They have shown their face again, so that is known. */
  private known = false;
  private readonly seen = new SeenClothes();
  /** The side shown in step 'side'. */
  private first: ShownSide | null = null;
  private current: ScanState;

  constructor(opts: Partial<ScanGuideOptions> = {}) {
    this.opts = { ...DEFAULT_SCAN_OPTIONS, ...opts };
    this.current = this.stateWith(null, false, null);
  }

  get state(): ScanState {
    return this.current;
  }

  /** One analysed picture. Returns what to tell the player. */
  add(frame: DetectionFrame): ScanState {
    if (this.current.done) return this.current;
    const at = frame.captureTime;
    const W = frame.videoWidth > 0 ? frame.videoWidth : 1;
    const H = frame.videoHeight > 0 ? frame.videoHeight : 1;
    const people = measureAll(frame, W, H);
    const before = this.before;
    const main = this.choose(people, at);
    if (!main) {
      // Missed for a moment.
      if (!this.isHere(at)) this.stopWaiting();
      return (this.current = this.stateWith(null, false, 'no_person'));
    }
    const { pose } = main;
    const shown = shownSide(pose.landmarks, W, H);
    if (this.doubt) {
      this.stopWaiting();
      if (!this.isSwapped(main, shown, at)) return (this.current = this.stateWith(pose, false, (this.strange ? null : this.check(main, people, null)[0]) ?? 'other_person'));
      this.reset();
      return this.add(frame);
    }
    this.before = main.spot;
    const turned = this.isAsked(shown, at);
    const { problem, weak } = this.wait(this.check(main, people, before), turned, at);
    if (problem === null && turned && pose.descriptor && at - this.lastTaken >= this.opts.gapMs) {
      this.lastTaken = at;
      this.samples[this.step].push({ descriptor: pose.descriptor, outfit: pose.outfit ?? null, weak });
      if (SCAN_STEPS[this.step] === 'side') this.first ??= shown;
      if (this.samples[this.step].length >= this.opts.perStep) return this.next(pose);
    }
    if (this.isUnreadable(problem, turned, at)) return this.next(pose);
    return (this.current = this.stateWith(pose, turned, problem));
  }

  private next(pose: DetectedPose): ScanState {
    this.step++;
    this.unsureSince = null;
    this.unreadSince = null;
    return (this.current = this.stateWith(pose, false, null));
  }

  /**
   * The scan so far; null before the front is done. The newer description joins all sides. The older one, which only older apps use, is
   * that of the front, as it always was.
   */
  result(): SignatureResult | null {
    if (!this.current.canFinish) return null;
    const outfits = this.samples.flat().flatMap((s) => (s.outfit ? [s.outfit] : []));
    const res = summarizeSamples(this.samples[0].map((s) => s.descriptor), outfits);
    if (!res) return null;
    const weak = this.weakness();
    return { ...res, quality: weak ? Math.min(WEAK_QUALITY, res.quality) : res.quality, samples: this.samples.flat().length, weak };
  }

  /**
   * The match begins before the player has saved: what is worth keeping. A scan of the front only, or one in bad light, is better than none,
   * but not than the one the room has already.
   */
  unsaved(hasScan: boolean): SignatureResult | null {
    const res = this.result();
    return res && (!hasScan || (this.current.complete && !res.weak)) ? res : null;
  }

  /** What was wrong with a third of the pictures or more. */
  private weakness(): SignatureResult['weak'] {
    const all = this.samples.flat();
    const often = (p: ScanProblem): boolean => all.filter((s) => s.weak === p).length * 3 >= all.length;
    return often('too_dark') ? 'dark' : often('hold_still') ? 'shaky' : often('legs_hidden') ? 'legs' : null;
  }

  /** Starts again. */
  reset(): void {
    this.samples = SCAN_STEPS.map(() => []);
    this.step = 0;
    this.lastTaken = Number.NEGATIVE_INFINITY;
    this.before = null;
    this.since.clear();
    this.unsureSince = null;
    this.unreadSince = null;
    this.doubt = false;
    this.strange = false;
    this.misfit = false;
    this.facingSince = null;
    this.known = false;
    this.first = null;
    this.current = this.stateWith(null, false, null);
  }

  private stateWith(pose: DetectedPose | null, turned: boolean, problem: ScanProblem | null): ScanState {
    const { perStep } = this.opts;
    const taken = this.samples.map((s) => s.length);
    const done = this.step >= SCAN_STEPS.length;
    return {
      step: done ? null : SCAN_STEPS[this.step],
      sides: this.step,
      turned,
      problem,
      taken,
      fraction: taken.reduce((a, b) => a + b, 0) / (SCAN_STEPS.length * perStep),
      canFinish: this.step > 0,
      done,
      complete: taken.every((n) => n > 0),
      pose,
    };
  }

  /** Whether the picture shows the side asked for; one that the detector may have mistaken counts after a while. */
  private isAsked(shown: ShownSide | null, at: number): boolean {
    const { turnMs, skipMs } = this.opts;
    const step = SCAN_STEPS[this.step];
    const side = shown === 'left' || shown === 'right';
    const asked = step === 'side' ? side : step === 'other_side' ? side && shown !== this.first : shown === step;
    // Somebody half turned, left and right, or front and back mixed up. Of the backs the detector also takes 1 in 15 for a side.
    const possible = shown === 'between' || step === 'back' || (step === 'front' ? shown === 'back' : side);
    if (asked || !possible) this.unsureSince = null;
    else this.unsureSince ??= at;
    return asked || (this.unsureSince !== null && at - this.unsureSince >= (step === 'back' && side ? skipMs : turnMs));
  }

  private isHere(at: number): boolean {
    return this.before !== null && at - this.before.at <= MAX_GAP_MS;
  }

  /** The person to scan: who is followed, or else the one nearest to the camera. Sets `doubt` when that may be somebody else. */
  private choose(people: readonly Somebody[], at: number): Somebody | null {
    const { before } = this;
    if (!people.length || !this.samples[0].length) return people[0] ?? null;
    if (!this.doubt && before && this.isHere(at)) return nearest(people, before);
    if (this.known) return people[0];
    if (!this.doubt) this.misfit = false;
    this.doubt = true;
    this.strange = false;
    // Only when somebody comes back into the picture.
    const clothes = this.clothesSoFar();
    let best: Somebody | null = null;
    let bestD = SAME_CLOTHES;
    for (const p of people) {
      const { descriptor, descriptorPartial, outfit } = p.pose;
      if (!descriptor || descriptorPartial) continue;
      this.seen.set(descriptor, outfit);
      const d = clothes.distance(this.seen);
      if (d === null) continue;
      if (d <= bestD) {
        best = p;
        bestD = d;
      } else if (p === people[0]) this.strange = true;
    }
    if (!best) {
      this.misfit ||= this.strange;
      return people[0];
    }
    // They had to face the camera, because the clothes did not fit from another side.
    this.known = this.misfit;
    this.doubt = this.strange = false;
    this.facingSince = null;
    return best;
  }

  private clothesSoFar(): Clothes {
    const all = this.samples.flat();
    return new Clothes(all[0].descriptor, mergeOutfits(all.flatMap((s) => (s.outfit ? [s.outfit] : []))));
  }

  /** Somebody in other clothes stands in the place of the person, not behind it, and has been facing the camera for a while. */
  private isSwapped({ spot }: Somebody, shown: ShownSide | null, at: number): boolean {
    if (!this.strange || shown !== 'front' || spot.torso * MAX_RESIZE < (this.before?.torso ?? 0)) this.facingSince = null;
    else this.facingSince ??= at;
    return this.facingSince !== null && at - this.facingSince >= this.opts.swapMs;
  }

  private stopWaiting(): void {
    this.since.clear();
    this.unsureSince = null;
    this.unreadSince = null;
  }

  /** The first problem that has not been waited out, and the first one that has. */
  private wait(problems: readonly ScanProblem[], turned: boolean, at: number): { problem: ScanProblem | null; weak: ScanProblem | null } {
    const { since } = this;
    if (!problems.length || problems.some((p) => WAIT_MS[p] === undefined)) since.clear();
    // Somebody who still has to turn has to move.
    if (!turned) since.delete('hold_still');
    let problem: ScanProblem | null = null;
    let weak: ScanProblem | null = null;
    for (const p of problems) {
      const ms = WAIT_MS[p];
      if (ms !== undefined && !since.has(p) && (p !== 'hold_still' || turned)) since.set(p, at);
      if (ms !== undefined && at - (since.get(p) ?? at) >= ms) weak ??= p;
      else problem ??= p;
    }
    return { problem, weak };
  }

  /** From the side the body can hide a shoulder, and then the clothes cannot be read. */
  private isUnreadable(problem: ScanProblem | null, turned: boolean, at: number): boolean {
    if (!this.step || !turned || (problem !== 'shoulder_hidden' && problem !== 'too_close')) this.unreadSince = null;
    else this.unreadSince ??= at;
    return this.unreadSince !== null && at - this.unreadSince >= this.opts.skipMs;
  }

  /** Everything that is wrong with the picture of this person, the most important thing first. `before`: where they were. */
  private check({ pose, spot }: Somebody, people: readonly Somebody[], before: Spot | null): ScanProblem[] {
    const { opts } = this;
    const out: ScanProblem[] = [];
    const lms = pose.landmarks;
    const left = lms[LM.LEFT_SHOULDER].v >= 0.5;
    const right = lms[LM.RIGHT_SHOULDER].v >= 0.5;
    if (!left && !right) return ['no_person'];
    for (const p of people) {
      if (p.pose === pose || p.spot.torso <= opts.otherPerson * spot.torso) continue;
      out.push('several_people');
      break;
    }
    if (!left || !right) return [...out, this.step > 0 ? 'shoulder_hidden' : 'no_person'];
    if (!(Math.hypot(spot.hx - spot.sx, spot.hy - spot.sy) >= opts.minTorso)) return [...out, 'too_far'];
    // The shoulders are there, but the clothes are cut off by the edge of the picture.
    if (!pose.descriptor || pose.descriptorPartial) return [...out, 'too_close'];
    if (before && spot.at - before.at <= MAX_DT_MS) {
      const moved = Math.max(Math.hypot(spot.sx - before.sx, spot.sy - before.sy), Math.hypot(spot.hx - before.hx, spot.hy - before.hy));
      if (moved / spot.torso / (Math.max(MIN_DT_MS, spot.at - before.at) / 1000) > opts.maxSpeed) out.push('hold_still');
    }
    if (typeof pose.light === 'number' && pose.light < opts.minLight) out.push('too_dark');
    // From the side one knee hides the other.
    if (!inPicture(lms[LM.LEFT_KNEE]) && !inPicture(lms[LM.RIGHT_KNEE])) out.push('legs_hidden');
    return out;
  }
}

/** Everybody in the picture, the nearest to the camera first. */
function measureAll(frame: DetectionFrame, W: number, H: number): Somebody[] {
  const unit = Math.min(W, H);
  const out: Somebody[] = [];
  for (const pose of frame.poses) {
    // Whoever is scanned stands near: people found only by a closer look or a box are far behind, or not really seen.
    if (pose?.guessed || pose?.cropped) continue;
    const m = pose?.landmarks ? measurePose(pose.landmarks, W, H, unit) : null;
    if (!m) continue;
    const lh = pose.landmarks[LM.LEFT_HIP];
    const rh = pose.landmarks[LM.RIGHT_HIP];
    const hx = (((lh?.x ?? NaN) + (rh?.x ?? NaN)) / 2) * (W / unit);
    const hy = (((lh?.y ?? NaN) + (rh?.y ?? NaN)) / 2) * (H / unit);
    const length = Math.hypot(hx - m.cx, hy - m.cy);
    const torso = length > 0 && lh.v >= HIP_MIN_V && rh.v >= HIP_MIN_V ? length : TORSO_PER_WIDTH * m.shoulderW;
    out.push({ ...m, pose, spot: { at: frame.captureTime, sx: m.cx, sy: m.cy, hx, hy, torso } });
  }
  return suppressNearDuplicates(out).sort((a, b) => b.spot.torso - a.spot.torso);
}

/** Who stands where somebody was a moment ago, in about the same size. */
function nearest(people: readonly Somebody[], from: Spot): Somebody | null {
  let best: Somebody | null = null;
  let bestD = Infinity;
  for (const p of people) {
    const { spot } = p;
    const big = Math.max(spot.torso, from.torso);
    const d = Math.hypot(spot.sx - from.sx, spot.sy - from.sy) / big;
    if (!(d <= MAX_STEP && big <= MAX_RESIZE * Math.min(spot.torso, from.torso)) || d >= bestD) continue;
    best = p;
    bestD = d;
  }
  return best;
}

function inPicture(l: Landmark | undefined): boolean {
  return !!l && l.v >= KNEE_MIN_V && l.x >= 0 && l.x <= 1 && l.y >= 0 && l.y <= 1;
}

const PROBLEM_TEXT: Record<ScanProblem, string> = {
  no_person: 'Stand in front of the camera',
  other_person: 'Face the camera again',
  several_people: 'Only one person, please',
  shoulder_hidden: 'Turn a little to the camera',
  too_far: 'Come closer',
  too_close: 'Step back',
  hold_still: 'Hold still',
  too_dark: 'Find more light',
  legs_hidden: 'Step back until your knees show',
};
const STEP_TEXT: Record<ScanStep, string> = {
  front: 'Face the camera',
  side: 'Turn to the side',
  back: 'Turn your back to the camera',
  other_side: 'Turn to your other side',
};

/** The match has taken the scan screen away: what became of the scan. Null = nothing was scanned yet. */
export function scanTakenText(saved: boolean, hasScan: boolean, state: Pick<ScanState, 'fraction'>): string | null {
  if (saved) return 'The match starts. Your scan is saved.';
  if (state.fraction === 0) return null;
  return hasScan ? 'The match starts. Your earlier scan is used.' : 'The match starts. Your outfit is not scanned.';
}

/** The one thing the player should do now, for both apps. */
export function scanInstruction({ problem, step, turned }: Pick<ScanState, 'problem' | 'step' | 'turned'>): string {
  // Somebody who is still turning has to move.
  if (problem && (problem !== 'hold_still' || turned || !step)) return PROBLEM_TEXT[problem];
  if (!step) return 'Scan finished';
  return turned ? 'Hold still' : STEP_TEXT[step];
}
