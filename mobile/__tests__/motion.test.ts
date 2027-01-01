import {
  ClockSync,
  DEFAULT_SETTINGS,
  MovementLink,
  PhoneMotion,
  createBasis,
  cameraBasis,
  loadSettings,
  motionRefused,
  quat,
  quatFromEuler,
  sanitizeSettingsPatch,
  storeSettings,
  wrapDeg,
  type LocalSettings,
  type MotionBatch,
  type MotionReading,
  type Quat,
} from '../src/logic';
import { MotionAnswer, NativeMotionSensor } from '../src/motion';
import { FakeMotion } from './helpers/fakeMotion';

type Answer = 'unknown' | 'granted' | 'denied';

/** Two clocks: JS counts from 1000, the native side is `ahead`. */
function setup(answer: Answer = 'unknown') {
  let js = 1000;
  let ahead = 500_000;
  const native = new FakeMotion();
  native.nowMs = () => js + ahead;
  const state = { answer };
  const sensor = new NativeMotionSensor(native, native.nowMs, () => state.answer, () => js);
  const euler = (a: number, b: number, g: number): Quat => quatFromEuler(a, b, g, quat());
  return {
    native,
    sensor,
    state,
    now: () => js,
    wait: (ms: number) => void (js += ms),
    /** The native clock stood still, or JS did. */
    slip: (ms: number) => void (ahead += ms),
    turn: (a: number, b = 0, g = -80, kind: 0 | 1 = 0) => native.add(kind, js + ahead, euler(a, b, g)),
    /** One reading every 20 ms. */
    play(ms: number, alpha: (t: number) => number = () => 0) {
      for (let t = 0; t < ms; t += 20) {
        js += 20;
        native.add(0, js + ahead, euler(alpha(js), 0, -80));
      }
    },
  };
}

describe('NativeMotionSensor', () => {
  it('starts, delivers, stops', () => {
    const { sensor, native, play, wait } = setup();
    expect([sensor.state, sensor.readPose(0, quat())]).toEqual(['idle', false]);
    sensor.start();
    sensor.start();
    expect(sensor.state).toBe('pending');
    play(40);
    expect(sensor.state).toBe('pending');
    play(100);
    expect([sensor.state, sensor.readPose(0, quat())]).toEqual(['active', true]);
    sensor.stop();
    wait(10);
    expect([sensor.state, sensor.readPose(0, quat()), native.calls]).toEqual(['idle', false, ['start', 'stop']]);
  });

  it('notices missing, silent and stopped sensors, and when they come back', () => {
    const { sensor, native, play, wait } = setup();
    sensor.start();
    wait(1300);
    expect(sensor.state).toBe('unavailable');
    play(100);
    expect(sensor.state).toBe('active');
    wait(1100);
    expect(sensor.state).toBe('unavailable');
    play(100);
    expect(sensor.state).toBe('active');
    sensor.stop();
    native.exists = false;
    sensor.start();
    wait(10);
    expect(sensor.state).toBe('unavailable');
    native.calls.length = 0;
    sensor.stop();
    expect(native.calls).toEqual([]);
  });

  it('rests in the background, also when started there, and begins anew afterwards', () => {
    const { sensor, native, play } = setup();
    sensor.start();
    play(100);
    sensor.suspend();
    expect([native.running, sensor.readPose(0, quat())]).toEqual([false, false]);
    sensor.resume();
    expect([native.running, sensor.state]).toEqual([true, 'pending']);
    play(100);
    expect(sensor.state).toBe('active');
    sensor.suspend();
    sensor.stop();
    sensor.resume();
    expect(native.running).toBe(false);
    sensor.suspend();
    sensor.start();
    expect(native.running).toBe(false);
    sensor.resume();
    expect(native.running).toBe(true);
  });

  it('forgets on clearSamples what the native side still holds', () => {
    const { sensor, play, wait } = setup();
    sensor.start();
    play(100);
    sensor.clearSamples();
    wait(10);
    expect([sensor.state, sensor.readPose(0, quat())]).toEqual(['pending', false]);
  });

  it('gives the time of the measurement, not of the look', () => {
    const { sensor, play, now, wait } = setup();
    sensor.start();
    // 0.1 degrees per ms. JS looks only once, 60 ms late.
    play(400, (t) => t / 10);
    wait(60);
    const phone = new PhoneMotion(sensor, now);
    const at = (t: number): number => (phone.read(t) as MotionReading).yaw;
    expect(wrapDeg(at(1200) - at(1300))).toBeCloseTo(10, 1);
    expect(wrapDeg(at(1210) - at(1220))).toBeCloseTo(1, 1);
    expect(wrapDeg(-at(1300) - 1300 / 10 - (-at(1200) - 1200 / 10))).toBeCloseTo(0, 1);
  });

  it('finds the new relation of the clocks within a second when one of them stood still', () => {
    const { sensor, native, play, slip, now, wait } = setup();
    sensor.start();
    play(100);
    expect(sensor.state).toBe('active');
    slip(-8000);
    wait(1001);
    play(200, () => 30);
    expect(sensor.state).toBe('active');
    const q = quat();
    wait(20);
    native.add(0, native.nowMs(), quatFromEuler(90, 0, -80, quat()));
    wait(5);
    sensor.readPose(now() - 5, q);
    expect(q).toEqual(quatFromEuler(90, 0, -80, quat()));
  });

  it('is the same as the browser for the same phone: turn, tilt, roll and compass, in both landscape directions', () => {
    for (const [angle, gamma] of [[90, -80], [270, 80]]) {
      for (const alpha of [10, 100, 350]) {
        const { sensor, native, turn, wait, now } = setup();
        native.angle = angle;
        sensor.start();
        const phone = new PhoneMotion(sensor, now);
        phone.listen(sensor);
        turn(alpha, 5, gamma);
        turn(alpha - 40, 5, gamma, 1);
        wait(5);
        const r = phone.read(now()) as MotionReading;
        const web = { state: 'active', screenAngle: () => angle, readPose: (_: number, out: Quat) => !!quatFromEuler(alpha, 5, gamma, out) };
        const browser = new PhoneMotion(web as never, now);
        browser.handle({ alpha: alpha - 40, beta: 5, gamma }, true);
        const b = browser.read(now()) as MotionReading;
        for (const k of ['yaw', 'pitch', 'roll', 'heading'] as const) expect(wrapDeg((r[k] as number) - (b[k] as number))).toBeCloseTo(0, 6);
        // Alpha counts against the clock; turning to the right raises the turn. The compass reading is 40 degrees further.
        expect(wrapDeg((r.heading as number) - r.yaw)).toBeCloseTo(40, 6);
      }
    }
  });

  it('knows how the phone is held: upright, camera to the horizon', () => {
    // Held up with the top to the left: the top edge (y) points to the west, the camera (-z) to the north, the right edge (x) up.
    const { sensor, native, wait, now } = setup();
    sensor.start();
    const h = Math.SQRT1_2;
    // Upright portrait looking north is a quarter turn about x; then a quarter turn against the clock about the camera axis.
    const portrait: Quat = { x: h, y: 0, z: 0, w: h };
    const turnLeft: Quat = { x: 0, y: 0, z: h, w: h };
    const q = {
      x: portrait.w * turnLeft.x + portrait.x * turnLeft.w + portrait.y * turnLeft.z - portrait.z * turnLeft.y,
      y: portrait.w * turnLeft.y - portrait.x * turnLeft.z + portrait.y * turnLeft.w + portrait.z * turnLeft.x,
      z: portrait.w * turnLeft.z + portrait.x * turnLeft.y - portrait.y * turnLeft.x + portrait.z * turnLeft.w,
      w: portrait.w * turnLeft.w - portrait.x * turnLeft.x - portrait.y * turnLeft.y - portrait.z * turnLeft.z,
    };
    native.add(0, native.nowMs(), q);
    wait(5);
    const out = quat();
    sensor.readPose(now(), out);
    const b = cameraBasis(out, sensor.screenAngle(), createBasis());
    const round = (v: { x: number; y: number; z: number }): number[] => [v.x, v.y, v.z].map((n) => Math.round(n) + 0);
    expect([round(b.fwd), round(b.right), round(b.up)]).toEqual([[0, 1, 0], [1, 0, 0], [0, 0, 1]]);
  });

  it('stops telling a listener that left', () => {
    const { sensor, turn, wait } = setup();
    sensor.start();
    let heard = 0;
    const off = sensor.onAbsolute(() => heard++);
    turn(0);
    turn(0, 0, -80, 1);
    wait(5);
    void sensor.state;
    off();
    turn(0, 0, -80, 1);
    wait(5);
    void sensor.state;
    expect(heard).toBe(1);
  });
});

/** The settings and the storage of a phone; phone(map) again = the app started again. */
function phone(map = new Map<string, string>()) {
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
  const settings: LocalSettings = loadSettings(storage);
  const saveSettings = (p: Partial<LocalSettings>): void => {
    Object.assign(settings, sanitizeSettingsPatch(p));
    storeSettings(settings, storage);
  };
  return { map, settings, answer: new MotionAnswer({ settings, saveSettings, storage }) };
}

describe('MotionAnswer', () => {
  it('is remembered, either way', () => {
    const { map, answer } = phone();
    expect(answer.value).toBe('unknown');
    answer.save(true);
    expect([answer.value, phone(map).answer.value]).toEqual(['granted', 'granted']);
    answer.save(false);
    expect([answer.value, phone(map).answer.value, phone(map).settings.motionRefused]).toEqual(['denied', 'denied', true]);
    answer.save(true);
    expect(phone(map).answer.value).toBe('granted');
  });

  it('a refusal in the settings wins over an old yes', () => {
    const { map, answer } = phone();
    answer.save(true);
    phone(map).settings.motionRefused = true;
    const later = phone(map);
    Object.assign(later.settings, { motionRefused: true });
    expect(later.answer.value).toBe('denied');
  });
});

describe('movement leaves the phone only after a yes', () => {
  const batches = (value: Answer, during?: (s: ReturnType<typeof setup>) => void): MotionBatch[] => {
    const s = setup(value);
    const clock = new ClockSync();
    for (let i = 0; i < 3; i++) clock.add(s.now(), 1_700_000_000_000, s.now() + 20);
    const sent: MotionBatch[] = [];
    // As the match screen has to do it: MatchPorts.movementRefused = motionRefused(services).
    const refused = (): boolean => motionRefused({ motion: s.sensor, settings: { motionRefused: s.state.answer === 'denied' } as LocalSettings });
    const link = new MovementLink(s.sensor, clock, (b) => (sent.push(b), true), s.now, refused);
    link.listen(s.sensor);
    s.sensor.start();
    for (let i = 0; i < 50; i++) {
      s.play(60, (t) => t / 50);
      s.turn(0, 0, -80, 1);
      link.sample(true);
      if (i === 25) during?.(s);
      if (i % 4 === 3) link.flush();
    }
    return sent;
  };

  it('sends nothing before the question and nothing after a no, although the sensors run', () => {
    expect([batches('unknown'), batches('denied')]).toEqual([[], []]);
  });

  it('sends batches with the compass after a yes, and stops with a change of mind', () => {
    const all = batches('granted');
    expect(all.length).toBeGreaterThan(10);
    const last = all[all.length - 1];
    expect(last).toMatchObject({ compass: 'absolute', screen: 90 });
    const some = batches('granted', (s) => void (s.state.answer = 'denied'));
    expect(some.length).toBe(6);
    // Movement is only for the place that the host has to choose.
    expect(DEFAULT_SETTINGS.place).toBe('private');
  });
});
