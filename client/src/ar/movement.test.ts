import { describe, expect, it } from 'vitest';
import { generate, type GenerateOptions } from '../../../scripts/motion-test/generate';
import { BODY_POINTS } from '../../../shared/motionMatch';
import type { MotionBatch, WireSample } from '../../../shared/motionWire';
import { PERSON_HEAD, POINT_SCALE, type Recording } from '../../../shared/motionTest';
import type { IdentityCandidate, Track } from '../types';
import { blendDescriptors } from './descriptor';
import { DEFAULT_IDENTITY_OPTIONS, IdentityResolver } from './IdentityResolver';
import { DEFAULT_EVIDENCE, MovementEvidence } from './movement';
import { syntheticDescriptor } from './test-helpers';

type Row = Recording['film']['samples'][number];
const SCAN = syntheticDescriptor(0, 26);
/** Fits the scan about as well as the same clothes in another light. */
const WORN = blendDescriptors(SCAN, syntheticDescriptor(16, 26), 0.35) as number[];

const batches = (rows: readonly Row[], over: Partial<MotionBatch> = {}): MotionBatch[] => {
  const out: MotionBatch[] = [];
  for (let i = 0; i < rows.length; i += 4) {
    const part = rows.slice(i, i + 4), t0 = part[0][0];
    out.push({ t0, s: part.map((r): WireSample => [r[0] - t0, r[1], r[2], r[3], r[4]]), compass: 'absolute', clockErr: 20, screen: 90, ...over });
  }
  return out;
};

interface Seen {
  evidence: MovementEvidence;
  resolver: IdentityResolver;
  tracks: Track[];
  now: number;
  /** Who a track really is. */
  who: (track: number) => number | 'bystander';
}

/**
 * Plays a made-up recording. Everybody wears the outfit of every player: only the movement can tell them apart. `phones`: changes what a phone sends.
 */
function play(o: Partial<GenerateOptions> & { seed: number }, look: (s: Seen) => void, opts: { phones?: (slot: number, rows: Row[]) => MotionBatch[]; scans?: boolean } = {}): MovementEvidence {
  const rec = generate({ minutes: 1.5, hands: 'follow', players: 1, bystanders: 0, ...o });
  const who = new Map(rec.truth.map((m) => [m[1], m[2] ?? 'bystander'] as const));
  const evidence = new MovementEvidence();
  const resolver = new IdentityResolver();
  resolver.setPlace('public');
  resolver.setMovement(evidence);
  const players: IdentityCandidate[] = rec.phones.map((p) => ({ playerId: `p${p.slot}`, signature: opts.scans === false ? null : SCAN }));
  const tracks = new Map<number, Track>();
  const queue = rec.phones.map((p) => ({ id: `p${p.slot}`, list: opts.phones ? opts.phones(p.slot, p.samples) : batches(p.samples) }));
  let row = 0, own = 0;
  rec.frames.t.forEach((t, i) => {
    const now = t + 40;
    for (; own < rec.film.samples.length && rec.film.samples[own][0] <= now; own++) {
      const [at, yaw, pitch, roll, heading] = rec.film.samples[own];
      evidence.addOwn({ t: at, yaw: yaw / 10, pitch: pitch / 10, roll: roll / 10, heading: heading === null ? null : heading / 10 });
    }
    for (const q of queue) while (q.list.length && q.list[0].t0 + 400 <= now) evidence.addBatch(q.id, q.list.shift() as MotionBatch);
    for (const x of tracks.values()) x.stale = true;
    for (; row < rec.people.length && rec.people[row][0] === i; row++) {
      const r = rec.people[row];
      const landmarks = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, v: 0 }));
      BODY_POINTS.forEach((b, k) => {
        const c = PERSON_HEAD + 4 * k;
        landmarks[b] = { x: r[c] / POINT_SCALE, y: r[c + 1] / POINT_SCALE, z: r[c + 2] / POINT_SCALE, v: r[c + 3] / 100 };
      });
      let x = tracks.get(r[1]);
      if (!x) {
        x = { id: r[1], landmarks, descriptor: WORN, descriptorPartial: false, descriptorSeq: 0, firstSeen: t, lastSeen: t, matchedFrames: 0, stale: false, alpha: 1, identity: { playerId: null, confidence: 0 } };
        tracks.set(x.id, x);
      }
      Object.assign(x, { landmarks, lastSeen: t, stale: false, matchedFrames: x.matchedFrames + 1, descriptorSeq: x.descriptorSeq + 1 });
    }
    for (const [id, x] of tracks) if (t - x.lastSeen > 450) tracks.delete(id);
    const all = [...tracks.values()];
    evidence.addFrame(t, 1280, 720, all.filter((x) => !x.stale));
    evidence.step(now, () => true);
    resolver.update(all, players, now);
    look({ evidence, resolver, tracks: all.filter((x) => !x.stale), now, who: (id) => who.get(id) ?? 'bystander' });
  });
  return evidence;
}

/** Share of the pictures in which the player's / a stranger's track had a name, over some seeds. */
function named(seeds: readonly number[], o: Partial<GenerateOptions>, opts: Parameters<typeof play>[2] = {}): { player: number; stranger: number; wrong: number; suggested: number } {
  let pn = 0, p = 0, sn = 0, s = 0, wrong = 0, suggested = 0;
  for (const seed of seeds) {
    play({ seed, ...o }, ({ tracks, resolver, who }) => {
      for (const x of tracks) {
        const w = who(x.id), name = x.identity.playerId;
        if (w === 'bystander') {
          s++;
          if (name) sn++;
          continue;
        }
        p++;
        if (name === `p${w}`) pn++;
        else if (name) wrong++;
        if (name || resolver.candidate(x.id)) suggested++;
      }
    }, opts);
  }
  return { player: pn / p, stranger: s ? sn / s : 0, wrong: wrong / p, suggested: suggested / p };
}

describe('MovementEvidence with made-up people', () => {
  it('is for the right phone and against another one, most of the time', () => {
    let right = 0, other = 0, n = 0;
    play({ seed: 11, players: 2 }, ({ evidence, tracks, who }) => {
      for (const x of tracks) {
        const w = who(x.id);
        const mine = evidence.evidence(x.id, `p${w}`)?.score, theirs = evidence.evidence(x.id, `p${w === 0 ? 1 : 0}`)?.score;
        if (mine === undefined || theirs === undefined) continue;
        n++;
        if (mine > 1) right++;
        if (theirs > 1) other++;
      }
    });
    expect(n).toBeGreaterThan(300);
    expect(right / n).toBeGreaterThan(0.6);
    expect(other / n).toBeLessThan(0.15);
  });

  it('names the player, and hardly ever a stranger in the same clothes', () => {
    const r = named([21, 22, 23], { bystanders: 2 });
    expect(r.player).toBeGreaterThan(0.1);
    expect(r.stranger).toBeLessThan(0.03);
  });

  it('a phone that has nothing to do with the hands rarely gives a name, but the tap is still offered', () => {
    const seeds = [31, 32, 33, 34, 35, 36];
    const useless = named(seeds, { hands: 'independent' }), useful = named(seeds, {});
    expect(useful.player).toBeGreaterThan(0.6);
    expect(useless.player).toBeLessThan(0.25);
    expect(useless.suggested).toBeGreaterThan(0.8);
  });

  it('works without outfit scans and without a compass', () => {
    const r = named([41, 42], {}, { scans: false, phones: (_, rows) => batches(rows.map((x) => [x[0], x[1], x[2], x[3], null]), { compass: 'none' }) });
    expect(r.player).toBeGreaterThan(0.2);
  });

  it('a compass that is wrong by the same angle all the time does no harm', () => {
    const turn = (by: number) => (_: number, rows: Row[]) => batches(rows.map((x) => [x[0], x[1], x[2], x[3], ((x[4] ?? 0) + by) % 3600]));
    const ok = named([51, 52], {}, { phones: turn(0) }), off = named([51, 52], {}, { phones: turn(1800) });
    expect(ok.player).toBeGreaterThan(0.2);
    expect(Math.abs(off.player - ok.player)).toBeLessThan(0.05);
  });

  it('a bad fit proves nothing when the phone says that its clock may be wrong', () => {
    const late = (clockErr: number) => (_: number, rows: Row[]) => batches(rows.map((x) => [x[0] + 700, x[1], x[2], x[3], x[4]]), { clockErr });
    const lowest = (clockErr: number): number => {
      let low = 0;
      play({ seed: 61 }, ({ evidence, tracks }) => {
        for (const x of tracks) low = Math.min(low, evidence.evidence(x.id, 'p0')?.score ?? 0);
      }, { phones: late(clockErr) });
      return low;
    };
    expect(lowest(20)).toBeLessThan(-1);
    expect(lowest(500)).toBe(0);
  });

  it('a person seen from behind, without hands, is not taken for somebody else', () => {
    const e = new MovementEvidence();
    let lowest = 0, highest = 0;
    for (let t = 0; t < 40_000; t += 80) {
      const tilt = (at: number): number => 15 * Math.sin(at / 480) + 8 * Math.sin(at / 270);
      if (t % 240 === 0) e.addBatch('p0', { t0: t, s: [0, 60, 120, 180].map((d): WireSample => [d, 0, Math.round(10 * tilt(t + d)), 0, null]), compass: 'none', clockErr: 20, screen: 90 });
      const seen = t < 15_000, lift = 0.09 * Math.sin((tilt(t) * Math.PI) / 180) * (16 / 9);
      const jitter = 0.002 * Math.sin(t * 1.7);
      const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, v: 0.9 }));
      for (const [i, x, y] of [[11, 0.03, 0.4], [12, -0.03, 0.4], [23, 0.02, 0.58], [24, -0.02, 0.58], [15, 0.01, 0.42 - lift], [16, -0.01, 0.42 - lift]]) {
        lm[i] = { x: 0.5 + (seen ? x : -x) + jitter, y: y + jitter, z: 0, v: seen || i < 15 || i > 16 ? 0.9 : 0.2 };
      }
      e.addFrame(t, 1280, 720, [{ id: 1, landmarks: lm }]);
      e.step(t, () => true);
      const score = e.evidence(1, 'p0')?.score ?? 0;
      if (seen) highest = Math.max(highest, score);
      else if (t > 25_000) lowest = Math.min(lowest, score);
    }
    expect(highest).toBeGreaterThan(3);
    expect(lowest).toBe(0);
  });

  it('knows when a phone is silent, and forgets players who left', () => {
    const e = play({ seed: 11, minutes: 0.5 }, () => undefined);
    const track = [...e.people.keys()].pop() as number;
    expect(e.evidence(track, 'p0')?.fresh).toBe(true);
    e.step(34_000);
    expect(e.evidence(track, 'p0')?.fresh ?? false).toBe(false);
    e.setPlayers([]);
    expect(e.evidence(track, 'p0')).toBeNull();
    expect(e.phones.size).toBe(0);
  });

  it('does one comparison per call unless there is time for more', () => {
    const e = new MovementEvidence();
    let calls = 0;
    const spy = e as unknown as { compare: () => void };
    spy.compare = () => void calls++;
    const pose = Array.from({ length: 33 }, (_, i) => ({ x: 0.5 + (i % 2 ? 0.05 : -0.05), y: i > 20 ? 0.7 : 0.4, z: 0, v: 1 }));
    e.addFrame(1000, 1280, 720, [{ id: 1, landmarks: pose }, { id: 2, landmarks: pose }]);
    for (const id of ['a', 'b', 'c']) e.addPhone(id, 1000, [[0, 0, 0, 0, null]]);
    e.step(1010);
    expect(calls).toBe(1);
    e.step(1020, () => true);
    expect(calls).toBe(6);
    e.step(1030, () => true); // the next round is not due yet
    expect(calls).toBe(6);
    e.step(1270);
    expect(calls).toBe(7);
  });
});

describe('MovementEvidence: crossings and new track numbers', () => {
  /** Evidence of the longest view in the recording. */
  function built(): { e: MovementEvidence; track: number; score: number } {
    let best = { track: 0, score: 0, at: 0 };
    const o = { seed: 11, minutes: 0.5 };
    play(o, ({ evidence, tracks, now }) => {
      for (const x of tracks) {
        const score = evidence.evidence(x.id, 'p0')?.score ?? 0;
        if (score > best.score) best = { track: x.id, score, at: now };
      }
    });
    let e: MovementEvidence | null = null;
    play({ ...o, minutes: best.at / 60_000 }, ({ evidence }) => (e = evidence));
    const now = (e as unknown as MovementEvidence).evidence(best.track, 'p0')?.score ?? 0;
    return { e: e as unknown as MovementEvidence, track: best.track, score: now };
  }

  it('halves the evidence; when the outfits do not tell the two apart, never enough for a name is left', () => {
    for (const apart of [false, true]) {
      const { e, track, score } = built();
      expect(score).toBeGreaterThan(8);
      e.crossed(track, apart);
      expect(e.evidence(track, 'p0')?.score).toBeCloseTo(apart ? score / 2 : DEFAULT_EVIDENCE.crossingMax, 6);
    }
    const { confirmAt, outfitWeight, usualDistance, bestDistance } = DEFAULT_IDENTITY_OPTIONS;
    expect(DEFAULT_EVIDENCE.crossingMax).toBeLessThan(confirmAt - outfitWeight * (usualDistance - bestDistance));
  });

  it('hands half of it to the track on which the person comes back', () => {
    const { e, track, score } = built();
    e.moved(track, 999);
    expect(e.evidence(track, 'p0')).toBeNull();
    expect(e.evidence(999, 'p0')?.score).toBeCloseTo(score / 2, 6);
  });
});
