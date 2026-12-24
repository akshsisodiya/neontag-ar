// Memory of one recording (issue #94): whole numbers in typed arrays, with fixed upper limits, written out as JSON text in
// pieces. No pictures and no colours come near this file: it is given body points only.

import { BODY_POINT_NAMES, BODY_POINTS, type Point } from '../../shared/motionMatch';
import {
  PERSON_HEAD,
  POINT_SCALE,
  RECORDING_FORMAT,
  RECORDING_VERSION,
  type CompassSource,
  type PhoneClass,
  type Recording,
  type Truth,
  type WireSample,
} from '../../shared/motionTest';

/** People × pictures. 8 people 20 times per second for 30 minutes fit; so does an hour with 4. */
export const MAX_PERSON_ROWS = 300_000;
export const MAX_RECORDING_MS = 90 * 60_000;
export const MAX_FRAMES = 200_000;
/** Body points are stored at most this often; the times of all pictures are kept. */
export const MAX_STORED_FPS = 20;
const MAX_MARKS = 5000;
const VALUES = BODY_POINTS.length * 4;

/** Growing list of rows with a fixed number of whole numbers each; chunks, so growing never copies. */
class Rows {
  length = 0;
  private readonly chunks: Int32Array[] = [];
  constructor(readonly width: number, private readonly perChunk = 2048) {}
  push(values: ArrayLike<number>): void {
    const i = this.length % this.perChunk;
    if (i === 0) this.chunks.push(new Int32Array(this.width * this.perChunk));
    this.chunks[this.chunks.length - 1].set(values, i * this.width);
    this.length++;
  }
  row(i: number): Int32Array {
    const o = (i % this.perChunk) * this.width;
    return this.chunks[Math.floor(i / this.perChunk)].subarray(o, o + this.width);
  }
}

/** The compass value that means "none" inside a row. */
const NO_COMPASS = -1;

interface Track {
  device: string;
  compass: CompassSource;
  rows: Rows;
  last: number;
  clock: [number, number, number][];
}

export interface RecorderInfo {
  build: string;
  model: string;
  delegate: string;
  detectMaxSize: number;
  device: string;
  phoneClass: PhoneClass;
  facing: string;
  fovLongDeg: number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
/** Room for body parts outside the picture. */
const LIMIT = 3 * POINT_SCALE;

export class Recorder {
  readonly start: number;
  end: 'recording' | 'stopped' | 'full' = 'recording';
  private durationMs = 0;
  private readonly frames = new Rows(3);
  private readonly people = new Rows(PERSON_HEAD + VALUES);
  private readonly scratch = new Int32Array(PERSON_HEAD + VALUES);
  private readonly film: Track;
  private readonly phones = new Map<number, Track>();
  private readonly video: [number, number, number][] = [];
  private readonly maxPeople: [number, number][] = [];
  private readonly truth: [number, number, Truth][] = [];
  private nextStore = -Infinity;

  /** `start`: server time. */
  constructor(start: number, private readonly info: RecorderInfo) {
    this.start = Math.round(start);
    this.film = { device: info.device, compass: 'none', rows: new Rows(5), last: -Infinity, clock: [] };
  }

  get rows(): number {
    return this.people.length;
  }
  get ms(): number {
    return this.durationMs;
  }
  /** Share of the memory limits that is used. */
  get fill(): number {
    return Math.max(this.people.length / MAX_PERSON_ROWS, this.frames.length / MAX_FRAMES, this.durationMs / MAX_RECORDING_MS);
  }

  stop(): void {
    if (this.end === 'recording') this.end = 'stopped';
  }

  setMaxPeople(serverTime: number, n: number): void {
    if (this.end === 'recording') this.maxPeople.push([Math.max(0, Math.round(serverTime - this.start)), n]);
  }

  /** One analysed picture. `people`: BlazePose points of everybody seen in it. */
  frame(serverTime: number, width: number, height: number, inferenceMs: number, people: readonly { id: number; landmarks: readonly Point[] }[]): void {
    if (this.end !== 'recording') return;
    const t = Math.round(serverTime - this.start);
    if (!Number.isFinite(t) || t < 0) return;
    this.durationMs = Math.max(this.durationMs, t);
    if (this.fill >= 1) {
      this.end = 'full';
      return;
    }
    const v = this.video[this.video.length - 1];
    if (!v || v[1] !== width || v[2] !== height) this.video.push([t, width, height]);
    const frame = this.frames.length;
    this.frames.push([t, Math.round(inferenceMs), people.length]);
    // Two of three pictures when detection runs at 30 per second, every one at 20 or less.
    const gap = 1000 / MAX_STORED_FPS;
    if (t < this.nextStore - gap * 0.35) return;
    this.nextStore = Math.max(t, this.nextStore + gap > t ? this.nextStore + gap : t + gap);
    const row = this.scratch;
    for (const p of people) {
      if (this.people.length >= MAX_PERSON_ROWS) break;
      row[0] = frame;
      row[1] = p.id;
      for (let k = 0; k < BODY_POINTS.length; k++) {
        const l = p.landmarks[BODY_POINTS[k]];
        const o = PERSON_HEAD + k * 4;
        row[o] = clamp(Math.round(l.x * POINT_SCALE), -LIMIT, LIMIT);
        row[o + 1] = clamp(Math.round(l.y * POINT_SCALE), -LIMIT, LIMIT);
        row[o + 2] = clamp(Math.round(l.z * POINT_SCALE), -LIMIT, LIMIT);
        row[o + 3] = clamp(Math.round(l.v * 100), 0, 100);
      }
      this.people.push(row);
    }
  }

  /** Movement of a player phone, or of the filming phone (slot null). */
  motion(slot: number | null, t0: number, s: readonly WireSample[], compass: CompassSource, clockErr: number, screen: number, device = ''): void {
    if (this.end !== 'recording') return;
    let p = slot === null ? this.film : this.phones.get(slot);
    if (!p) {
      p = { device, compass, rows: new Rows(5), last: -Infinity, clock: [] };
      this.phones.set(slot as number, p);
    }
    if (compass !== 'none') p.compass = compass;
    for (const r of s) {
      const t = t0 + r[0] - this.start;
      if (t < 0 || t <= p.last) continue;
      p.last = t;
      p.rows.push([t, r[1], r[2], r[3], r[4] ?? NO_COMPASS]);
    }
    const c = p.clock[p.clock.length - 1];
    if (p.clock.length < 2000 && (!c || c[1] !== clockErr || c[2] !== screen)) p.clock.push([Math.max(0, t0 - this.start), clockErr, screen]);
  }

  mark(serverTime: number, track: number, who: Truth): void {
    if (this.end === 'recording' && this.truth.length < MAX_MARKS) this.truth.push([Math.max(0, Math.round(serverTime - this.start)), track, who]);
  }

  /** The file as pieces of text, for a Blob. `pause` is awaited between pieces so the page stays responsive. */
  async write(pause: () => Promise<void> = () => Promise.resolve()): Promise<string[]> {
    const parts: string[] = [];
    const list = async (rows: Rows, item: (r: Int32Array) => string): Promise<void> => {
      parts.push('[');
      for (let i = 0; i < rows.length; i += 2000) {
        const out: string[] = [];
        for (let k = i; k < Math.min(rows.length, i + 2000); k++) out.push(item(rows.row(k)));
        parts.push((i ? ',\n' : '') + out.join(',\n'));
        await pause();
      }
      parts.push(']');
    };
    const sample = (r: Int32Array): string => `[${r[0]},${r[1]},${r[2]},${r[3]},${r[4] === NO_COMPASS ? 'null' : r[4]}]`;
    const { build, model, delegate, detectMaxSize, phoneClass, facing, fovLongDeg } = this.info;
    const head: Partial<Recording> = {
      format: RECORDING_FORMAT,
      version: RECORDING_VERSION,
      app: { build, model, delegate, detectMaxSize },
      start: this.start,
      durationMs: this.durationMs,
      end: this.end,
      points: BODY_POINT_NAMES,
      truth: this.truth,
    };
    parts.push(JSON.stringify(head).slice(0, -1));
    const film = { device: this.film.device, phoneClass, facing, fovLongDeg, video: this.video, maxPeople: this.maxPeople, clock: this.film.clock, compass: this.film.compass };
    parts.push(`,\n"film":${JSON.stringify(film).slice(0, -1)},"samples":`);
    await list(this.film.rows, sample);
    parts.push('},\n"phones":[');
    let first = true;
    for (const [slot, p] of [...this.phones].sort((a, b) => a[0] - b[0])) {
      parts.push(`${first ? '' : ',\n'}${JSON.stringify({ slot, device: p.device, compass: p.compass, clock: p.clock }).slice(0, -1)},"samples":`);
      await list(p.rows, sample);
      parts.push('}');
      first = false;
    }
    parts.push('],\n"frames":{');
    for (const [k, name] of ['t', 'ms', 'n'].entries()) {
      parts.push(`${k ? ',' : ''}"${name}":`);
      await list(this.frames, (r) => String(r[k]));
    }
    parts.push('},\n"people":');
    await list(this.people, (r) => `[${r.join(',')}]`);
    parts.push('}\n');
    return parts;
  }
}
