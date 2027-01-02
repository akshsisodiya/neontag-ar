import { describe, expect, it } from 'vitest';
import type { Landmark, Track } from '../types';
import { LM } from '../types';
import { Tracker } from './Tracker';
import { makeDetected, makeFrame, rng, syntheticDescriptor, transformPose, uprightPose } from './test-helpers';

// 1280×720 landscape frames; a person ~0.12 frame widths wide.
const BASE = uprightPose({ cx: 0.3, shoulderY: 0.3, shoulderW: 0.12, torsoH: 0.25, thighH: 0.18 });
const OTHER = uprightPose({ cx: 0.7, shoulderY: 0.32, shoulderW: 0.11, torsoH: 0.24, thighH: 0.17 });
const DT = 66; // ~15 fps

function at(pose: Landmark[], dx: number, dy = 0): Landmark[] {
  return transformPose(pose, dx, dy);
}

function shoulderMidX(lms: readonly Landmark[]): number {
  return (lms[LM.LEFT_SHOULDER].x + lms[LM.RIGHT_SHOULDER].x) / 2;
}

describe('Tracker', () => {
  it('keeps a stable id for a person moving smoothly', () => {
    const tr = new Tracker();
    for (let i = 0; i < 40; i++) tr.update(makeFrame([makeDetected(at(BASE, i * 0.004))], i * DT));
    const tracks = tr.tracks(39 * DT + 10);
    expect(tracks).toHaveLength(1);
    expect(tracks[0].id).toBe(1);
    expect(tracks[0].matchedFrames).toBe(40);
    expect(tracks[0].stale).toBe(false);
    expect(tracks[0].alpha).toBe(1);
    expect(shoulderMidX(tracks[0].landmarks)).toBeCloseTo(0.3 + 39 * 0.004, 2);
  });

  it('tracks two people with distinct, stable ids', () => {
    const tr = new Tracker();
    const ids = new Set<string>();
    for (let i = 0; i < 30; i++) {
      const sway = Math.sin(i / 4) * 0.01;
      // Order of detections varies between frames: ids must not depend on it.
      const a = makeDetected(at(BASE, sway));
      const b = makeDetected(at(OTHER, -sway));
      tr.update(makeFrame(i % 2 ? [a, b] : [b, a], i * DT));
      const ts = tr.tracks(i * DT + 5);
      expect(ts).toHaveLength(2);
      const byX = [...ts].sort((p, q) => shoulderMidX(p.landmarks) - shoulderMidX(q.landmarks));
      ids.add(`${byX[0].id},${byX[1].id}`);
    }
    expect(ids.size).toBe(1);
  });

  it('says how somebody was found, and prefers a skeleton to a body made from a box', () => {
    const tr = new Tracker();
    const guessed = { ...makeDetected(at(BASE, 0.005)), guessed: true };
    tr.update(makeFrame([guessed], 0));
    expect(tr.tracks(0)[0].foundBy).toBe('box');
    tr.update(makeFrame([{ ...makeDetected(BASE), cropped: true }], DT));
    expect(tr.tracks(DT)[0].foundBy).toBe('crop');
    for (let i = 2; i < 6; i++) tr.update(makeFrame([guessed, makeDetected(BASE)], i * DT));
    const ts = tr.tracks(5 * DT);
    expect(ts.map((t) => [t.id, t.foundBy])).toEqual([[1, 'skeleton']]);
  });

  it('assigns increasing ids starting at 1', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0));
    tr.update(makeFrame([makeDetected(BASE), makeDetected(OTHER)], DT));
    tr.update(makeFrame([makeDetected(BASE), makeDetected(OTHER)], 2 * DT));
    expect(tr.tracks(2 * DT).map((t) => t.id)).toEqual([1, 2]);
  });

  it('coasts unmatched tracks for 1 s, fading over the last 300 ms', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0));
    tr.update(makeFrame([makeDetected(BASE)], 100));
    tr.update(makeFrame([], 200)); // missed
    let ts = tr.tracks(220);
    expect(ts).toHaveLength(1);
    expect(ts[0].stale).toBe(true);
    expect(ts[0].alpha).toBe(1);
    expect(tr.tracks(100 + 700)[0].alpha).toBe(1);
    ts = tr.tracks(100 + 850);
    expect(ts[0].alpha).toBeCloseTo(0.5);
    ts = tr.tracks(100 + 990);
    expect(ts[0].alpha).toBeCloseTo(10 / 300);
    expect(tr.tracks(100 + 1001)).toHaveLength(0);
    expect(tr.size).toBe(0);
  });

  it('re-acquires a coasting track with the same id', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0));
    tr.update(makeFrame([makeDetected(BASE)], DT));
    tr.update(makeFrame([], 2 * DT));
    tr.update(makeFrame([], 3 * DT));
    tr.update(makeFrame([makeDetected(at(BASE, 0.01))], 4 * DT));
    const ts = tr.tracks(4 * DT);
    expect(ts).toHaveLength(1);
    expect(ts[0].id).toBe(1);
    expect(ts[0].stale).toBe(false);
  });

  it('gates far jumps into a new track', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0));
    tr.update(makeFrame([makeDetected(BASE)], DT));
    // Jump by ~3 body sizes in one frame.
    tr.update(makeFrame([makeDetected(at(BASE, 0.25))], 2 * DT));
    tr.update(makeFrame([makeDetected(at(BASE, 0.25))], 3 * DT));
    const ts = tr.tracks(3 * DT);
    expect(ts.map((t) => t.id)).toEqual([1, 2]);
    expect(ts[0].stale).toBe(true);
    expect(ts[1].stale).toBe(false);
  });

  it('penalises scale changes when choosing between candidates', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0));
    tr.update(makeFrame([makeDetected(BASE)], DT));
    // Candidate A is closer but 3× smaller (a far-away person); B is a bit further with the same size.
    const a = transformPose(BASE, 0.3 * 0.12, 0, 1 / 3);
    const b = at(BASE, -0.45 * 0.12);
    tr.update(makeFrame([makeDetected(a), makeDetected(b)], 2 * DT));
    tr.update(makeFrame([makeDetected(a), makeDetected(b)], 3 * DT));
    const ts = tr.tracks(3 * DT);
    const t1 = ts.find((t) => t.id === 1)!;
    expect(shoulderMidX(t1.landmarks)).toBeLessThan(0.3);
    expect(ts).toHaveLength(2);
  });

  it('keeps people on their own tracks by outfit when they cross', () => {
    const red = syntheticDescriptor(0, 26);
    const blue = syntheticDescriptor(16, 5);
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE, red), makeDetected(at(BASE, 0.08), blue)], 0));
    // Next frame: they swapped places. Position alone would swap the ids.
    tr.update(makeFrame([makeDetected(at(BASE, 0.03), blue), makeDetected(at(BASE, 0.05), red)], DT));
    const ts = tr.tracks(DT + 5);
    expect(ts).toHaveLength(2);
    const redTrack = ts.find((t) => t.id === 1)!;
    expect(redTrack.descriptor![0]).toBeCloseTo(red[0], 6);
    expect(ts.find((t) => t.id === 2)!.descriptor![16]).toBeCloseTo(blue[16], 6);
  });

  it('a full outfit view replaces partial ones and is never altered by them', () => {
    const red = syntheticDescriptor(0, 26);
    const blue = syntheticDescriptor(16, 5);
    const tr = new Tracker();
    const step = (i: number, d: number[] | null, partial: boolean): Track => {
      tr.update(makeFrame([makeDetected(BASE, d, partial)], i * DT));
      return tr.tracks(i * DT + 5)[0];
    };
    expect(step(0, blue, true)).toMatchObject({ descriptorPartial: true, descriptorSeq: 1 });
    const full = step(1, red, false);
    expect(full).toMatchObject({ descriptorPartial: false, descriptorSeq: 2 });
    red.forEach((v, i) => expect(full.descriptor![i]).toBeCloseTo(v, 9));
    expect(step(2, null, false).descriptorSeq).toBe(2);
    const kept = step(3, blue, true);
    expect(kept).toMatchObject({ descriptorPartial: false, descriptorSeq: 2 });
    expect(kept.descriptor![0]).toBeCloseTo(red[0], 9);
  });

  it('does not pass a track on to the next person when they wear something else', () => {
    const red = syntheticDescriptor(0, 26);
    const tr = new Tracker();
    for (let i = 0; i < 3; i++) tr.update(makeFrame([makeDetected(BASE, red)], i * DT));
    // The red person is gone; somebody in a blue shirt and the same trousers stands one step aside.
    for (let i = 3; i < 5; i++) tr.update(makeFrame([makeDetected(at(BASE, 0.08), syntheticDescriptor(16, 26))], i * DT));
    const now = tr.tracks(4 * DT + 5).filter((t) => !t.stale);
    expect(now.map((t) => t.id)).toEqual([2]);
  });

  it('rejects a size jump that pushes the cost over the gate', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0));
    tr.update(makeFrame([makeDetected(BASE)], DT));
    // 1.1 body sizes away (would match alone) but 4× smaller: 1.1 + 0.5·ln 3 (size floor) > 1.5.
    const small = transformPose(BASE, 1.1 * 0.12, 0, 0.25);
    tr.update(makeFrame([makeDetected(small)], 2 * DT));
    tr.update(makeFrame([makeDetected(small)], 3 * DT));
    expect(tr.tracks(3 * DT).map((t) => t.id)).toEqual([1, 2]);
  });

  it('follows fast motion using the velocity prediction', () => {
    const size = 0.12; // body size of BASE (shoulder width, landscape frame)
    const run = (useWarmup: boolean): Track | undefined => {
      const tr = new Tracker();
      let x = 0;
      let i = 0;
      if (useWarmup) {
        // Accelerate: 0.6 body sizes per frame for a few frames (velocity estimate builds up).
        for (; i < 5; i++) {
          x = i * 0.6 * size;
          tr.update(makeFrame([makeDetected(at(BASE, x))], i * DT));
        }
      } else {
        tr.update(makeFrame([makeDetected(at(BASE, x))], i * DT));
        i++;
      }
      // Then 1.7 body sizes per frame: beyond the gate from the last position, close to the prediction.
      for (let k = 0; k < 4; k++, i++) {
        x += 1.7 * size;
        tr.update(makeFrame([makeDetected(at(BASE, x))], i * DT));
      }
      return tr.tracks(i * DT).find((t) => t.id === 1);
    };
    const warm = run(true);
    expect(warm?.stale).toBe(false);
    expect(warm?.matchedFrames).toBe(9);
    // Without a velocity estimate the same jump cannot be associated: track 1 is lost (coasting).
    expect(run(false)?.stale).toBe(true);
  });

  it('shows the very first detection frame immediately but suppresses later one-frame false positives', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0));
    expect(tr.tracks(1).map((t) => t.id)).toEqual([1]);
    // A second person appears for a single frame.
    tr.update(makeFrame([makeDetected(BASE), makeDetected(OTHER)], DT));
    expect(tr.tracks(DT + 1).map((t) => t.id)).toEqual([1]);
    // Following frames contradict it: never shown, even after 150 ms, then forgotten.
    let i = 2;
    for (; tr.size > 1 && i < 50; i++) {
      tr.update(makeFrame([makeDetected(BASE)], i * DT));
      expect(tr.tracks(i * DT + 1).map((t) => t.id)).toEqual([1]);
    }
    expect(tr.size).toBe(1);
    // A real newcomer: hidden after its first match, shown after the second.
    tr.update(makeFrame([makeDetected(BASE), makeDetected(OTHER)], i * DT));
    expect(tr.tracks(i * DT + 1).map((t) => t.id)).toEqual([1]);
    tr.update(makeFrame([makeDetected(BASE), makeDetected(OTHER)], ++i * DT));
    expect(tr.tracks(i * DT + 1).map((t) => t.id)).toEqual([1, 3]);
  });

  it('re-acquires a briefly missed newcomer within the coast window', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0));
    tr.update(makeFrame([makeDetected(BASE), makeDetected(OTHER)], DT));
    tr.update(makeFrame([makeDetected(BASE)], 2 * DT));
    tr.update(makeFrame([makeDetected(BASE), makeDetected(OTHER)], 3 * DT));
    expect(tr.tracks(3 * DT + 1).map((t) => t.id)).toEqual([1, 2]);
  });

  it('shows a single-match track after 150 ms when no newer frame contradicts it (slow pipeline)', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0));
    tr.update(makeFrame([makeDetected(BASE), makeDetected(OTHER)], 400));
    expect(tr.tracks(450).map((t) => t.id)).toEqual([1]);
    expect(tr.tracks(560).map((t) => t.id)).toEqual([1, 2]);
  });

  it('averages descriptors 0.8·old + 0.2·new', () => {
    const tr = new Tracker();
    const a = syntheticDescriptor(0, 6, 0);
    const b = syntheticDescriptor(2, 6, 0);
    tr.update(makeFrame([makeDetected(BASE, a)], 0));
    tr.update(makeFrame([makeDetected(BASE, b)], DT));
    let d = tr.tracks(DT)[0].descriptor!;
    expect(d[0]).toBeCloseTo(0.8);
    expect(d[2]).toBeCloseTo(0.2);
    tr.update(makeFrame([makeDetected(BASE, null)], 2 * DT)); // no descriptor this frame: unchanged
    d = tr.tracks(2 * DT)[0].descriptor!;
    expect(d[0]).toBeCloseTo(0.8);
    expect(tr.tracks(2 * DT)[0].matchedFrames).toBe(3);
  });

  it('starts without a descriptor and picks one up later', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE, null)], 0));
    expect(tr.tracks(0)[0].descriptor).toBeNull();
    const a = syntheticDescriptor(5, null, 0);
    tr.update(makeFrame([makeDetected(BASE, a)], DT));
    expect(tr.tracks(DT)[0].descriptor).toEqual(a);
  });

  it('suppresses duplicate detections of the same person', () => {
    const tr = new Tracker();
    const dup = at(BASE, 0.005, 0.003).map((l) => ({ ...l, v: 0.6 }));
    tr.update(makeFrame([makeDetected(dup), makeDetected(BASE)], 0));
    const ts = tr.tracks(0);
    expect(ts).toHaveLength(1);
    // The higher-quality pose was kept.
    expect(ts[0].landmarks[LM.LEFT_SHOULDER].v).toBe(1);
  });

  it('smooths jitter of a still person', () => {
    const tr = new Tracker();
    const r = rng(9);
    const raw: number[] = [];
    const out: number[] = [];
    for (let i = 0; i < 120; i++) {
      const jitter = (r() - 0.5) * 0.004;
      tr.update(makeFrame([makeDetected(at(BASE, jitter))], i * DT));
      if (i > 10) {
        raw.push(0.3 + jitter);
        out.push(shoulderMidX(tr.tracks(i * DT)[0].landmarks));
      }
    }
    const sd = (xs: number[]): number => {
      const m = xs.reduce((a, b) => a + b, 0) / xs.length;
      return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
    };
    expect(sd(out) / sd(raw)).toBeLessThan(0.6);
  });

  it('smooths visibility with an EMA', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0));
    const low = BASE.map((l, i) => (i === LM.LEFT_WRIST ? { ...l, v: 0 } : l));
    tr.update(makeFrame([makeDetected(low)], DT));
    expect(tr.tracks(DT)[0].landmarks[LM.LEFT_WRIST].v).toBeCloseTo(0.5);
  });

  it('fades fresh tracks only when detection frames stop arriving', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0));
    tr.update(makeFrame([makeDetected(BASE)], DT));
    expect(tr.tracks(DT + 900)[0].alpha).toBe(1);
    expect(tr.tracks(DT + 1150)[0].alpha).toBeCloseTo(0.5);
    expect(tr.tracks(DT + 1301)).toHaveLength(0);
  });

  it('drops all tracks when the frame geometry changes (rotation / camera switch)', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0, 1280, 720));
    tr.update(makeFrame([makeDetected(BASE)], DT, 720, 1280));
    const ts = tr.tracks(DT);
    expect(ts.map((t) => t.id)).toEqual([2]);
  });

  it('reset() clears tracks but keeps ids unique', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected(BASE)], 0));
    tr.reset();
    expect(tr.tracks(0)).toHaveLength(0);
    tr.update(makeFrame([makeDetected(BASE)], DT));
    expect(tr.tracks(DT).map((t) => t.id)).toEqual([2]); // first frame after reset shows immediately
  });

  it('ignores malformed poses', () => {
    const tr = new Tracker();
    tr.update(makeFrame([makeDetected([]), makeDetected(BASE.map((l) => ({ ...l, x: Number.NaN })))], 0));
    expect(tr.tracks(0)).toHaveLength(0);
    tr.update({ ...makeFrame([makeDetected(BASE)], Number.NaN) });
    expect(tr.size).toBe(0);
  });
});
