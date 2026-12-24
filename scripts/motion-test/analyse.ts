// Numbers of "Test A" (docs/design/player-identity.md) from recordings of the movement test page. Pure; the command line is
// in evaluate.ts. How it counts is explained in docs/motion-test.md.

import {
  AGAINST_LIMIT,
  BODY_POINTS,
  CAMERA_DELAY_MS,
  DEFAULT_MATCH,
  compareMotion,
  comparePerson,
  measureBody,
  phoneAt,
  phoneGrid,
  phoneMovement,
  upperBound,
  wrapDegrees,
  type BodySample,
  type PersonFit,
  type PhoneSample,
  type Point,
} from '../../shared/motionMatch';
import { PERSON_HEAD, POINT_SCALE, slotLetter, type Recording, type Truth } from '../../shared/motionTest';

export type Verdict = 'GO' | 'BETWEEN' | 'STOP' | 'TOO LITTLE DATA';

export interface Share {
  hits: number;
  n: number;
  /** 95 % interval of the share. */
  low: number;
  high: number;
}

export interface Row {
  id: string;
  check: string;
  value: string;
  goal: string;
  verdict: Verdict;
  notes: string[];
}

export interface Report {
  rows: Row[];
  overall: Verdict;
  notes: string[];
  /** Delay and clock of every phone in every recording. */
  timing: string[];
  /** For tests and further reading. */
  numbers: {
    /** Seen from the front or the side; `found4AllViews` counts people seen from behind too. */
    found4: Share;
    found4AllViews: Share;
    found8: Share;
    bystander4: Share;
    bystander8: Share;
    contradicted: Share;
    byView: Record<View, { hits: number; n: number }>;
    /** People and windows the limits were set on. */
    setOn: { four: number; eight: number; people: number };
    limits: { four: number; eight: number };
    /** The worst phone. */
    compassDeg: number;
    usedCompass: boolean;
    /** Filmed by a cheap phone, by the highest number of people looked for; NaN = not measured. */
    detectionsPerSec: { four: number; eight: number };
    /** Share of the body rows that could not be used. */
    lost: { noCamera: number; noShoulders: number };
    /** Per recording and phone: how much later the picture shows a movement (NaN = not clear). */
    offsets: Record<string, number>;
  };
}

/** A longer hole in somebody's body points breaks the view. */
const VIEW_GAP_MS = 500;
/** Points this long before a mark was corrected are not used: the person number may already have been on somebody else. */
const CORRECTION_GUARD_MS = 5000;
/**
 * Bystanders that may fit a phone in the first half when the limit is set. Less than the 5 of 1000 that the second half may show:
 * with the same number a method that works perfectly would pass that check only every second time. With 3 of 1000 it passed 22 of 30
 * made-up tests; with 2 of 1000 about 27, but then clearly fewer players are found (docs/motion-test.md).
 */
const ALLOWED = 0.003;
/** Below this a name would rest on almost nothing. */
const LOWEST_LIMIT = 1;
const WINDOWS = { four: 4000, eight: 8000 } as const;
type Length = keyof typeof WINDOWS;

const MIN_PLAYER_WINDOWS = { four: 60, eight: 30 } as const;
/** "About 1 % or less" with 95 % confidence needs this many windows with at most 5 hits. */
const MIN_BYSTANDER_WINDOWS = 1000;
const MIN_CROWD_SEC = 30;
/** A limit set on less than this is chance: the rows that use it get no verdict. */
const MIN_SET_WINDOWS = { four: 200, eight: 100 } as const;
const MIN_SET_PEOPLE = 3;
/** Fewest checked bystander windows for a STOP. */
const MIN_STOP_WINDOWS = 200;
const MIN_VIEW_WINDOWS = 30;
/** A phone with fewer windows is not judged by its compass. */
const MIN_COMPASS_WINDOWS = 10;

/** Time offsets tried for a whole recording; the comparison itself tries -200 to 300 ms for each window. */
const OFFSETS = { from: -600, to: 1000, step: 50 } as const;
/** Offsets inside this range need no correction. */
const OFFSET_OK = [-100, 200] as const;
const MAX_CLOCK_ERROR_MS = 100;
/** The filming phone was at rest over a hole in its readings when it points the same way after it (degrees). */
const REST_DEG = 1;

type View = 'front' | 'side' | 'back';
const VIEWS: readonly View[] = ['front', 'side', 'back'];

interface Window {
  rec: string;
  half: 0 | 1;
  who: number | 'bystander';
  /** Windows close in time of the same person are not independent: they are drawn together for the interval. */
  cluster: string;
  fits: Map<number, PersonFit>;
  /** Phones that moved enough in this window. */
  moving: Set<number>;
  side: View;
}

// ---------------------------------------------------------------------------------------------------------------
// From the file to windows
// ---------------------------------------------------------------------------------------------------------------

type Reading = PhoneSample & { roll: number };
const readings = (rows: Recording['film']['samples']): Reading[] =>
  rows
    .map((s) => ({ t: s[0], yaw: s[1] / 10, pitch: s[2] / 10, roll: s[3] / 10, heading: s[4] === null ? null : s[4] / 10 }))
    .sort((a, b) => a.t - b.t);

/** The filming phone at a time. Phones at rest send nothing for a long time: a hole with the same position on both sides is rest. */
export function filmAt(film: readonly Reading[], time: number): Reading | null {
  const near = phoneAt(film, time);
  if (near) return near;
  const i = upperBound(film, time), a = film[i - 1], b = film[i];
  if (!a || !b) return null;
  const same = Math.max(Math.abs(wrapDegrees(a.yaw - b.yaw)), Math.abs(a.pitch - b.pitch), Math.abs(wrapDegrees(a.roll - b.roll))) <= REST_DEG;
  return same ? { ...a, t: time } : null;
}

interface Bodies {
  tracks: Map<number, BodySample[]>;
  rows: number;
  /** Left out: nothing known about the filming phone at that time / shoulders not visible. */
  noCamera: number;
  noShoulders: number;
}

export function bodySamples(rec: Recording): Bodies {
  const film = readings(rec.film.samples);
  const out: Bodies = { tracks: new Map(), rows: rec.people.length, noCamera: 0, noShoulders: 0 };
  for (const row of rec.people) {
    const t = rec.frames.t[row[0]];
    let size = rec.film.video[0];
    for (const v of rec.film.video) if (v[0] <= t) size = v;
    const cam = filmAt(film, t - CAMERA_DELAY_MS);
    // `ray` must not switch between "known" and "unknown" within one view.
    if (film.length && !cam) {
      out.noCamera++;
      continue;
    }
    const points: Point[] = BODY_POINTS.map((_, k) => {
      const o = PERSON_HEAD + 4 * k;
      return { x: row[o] / POINT_SCALE, y: row[o + 1] / POINT_SCALE, z: row[o + 2] / POINT_SCALE, v: row[o + 3] / 100 };
    });
    const b = measureBody(t, points, { width: size[1], height: size[2], fovLongDeg: rec.film.fovLongDeg, roll: cam?.roll, yaw: cam?.yaw, heading: cam?.heading });
    if (!b) {
      out.noShoulders++;
      continue;
    }
    let list = out.tracks.get(row[1]);
    if (!list) out.tracks.set(row[1], (list = []));
    if (!list.length || b.t > list[list.length - 1].t) list.push(b);
  }
  return out;
}

/**
 * Who a person number was, over time: [from, to, who]. The first mark also counts for the time before it (the number belonged
 * to the same person since it appeared). When a mark is corrected, the last seconds before the correction are left out.
 */
export function truthSpans(marks: Recording['truth'], track: number, end: number): [number, number, number | 'bystander'][] {
  const mine = marks.filter((m) => m[1] === track).sort((a, b) => a[0] - b[0]);
  const spans: [number, number, number | 'bystander'][] = [];
  let from = -Infinity, who: Truth = null;
  const close = (to: number): void => {
    if (who !== null && to > from) spans.push([from, to, who]);
  };
  mine.forEach((m, i) => {
    if (i === 0) {
      who = m[2];
      if (who === null) from = m[0];
      return;
    }
    if (m[2] === who) return;
    close(m[0] - CORRECTION_GUARD_MS);
    from = m[0];
    who = m[2];
  });
  close(end);
  return spans;
}

/** One marked person without a hole in view. */
interface Piece {
  track: number;
  who: number | 'bystander';
  rows: BodySample[];
}

interface Phone {
  slot: number;
  samples: Reading[];
  device: string;
}

interface Prepared {
  name: string;
  rec: Recording;
  pieces: Piece[];
  phones: Phone[];
  bodies: Bodies;
}

function prepare(name: string, rec: Recording): Prepared {
  const bodies = bodySamples(rec), pieces: Piece[] = [];
  for (const [track, body] of bodies.tracks) {
    for (const [a, b, who] of truthSpans(rec.truth, track, rec.durationMs + 1)) {
      const rows = body.slice(upperBound(body, a), upperBound(body, b));
      let first = 0;
      for (let i = 1; i <= rows.length; i++) {
        if (i < rows.length && rows[i].t - rows[i - 1].t <= VIEW_GAP_MS) continue;
        pieces.push({ track, who, rows: rows.slice(first, i) });
        first = i;
      }
    }
  }
  return { name, rec, pieces, bodies, phones: rec.phones.map((p) => ({ slot: p.slot, samples: readings(p.samples), device: p.device })) };
}

const starts = (rows: readonly BodySample[], length: number): number[] => {
  const out: number[] = [];
  for (let from = rows[0].t; from + length <= rows[rows.length - 1].t; from += length) out.push(from);
  return out;
};

/**
 * How much later the picture shows this phone's movements, one value for the whole recording. Null when no offset stands out
 * (too little data, or the hands do not follow the phone).
 */
function commonOffset(r: Prepared, phone: Phone): number | null {
  const all = r.pieces.filter((p) => p.who === phone.slot).flatMap((p) => starts(p.rows, WINDOWS.four).map((from) => ({ rows: p.rows, from })));
  const some = all.filter((_, i) => i % Math.ceil(all.length / 60) === 0);
  const means: { offset: number; mean: number; n: number }[] = [];
  for (let offset: number = OFFSETS.from; offset <= OFFSETS.to; offset += OFFSETS.step) {
    const opts = { ...DEFAULT_MATCH, lagMinMs: offset, lagMaxMs: offset };
    let sum = 0, n = 0;
    for (const w of some) {
      const to = w.from + WINDOWS.four;
      const f = compareMotion(w.rows, phoneGrid(phone.samples, w.from, to, opts), w.from, to, opts);
      if (f.status !== 'compared') continue;
      sum += f.score;
      n++;
    }
    means.push({ offset, mean: n ? sum / n : -Infinity, n });
  }
  const top = means.reduce((a, b) => (b.mean > a.mean ? b : a));
  return top.n >= 10 && top.mean >= 0.3 && top.mean - median(means.map((m) => m.mean)) >= 0.5 ? top.offset : null;
}

/** Share of the recording in which a phone's clock may be wrong by more than MAX_CLOCK_ERROR_MS, and the largest error. */
function clockTrouble(rec: Recording, slot: number): { share: number; worst: number } {
  const clock = rec.phones.find((p) => p.slot === slot)?.clock ?? [];
  let bad = 0, worst = 0;
  clock.forEach(([t, error], i) => {
    const until = clock[i + 1]?.[0] ?? rec.durationMs;
    if (error > MAX_CLOCK_ERROR_MS) bad += Math.max(0, until - t);
    worst = Math.max(worst, error);
  });
  return { share: rec.durationMs > 0 ? bad / rec.durationMs : 0, worst };
}

/** Finds each phone's offset, moves its times when the comparison could not reach it, and says so. */
function alignPhones(r: Prepared): { lines: string[]; doubt: boolean; offsets: Record<string, number> } {
  const lines: string[] = [], offsets: Record<string, number> = {};
  let doubt = false;
  for (const p of r.phones) {
    const name = `${r.name}, phone ${slotLetter(p.slot)}`;
    const offset = commonOffset(r, p), clock = clockTrouble(r.rec, p.slot);
    offsets[`${r.name}/${p.slot}`] = offset ?? NaN;
    let line = `${name}: ${offset === null ? 'no clear delay' : `the picture is ${offset} ms behind the phone`}, clock error up to ${clock.worst} ms`;
    if (offset !== null && (offset < OFFSET_OK[0] || offset > OFFSET_OK[1])) {
      const move = offset - 50;
      p.samples = p.samples.map((s) => ({ ...s, t: s.t + move }));
      line += `. WARNING: outside the range that the comparison searches; the phone's times were moved by ${move} ms. The game would need the same correction`;
    } else if (offset === null && clock.share > 0.1) {
      doubt = true;
      line += '. WARNING: a wrong clock can be the reason why this phone does not fit. Record again with a better connection';
    }
    lines.push(line);
  }
  return { lines, doubt, offsets };
}

function cutWindows(r: Prepared, half: (t: number) => 0 | 1, length: number): Window[] {
  const out: Window[] = [];
  for (const { track, who, rows } of r.pieces) {
    for (const from of starts(rows, length)) {
      const to = from + length;
      const w: Window = { rec: r.name, half: half(from), who, cluster: `${r.name}/${who === 'bystander' ? `t${track}` : who}/${Math.floor(from / 30_000)}`, fits: new Map(), moving: new Set(), side: sideOf(rows, from, to) };
      // A window across the border between the halves belongs to neither.
      if (half(to) !== w.half) continue;
      for (const p of r.phones) {
        const g = phoneGrid(p.samples, from, to);
        const moved = phoneMovement(g, from, to);
        if (!Number.isFinite(moved)) continue; // this phone was not sending
        if (moved >= DEFAULT_MATCH.minMoveDeg) w.moving.add(p.slot);
        w.fits.set(p.slot, comparePerson(rows, p.samples, g, from, to));
      }
      if (w.fits.size) out.push(w);
    }
  }
  return out;
}

/** Bystanders in one picture for at least ten pictures: more different ones cannot be told apart, person numbers change. */
function bystandersAtOnce(r: Prepared, half: (t: number) => 0 | 1): number {
  const at = new Map<number, number>();
  for (const p of r.pieces) if (p.who === 'bystander') for (const b of p.rows) if (half(b.t) === 0) at.set(b.t, (at.get(b.t) ?? 0) + 1);
  return [...at.values()].sort((a, b) => b - a)[9] ?? 0;
}

function sideOf(rows: readonly BodySample[], from: number, to: number): View {
  let c = 0, s = 0;
  for (const r of rows) {
    if (r.t < from || r.t > to) continue;
    c += Math.cos((r.facing * Math.PI) / 180);
    s += Math.sin((r.facing * Math.PI) / 180);
  }
  const a = Math.abs((Math.atan2(s, c) * 180) / Math.PI);
  return a < 50 ? 'front' : a < 130 ? 'side' : 'back';
}

// ---------------------------------------------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------------------------------------------

/** Wilson interval, 95 %. */
export function wilson(hits: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const z = 1.96, p = hits / n, d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d, r = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, mid - r), Math.min(1, mid + r)];
}

function lottery(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Share with a 95 % interval: the wider of Wilson's and one that draws whole 30 s pieces of a person again and again. */
export function share(items: readonly { hit: boolean; cluster: string }[]): Share {
  const n = items.length, hits = items.filter((i) => i.hit).length;
  let [low, high] = wilson(hits, n);
  const groups = new Map<string, [number, number]>();
  for (const i of items) {
    const g = groups.get(i.cluster) ?? [0, 0];
    g[0] += i.hit ? 1 : 0;
    g[1]++;
    groups.set(i.cluster, g);
  }
  const list = [...groups.values()];
  if (list.length > 5) {
    const next = lottery(12345), means: number[] = [];
    for (let k = 0; k < 500; k++) {
      let h = 0, m = 0;
      for (let j = 0; j < list.length; j++) {
        const g = list[Math.floor(next() * list.length)];
        h += g[0];
        m += g[1];
      }
      means.push(h / m);
    }
    means.sort((a, b) => a - b);
    low = Math.min(low, means[12]);
    high = Math.max(high, means[487]);
  }
  return { hits, n, low, high };
}

const median = (v: readonly number[]): number => {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Average direction of angles in degrees. */
const meanAngle = (v: readonly number[]): number => {
  const c = v.reduce((x, a) => x + Math.cos((a * Math.PI) / 180), 0), s = v.reduce((x, a) => x + Math.sin((a * Math.PI) / 180), 0);
  return (Math.atan2(s, c) * 180) / Math.PI;
};

/** The errors lie close together: a constant mistake, not chance. */
const steady = (v: readonly number[]): boolean => median(v.map((e) => Math.abs(wrapDegrees(e - meanAngle(v))))) <= 40;

// ---------------------------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------------------------

/** Whether the compass of this phone in this recording counts. */
type UseCompass = (rec: string, slot: number) => boolean;

function scoreOf(w: Window, slot: number, compass: UseCompass): number {
  const f = w.fits.get(slot);
  return !f || f.motion.status !== 'compared' ? -Infinity : compass(w.rec, slot) ? f.score : f.motion.score;
}

function best(w: Window, compass: UseCompass): { slot: number; score: number } {
  let out = { slot: -1, score: -Infinity };
  for (const slot of w.fits.keys()) {
    const score = scoreOf(w, slot, compass);
    if (score > out.score) out = { slot, score };
  }
  return out;
}

/** The lowest limit that at most ALLOWED of the bystander windows of the first half reach. */
function setLimit(windows: readonly Window[], compass: UseCompass): { limit: number; n: number } {
  const s = windows.filter((w) => w.half === 0 && w.who === 'bystander' && w.moving.size > 0).map((w) => best(w, compass).score).sort((a, b) => b - a);
  const next = s[Math.floor(ALLOWED * s.length)] ?? -Infinity;
  return { limit: Math.max(LOWEST_LIMIT, next + 0.01), n: s.length };
}

interface Measured {
  limits: Record<Length, number>;
  setOn: Record<Length, number>;
  found: Record<Length, Share>;
  bystander: Record<Length, Share>;
  byView: Record<View, { hits: number; n: number }>;
  /** Front and side together: hands behind the body cannot be compared, so the 4 s row is judged without them (ADR-0043). */
  facing: Share;
  wrongPhone: number;
  contradicted: Share;
  strangersContradicted: Share;
}

function measure(all: Record<Length, Window[]>, compass: UseCompass): Measured {
  const limits = {} as Record<Length, number>, setOn = {} as Record<Length, number>;
  const found = {} as Record<Length, Share>, bystander = {} as Record<Length, Share>;
  const byView = {} as Measured['byView'];
  let wrongPhone = 0, facing = share([]);
  for (const len of ['four', 'eight'] as const) {
    const { limit, n } = setLimit(all[len], compass);
    limits[len] = limit;
    setOn[len] = n;
    const check = all[len].filter((w) => w.half === 1);
    const moving = check.filter((w) => typeof w.who === 'number' && w.moving.has(w.who));
    const items = moving.map((w) => {
      const b = best(w, compass);
      return { hit: b.slot === w.who && b.score >= limit, wrong: b.slot !== w.who && b.score >= limit, cluster: w.cluster, side: w.side };
    });
    found[len] = share(items);
    if (len === 'four') {
      wrongPhone = items.length ? items.filter((i) => i.wrong).length / items.length : NaN;
      facing = share(items.filter((i) => i.side !== 'back'));
      for (const view of VIEWS) {
        const part = items.filter((i) => i.side === view);
        byView[view] = { hits: part.filter((i) => i.hit).length, n: part.length };
      }
    }
    bystander[len] = share(check.filter((w) => w.who === 'bystander' && w.moving.size > 0).map((w) => ({ hit: best(w, compass).score >= limit, cluster: w.cluster })));
  }
  const four = all.four.filter((w) => w.half === 1);
  const against = (w: Window, slot: number): boolean => {
    const own = scoreOf(w, slot, compass), b = best(w, compass);
    return own <= AGAINST_LIMIT || (b.slot !== slot && b.score >= limits.four && b.score >= own + 1);
  };
  const compared = (w: Window, slot: number): boolean => w.fits.get(slot)?.motion.status === 'compared';
  return {
    limits, setOn, found, bystander, byView, facing, wrongPhone,
    contradicted: share(four.filter((w) => typeof w.who === 'number' && compared(w, w.who)).map((w) => ({ hit: against(w, w.who as number), cluster: w.cluster }))),
    strangersContradicted: share(
      four.filter((w) => w.who === 'bystander').flatMap((w) => [...w.fits.keys()].filter((s) => compared(w, s)).map((s) => ({ hit: scoreOf(w, s, compass) <= AGAINST_LIMIT, cluster: w.cluster }))),
    ),
  };
}

const pct = (v: number): string => (Number.isFinite(v) ? `${(100 * v).toFixed(v < 0.1 ? 1 : 0)} %` : 'no data');
const shown = (s: Share): string => (s.n ? `${pct(s.hits / s.n)} (${s.hits} of ${s.n}; 95 %: ${pct(s.low)} to ${pct(s.high)})` : 'no data');

const CLOSE = 'close to the limit: more data could change this';

/** Verdict of a share by its limits. `up`: high is good. A note says when the interval reaches over the limit that decided. */
function judge(s: Share, up: boolean, go: number, stop: number, min: number, notes: string[]): Verdict {
  if (s.n < min) {
    notes.push(`needs at least ${min} windows`);
    return 'TOO LITTLE DATA';
  }
  const v = s.hits / s.n;
  const verdict = up ? (v >= go ? 'GO' : v < stop ? 'STOP' : 'BETWEEN') : v <= go ? 'GO' : v > stop ? 'STOP' : 'BETWEEN';
  const sure = verdict === 'GO' ? (up ? s.low >= go : s.high <= go) : verdict === 'STOP' ? (up ? s.high < stop : s.low > stop) : true;
  if (!sure) notes.push(CLOSE);
  return verdict;
}

const worst = (v: readonly Verdict[]): Verdict => (['STOP', 'TOO LITTLE DATA', 'BETWEEN', 'GO'] as const).find((x) => v.includes(x)) ?? 'TOO LITTLE DATA';

export function analyse(recordings: readonly { name: string; rec: Recording }[]): Report {
  const notes: string[] = [];
  const sorted = [...recordings].sort((a, b) => a.rec.start - b.rec.start);
  const all: Record<Length, Window[]> = { four: [], eight: [] };
  const timing: string[] = [], lost = { noCamera: 0, noShoulders: 0 }, offsets: Record<string, number> = {};
  let clockDoubt = false, setPeople = 0, rowsInFiles = 0;
  const lostLines: string[] = [];
  const films = new Map(sorted.map((x) => [x.name, x.rec.film.device]));
  const devices = new Map<string, string>();
  sorted.forEach(({ rec, name }, i) => {
    const half = sorted.length > 1 ? (): 0 | 1 => (i % 2 ? 1 : 0) : (t: number): 0 | 1 => (t < rec.durationMs / 2 ? 0 : 1);
    const r = prepare(name, rec);
    for (const p of r.phones) devices.set(`${name}/${p.slot}`, p.device);
    const a = alignPhones(r);
    timing.push(...a.lines);
    Object.assign(offsets, a.offsets);
    clockDoubt ||= a.doubt;
    setPeople = Math.max(setPeople, bystandersAtOnce(r, half));
    const b = r.bodies;
    rowsInFiles += b.rows;
    lost.noCamera += b.noCamera;
    lost.noShoulders += b.noShoulders;
    if (b.rows) {
      const none = b.noCamera / b.rows;
      lostLines.push(
        `${name}: ${pct((b.noCamera + b.noShoulders) / b.rows)} of ${b.rows} body rows left out (${pct(none)} without a reading of the filming phone, ${pct(b.noShoulders / b.rows)} without visible shoulders)${none > 0.1 ? '. WARNING: the filming phone sent too little of its own movement' : ''}${rec.film.samples.length ? '' : '. The filming phone sent no movement at all: its own turning is not taken out'}.`,
      );
    }
    for (const len of ['four', 'eight'] as const) all[len].push(...cutWindows(r, half, WINDOWS[len]));
  });
  const minutes = sorted.reduce((s, r) => s + r.rec.durationMs, 0) / 60_000;
  notes.push(`${sorted.length} recording(s), ${minutes.toFixed(1)} minutes${minutes < 40 ? ' (Test A asks for at least 40)' : ''}.`);
  notes.push(
    sorted.length > 1
      ? 'Limits were set on every second recording and checked on the others. The check is only honest when other people took part in those.'
      : 'One recording: limits were set on its first half and checked on its second half, so with the SAME people. Use several recordings with different people.',
  );

  notes.push(...lostLines);

  // --- Compass, first: it decides whether the compass is used at all ------------------------------------------------
  // Each phone (with the phone that filmed it) is judged alone: a wrong axis on one system must not hide behind the others.
  const groupOf = (rec: string, slot: number): string => `phone ${slotLetter(slot)} (${devices.get(`${rec}/${slot}`) || 'unknown'}), filmed by ${films.get(rec) || 'unknown'}`;
  const errors = new Map<string, number[]>();
  for (const w of all.four) {
    if (typeof w.who !== 'number') continue;
    const e = w.fits.get(w.who)?.compass.errorDeg;
    const name = groupOf(w.rec, w.who);
    if (e !== undefined && Number.isFinite(e)) errors.set(name, [...(errors.get(name) ?? []), e]);
  }
  const flat = [...errors.values()].flat();
  const judged = [...errors].filter(([, v]) => v.length >= MIN_COMPASS_WINDOWS).map(([name, v]) => ({ name, typical: median(v.map(Math.abs)), mean: meanAngle(v) }));
  const compassDeg = judged.length ? Math.max(...judged.map((g) => g.typical)) : NaN;
  const wrong = judged.filter((g) => g.typical > 60);
  const compassNotes = [...errors].map(
    ([name, v]) => `${name}: typical error ${Math.round(median(v.map(Math.abs)))}°, ${steady(v) ? `on average ${Math.round(meanAngle(v))}° off` : 'no steady direction'} (${v.length} windows${v.length < MIN_COMPASS_WINDOWS ? ', too few to judge' : ''})`,
  );
  const spread = [...errors.values()].flatMap((v) => v.map((e) => Math.abs(wrapDegrees(e - meanAngle(v)))));
  if (spread.length) compassNotes.push(`with each phone's average error taken out: ${Math.round(median(spread))}°. A steady error near 90° or 180° points to a wrong axis in our code, not to a bad compass`);
  let compassVerdict: Verdict = 'TOO LITTLE DATA';
  if (flat.length >= MIN_PLAYER_WINDOWS.four && judged.length) compassVerdict = compassDeg <= 30 ? 'GO' : compassDeg > 60 ? 'STOP' : 'BETWEEN';
  else compassNotes.unshift(`needs at least ${MIN_PLAYER_WINDOWS.four} windows with a compass in both phones`);
  const wrongNames = new Set(wrong.map((g) => g.name));
  const usedCompass = compassVerdict !== 'TOO LITTLE DATA' && wrong.length < judged.length;

  const never: UseCompass = () => false;
  const good: UseCompass = (rec, slot) => !wrongNames.has(groupOf(rec, slot));
  const main = measure(all, usedCompass ? good : never);
  const other = measure(all, usedCompass ? never : () => true);
  const otherName = usedCompass ? 'without any compass' : 'with the compass';

  // --- Rows ----------------------------------------------------------------------------------------------------------
  const rows: Row[] = [];
  const limitOk = (len: Length): boolean => main.setOn[len] >= MIN_SET_WINDOWS[len] && setPeople >= MIN_SET_PEOPLE;
  const limitNote = (len: Length): string =>
    `limit ${main.limits[len].toFixed(2)}, set on ${main.setOn[len]} bystander windows, up to ${setPeople} bystanders at once` +
    (limitOk(len) ? '' : `. NOT ENOUGH for a limit: needs ${MIN_SET_WINDOWS[len]} windows and ${MIN_SET_PEOPLE} bystanders at once in the first half of the data`);
  /** The verdict of a row that uses a limit and the players' own phones. */
  const decide = (len: Length, v: Verdict, list: string[]): Verdict => {
    if (!limitOk(len)) return 'TOO LITTLE DATA';
    if (v !== 'STOP' || !clockDoubt) return v;
    list.push('would be STOP, but a clock was wrong (see Timing)');
    return 'TOO LITTLE DATA';
  };
  const viewVerdict = (v: View): Verdict => {
    const { hits, n } = main.byView[v];
    return n < MIN_VIEW_WINDOWS || !limitOk('four') ? 'TOO LITTLE DATA' : hits / n >= 0.6 ? 'GO' : hits / n < 0.4 ? 'STOP' : 'BETWEEN';
  };
  const viewText = VIEWS.map((v) => `${v} ${main.byView[v].n ? `${pct(main.byView[v].hits / main.byView[v].n)} of ${main.byView[v].n}` : 'none'} (${viewVerdict(v)})`).join(', ');
  const n4: string[] = [limitNote('four'), `by view of the person: ${viewText}. Not counted here: people seen from behind`, `all views together: ${shown(main.found.four)}`, `a wrong phone was found in ${pct(main.wrongPhone)}`, `${otherName}: ${shown(other.facing)}`];
  rows.push({ id: 'found4', check: 'Moving player seen from the front or the side, unbroken view: right phone found after 4 s', value: shown(main.facing), goal: 'go >= 60 %, stop < 40 %', verdict: decide('four', judge(main.facing, true, 0.6, 0.4, MIN_PLAYER_WINDOWS.four, n4), n4), notes: n4 });
  const n8: string[] = [limitNote('eight'), `${otherName}: ${shown(other.found.eight)}`];
  // The proposal names no stop value for 8 s. Less than the stop value of 4 s cannot be anything but a stop.
  rows.push({ id: 'found8', check: '... after 8 s', value: shown(main.found.eight), goal: 'go >= 80 %, stop < 40 % (as for 4 s)', verdict: decide('eight', judge(main.found.eight, true, 0.8, 0.4, MIN_PLAYER_WINDOWS.eight, n8), n8), notes: n8 });

  const by = main.bystander.four, nb: string[] = [limitNote('four'), `8 s windows: ${shown(main.bystander.eight)}`, `${otherName}: ${shown(other.bystander.four)}`];
  let bv: Verdict;
  const rate = by.n ? by.hits / by.n : NaN;
  if (!limitOk('four')) bv = 'TOO LITTLE DATA';
  else if (by.n >= MIN_STOP_WINDOWS && rate > 0.02 && by.low > 0.005) bv = 'STOP';
  else if (by.n < MIN_BYSTANDER_WINDOWS) {
    bv = 'TOO LITTLE DATA';
    nb.unshift(`needs ${MIN_BYSTANDER_WINDOWS} windows in the checked half to say "about 1 % or less"`);
  } else bv = rate <= 0.005 ? 'GO' : rate > 0.02 ? 'STOP' : 'BETWEEN';
  rows.push({ id: 'bystander', check: 'Bystander fits some phone, 4 s windows', value: `${by.n ? (1000 * rate).toFixed(1) : '-'} of 1000, ${shown(by)}`, goal: 'go <= 5 of 1000, stop > 20 of 1000', verdict: bv, notes: nb });

  const nc: string[] = [`counts as contradicted: score ${AGAINST_LIMIT} or less, or another phone fits clearly better`, `for comparison, phones contradicted on bystanders: ${shown(main.strangersContradicted)}`];
  if (!limitOk('four')) nc.push('"another phone fits" uses the 4 s limit, which could not be set');
  rows.push({ id: 'contradicted', check: 'True player wrongly contradicted', value: shown(main.contradicted), goal: 'go <= 5 %, stop > 10 %', verdict: decide('four', judge(main.contradicted, false, 0.05, 0.1, MIN_PLAYER_WINDOWS.four, nc), nc), notes: nc });

  const wrongText = wrong.map((g) => `${g.name}: ${steady(errors.get(g.name) ?? []) ? `${Math.round(g.mean)}° off` : 'no steady direction'}, its compass is left out`).join('; ');
  rows.push({
    id: 'compass', check: 'Compass against body direction, worst phone', value: judged.length ? `typical error ${Math.round(compassDeg)}° (all phones: ${Math.round(median(flat.map(Math.abs)))}°)${wrongText ? `. ${wrongText}` : ''}` : 'no data', goal: 'go <= 30°, stop > 60° (then that compass is left out)', verdict: compassVerdict, notes: compassNotes,
  });

  const speed = detections(sorted);
  rows.push(...speed.rows);

  // The compass only decides whether it is used; speed can be improved apart from the idea itself.
  const decisive = rows.filter((r) => ['found4', 'found8', 'bystander', 'contradicted'].includes(r.id)).map((r) => r.verdict);
  notes.push(usedCompass ? 'The compass is used in the first four rows' + (wrong.length ? `, except of ${wrong.map((g) => g.name).join(' and ')}.` : '.') : 'The compass is NOT used in the first four rows.');
  return {
    rows, notes, timing,
    overall: worst(decisive),
    numbers: {
      found4: main.facing, found4AllViews: main.found.four, found8: main.found.eight, bystander4: by, bystander8: main.bystander.eight, contradicted: main.contradicted, byView: main.byView,
      setOn: { ...main.setOn, people: setPeople },
      lost: { noCamera: rowsInFiles ? lost.noCamera / rowsInFiles : 0, noShoulders: rowsInFiles ? lost.noShoulders / rowsInFiles : 0 }, offsets,
      limits: main.limits, compassDeg, usedCompass, detectionsPerSec: speed.value,
    },
  };
}

/** One row per setting: a page that looks for up to 8 people is slower, an average of both would describe neither. */
function detections(recordings: readonly { name: string; rec: Recording }[]): { rows: Row[]; value: { four: number; eight: number } } {
  const notes = new Map<number, string[]>([[4, []], [8, []]]), cheap = new Map([[4, { n: 0, ms: 0 }], [8, { n: 0, ms: 0 }]]);
  for (const { name, rec } of recordings) {
    const groups = new Map<number, { n: number; ms: number; infer: number[] }>();
    const { t, n, ms } = rec.frames;
    for (let i = 1; i < t.length; i++) {
      const dt = t[i] - t[i - 1];
      if (n[i] < 4 || n[i - 1] < 4 || dt <= 0 || dt > 2000) continue;
      const capAt = (time: number): number => [...rec.film.maxPeople].reverse().find((m) => m[0] <= time)?.[1] ?? 0;
      const cap = capAt(t[i]);
      if (cap !== capAt(t[i - 1])) continue;
      const g = groups.get(cap) ?? { n: 0, ms: 0, infer: [] };
      g.n++;
      g.ms += dt;
      g.infer.push(ms[i]);
      groups.set(cap, g);
      const c = cheap.get(cap);
      if (c && rec.film.phoneClass === 'cheap-android') {
        c.n++;
        c.ms += dt;
      }
    }
    for (const [cap, g] of groups) notes.get(cap)?.push(`${name} (${rec.film.device}, ${rec.film.phoneClass}): ${((1000 * g.n) / g.ms).toFixed(1)} per second over ${Math.round(g.ms / 1000)} s, ${Math.round(median(g.infer))} ms each`);
  }
  const row = (cap: number): { row: Row; value: number } => {
    const c = cheap.get(cap) ?? { n: 0, ms: 0 }, list = notes.get(cap) ?? [];
    const value = c.ms ? (1000 * c.n) / c.ms : NaN;
    let verdict: Verdict = 'TOO LITTLE DATA';
    if (c.ms >= MIN_CROWD_SEC * 1000) verdict = value >= 10 ? 'GO' : value < 6 ? 'STOP' : 'BETWEEN';
    else list.push(`needs ${MIN_CROWD_SEC} s with 4 or more people in view, filmed by a phone marked as "cheap Android phone", with "Up to ${cap} people"`);
    return { row: { id: `speed${cap}`, check: `Detections with 4 people in view, cheap phone, looking for up to ${cap}`, value: c.ms ? `${value.toFixed(1)} per second (${Math.round(c.ms / 1000)} s)` : 'no data', goal: 'go >= 10, stop < 6 per second', verdict, notes: list }, value };
  };
  const four = row(4), eight = row(8);
  return { rows: [four.row, eight.row], value: { four: four.value, eight: eight.value } };
}

export function printReport(r: Report): string {
  const out: string[] = ['TEST A', '======', ...r.notes, '', 'Timing', ...r.timing.map((n) => `    - ${n}`), ''];
  for (const row of r.rows) {
    out.push(`[${row.verdict}] ${row.check}`, `    ${row.value}`, `    ${row.goal}`, ...row.notes.map((n) => `    - ${n}`), '');
  }
  const meaning: Record<Verdict, string> = {
    GO: 'the hands follow the phones well enough. Next: Test B in the game.',
    BETWEEN: 'improve once, repeat once.',
    STOP: 'as built, this does not work well enough. Read the views in the first row before giving up (docs/motion-test.md). The fallback in the proposal is "Anna?" and one tap.',
    'TOO LITTLE DATA': 'record more before deciding.',
  };
  const front = r.numbers.byView.front, stops = r.rows.filter((x) => x.verdict === 'STOP' && ['found4', 'found8', 'bystander', 'contradicted'].includes(x.id));
  if (stops.length && stops.every((x) => x.notes.includes(CLOSE))) meaning.STOP = 'but close to the limit. Record more before giving up.';
  if (r.overall === 'STOP' && front.n >= MIN_VIEW_WINDOWS && front.hits / front.n >= 0.6 && stops.every((x) => x.id !== 'bystander' && x.id !== 'contradicted')) {
    meaning.STOP = 'too few phones are found, but seen from the front it works. Read the views in the first row and the 8 s row before giving up.';
  }
  out.push(`OVERALL (first four rows): ${r.overall}: ${meaning[r.overall]}`);
  out.push('Compass and detection speed are judged on their own rows.');
  return out.join('\n');
}
