import { describe, expect, it } from 'vitest';
import type { DetectionFrame, MotionSensorApi, MotionState, Track } from '../types';
import { quatFromEuler, type Quat } from '../ar/devicePose';
import type { MotionBatch } from '../../../shared/motionWire';
import { MovementLink } from './movementLink';

const OFFSET = 1_000_000;

function make() {
  let now = 1000;
  const sensor = {
    state: 'active' as MotionState,
    turn: 0,
    screenAngle: () => 90,
    readPose(_t: number, out: Quat) {
      quatFromEuler(this.turn, 0, -80, out);
      return true;
    },
  };
  const clock = { ready: true, errorMs: 7.4, toServer: (t: number) => t + OFFSET };
  const out: MotionBatch[] = [];
  const consent = { refused: false };
  const link = new MovementLink(sensor as unknown as MotionSensorApi, clock, (b) => out.push(b) > 0, () => now, () => consent.refused);
  /** Moves the phone for `ms`, with the timers of the game screen. */
  const run = (ms: number, share = true) => {
    for (let i = 1; i <= ms / 60; i++) {
      now += 60;
      sensor.turn += 1;
      link.sample(share);
      if (i % 4 === 0 && share) link.flush();
    }
  };
  return { link, sensor, clock, out, run, consent };
}

describe('MovementLink', () => {
  it('sends small batches in server time', () => {
    const { link, out, run } = make();
    run(1200);
    expect(out.length).toBeGreaterThanOrEqual(4);
    expect(link.sent).toBe(out.length);
    expect(out[0].t0).toBeGreaterThan(OFFSET);
    expect(out[0]).toMatchObject({ compass: 'none', clockErr: 7, screen: 90 });
  });

  it('sends nothing while it must not be shared, and nothing from that time afterwards', () => {
    const { out, run } = make();
    run(1200, false);
    expect(out).toHaveLength(0);
    run(240);
    const before = OFFSET + 1000 + 1200 - 25;
    for (const b of out) expect(b.t0).toBeGreaterThanOrEqual(before);
  });

  it('sends nothing after a refusal, although the browser still delivers the sensors', () => {
    const { out, run, consent } = make();
    consent.refused = true;
    run(1200);
    expect(out).toHaveLength(0);
    consent.refused = false;
    run(1200);
    expect(out.length).toBeGreaterThan(0);
  });

  it('sends nothing without sensors or without a clock', () => {
    const a = make();
    a.sensor.state = 'denied';
    a.run(1200);
    expect(a.out).toHaveLength(0);
    const b = make();
    b.clock.ready = false;
    b.run(1200);
    expect(b.out).toHaveLength(0);
  });

  it('ignores movement of people who are not in the room', () => {
    const { link, out, run } = make();
    run(480);
    link.receive([{ id: 'a', ...out[0] }, { id: 'gone', ...out[0] }], (id) => id === 'a');
    expect(link.received).toBe(1);
  });

  it('gives only people of the current picture to the comparison', () => {
    const { link, clock } = make();
    const seen: number[] = [];
    link.evidence.addFrame = (t, _w, _h, people) => void seen.push(t, ...people.map((p) => p.id));
    const frame = { captureTime: 500, videoWidth: 640, videoHeight: 360 } as DetectionFrame;
    // The body of 3 is only guessed from a box.
    const tracks = [{ id: 1, stale: false }, { id: 2, stale: true }, { id: 3, stale: false, foundBy: 'box' }] as Track[];
    link.addFrame(frame, tracks);
    expect(seen).toEqual([OFFSET + 500, 1]);
    clock.ready = false;
    link.addFrame(frame, tracks);
    expect(seen).toHaveLength(2);
  });
});
