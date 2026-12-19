import { describe, expect, it } from 'vitest';
import { quat, quatFromEuler } from './devicePose';
import { MIN_SAMPLES, MotionSensor, NO_EVENTS_MS, STALL_MS, type MotionSample, type OrientationSample } from './MotionSensor';

class FakeTarget {
  readonly listeners = new Map<string, Set<(e: Event) => void>>();
  addEventListener(type: string, cb: (e: Event) => void): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(cb);
  }
  removeEventListener(type: string, cb: (e: Event) => void): void {
    this.listeners.get(type)?.delete(cb);
  }
  count(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
  fire(type: string, e: OrientationSample | MotionSample): void {
    for (const cb of this.listeners.get(type) ?? []) cb(e as unknown as Event);
  }
}

function setup(requestPermission?: (() => Promise<string>) | null) {
  let t = 1000;
  const target = new FakeTarget();
  let angle = 0;
  const sensor = new MotionSensor({ target, requestPermission, now: () => t, screenAngle: () => angle });
  return {
    sensor,
    target,
    advance: (ms: number) => {
      t += ms;
    },
    setAngle: (a: number) => {
      angle = a;
    },
    /** One devicemotion event with data (the heartbeat). */
    beat: () => target.fire('devicemotion', { rotationRate: { alpha: 0, beta: 0, gamma: 0 }, accelerationIncludingGravity: { x: 0, y: 9.8, z: 0 } }),
    /** n valid events, `gap` ms apart. */
    events: (n: number, gap = 16, type = 'deviceorientation', alpha: number | null = 10) => {
      for (let i = 0; i < n; i++) {
        t += gap;
        target.fire(type, { alpha, beta: 90, gamma: 0 });
      }
    },
  };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('MotionSensor', () => {
  it('without a permission API: starts listening and becomes active after a few valid events', async () => {
    const s = setup();
    expect(s.sensor.state).toBe('idle');
    expect(s.sensor.permission).toBe('not_needed');
    expect(s.sensor.needsGesture).toBe(false);
    expect(await s.sensor.request()).toBe('pending');
    s.events(MIN_SAMPLES - 1);
    expect(s.sensor.state).toBe('pending');
    s.events(1);
    expect(s.sensor.state).toBe('active');
    const q = quat();
    expect(s.sensor.readPose(Infinity, q)).toBe(true);
    const ref = quatFromEuler(10, 90, 0, quat());
    expect(Math.abs(q.x * ref.x + q.y * ref.y + q.z * ref.z + q.w * ref.w)).toBeCloseTo(1, 9);
  });

  it('iOS granted: requestPermission is called synchronously inside request()', async () => {
    let calls = 0;
    const s = setup(() => {
      calls++;
      return Promise.resolve('granted');
    });
    expect(s.sensor.needsGesture).toBe(true);
    const p = s.sensor.request();
    expect(calls).toBe(1); // before any await
    expect(s.sensor.state).toBe('pending');
    await p;
    expect(s.sensor.permission).toBe('granted');
    expect(s.sensor.needsGesture).toBe(false);
    s.events(5);
    expect(s.sensor.state).toBe('active');
  });

  it('iOS denied: state denied (fallback), but events that still arrive win', async () => {
    const s = setup(() => Promise.resolve('denied'));
    expect(await s.sensor.request()).toBe('denied');
    s.advance(NO_EVENTS_MS * 2);
    expect(s.sensor.state).toBe('denied');
    s.events(MIN_SAMPLES);
    expect(s.sensor.state).toBe('active');
  });

  it('a thrown request (no user gesture) still needs a tap; a later tap can grant', async () => {
    let answer: () => Promise<string> = () => Promise.reject(Object.assign(new Error('needs gesture'), { name: 'NotAllowedError' }));
    const s = setup(() => answer());
    await s.sensor.request();
    expect(s.sensor.permission).toBe('error');
    expect(s.sensor.needsGesture).toBe(true);
    s.advance(NO_EVENTS_MS + 1);
    expect(s.sensor.state).toBe('unavailable');
    answer = () => Promise.resolve('granted');
    await s.sensor.request();
    expect(s.sensor.needsGesture).toBe(false);
    s.events(4);
    expect(s.sensor.state).toBe('active');
  });

  it("desktop Chromium: 'prompt' and one all-null event mean unavailable after the timeout", async () => {
    const s = setup(() => Promise.resolve('prompt'));
    await s.sensor.request();
    expect(s.sensor.permission).toBe('prompt');
    s.target.fire('deviceorientation', { alpha: null, beta: null, gamma: null });
    expect(s.sensor.state).toBe('pending');
    s.advance(NO_EVENTS_MS + 1);
    expect(s.sensor.state).toBe('unavailable');
    expect(s.sensor.readPose(0, quat())).toBe(false);
    // A late valid stream promotes it to active.
    s.events(MIN_SAMPLES);
    expect(s.sensor.state).toBe('active');
  });

  it('a stalled stream (no orientation and no devicemotion heartbeat) falls back, and recovers when events flow again', () => {
    const s = setup();
    s.sensor.start();
    s.events(5);
    s.beat();
    expect(s.sensor.state).toBe('active');
    s.advance(STALL_MS + 1);
    expect(s.sensor.state).toBe('unavailable');
    s.events(1);
    expect(s.sensor.state).toBe('active');
  });

  it('a phone at rest: orientation sent only on change, devicemotion keeps beating → stays active for 3 s', () => {
    const s = setup();
    s.sensor.start();
    s.events(5);
    for (let i = 0; i < 180; i++) {
      s.advance(16);
      s.beat();
      expect(s.sensor.state).toBe('active');
    }
  });

  it('a phone at rest without any devicemotion heartbeat keeps the last pose (no fallback after 3 s of silence)', () => {
    const s = setup();
    s.sensor.start();
    s.events(5);
    s.advance(3000);
    expect(s.sensor.state).toBe('active');
    const q = quat();
    expect(s.sensor.readPose(Infinity, q)).toBe(true);
  });

  it('devicemotion events without data are not a heartbeat; clearSamples() forgets the heartbeat', () => {
    const s = setup();
    s.sensor.start();
    s.events(5);
    s.target.fire('devicemotion', { rotationRate: null, accelerationIncludingGravity: { x: null, y: null, z: null } });
    s.advance(3000);
    expect(s.sensor.state).toBe('active'); // still no heartbeat → last pose kept
    s.beat();
    s.advance(STALL_MS + 1);
    expect(s.sensor.state).toBe('unavailable');
    s.sensor.clearSamples();
    s.events(MIN_SAMPLES);
    s.advance(3000);
    expect(s.sensor.state).toBe('active');
  });

  it('relative events without α switch to the absolute stream', () => {
    const s = setup();
    s.sensor.start();
    s.events(1, 16, 'deviceorientation', null);
    s.events(1, 16, 'deviceorientationabsolute', 50);
    s.events(1, 16, 'deviceorientationabsolute', 51);
    s.events(1, 16, 'deviceorientationabsolute', 52);
    expect(s.sensor.state).toBe('active');
    // Relative events (with α) are ignored from then on.
    s.events(3, 16, 'deviceorientation', 0);
    const q = quat();
    s.sensor.readPose(Infinity, q);
    const ref = quatFromEuler(52, 90, 0, quat());
    expect(Math.abs(q.x * ref.x + q.y * ref.y + q.z * ref.z + q.w * ref.w)).toBeCloseTo(1, 9);
  });

  it('absolute events are ignored while the relative stream has α', () => {
    const s = setup();
    s.sensor.start();
    s.events(4, 16, 'deviceorientation', 10);
    s.events(4, 16, 'deviceorientationabsolute', 200);
    const q = quat();
    s.sensor.readPose(Infinity, q);
    const ref = quatFromEuler(10, 90, 0, quat());
    expect(Math.abs(q.x * ref.x + q.y * ref.y + q.z * ref.z + q.w * ref.w)).toBeCloseTo(1, 9);
  });

  it('start() is idempotent, stop() removes the listeners and forgets samples but keeps the permission', async () => {
    const s = setup(() => Promise.resolve('granted'));
    await s.sensor.request();
    s.sensor.start();
    expect(s.target.count()).toBe(3); // deviceorientation, deviceorientationabsolute, devicemotion (heartbeat)
    s.events(4);
    s.sensor.stop();
    expect(s.target.count()).toBe(0);
    expect(s.sensor.state).toBe('idle');
    expect(s.sensor.readPose(0, quat())).toBe(false);
    expect(s.sensor.permission).toBe('granted');
    s.sensor.start();
    expect(s.sensor.state).toBe('pending');
  });

  it('clearSamples() restarts the wait for samples', () => {
    const s = setup();
    s.sensor.start();
    s.events(4);
    s.sensor.clearSamples();
    expect(s.sensor.state).toBe('pending');
    expect(s.sensor.readPose(0, quat())).toBe(false);
  });

  it('normalises the screen angle', () => {
    const s = setup();
    s.setAngle(-90);
    expect(s.sensor.screenAngle()).toBe(270);
  });

  it('a synchronous throw from requestPermission is handled', async () => {
    const s = setup(() => {
      throw new Error('boom');
    });
    await s.sensor.request();
    await flush();
    expect(s.sensor.permission).toBe('error');
  });
});
