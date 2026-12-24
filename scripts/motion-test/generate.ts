// Made-up recordings with known truth, to check the evaluation (issue #94). NOT a prediction of what real phones will show.
//
// On purpose this does not use the comparison's formulas: people are skeletons in a 3D room that walk, look around and hold
// a phone at an arm's length that changes; a pinhole camera that shakes, pans and walks takes pictures late and sometimes not
// at all; body points get slow and fast errors, hidden hands are invented at a wrong place, the depth is squeezed; phones have
// wrong clocks, drifting turns and biased compasses. Every size below is an ESTIMATE.
//
// `hands` says how the players hold the phone:
//  'follow'      as hoped: body and arms go where the phone points, a part of the turn comes from the wrists alone;
//  'independent' the null case: hands and body move just as much, but have nothing to do with the phone's readings;
//  'wrists'      the phone turns only in the wrists, hands and body stay almost where they are.

import { BODY_POINT_NAMES } from '../../shared/motionMatch';
import { POINT_SCALE, RECORDING_FORMAT, RECORDING_VERSION, type PhoneClass, type Recording, type RecordedPhone, type Truth } from '../../shared/motionTest';

export interface GenerateOptions {
  seed: number;
  minutes: number;
  hands: 'follow' | 'independent' | 'wrists';
  players?: number;
  bystanders?: number;
  /** Pictures analysed per second. */
  fps?: number;
  /** Multiplies the errors of the body points. */
  noise?: number;
  /** Constant error of all compasses against the camera's (degrees), for example a wrong axis on one system. */
  compassError?: number;
  phoneClass?: PhoneClass;
}

type V = [number, number, number];
const D = Math.PI / 180;
const add = (a: V, b: V, k = 1): V => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub = (a: V, b: V): V => add(a, b, -1);
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Unit vector for a compass direction and an elevation (radians): x = east, y = north, z = up. */
const dir = (az: number, el = 0): V => [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el)];
const wrap = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

function random(seed: number): { u: (a?: number, b?: number) => number; g: () => number; chance: (p: number) => boolean } {
  let s = seed >>> 0;
  const next = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { u: (a = 0, b = 1) => a + (b - a) * next(), g: () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()), chance: (p) => next() < p };
}
type Rand = ReturnType<typeof random>;

/** Slowly wandering error with standard deviation 1. */
class Wander {
  private x: number;
  constructor(private readonly r: Rand, private readonly tau: number) {
    this.x = r.g();
  }
  step(dt: number): number {
    const a = Math.exp(-dt / this.tau);
    this.x = a * this.x + Math.sqrt(1 - a * a) * this.r.g();
    return this.x;
  }
}

/** Where somebody with a phone looks: rests, sweeps to a new direction, small corrections, sometimes a dip or a raise. */
class Gaze {
  az: number;
  el = -0.05;
  private from = { az: 0, el: 0 };
  private to = { az: 0, el: 0 };
  private began = 0;
  private takes = 1;
  private until = 0;
  private readonly a: Wander;
  private readonly b: Wander;
  constructor(private readonly r: Rand, private readonly calm: number, private readonly targets: () => number) {
    this.az = r.u(-Math.PI, Math.PI);
    this.to = { az: this.az, el: -0.05 };
    this.a = new Wander(r, 0.5);
    this.b = new Wander(r, 0.4);
  }
  step(t: number, dt: number): void {
    if (t >= this.until) {
      this.from = { ...this.to };
      const kind = this.r.u();
      if (kind > this.calm) this.to = { az: this.from.az + wrap(this.targets() - this.from.az), el: this.r.u(-0.25, 0.2) };
      if (kind > 0.93) this.to.el = this.r.chance(0.5) ? -0.8 : 0.6;
      this.began = t;
      this.takes = this.r.u(0.35, 0.9);
      this.until = t + this.takes + this.r.u(0.3, 3.5);
    }
    const p = Math.min(1, (t - this.began) / this.takes);
    const k = p * p * (3 - 2 * p);
    this.az = this.from.az + (this.to.az - this.from.az) * k + 0.05 * this.a.step(dt);
    this.el = this.from.el + (this.to.el - this.from.el) * k + 0.035 * this.b.step(dt);
  }
}

type Kind = 'player' | 'stroll' | 'stand' | 'film' | 'talk';

class Person {
  pos: V;
  private goal: V;
  private pace = 0;
  private restUntil = 0;
  body: number;
  private hips: number;
  private readonly height: number;
  private readonly width: number;
  private readonly torso: number;
  private readonly twist: number;
  private readonly reach: Wander;
  private readonly loose: Wander;
  private readonly swing: Wander[];
  private phase: number;
  readonly gaze: Gaze;
  /** What the hands follow; the same as `gaze` unless the null case is made. */
  private readonly handGaze: Gaze;
  points: V[] = [];

  constructor(private readonly r: Rand, readonly kind: Kind, private readonly hands: GenerateOptions['hands'], targets: () => number) {
    this.pos = this.spot();
    this.goal = this.spot();
    const calm = kind === 'film' ? 0.35 : 0.2;
    this.gaze = new Gaze(r, calm, targets);
    this.handGaze = kind === 'player' && hands === 'independent' ? new Gaze(r, calm, targets) : this.gaze;
    this.body = this.hips = this.handGaze.az;
    this.height = r.u(1.32, 1.55); // shoulders
    this.width = r.u(0.34, 0.42);
    this.torso = r.u(0.46, 0.55);
    this.twist = hands === 'wrists' && kind === 'player' ? 0.95 : r.u(0, 0.4);
    this.reach = new Wander(r, 2);
    this.loose = new Wander(r, 1.2);
    this.swing = Array.from({ length: 6 }, () => new Wander(r, kind === 'talk' ? 0.35 : 1.5));
    this.phase = r.u(0, 6.28);
  }

  private spot(): V {
    const a = this.r.u(-0.42, 0.42), d = this.r.u(3, 9);
    return [Math.sin(a) * d, Math.cos(a) * d, 0];
  }

  step(t: number, dt: number): void {
    const walks = this.kind === 'stroll' || this.kind === 'player';
    const to = sub(this.goal, this.pos), far = Math.hypot(to[0], to[1]);
    if (t > this.restUntil && (far < 0.3 || this.r.chance(dt / 12))) {
      this.goal = this.spot();
      if (this.r.chance(0.4)) this.restUntil = t + this.r.u(2, 8);
    }
    const want = walks && t > this.restUntil && far > 0.3 ? (this.kind === 'player' ? 0.7 : 1.1) : 0;
    this.pace += (want - this.pace) * Math.min(1, dt * 3);
    if (far > 0.05) this.pos = add(this.pos, [to[0] / far, to[1] / far, 0], this.pace * dt);
    this.phase += 2 * Math.PI * 0.95 * dt * (this.pace > 0.15 ? 1 : 0);

    this.gaze.step(t, dt);
    if (this.handGaze !== this.gaze) this.handGaze.step(t, dt);
    const holds = this.kind === 'player' || this.kind === 'film';
    const looks = holds ? this.handGaze.az : this.kind === 'stroll' && this.pace > 0.2 ? Math.atan2(to[0], to[1]) : this.gaze.az;
    if (!(this.hands === 'wrists' && this.kind === 'player')) this.body += wrap(looks - this.body) * Math.min(1, dt / (holds ? 0.22 : 0.6));
    const chest = this.body + 0.15 * this.loose.step(dt);
    this.hips += wrap(chest - this.hips) * Math.min(1, dt / 0.3);

    const bob = 0.02 * Math.cos(2 * this.phase) * Math.min(1, this.pace);
    const mid = add(this.pos, [0, 0, this.height + bob]);
    const side = dir(chest + Math.PI / 2), ahead = dir(chest);
    const ls = add(mid, side, -this.width / 2), rs = add(mid, side, this.width / 2);
    const hip = add(mid, [0, 0, -this.torso]), hipSide = dir(this.hips + Math.PI / 2);
    const lh = add(hip, hipSide, -0.13), rh = add(hip, hipSide, 0.13);
    const eye = add(mid, add([0, 0, 0.22], ahead, 0.08));
    const w = this.swing.map((s) => s.step(dt));
    let lw: V, rw: V;
    if (holds) {
      const g = this.handGaze, k = 1 - this.twist;
      const az = chest + wrap(g.az - chest) * k, el = -0.15 + (g.el + 0.15) * k;
      const reach = 0.42 + 0.05 * this.reach.step(dt);
      const phone = add(add(eye, dir(az, el), reach), [0, 0, -0.1]);
      const along = dir(g.az + Math.PI / 2);
      lw = add(add(phone, along, -0.08), [0, 0, 0.015 * w[0]]);
      rw = add(add(phone, along, 0.08), [0, 0, 0.015 * w[1]]);
    } else {
      const amp = this.kind === 'talk' ? 0.16 : 0.03, up = this.kind === 'talk' ? -0.3 : -0.52;
      const s = 0.2 * Math.sin(this.phase) * Math.min(1, this.pace);
      lw = add(add(add(ls, side, -0.05 + amp * w[0]), ahead, 0.08 + s + amp * w[1]), [0, 0, up + amp * w[2]]);
      rw = add(add(add(rs, side, 0.05 + amp * w[3]), ahead, 0.08 - s + amp * w[4]), [0, 0, up + amp * w[5]]);
    }
    const elbow = (a: V, b: V, out: number): V => add(add([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], side, out), [0, 0, -0.1]);
    const nose = add(eye, ahead, 0.04);
    this.points = [nose, add(eye, side, -0.08), add(eye, side, 0.08), ls, rs, elbow(ls, lw, -0.08), elbow(rs, rw, 0.08), lw, rw, lh, rh];
  }
}

const L_WRIST = 7, R_WRIST = 8;
const W = 1280, H = 720;
/** The real angle of view; the page assumes another one. */
const FOV = 65;
const ASSUMED_FOV = 68;
const TICK = 0.02;

export function generate(o: GenerateOptions): Recording {
  const r = random(o.seed);
  const fps = o.fps ?? 15, noise = o.noise ?? 1;
  const people: Person[] = [];
  const at = (): number => {
    // Look at the filming person half of the time, else at somebody else or anywhere.
    const who = r.u();
    return who < 0.5 ? Math.PI + r.g() * 0.3 : r.u(-Math.PI, Math.PI);
  };
  for (let i = 0; i < (o.players ?? 3); i++) people.push(new Person(r, 'player', o.hands, at));
  const kinds: Kind[] = ['stroll', 'stand', 'film', 'talk'];
  for (let i = 0; i < (o.bystanders ?? 4); i++) people.push(new Person(r, kinds[i % kinds.length], o.hands, at));

  // Filming phone.
  const cam = { pos: [0, 0, 1.45] as V, az: 0, el: -0.03, roll: 0 };
  const cw = [0.4, 0.4, 0.6, 5, 5, 3].map((tau) => new Wander(r, tau));
  const f = W / 2 / Math.tan((FOV * D) / 2);

  const compass = (extra: number) => {
    const fixed = r.g() * 10 + extra, slow = new Wander(r, 20);
    return (az: number): number => az / D + fixed + 7 * slow.step(0.06);
  };
  const zero = people.map(() => r.u(0, 360)), drift = people.map(() => (r.g() * 0.6) / 60);
  const clockOff = people.map(() => r.g() * 12), north = people.map(() => compass(o.compassError ?? 0));
  const camNorth = compass(0), camZero = r.u(0, 360);
  const phones: RecordedPhone[] = [];
  people.forEach((p, i) => {
    if (p.kind === 'player') phones.push({ slot: i, device: 'made up', compass: 'absolute', samples: [], clock: [[0, 15, 90]] });
  });
  const film: Recording['film'] = {
    device: 'made up', phoneClass: o.phoneClass ?? 'cheap-android', facing: 'environment', fovLongDeg: ASSUMED_FOV,
    video: [[0, W, H]], maxPeople: [[0, 8]], samples: [], clock: [[0, 12, 90]], compass: 'absolute',
  };
  const frames: Recording['frames'] = { t: [], ms: [], n: [] };
  const rows: number[][] = [];
  const truth: Recording['truth'] = [];

  const slow = people.map(() => Array.from({ length: 33 }, () => new Wander(r, 0.15)));
  const hidden = people.map(() => [new Wander(r, 0.5), new Wander(r, 0.5)]);
  const track = people.map(() => ({ id: 0, last: -9 }));
  let nextId = 1;
  const marks: { at: number; id: number; who: Truth }[] = [];
  let nextPicture = 0;
  const late: { due: number; make: () => void }[] = [];
  const angle = (deg: number): number => ((Math.round(deg * 10) % 3600) + 3600) % 3600;
  let nextSample = 0;

  const total = o.minutes * 60;
  for (let t = 0; t < total; t += TICK) {
    for (const p of people) p.step(t, TICK);
    const c = cw.map((x) => x.step(TICK));
    cam.az = 0.22 * c[3] + 0.02 * c[0];
    cam.el = -0.03 + 0.04 * c[4] + 0.015 * c[1];
    cam.roll = 0.02 * c[5] + 0.012 * c[2];
    cam.pos = [0.5 * c[3], 0.4 * c[4], 1.45 + 0.02 * c[1]];

    if (t >= nextSample) {
      nextSample += 0.06;
      people.forEach((p, i) => {
        const h = north[i](p.gaze.az);
        if (p.kind !== 'player' || r.chance(0.004)) return;
        const ms = Math.round(t * 1000 + 15 + clockOff[i]);
        const list = phones[i].samples;
        if (ms < 0 || (list.length && ms <= list[list.length - 1][0])) return;
        list.push([ms, angle(p.gaze.az / D + zero[i] + drift[i] * t + 0.2 * r.g()), Math.round((p.gaze.el / D + 0.2 * r.g()) * 10), 0, angle(h)]);
      });
      film.samples.push([Math.round(t * 1000 + 15), angle(cam.az / D + camZero), Math.round((cam.el / D) * 10), Math.round((cam.roll / D) * 10), angle(camNorth(cam.az))]);
    }

    if (t >= nextPicture) {
      nextPicture = t + Math.max(TICK, (1 / fps) * (1 + 0.25 * r.g()) + (r.chance(0.01) ? 0.3 : 0));
      const fwd = dir(cam.az, cam.el), right0 = dir(cam.az + Math.PI / 2);
      const up0: V = [right0[1] * fwd[2] - right0[2] * fwd[1], right0[2] * fwd[0] - right0[0] * fwd[2], right0[0] * fwd[1] - right0[1] * fwd[0]];
      const cr = Math.cos(cam.roll), sr = Math.sin(cam.roll);
      const right = add([right0[0] * cr, right0[1] * cr, right0[2] * cr], up0, sr);
      const up = add([up0[0] * cr, up0[1] * cr, up0[2] * cr], right0, -sr);
      const seen: { i: number; depth: number; x: number; row: number[] }[] = [];
      people.forEach((p, i) => {
        const depth = dot(sub(p.points[3], cam.pos), fwd);
        if (depth < 1) return;
        const away = Math.abs(wrap(p.body - Math.atan2(cam.pos[0] - p.pos[0], cam.pos[1] - p.pos[1]))) / D;
        const row: number[] = [];
        let x0 = 0;
        const err = noise * Math.hypot(0.011, 0.0022 * depth);
        p.points.forEach((q0, k) => {
          let q = q0, v = 0.92 + 0.05 * r.g();
          if (k === L_WRIST || k === R_WRIST) {
            const far = (k === L_WRIST) === wrap(p.body - Math.atan2(cam.pos[0] - p.pos[0], cam.pos[1] - p.pos[1])) < 0;
            const h = away + 25 * hidden[i][k - L_WRIST].step(1 / fps);
            if (h > 115 || (far && h > 70)) {
              // Not visible: the detector invents a place near the belly, and mostly says so.
              q = add(p.points[3], sub(p.points[10], p.points[3]), 0.6);
              v = r.chance(0.8) ? 0.25 + 0.1 * r.g() : 0.6;
            }
          }
          const d = sub(q, cam.pos);
          const z = Math.max(0.3, dot(d, fwd));
          const s = slow[i];
          const jump = r.chance(0.006) ? 0.15 * r.g() : 0;
          const ex = err * (0.9 * s[k * 3].step(1 / fps) + 0.45 * r.g()) + jump;
          const ey = err * (0.9 * s[k * 3 + 1].step(1 / fps) + 0.45 * r.g()) + jump;
          const px = (f * (dot(d, right) + ex)) / z / W + 0.5, py = 0.5 - (f * (dot(d, up) + ey)) / z / H;
          // Depth relative to the hips, too flat and noisy.
          const pz = ((0.7 * (z - depth) + 0.06 * s[k * 3 + 2].step(1 / fps)) * f) / depth / W;
          if (k === 3) x0 = px;
          row.push(Math.round(px * POINT_SCALE), Math.round(py * POINT_SCALE), Math.round(pz * POINT_SCALE), Math.round(100 * Math.min(1, Math.max(0, v))));
        });
        seen.push({ i, depth, x: x0, row });
      });
      seen.sort((a, b) => a.depth - b.depth);
      const found: typeof seen = [];
      for (const s of seen) {
        if (s.x < 0.03 || s.x > 0.97) continue;
        if (found.some((q) => Math.abs(q.x - s.x) < 0.24 / q.depth)) continue; // behind somebody
        if (found.length >= 8 || r.chance(0.02 + 0.004 * s.depth)) continue;
        found.push(s);
      }
      const stamp = t + 0.09 + 0.01 * r.g();
      const ids = found.map((s) => {
        const k = track[s.i];
        if (t - k.last > 0.45) {
          k.id = nextId++;
          // The operator needs a moment to tap the new line.
          marks.push({ at: stamp + r.u(1, 4), id: k.id, who: people[s.i].kind === 'player' ? s.i : 'bystander' });
        }
        k.last = t;
        return k.id;
      });
      late.push({
        due: stamp,
        make: () => {
          const ms = Math.round(stamp * 1000);
          if (frames.t.length && ms <= frames.t[frames.t.length - 1]) return;
          frames.t.push(ms);
          frames.ms.push(Math.round(900 / fps));
          frames.n.push(found.length);
          found.forEach((s, j) => rows.push([frames.t.length - 1, ids[j], ...s.row]));
        },
      });
    }
    while (late.length && late[0].due <= t) late.shift()?.make();
  }
  for (const m of marks.sort((a, b) => a.at - b.at)) if (m.at < total) truth.push([Math.round(m.at * 1000), m.id, m.who]);
  return {
    format: RECORDING_FORMAT, version: RECORDING_VERSION,
    app: { build: 'made up', model: 'none', delegate: 'none', detectMaxSize: 640 },
    start: 1_800_000_000_000 + o.seed * 3_600_000, durationMs: total * 1000, end: 'stopped',
    film, phones, frames, points: BODY_POINT_NAMES, people: rows, truth,
  };
}
