// The guided outfit scan (docs/design/recognition.md, 3b): front, side, back, other side, three good pictures each, joined into one
// description. No DOM and no camera: the screens of both apps hand in the detector's pictures and show what it says.
//
//   const guide = new ScanGuide();
//   const stop = pipeline.onFrame((frame) => show(guide.add(frame)));   // scanInstruction(state), state.fraction, state.taken
//   ... state.done, or the player taps Done while state.canFinish: save guide.result()
//
// Nobody gets stuck: poor light and hidden legs are only waited out, and a side the detector takes for another one counts after a while
// (from behind it takes about one person in five for somebody facing the camera).

import type { DetectedPose, DetectionFrame, Landmark, SignatureResult } from '../types';
import { LM } from '../types';
import { summarizeSamples } from '../ar/Calibration';
import { measurePose, suppressNearDuplicates } from '../ar/poseGeometry';

/** What the player is asked to show, in this order. */
export const SCAN_STEPS = ['front', 'side', 'back', 'other_side'] as const;
export type ScanStep = (typeof SCAN_STEPS)[number];

/** What a picture shows of the person; 'left' = their left side. 'between' = half turned. */
export type ShownSide = 'front' | 'left' | 'back' | 'right' | 'between';

/** What is wrong with a picture, the most important thing first. */
export type ScanProblem = 'no_person' | 'several_people' | 'too_far' | 'too_close' | 'hold_still' | 'too_dark' | 'legs_hidden';

export interface ScanGuideOptions {
  perStep: number;
  /** Two pictures of one side are at least this far apart (ms): the same moment twice says nothing new. */
  gapMs: number;
  /** Poor light and hidden legs are accepted after this long (ms). */
  settleMs: number;
  /** A side that could be the one asked for is accepted after this long (ms). */
  turnMs: number;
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
  settleMs: 4000,
  turnMs: 2500,
  minTorso: 0.12,
  maxSpeed: 0.8,
  minLight: 0.235,
  otherPerson: 0.6,
});

export interface ScanState {
  /** What to show now; null when all sides are done. */
  step: ScanStep | null;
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
  /** The person being scanned, for the skeleton. */
  pose: DetectedPose | null;
}

/** Shoulder width of a person, as a part of shoulders to hips: from here on it is the front or the back, and up to here a side. */
const WIDE = 0.4;
const NARROW = 0.33;
const KNEE_MIN_V = 0.5;
/** Two pictures closer than this (ms) would make the detector's jitter look like movement. */
const MIN_DT_MS = 80;
/** An older picture says nothing about movement. */
const MAX_DT_MS = 500;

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
}

interface Sample {
  descriptor: number[];
  outfit: Uint8Array | null;
}

/** Collects the pictures of one scan. */
export class ScanGuide {
  private readonly opts: ScanGuideOptions;
  private samples: Sample[][] = SCAN_STEPS.map(() => []);
  private step = 0;
  private lastTaken = Number.NEGATIVE_INFINITY;
  private before: Spot | null = null;
  /** Since when nothing but the light or the legs is wrong; and since when a side is shown that could be the right one. */
  private poorSince: number | null = null;
  private unsureSince: number | null = null;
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
    const { pose, problem } = this.check(frame);
    const poor = problem === 'too_dark' || problem === 'legs_hidden';
    if (!poor) this.poorSince = null;
    else this.poorSince ??= at;
    const usable = pose !== null && (problem === null || (poor && at - (this.poorSince ?? at) >= this.opts.settleMs));
    const shown = pose && shownSide(pose.landmarks, frame.videoWidth, frame.videoHeight);
    const turned = pose !== null && this.isAsked(shown, at);
    if (usable && turned && pose.descriptor && at - this.lastTaken >= this.opts.gapMs) {
      this.lastTaken = at;
      this.samples[this.step].push({ descriptor: pose.descriptor, outfit: pose.outfit ?? null });
      if (SCAN_STEPS[this.step] === 'side') this.first ??= shown;
      if (this.samples[this.step].length >= this.opts.perStep) {
        this.step++;
        this.unsureSince = null;
        return (this.current = this.stateWith(pose, false, null));
      }
    }
    return (this.current = this.stateWith(pose, turned, problem));
  }

  /**
   * The scan so far; null before the front is done. The newer description joins all sides. The older one, which only older apps use, is
   * that of the front, as it always was.
   */
  result(): SignatureResult | null {
    if (!this.current.canFinish) return null;
    const outfits = this.samples.flat().flatMap((s) => (s.outfit ? [s.outfit] : []));
    const res = summarizeSamples(this.samples[0].map((s) => s.descriptor), outfits);
    return res && { ...res, samples: this.samples.flat().length };
  }

  /** Starts again. */
  reset(): void {
    this.samples = SCAN_STEPS.map(() => []);
    this.step = 0;
    this.lastTaken = Number.NEGATIVE_INFINITY;
    this.before = null;
    this.poorSince = null;
    this.unsureSince = null;
    this.first = null;
    this.current = this.stateWith(null, false, null);
  }

  private stateWith(pose: DetectedPose | null, turned: boolean, problem: ScanProblem | null): ScanState {
    const { perStep } = this.opts;
    const taken = this.samples.map((s) => s.length);
    const done = this.step >= SCAN_STEPS.length;
    return {
      step: done ? null : SCAN_STEPS[this.step],
      turned,
      problem,
      taken,
      fraction: taken.reduce((a, b) => a + b, 0) / (SCAN_STEPS.length * perStep),
      canFinish: this.step > 0,
      done,
      pose,
    };
  }

  /** Whether the picture shows the side asked for; one that the detector may have mistaken counts after a while. */
  private isAsked(shown: ShownSide | null, at: number): boolean {
    const step = SCAN_STEPS[this.step];
    const side = shown === 'left' || shown === 'right';
    const asked = step === 'side' ? side : step === 'other_side' ? side && shown !== this.first : shown === step;
    // Somebody half turned, left and right, or front and back mixed up.
    const possible = shown === 'between' || (step === 'front' || step === 'back' ? shown === 'front' || shown === 'back' : side);
    if (asked || !possible) this.unsureSince = null;
    else this.unsureSince ??= at;
    return asked || (this.unsureSince !== null && at - this.unsureSince >= this.opts.turnMs);
  }

  /** The person nearest to the camera, and what is wrong with the picture of them. */
  private check(frame: DetectionFrame): { pose: DetectedPose | null; problem: ScanProblem | null } {
    const { opts } = this;
    const W = frame.videoWidth > 0 ? frame.videoWidth : 1;
    const H = frame.videoHeight > 0 ? frame.videoHeight : 1;
    const people = [];
    for (const pose of frame.poses) {
      const m = pose?.landmarks ? measurePose(pose.landmarks, W, H, Math.min(W, H)) : null;
      if (m) people.push({ pose, ...m });
    }
    const kept = suppressNearDuplicates(people).sort((a, b) => b.size - a.size);
    const main = kept[0];
    const before = this.before;
    this.before = null;
    if (!main) return { pose: null, problem: 'no_person' };
    const { pose } = main;
    const lms = pose.landmarks;
    const ls = lms[LM.LEFT_SHOULDER];
    const rs = lms[LM.RIGHT_SHOULDER];
    const lh = lms[LM.LEFT_HIP];
    const rh = lms[LM.RIGHT_HIP];
    const unit = Math.min(W, H);
    const spot: Spot = {
      at: frame.captureTime,
      sx: main.cx,
      sy: main.cy,
      hx: (((lh?.x ?? NaN) + (rh?.x ?? NaN)) / 2) * (W / unit),
      hy: (((lh?.y ?? NaN) + (rh?.y ?? NaN)) / 2) * (H / unit),
    };
    this.before = spot;
    if (kept.length > 1 && kept[1].size > opts.otherPerson * main.size) return { pose, problem: 'several_people' };
    if (!(ls.v >= 0.5 && rs.v >= 0.5)) return { pose, problem: 'no_person' };
    const torso = Math.hypot(spot.hx - spot.sx, spot.hy - spot.sy);
    if (!(torso >= opts.minTorso)) return { pose, problem: 'too_far' };
    // The shoulders are there, but the clothes are cut off by the edge of the picture.
    if (!pose.descriptor || pose.descriptorPartial) return { pose, problem: 'too_close' };
    if (before && spot.at - before.at <= MAX_DT_MS) {
      const moved = Math.max(Math.hypot(spot.sx - before.sx, spot.sy - before.sy), Math.hypot(spot.hx - before.hx, spot.hy - before.hy));
      if (moved / torso / (Math.max(MIN_DT_MS, spot.at - before.at) / 1000) > opts.maxSpeed) return { pose, problem: 'hold_still' };
    }
    if (typeof pose.light === 'number' && pose.light < opts.minLight) return { pose, problem: 'too_dark' };
    // From the side one knee hides the other.
    if (!inPicture(lms[LM.LEFT_KNEE]) && !inPicture(lms[LM.RIGHT_KNEE])) return { pose, problem: 'legs_hidden' };
    return { pose, problem: null };
  }
}

function inPicture(l: Landmark | undefined): boolean {
  return !!l && l.v >= KNEE_MIN_V && l.x >= 0 && l.x <= 1 && l.y >= 0 && l.y <= 1;
}

const PROBLEM_TEXT: Record<ScanProblem, string> = {
  no_person: 'Stand in front of the camera',
  several_people: 'Only one person, please',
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

/** The one thing the player should do now, for both apps. */
export function scanInstruction({ problem, step, turned }: Pick<ScanState, 'problem' | 'step' | 'turned'>): string {
  // Somebody who is still turning has to move.
  if (problem && (problem !== 'hold_still' || turned || !step)) return PROBLEM_TEXT[problem];
  if (!step) return 'Scan finished';
  return turned ? 'Hold still' : STEP_TEXT[step];
}
