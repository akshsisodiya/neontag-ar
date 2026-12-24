// Does a person in the picture move like the phone of a player? (docs/design/player-identity.md)
//
// - MotionSamples keeps the last seconds of body points per person (track) and of readings per phone, all on the server clock.
//   The hidden test page uses it too.
// - MovementEvidence adds up, for every person and every player, how well the two fit (shared/motionMatch.ts): a log likelihood
//   ratio, 0 = says nothing, above 0 = this is probably that player's phone, below 0 = rather not.
//   evidence = fit over the last 8 s + a part of the evidence from before.
// - The work is done in small steps (step()), one comparison at a time, so that no picture has to wait for it.
//
// Pure: no DOM, no network, no timers. IdentityResolver decides what the evidence means.

import {
  BODY_POINTS,
  CAMERA_DELAY_MS,
  DEFAULT_MATCH,
  compareCompass,
  compareMotion,
  compassScore,
  measureBody,
  phoneAt,
  phoneGrid,
  wrapDegrees,
  type BodySample,
  type MatchOptions,
  type PhoneGrid,
  type PhoneSample,
  type Point,
} from '../../../shared/motionMatch';
import { fromWire, type MotionBatch, type WireSample } from '../../../shared/motionWire';

/** Longest stretch compared at once. */
export const WINDOW_MS = 8000;
const KEEP_MS = WINDOW_MS + 2000;
/** The newest phone readings are still on their way. */
export const PHONE_DELAY_MS = 450;
/** A clock estimate that jumps back by more than this has started anew: the older samples are worthless. */
const CLOCK_JUMP_MS = 1000;

export type Reading = PhoneSample & { roll: number };

/** The last seconds of every person and every phone. Times: server clock (ms). `K` = how phones are named. */
export class MotionSamples<K> {
  readonly people = new Map<number, BodySample[]>();
  readonly phones = new Map<K, Reading[]>();
  /** This phone, the one that films. */
  protected readonly film: Reading[] = [];

  constructor(protected readonly fovLongDeg: number) {}

  /** Readings of a player's phone; `phone` null = this phone. */
  addPhone(phone: K | null, t0: number, s: readonly WireSample[]): void {
    let list = phone === null ? this.film : this.phones.get(phone);
    if (!list) this.phones.set(phone as K, (list = []));
    for (const w of s) append(list, fromWire(t0, w));
    trim(list);
  }

  /** People found in one picture taken at `t`, with the points as the detector saw them (all 33, x and y 0..1). */
  addFrame(t: number, width: number, height: number, people: readonly { id: number; landmarks: readonly Point[] }[]): void {
    const cam = phoneAt(this.film, t - CAMERA_DELAY_MS) ?? this.film[this.film.length - 1];
    for (const p of people) {
      const body = measureBody(t, BODY_POINTS.map((i) => p.landmarks[i]), { width, height, fovLongDeg: this.fovLongDeg, roll: cam?.roll, yaw: cam?.yaw, heading: cam?.heading });
      if (!body) continue;
      let list = this.people.get(p.id);
      if (!list) this.people.set(p.id, (list = []));
      append(list, body);
      trim(list);
    }
  }
}

function append<T extends { t: number }>(list: T[], item: T): void {
  const last = list.length ? list[list.length - 1].t : -Infinity;
  if (item.t < last - CLOCK_JUMP_MS) list.length = 0;
  else if (item.t <= last) return;
  list.push(item);
}

function trim(list: { t: number }[]): void {
  const limit = list[list.length - 1]?.t - KEEP_MS;
  let n = 0;
  while (n < list.length && list[n].t < limit) n++;
  // In blocks: shifting one by one on every picture would be wasteful.
  if (n > 32) list.splice(0, n);
}

export interface Evidence {
  /** Log likelihood ratio; can be negative. */
  score: number;
  /** The player's phone has sent readings within the last seconds. Without them nothing new can be concluded. */
  fresh: boolean;
}

/** What IdentityResolver needs. */
export interface MovementSource {
  /** Null: nothing compared yet. The object is reused; read it at once. */
  evidence(track: number, playerId: string): Readonly<Evidence> | null;
  /**
   * The person met somebody in the picture: the track may be on the other one now. Halves the evidence and starts the comparison
   * anew; with `apart` (the outfits tell the two apart) it only halves.
   */
  crossed(track: number, apart: boolean): void;
  /** A person came back under a new track number. */
  moved(from: number, to: number): void;
  /** Who a person is known to be (null = not any more). Teaches how far that phone's compass is off. */
  known(track: number, playerId: string | null): void;
}

export interface EvidenceOptions {
  match: MatchOptions;
  /** Time between two rounds over everybody. */
  roundMs: number;
  /** Shortest stretch that is compared. */
  minWindowMs: number;
  /** Part of the evidence from before the window that still counts. */
  carry: number;
  /** Part that is left after a crossing, or after the person was lost for a moment. */
  crossing: number;
  /**
   * At most this much is left after a crossing of two people whose outfits do not tell them apart: always less than a name needs, so
   * that the movement has to show anew who is who.
   */
  crossingMax: number;
  /** Bounds of the evidence. */
  min: number;
  max: number;
  /** Readings older than this: the phone is silent. */
  silentMs: number;
  /** With a clock that may be this wrong a bad fit proves nothing. */
  maxClockErrMs: number;
}

export const DEFAULT_EVIDENCE: Readonly<EvidenceOptions> = Object.freeze({
  // How much later the picture shows a movement: camera (about 60 to 150 ms) + smoothing by the tracker (about 80 ms) - sensor delay,
  // and both clocks may be wrong by about 100 ms. 50 ms steps find the same people as 25 ms and cost a third less.
  match: { ...DEFAULT_MATCH, lagMinMs: -150, lagMaxMs: 400, lagStepMs: 50 },
  roundMs: 250,
  minWindowMs: 2000,
  carry: 0.5,
  crossing: 0.5,
  crossingMax: 3.5,
  min: -4,
  max: 12,
  silentMs: 3000,
  maxClockErrMs: 150,
});

/** Angle of view assumed along the longer side of the picture. Browsers do not tell it. */
export const ASSUMED_FOV_DEG = 68;
/** People not seen for this long are forgotten (the tracker drops them earlier). */
const GONE_MS = 2500;
/** The compass of a phone counts after its error was steady for this many rounds on people known to hold it. */
const COMPASS_ROUNDS = 24;
const COMPASS_STEADY = 0.85;

interface Pair {
  score: number;
  /** Evidence from before the window. */
  base: number;
  /** Evidence at past times, about one per second. */
  past: { t: number; score: number }[];
  /** Taken off by a crossing with somebody in clearly different clothes; fades out while the window moves on. */
  lost: number;
  lostAt: number;
}

interface Person {
  /** Body samples before this are of no use: the person met somebody. */
  since: number;
  pairs: Map<string, Pair>;
}

interface Phone {
  clockErr: number;
  compass: boolean;
  /** Mean direction of the compass error (vector) on people known to be this player, and how many rounds went into it. */
  cx: number;
  cy: number;
  rounds: number;
}

export class MovementEvidence extends MotionSamples<string> implements MovementSource {
  private readonly opts: EvidenceOptions;
  private readonly persons = new Map<number, Person>();
  private readonly info = new Map<string, Phone>();
  private readonly names = new Map<number, string>();
  private readonly out: Evidence = { score: 0, fresh: false };
  private now = -Infinity;
  // The round that is running.
  private roundAt = -Infinity;
  private to = 0;
  private readonly todo: { track: number; player: string }[] = [];
  private readonly grids = new Map<string, PhoneGrid>();

  constructor(opts: Partial<EvidenceOptions> = {}, fovLongDeg = ASSUMED_FOV_DEG) {
    super(fovLongDeg);
    this.opts = { ...DEFAULT_EVIDENCE, ...opts };
  }

  /** A batch from the server (`motions`). */
  addBatch(player: string, batch: MotionBatch): void {
    let i = this.info.get(player);
    if (!i) this.info.set(player, (i = { clockErr: 0, compass: false, cx: 0, cy: 0, rounds: 0 }));
    i.clockErr = batch.clockErr;
    i.compass = batch.compass !== 'none';
    this.addPhone(player, batch.t0, batch.s);
  }

  /** Where this phone points, at server time `r.t`. */
  addOwn(r: Reading): void {
    append(this.film, r);
    trim(this.film);
  }

  /** Forgets players who left. */
  setPlayers(ids: readonly string[]): void {
    for (const id of [...this.phones.keys(), ...this.info.keys()]) {
      if (ids.includes(id)) continue;
      this.phones.delete(id);
      this.info.delete(id);
      this.grids.delete(id);
      for (const p of this.persons.values()) p.pairs.delete(id);
    }
  }

  reset(): void {
    this.people.clear();
    this.phones.clear();
    this.film.length = 0;
    this.persons.clear();
    this.info.clear();
    this.names.clear();
    this.todo.length = 0;
    this.grids.clear();
    this.now = this.roundAt = -Infinity;
  }

  /**
   * Call once per drawn picture. Compares until `more()` says no, but at least once while there is something to do; a new round
   * starts every `roundMs`. `now`: server clock.
   */
  step(now: number, more: () => boolean = () => false): void {
    if (now < this.now - CLOCK_JUMP_MS) this.roundAt = -Infinity;
    this.now = now;
    if (!this.todo.length) {
      if (now - this.roundAt < this.opts.roundMs) return;
      this.beginRound(now);
    }
    do {
      const job = this.todo.pop();
      if (!job) return;
      this.compare(job.track, job.player);
    } while (more());
  }

  private beginRound(now: number): void {
    this.roundAt = now;
    this.to = now - PHONE_DELAY_MS;
    this.grids.clear();
    for (const [track, body] of this.people) {
      if (now - body[body.length - 1].t <= GONE_MS) continue;
      this.people.delete(track);
      this.persons.delete(track);
      this.names.delete(track);
    }
    for (const [track, body] of this.people) {
      if (now - body[body.length - 1].t > PHONE_DELAY_MS) continue;
      for (const player of this.phones.keys()) if (this.fresh(player)) this.todo.push({ track, player });
    }
  }

  private fresh(player: string): boolean {
    const list = this.phones.get(player);
    return !!list?.length && this.now - list[list.length - 1].t <= this.opts.silentMs;
  }

  private compare(track: number, player: string): void {
    const { opts, to } = this;
    const body = this.people.get(track), phone = this.phones.get(player);
    if (!body?.length || !phone?.length) return;
    let person = this.persons.get(track);
    if (!person) this.persons.set(track, (person = { since: -Infinity, pairs: new Map() }));
    const start = Math.max(person.since, body[0].t), full = to - WINDOW_MS;
    const from = Math.max(start, full);
    if (to - from < opts.minWindowMs) return;
    let grid = this.grids.get(player);
    if (!grid) this.grids.set(player, (grid = phoneGrid(phone, full, to, opts.match)));
    const fit = compareMotion(body, grid, from, to, opts.match);
    if (fit.status === 'no_data') return;
    let pair = person.pairs.get(player);
    if (!pair) person.pairs.set(player, (pair = { score: 0, base: 0, past: [], lost: 0, lostAt: 0 }));
    let score = 0;
    const info = this.info.get(player);
    if (fit.status === 'compared') {
      score = fit.score + this.compass(track, player, body, phone, from, info);
      if (score < 0 && (info?.clockErr ?? 0) > opts.maxClockErrMs) score = 0;
    }
    pair.score = Math.min(opts.max, Math.max(opts.min, score + this.before(pair, from, start > full ? (to - from) / WINDOW_MS : 1) - this.lost(pair)));
    const last = pair.past[pair.past.length - 1];
    if (!last || to - last.t >= 1000) pair.past.push({ t: to, score: pair.score });
  }

  /** What still counts from before the window. `grown` < 1: the window has not reached its length yet; the older part fades meanwhile. */
  private before(pair: Pair, from: number, grown: number): number {
    if (grown < 1) return pair.base * (1 - (1 - this.opts.carry) * grown);
    while (pair.past.length > 1 && pair.past[1].t <= from) pair.past.shift();
    const old = pair.past[0];
    return this.opts.carry * (old && old.t <= from + 1000 ? old.score : pair.base);
  }

  /** The compass speaks only once it is known how far this phone's (and our own) compass is off, and that this is steady. */
  private compass(track: number, player: string, body: readonly BodySample[], phone: readonly Reading[], from: number, info: Phone | undefined): number {
    if (!info?.compass) return 0;
    const { errorDeg } = compareCompass(body, phone, from, this.to);
    if (!Number.isFinite(errorDeg)) return 0;
    const k = 1 / Math.min(info.rounds + 1, 2 * COMPASS_ROUNDS), a = (errorDeg * Math.PI) / 180;
    const steady = info.rounds >= COMPASS_ROUNDS && Math.hypot(info.cx, info.cy) >= COMPASS_STEADY;
    const score = steady ? compassScore(wrapDegrees(errorDeg - (Math.atan2(info.cy, info.cx) * 180) / Math.PI)) : 0;
    if (this.names.get(track) === player) {
      info.cx += k * (Math.cos(a) - info.cx);
      info.cy += k * (Math.sin(a) - info.cy);
      info.rounds++;
    }
    return score;
  }

  // ---- For IdentityResolver -----------------------------------------------------------------------------------

  evidence(track: number, playerId: string): Readonly<Evidence> | null {
    const pair = this.persons.get(track)?.pairs.get(playerId);
    if (!pair) return null;
    this.out.score = pair.score;
    this.out.fresh = this.fresh(playerId);
    return this.out;
  }

  crossed(track: number, apart: boolean): void {
    const p = this.persons.get(track), body = this.people.get(track);
    if (!p || !body?.length) return;
    if (!apart) return this.restart(p, body[body.length - 1].t, this.opts.crossingMax);
    for (const pair of p.pairs.values()) {
      if (pair.score <= 0) continue;
      pair.lost = (1 - this.opts.crossing) * pair.score + this.lost(pair);
      pair.lostAt = this.now;
      pair.score *= this.opts.crossing;
    }
  }

  /** What a crossing took away, as long as the window reaches back to it. */
  private lost(pair: Pair): number {
    return pair.lost * Math.max(0, 1 - (this.now - pair.lostAt) / WINDOW_MS);
  }

  moved(from: number, to: number): void {
    const p = this.persons.get(from);
    if (!p || from === to) return;
    this.persons.delete(from);
    this.persons.set(to, p);
    this.restart(p, -Infinity, Infinity);
  }

  private restart(p: Person, since: number, atMost: number): void {
    p.since = since;
    for (const pair of p.pairs.values()) {
      pair.score = Math.min(atMost, pair.score * this.opts.crossing);
      pair.base = pair.score;
      pair.past.length = 0;
      pair.lost = 0;
    }
  }

  known(track: number, playerId: string | null): void {
    if (playerId === null) this.names.delete(track);
    else this.names.set(track, playerId);
  }
}
