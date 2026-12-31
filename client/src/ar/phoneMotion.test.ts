import { describe, expect, it } from 'vitest';
import type { MotionSensorApi, MotionState } from '../types';
import { quat, quatFromEuler, type Quat } from './devicePose';
import { wrapDegrees } from '../../../shared/motionMatch';
import { fromWire } from '../../../shared/motionWire';
import { ClockSync } from './clockSync';
import { Batcher, HealthCheck, PhoneMotion, toWire, type MotionReading, type OrientationReading } from './phoneMotion';

/** Upright phone in landscape: gamma ±90 is "camera at the horizon". `alpha` turns it. */
class FakeSensor {
  state: MotionState = 'active';
  angle = 90;
  e: [number, number, number] | null = [0, 0, -80];
  screenAngle(): number {
    return this.angle;
  }
  readPose(_t: number, out: Quat): boolean {
    if (!this.e) return false;
    quatFromEuler(this.e[0], this.e[1], this.e[2], out);
    return true;
  }
}
const make = () => {
  const s = new FakeSensor();
  let now = 1000;
  const m = new PhoneMotion(s as unknown as MotionSensorApi, () => now);
  return { s, m, tick: (ms: number) => (now += ms) };
};
const read = (m: PhoneMotion): MotionReading => m.read(0) as MotionReading;
const diff = (a: number, b: number): number => wrapDegrees(a - b);
const e = (alpha: number, beta: number, gamma: number, more: Partial<OrientationReading> = {}): OrientationReading => ({ alpha, beta, gamma, ...more });

describe('PhoneMotion', () => {
  it('turns by as much as the phone, clockwise positive, in both landscape directions and across the horizon', () => {
    for (const [angle, gamma] of [[90, -80], [270, 80]]) {
      const { s, m } = make();
      s.angle = angle;
      s.e = [10, 0, gamma];
      const a = read(m);
      s.e = [350, 0, gamma];
      const b = read(m);
      expect(diff(b.yaw, a.yaw)).toBeCloseTo(20, 1);
      expect(a.pitch).toBeCloseTo(b.pitch, 1);
      expect(Math.abs(a.roll)).toBeLessThan(1);
      // Browser angles jump when the camera passes the horizon: alpha + 180 and gamma changes sign. The turn does not.
      s.e = [10, 0, Math.sign(gamma) * 89.9];
      const before = read(m);
      s.e = [190, 180, -Math.sign(gamma) * 89.9];
      const after = read(m);
      expect(Math.abs(diff(after.yaw, before.yaw))).toBeLessThan(1);
      expect(Math.abs(after.pitch - before.pitch)).toBeLessThan(1);
    }
  });

  it('takes the compass from a second rotation as it does from the browser event, compared at the time it was measured', () => {
    const { s, m } = make();
    s.e = [40, 5, -80];
    m.handle(e(10, 5, -80), true);
    const browser = read(m).heading as number;
    const other = make();
    let send: (q: Quat, at: number) => void = () => undefined;
    let stopped = false;
    const times: number[] = [];
    other.s.e = [40, 5, -80];
    const readPose = other.s.readPose.bind(other.s);
    other.s.readPose = (t, out) => (times.push(t), readPose(t, out));
    const stop = other.m.listen({ onAbsolute: (cb) => ((send = cb), () => (stopped = true)) });
    send(quatFromEuler(10, 5, -80, quat()), 777);
    expect([other.m.source, times]).toEqual(['absolute', [777]]);
    expect(diff(read(other.m).heading as number, browser)).toBeCloseTo(0, 6);
    stop();
    expect(stopped).toBe(true);
  });

  it('has no compass until one is heard', () => {
    const { m } = make();
    expect(read(m).heading).toBeNull();
    expect(m.source).toBe('none');
  });

  it('Android: takes north from the absolute rotation', () => {
    const { s, m, tick } = make();
    s.e = [100, 0, -80];
    for (let i = 0; i < 20; i++) {
      tick(50);
      m.handle(e(30, 0, -80), true); // the same position, told against north
    }
    expect(m.source).toBe('absolute');
    const r = read(m);
    const north = make();
    north.s.e = [30, 0, -80];
    expect(diff(r.heading ?? NaN, read(north.m).yaw)).toBeCloseTo(0, 1);
    // The heading then follows the turn, not the (slow, noisy) compass.
    s.e = [90, 0, -80];
    expect(diff(read(m).heading ?? NaN, r.heading ?? NaN)).toBeCloseTo(10, 1);
  });

  it('iPhone: the compass tells the direction of the top edge, 90 degrees beside the camera in landscape', () => {
    for (const [angle, gamma, side] of [[90, -88, 90], [270, 88, -90]]) {
      const { s, m, tick } = make();
      s.angle = angle;
      s.e = [40, 0, gamma];
      tick(50);
      m.handle(e(40, 0, gamma, { webkitCompassHeading: 200, webkitCompassAccuracy: 10 }), false);
      expect(m.source).toBe('ios');
      expect(diff(read(m).heading ?? NaN, 200 + side)).toBeCloseTo(0, 0);
    }
  });

  it('iPhone: ignores the compass when it is not calibrated or the top edge points up', () => {
    const { s, m } = make();
    m.handle(e(0, 0, -80, { webkitCompassHeading: 10, webkitCompassAccuracy: -1 }), false);
    s.e = [0, 90, 0];
    m.handle(e(0, 90, 0, { webkitCompassHeading: 10, webkitCompassAccuracy: 5 }), false);
    expect(m.source).toBe('none');
  });

  it('averages the compass across north', () => {
    const { s, m, tick } = make();
    s.e = [0, 0, -80];
    for (let i = 0; i < 200; i++) {
      tick(50);
      m.handle(e(i % 2 ? 3 : 357, 0, -80), true);
    }
    expect(Math.abs(diff(read(m).heading ?? NaN, read(m).yaw))).toBeLessThan(1);
  });

  it('gives nothing while the sensor gives nothing', () => {
    const { s, m } = make();
    s.e = null;
    expect(m.read(0)).toBeNull();
  });
});

describe('Batcher', () => {
  it('packs readings into whole tenths and back', () => {
    const b = new Batcher();
    b.add(1000.4, { yaw: -10.04, pitch: 5.55, roll: 190, heading: 359.99 });
    b.add(1060.4, { yaw: 725, pitch: -5, roll: 0, heading: null });
    b.add(1050, { yaw: 0, pitch: 0, roll: 0, heading: null }); // clock stepped back
    b.add(NaN, { yaw: 0, pitch: 0, roll: 0, heading: null });
    const out = b.take();
    expect(out).toEqual({ t0: 1000, s: [[0, 3500, 56, -1700, 0], [60, 50, -50, 0, null]] });
    expect(b.take()).toBeNull();
    expect(fromWire(1000, [60, 50, -50, 0, null])).toEqual({ t: 1060, yaw: 5, pitch: -5, roll: 0, heading: null });
    expect(toWire(1, { yaw: 359.99, pitch: 0, roll: 0, heading: null })[1]).toBe(0);
  });
});

describe('HealthCheck', () => {
  it('tells apart: waiting, fine, refused, nothing, stuck', () => {
    const h = new HealthCheck();
    const r = (yaw: number): MotionReading => ({ yaw, pitch: 0, roll: 0, heading: null });
    expect(h.update('pending', null, 0)).toBe('waiting');
    expect(h.update('denied', null, 0)).toBe('denied');
    expect(h.update('unavailable', null, 0)).toBe('nothing');
    expect(h.update('active', r(1), 0)).toBe('ok');
    expect(h.update('active', r(1), 6000)).toBe('frozen');
    expect(h.update('active', r(1.1), 6100)).toBe('ok');
    // A filming phone may stand on a tripod.
    const tripod = new HealthCheck(true);
    expect([0, 6000, 600_000].map((t) => tripod.update('active', r(1), t))).toEqual(['ok', 'ok', 'ok']);
    expect(tripod.update('unavailable', null, 600_100)).toBe('nothing');
  });
});

describe('ClockSync', () => {
  it('trusts the quickest exchange and says how wrong it can be', () => {
    const c = new ClockSync();
    expect(c.toServer(0)).toBeNaN();
    c.add(100, 5000 + 100 + 180, 300); // slow: 180 ms there, 20 ms back
    c.add(400, 5000 + 400 + 12, 420);
    c.add(500, 5000 + 500 + 80, 600);
    expect(c.ready).toBe(true);
    expect(Math.abs(c.toServer(1000) - 6000)).toBeLessThanOrEqual(c.errorMs);
    expect(c.errorMs).toBe(11);
    c.add(5, NaN, 6);
    c.add(5, 1, 4);
    expect(c.errorMs).toBe(11);
    c.reset();
    expect(c.ready).toBe(false);
  });
});
