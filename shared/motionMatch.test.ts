import { describe, expect, it } from 'vitest';
import {
  AGAINST_LIMIT, BODY_POINTS, FIT_LIMIT, compareCompass, compareMotion, comparePerson, measureBody, phoneAt, phoneGrid, phoneMovement, upperBound, wrapDegrees,
  type BodySample, type PhoneSample, type Point,
} from './motionMatch';

const D = Math.PI / 180;
const cam = { width: 1280, height: 720, fovLongDeg: 68 };
const FROM = 1000, TO = 9000;

/** A turning, tilting phone; `zero` = its own idea of where 0° is. */
const turnAt = (t: number): number => 35 * Math.sin(t / 700) + 15 * Math.sin(t / 310 + 1);
const tiltAt = (t: number): number => 12 * Math.sin(t / 900 + 0.5);
function phone(zero = 0, turn = turnAt, tilt = tiltAt): PhoneSample[] {
  return Array.from({ length: 190 }, (_, i) => ({ t: i * 60, yaw: wrapDegrees(turn(i * 60) + zero), pitch: tilt(i * 60), heading: wrapDegrees(turn(i * 60) + 180) }));
}
/** Points of a person at picture position `cx`, seen from the front, hands following a phone. */
function points(turn: number, tilt: number, cx = 0.5, size = 0.12, roll = 0): Point[] {
  const p: Point[] = BODY_POINTS.map(() => ({ x: cx, y: 0.5, z: 0, v: 0.95 }));
  // Metres to the right / up in the picture, in torso lengths. Facing the camera: the person's right is on the left.
  const put = (k: number, right: number, up: number): void => {
    const c = Math.cos(roll), s = Math.sin(roll);
    p[k] = { x: cx + size * (right * c - up * s), y: 0.4 - ((size * (right * s + up * c)) * cam.width) / cam.height, z: 0, v: 0.95 };
  };
  const sway = -0.8 * Math.sin(turn * D), lift = 0.8 * Math.sin(tilt * D);
  put(BODY_POINTS.indexOf(11), 0.35 * Math.cos(turn * D), 0);
  put(BODY_POINTS.indexOf(12), -0.35 * Math.cos(turn * D), 0);
  put(BODY_POINTS.indexOf(23), 0.2, -1);
  put(BODY_POINTS.indexOf(24), -0.2, -1);
  put(BODY_POINTS.indexOf(15), sway + 0.15, lift);
  put(BODY_POINTS.indexOf(16), sway - 0.15, lift);
  return p;
}
function body(lag = 60, turn = turnAt, tilt = tiltAt, move: (t: number) => Partial<{ cx: number; size: number; roll: number }> = () => ({})): BodySample[] {
  const out: BodySample[] = [];
  for (let t = 0; t < 10_000; t += 70) {
    const m = move(t);
    const b = measureBody(t, points(turn(t - lag), tilt(t - lag), m.cx, m.size, m.roll), { ...cam, roll: m.roll === undefined ? undefined : -m.roll / D });
    if (b) out.push(b);
  }
  return out;
}
const fit = (b: BodySample[], p: PhoneSample[]) => compareMotion(b, phoneGrid(p, FROM, TO), FROM, TO);

describe('helpers', () => {
  it('wraps angles and searches by time', () => {
    expect(wrapDegrees(190)).toBe(-170);
    expect(Math.abs(wrapDegrees(-540))).toBe(180);
    expect(upperBound([{ t: 1 }, { t: 2 }, { t: 3 }], 2)).toBe(2);
  });

  it('interpolates a phone across the wrap and not across holes', () => {
    const s = [{ t: 0, yaw: 179, pitch: 0, heading: 359 }, { t: 100, yaw: -179, pitch: 10, heading: 1 }, { t: 5000, yaw: 0, pitch: 0, heading: null }];
    const m = phoneAt(s, 50);
    expect(Math.abs(wrapDegrees((m?.yaw ?? 0) - 180))).toBeLessThan(1e-6);
    expect(wrapDegrees(m?.heading ?? 9)).toBeCloseTo(0);
    expect(phoneAt(s, 2000)).toBeNull();
    expect(phoneAt(s, -1)).toBeNull();
  });
});

describe('measureBody', () => {
  it('does not change when the person is elsewhere in the picture, nearer, or the filming phone is rolled', () => {
    const a = measureBody(0, points(20, 10), { ...cam, yaw: 0 }) as BodySample;
    for (const [cx, size, roll] of [[0.8, 0.12, 0], [0.5, 0.2, 0], [0.3, 0.09, 12 * D]]) {
      // A picture turned by +roll comes from a filming phone turned the other way.
      const b = measureBody(0, points(20, 10, cx, size, roll), { ...cam, roll: -roll / D, yaw: 0 }) as BodySample;
      for (const k of ['leftX', 'leftY', 'rightX', 'rightY'] as const) expect(b[k] / b.size).toBeCloseTo(a[k] / a.size, 2);
    }
  });

  it('needs both shoulders, and leaves hidden hands out', () => {
    const p = points(0, 0);
    p[BODY_POINTS.indexOf(15)].v = 0.1;
    expect(measureBody(0, p, cam)?.leftX).toBeNaN();
    p[BODY_POINTS.indexOf(11)].v = 0.1;
    expect(measureBody(0, p, cam)).toBeNull();
  });

  it('knows where a body faces: somebody facing a camera that looks north faces south', () => {
    const b = measureBody(0, points(0, 0), { ...cam, yaw: 0, heading: 0 });
    expect(Math.abs(b?.bodyHeading ?? 0)).toBeCloseTo(180, 0);
  });
});

describe('compareMotion', () => {
  it('fits the phone in the hands, whatever its zero and also with a picture that is late', () => {
    for (const zero of [0, 90, 179, -100]) {
      const f = fit(body(150), phone(zero));
      expect(f.status).toBe('compared');
      expect(f.score).toBeGreaterThan(FIT_LIMIT);
      expect(Math.abs(f.lagMs - 150)).toBeLessThanOrEqual(75);
    }
  });

  it('still fits while the person walks through the picture and comes nearer', () => {
    expect(fit(body(60, turnAt, tiltAt, (t) => ({ cx: 0.2 + t / 20_000, size: 0.08 + t / 150_000 })), phone()).score).toBeGreaterThan(FIT_LIMIT);
  });

  it('speaks against a phone that moves while the hands rest, and against another movement', () => {
    const rest = (): number => 0;
    expect(fit(body(60, rest, rest), phone()).score).toBeLessThan(AGAINST_LIMIT);
    expect(fit(body(60, (t) => 40 * Math.sin(t / 1900 + 2), (t) => 10 * Math.sin(t / 400)), phone()).score).toBeLessThan(FIT_LIMIT);
  });

  it('says "still" with score 0 when the phone rests, however much the hands move', () => {
    const f = fit(body(), phone(0, () => 5, () => 0));
    expect(f).toMatchObject({ status: 'still', score: 0 });
  });

  it('says "no_data" without readings of the phone or of the person', () => {
    expect(fit([], phone()).status).toBe('no_data');
    expect(fit(body(), []).status).toBe('no_data');
    expect(fit(body().filter((b) => b.t < 2500), phone()).status).toBe('no_data');
  });

  it('measures how much a phone moved', () => {
    expect(phoneMovement(phoneGrid(phone(0, () => 0, () => 0), FROM, TO), FROM, TO)).toBeCloseTo(0, 3);
    expect(phoneMovement(phoneGrid(phone(), FROM, TO), FROM, TO)).toBeGreaterThan(15);
    expect(phoneMovement(phoneGrid([], FROM, TO), FROM, TO)).toBeNaN();
  });
});

describe('compass', () => {
  const facing = (heading: number): BodySample[] => body().map((b) => ({ ...b, bodyHeading: heading }));
  const pointing = (heading: number | null): PhoneSample[] => phone().map((p) => ({ ...p, heading }));

  it('is for, against or silent, also around north', () => {
    expect(compareCompass(facing(-175), pointing(178), FROM, TO)).toMatchObject({ errorDeg: expect.closeTo(-7, 3) as number });
    expect(compareCompass(facing(-175), pointing(178), FROM, TO).score).toBeGreaterThan(1);
    expect(compareCompass(facing(0), pointing(150), FROM, TO).score).toBeLessThan(-1);
    expect(compareCompass(facing(0), pointing(null), FROM, TO)).toMatchObject({ score: 0, n: 0 });
  });

  it('never names anybody without movement', () => {
    const still = phone(0, () => 0, () => 0).map((p) => ({ ...p, heading: 0 }));
    expect(comparePerson(facing(0), still, phoneGrid(still, FROM, TO), FROM, TO).score).toBe(0);
  });
});
