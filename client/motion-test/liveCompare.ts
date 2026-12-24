// Live table "person x phone" of the filming phone (issue #94). Keeps the last seconds of every person and every phone and
// compares them in small steps between other work, never while drawing.

import {
  CAMERA_DELAY_MS,
  BODY_POINTS,
  comparePerson,
  measureBody,
  phoneAt,
  phoneGrid,
  type BodySample,
  type PersonFit,
  type PhoneSample,
  type Point,
} from '../../shared/motionMatch';
import { fromWire, type WireSample } from '../../shared/motionTest';

export const LIVE_WINDOW_MS = 8000;
const KEEP_MS = LIVE_WINDOW_MS + 2000;
const ROUND_MS = 500;
/** People not seen for this long leave the table. */
const GONE_MS = 1500;
/** The newest phone readings are still on their way. */
const PHONE_DELAY_MS = 450;

export interface LiveRow {
  person: number;
  /** By slot. */
  fits: Map<number, PersonFit>;
  best: { slot: number; score: number } | null;
}

type Reading = PhoneSample & { roll: number };

export class LiveCompare {
  readonly people = new Map<number, BodySample[]>();
  readonly phones = new Map<number, Reading[]>();
  private readonly film: Reading[] = [];
  rows: LiveRow[] = [];
  /** Longest single step of the last round (ms): what the page can feel. */
  stepMs = 0;
  onRound: () => void = () => undefined;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly fovLongDeg: number, private readonly now: () => number, private readonly step: (fn: () => void) => void = (fn) => void setTimeout(fn, 0)) {}

  addPhone(slot: number | null, t0: number, s: readonly WireSample[]): void {
    let list = slot === null ? this.film : this.phones.get(slot);
    if (!list) this.phones.set(slot as number, (list = []));
    for (const w of s) {
      const r = fromWire(t0, w);
      if (!list.length || r.t > list[list.length - 1].t) list.push(r);
    }
    trim(list);
  }

  addFrame(t: number, width: number, height: number, people: readonly { id: number; landmarks: readonly Point[] }[]): void {
    const cam = phoneAt(this.film, t - CAMERA_DELAY_MS) ?? this.film[this.film.length - 1];
    for (const p of people) {
      const body = measureBody(t, BODY_POINTS.map((i) => p.landmarks[i]), { width, height, fovLongDeg: this.fovLongDeg, roll: cam?.roll, yaw: cam?.yaw, heading: cam?.heading });
      if (!body) continue;
      let list = this.people.get(p.id);
      if (!list) this.people.set(p.id, (list = []));
      if (list.length && list[list.length - 1].t >= t) continue;
      list.push(body);
      trim(list);
    }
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
    const from = body[0].t <= to - LIVE_WINDOW_MS + 1000 ? to - LIVE_WINDOW_MS : to - LIVE_WINDOW_MS / 2;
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

function trim(list: { t: number }[]): void {
  const limit = list[list.length - 1]?.t - KEEP_MS;
  let n = 0;
  while (n < list.length && list[n].t < limit) n++;
  // In blocks: shifting one by one on every picture would be wasteful.
  if (n > 32) list.splice(0, n);
}
