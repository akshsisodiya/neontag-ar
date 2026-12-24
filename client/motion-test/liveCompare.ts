// Live table "person x phone" of the filming phone (issue #94). Compares the last seconds of every person and every phone in
// small steps between other work, never while drawing.

import { comparePerson, phoneGrid, type BodySample, type PersonFit } from '../../shared/motionMatch';
import { MotionSamples, PHONE_DELAY_MS, WINDOW_MS } from '../src/ar/movement';

const ROUND_MS = 500;
/** People not seen for this long leave the table. */
const GONE_MS = 1500;

export interface LiveRow {
  person: number;
  /** By slot. */
  fits: Map<number, PersonFit>;
  best: { slot: number; score: number } | null;
}

export class LiveCompare extends MotionSamples<number> {
  rows: LiveRow[] = [];
  /** Longest single step of the last round (ms): what the page can feel. */
  stepMs = 0;
  onRound: () => void = () => undefined;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(fovLongDeg: number, private readonly now: () => number, private readonly step: (fn: () => void) => void = (fn) => void setTimeout(fn, 0)) {
    super(fovLongDeg);
  }

  start(): void {
    if (!this.timer) this.timer = setTimeout(() => this.round(), ROUND_MS);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One pass over everybody, one person per step. */
  private round(): void {
    const to = this.now() - PHONE_DELAY_MS;
    for (const [id, list] of this.people) if (this.now() - list[list.length - 1].t > GONE_MS) this.people.delete(id);
    const ids = [...this.people.keys()];
    const rows: LiveRow[] = [];
    let longest = 0;
    const next = (i: number): void => {
      if (!this.timer) return;
      if (i >= ids.length) {
        this.rows = rows;
        this.stepMs = longest;
        this.onRound();
        this.timer = setTimeout(() => this.round(), ROUND_MS);
        return;
      }
      const began = performance.now();
      const list = this.people.get(ids[i]);
      if (list?.length) rows.push(this.compare(ids[i], list, to));
      longest = Math.max(longest, performance.now() - began);
      this.step(() => next(i + 1));
    };
    next(0);
  }

  /** Somebody who just appeared is compared over the time seen so far, but at least 4 s. */
  compare(person: number, body: readonly BodySample[], to: number): LiveRow {
    const from = body[0].t <= to - WINDOW_MS + 1000 ? to - WINDOW_MS : to - WINDOW_MS / 2;
    const fits = new Map<number, PersonFit>();
    let best: LiveRow['best'] = null;
    for (const [slot, samples] of this.phones) {
      const fit = comparePerson(body, samples, phoneGrid(samples, from, to), from, to);
      fits.set(slot, fit);
      if (fit.motion.status === 'compared' && (!best || fit.score > best.score)) best = { slot, score: fit.score };
    }
    return { person, fits, best };
  }
}
