import { describe, expect, it } from 'vitest';
import type { IdentityCandidate, Track } from '../types';
import { blendDescriptors, descriptorDistance } from './descriptor';
import { IdentityResolver } from './IdentityResolver';
import { syntheticDescriptor, uprightPose } from './test-helpers';

// Shirt bins: 0 = red, 8 = green, 16 = blue (low saturation level); trousers bin 26 = grey, 5 = orange.
// Different shirts + same trousers → distance 0.65; different shirts AND trousers → distance 1.
const RED = syntheticDescriptor(0, 26);
const BLUE = syntheticDescriptor(16, 26);
const GREEN_ORANGE = syntheticDescriptor(8, 5);

function track(id: number, descriptor: number[] | null): Track {
  return {
    id,
    landmarks: [],
    descriptor,
    firstSeen: 0,
    lastSeen: 0,
    matchedFrames: 1,
    stale: false,
    alpha: 1,
    identity: { playerId: null, confidence: 0 },
  };
}

/** Simulates a new detection frame for the given tracks (identity evidence advances only on new observations). */
function observe(...tracks: Track[]): void {
  for (const t of tracks) t.matchedFrames++;
}

const cand = (playerId: string, signature: number[] | null): IdentityCandidate => ({ playerId, signature });

describe('IdentityResolver — no / one candidate', () => {
  it('clears every identity when there are no candidates', () => {
    const r = new IdentityResolver();
    const t = track(1, RED);
    r.update([t], [cand('alice', RED)], 0);
    expect(t.identity.playerId).toBe('alice');
    observe(t);
    r.update([t], [], 0);
    expect(t.identity).toEqual({ playerId: null, confidence: 0 });
  });

  it('assigns the single candidate below distance 0.5, with confidence 1 − d/0.6 (min 0.3)', () => {
    const near = track(1, RED);
    const mid = track(1, blendDescriptors(RED, BLUE, 0.3));
    const far = track(1, BLUE);
    for (const t of [near, mid, far]) new IdentityResolver().update([t], [cand('alice', RED)], 0);
    expect(near.identity).toEqual({ playerId: 'alice', confidence: 1 });
    const d = descriptorDistance(RED, mid.descriptor) as number;
    expect(d).toBeGreaterThan(0.05);
    expect(d).toBeLessThan(0.5);
    expect(mid.identity.playerId).toBe('alice');
    expect(mid.identity.confidence).toBeCloseTo(Math.max(0.3, 1 - d / 0.6), 9);
    expect(far.identity).toEqual({ playerId: null, confidence: 0 });
  });

  it('without a scan, assigns the only person in view with confidence 0.6', () => {
    const a = track(1, RED);
    new IdentityResolver().update([a], [cand('alice', null)], 0);
    expect(a.identity).toEqual({ playerId: 'alice', confidence: 0.6 });
  });

  it('without a scan, names nobody in a crowd, but keeps a person identified while alone', () => {
    const r = new IdentityResolver();
    const a = track(1, RED);
    const b = track(2, BLUE);
    r.update([a, b], [cand('alice', null)], 0);
    expect([a.identity.playerId, b.identity.playerId]).toEqual([null, null]);
    observe(a);
    r.update([a], [cand('alice', null)], 0);
    expect(a.identity.playerId).toBe('alice');
    for (let i = 0; i < 5; i++) {
      observe(a, b);
      r.update([a, b], [cand('alice', null)], 0);
    }
    expect([a.identity.playerId, b.identity.playerId]).toEqual(['alice', null]);
  });

  it('does not name a person whose outfit was never seen when the candidate is scanned', () => {
    const b = track(2, null);
    new IdentityResolver().update([b], [cand('bob', BLUE)], 0);
    expect(b.identity.playerId).toBeNull();
  });

  it('does not accept matching trousers as a match when the shirt is different', () => {
    // Shirt mostly different, same trousers: the overall distance is under 0.5, the shirt distance is not under 0.6.
    const t = track(1, blendDescriptors(RED, BLUE, 0.75));
    expect(descriptorDistance(RED, t.descriptor) as number).toBeLessThan(0.5);
    new IdentityResolver().update([t], [cand('alice', RED)], 0);
    expect(t.identity.playerId).toBeNull();
  });

  it('treats a malformed signature as missing', () => {
    const r = new IdentityResolver();
    const a = track(1, BLUE);
    r.update([a], [cand('alice', [1, 2, 3])], 0);
    expect(a.identity).toEqual({ playerId: 'alice', confidence: 0.6 });
  });

  it('labels only the best match among several similar people', () => {
    const r = new IdentityResolver();
    const crowd = [track(1, blendDescriptors(RED, BLUE, 0.3)), track(2, RED), track(3, blendDescriptors(RED, BLUE, 0.4)), track(4, null)];
    r.update(crowd, [cand('alice', RED)], 0);
    expect(crowd.map((t) => t.identity.playerId)).toEqual([null, 'alice', null, null]);
  });

  it('moves the name to a clearly better match at once, and keeps it between equal ones', () => {
    const r = new IdentityResolver();
    const stranger = track(1, blendDescriptors(RED, BLUE, 0.3));
    r.update([stranger], [cand('alice', RED)], 0);
    expect(stranger.identity.playerId).toBe('alice');
    const alice = track(2, RED);
    const twin = track(3, RED);
    observe(stranger);
    r.update([stranger, alice], [cand('alice', RED)], 0);
    expect([stranger.identity.playerId, alice.identity.playerId]).toEqual([null, 'alice']);
    observe(stranger, alice);
    r.update([twin, stranger, alice], [cand('alice', RED)], 0);
    expect([twin.identity.playerId, alice.identity.playerId]).toEqual([null, 'alice']);
  });

  it('drops an identity only after 3 consecutive new observations disagree (hysteresis)', () => {
    const r = new IdentityResolver();
    const t = track(1, RED);
    r.update([t], [cand('alice', RED)], 0);
    expect(t.identity.playerId).toBe('alice');
    t.descriptor = BLUE; // now clearly someone else
    for (let i = 1; i <= 2; i++) {
      observe(t);
      r.update([t], [cand('alice', RED)], 0);
      // Render frames without a new observation do not advance the hysteresis.
      r.update([t], [cand('alice', RED)], 0);
      r.update([t], [cand('alice', RED)], 0);
      expect(t.identity.playerId).toBe('alice');
    }
    observe(t);
    r.update([t], [cand('alice', RED)], 0);
    expect(t.identity).toEqual({ playerId: null, confidence: 0 });
  });
});

describe('IdentityResolver — several candidates', () => {
  it('assigns two people one-to-one to the matching outfits', () => {
    const r = new IdentityResolver();
    const a = track(1, BLUE);
    const b = track(2, RED);
    r.update([a, b], [cand('alice', RED), cand('bob', BLUE)], 0);
    expect(a.identity).toEqual({ playerId: 'bob', confidence: 1 });
    expect(b.identity).toEqual({ playerId: 'alice', confidence: 1 });
  });

  it('uses confidence = clamp((e − 0.35)/0.4, 0, 1) of the evidence', () => {
    const r = new IdentityResolver();
    const t = track(1, blendDescriptors(RED, BLUE, 0.15));
    r.update([t], [cand('alice', RED), cand('bob', BLUE)], 0);
    const e = r.evidence(1, 'alice') as number;
    expect(e).toBeCloseTo(1 - (descriptorDistance(RED, t.descriptor) as number), 9);
    expect(t.identity.playerId).toBe('alice');
    expect(t.identity.confidence).toBeCloseTo(Math.min(1, Math.max(0, (e - 0.35) / 0.4)), 9);
  });

  it('labels each player on at most one person (the better match wins)', () => {
    const r = new IdentityResolver();
    const exact = track(1, RED);
    const similar = track(2, blendDescriptors(RED, GREEN_ORANGE, 0.2));
    r.update([similar, exact], [cand('alice', RED), cand('bob', BLUE)], 0);
    expect(exact.identity.playerId).toBe('alice');
    expect(similar.identity.playerId).not.toBe('alice');
  });

  it('leaves people unidentified when two players are indistinguishable', () => {
    const r = new IdentityResolver();
    const a = track(1, RED);
    const b = track(2, RED);
    for (let i = 0; i < 5; i++) {
      r.update([a, b], [cand('alice', RED), cand('bob', RED)], 0);
      observe(a, b);
    }
    expect(a.identity.playerId).toBeNull();
    expect(b.identity.playerId).toBeNull();
  });

  it('requires a margin over the runner-up candidate', () => {
    // Evidence for alice and bob differs by less than 0.03 → no decision.
    const r = new IdentityResolver();
    const t = track(1, blendDescriptors(RED, BLUE, 0.5));
    r.update([t], [cand('alice', RED), cand('bob', BLUE)], 0);
    const ea = r.evidence(1, 'alice') as number;
    const eb = r.evidence(1, 'bob') as number;
    expect(Math.abs(ea - eb)).toBeLessThan(0.03);
    expect(t.identity.playerId).toBeNull();
  });

  it('accumulates evidence as an EMA (0.8·e + 0.2·(1 − d)) over new observations only', () => {
    const r = new IdentityResolver();
    const t = track(1, RED);
    const cands = [cand('alice', RED), cand('bob', BLUE)];
    r.update([t], cands, 0);
    expect(r.evidence(1, 'bob')).toBeCloseTo(0.35, 9);
    t.descriptor = BLUE;
    r.update([t], cands, 0); // no new observation: unchanged
    expect(r.evidence(1, 'bob')).toBeCloseTo(0.35, 9);
    observe(t);
    r.update([t], cands, 0);
    expect(r.evidence(1, 'bob')).toBeCloseTo(0.8 * 0.35 + 0.2 * 1, 9);
    expect(r.evidence(1, 'alice')).toBeCloseTo(0.8 * 1 + 0.2 * 0.35, 9);
  });

  it('switches identity only after the new choice wins 3 consecutive observations', () => {
    // evidenceWeight 1 makes the evidence follow the latest observation, isolating the hysteresis.
    const r = new IdentityResolver({ evidenceWeight: 1 });
    const t = track(1, RED);
    const cands = [cand('alice', RED), cand('bob', BLUE)];
    r.update([t], cands, 0);
    expect(t.identity.playerId).toBe('alice');
    t.descriptor = BLUE;
    observe(t);
    r.update([t], cands, 0);
    expect(t.identity.playerId).toBe('alice');
    observe(t);
    r.update([t], cands, 0);
    expect(t.identity.playerId).toBe('alice');
    observe(t);
    r.update([t], cands, 0);
    expect(t.identity).toEqual({ playerId: 'bob', confidence: 1 });
  });

  it('resets the hysteresis when the old identity wins again', () => {
    const r = new IdentityResolver({ evidenceWeight: 1 });
    const t = track(1, RED);
    const cands = [cand('alice', RED), cand('bob', BLUE)];
    r.update([t], cands, 0);
    const seq = [BLUE, BLUE, RED, BLUE, BLUE];
    for (const d of seq) {
      t.descriptor = d;
      observe(t);
      r.update([t], cands, 0);
      expect(t.identity.playerId).toBe('alice');
    }
    observe(t);
    r.update([t], cands, 0);
    expect(t.identity.playerId).toBe('bob');
  });

  it('switches immediately when the current player is no longer a candidate', () => {
    const r = new IdentityResolver({ evidenceWeight: 1 });
    const t = track(1, blendDescriptors(RED, BLUE, 0.2));
    r.update([t], [cand('alice', RED), cand('bob', BLUE), cand('carol', GREEN_ORANGE)], 0);
    expect(t.identity.playerId).toBe('alice');
    t.descriptor = BLUE;
    observe(t);
    r.update([t], [cand('bob', BLUE), cand('carol', GREEN_ORANGE)], 0);
    expect(t.identity.playerId).toBe('bob');
  });

  it('assigns the only unscanned player to a person who matches nobody else (elimination)', () => {
    const r = new IdentityResolver();
    const red = track(1, RED);
    const stranger = track(2, GREEN_ORANGE);
    r.update([red, stranger], [cand('alice', RED), cand('bob', BLUE), cand('ghost', null)], 0);
    expect(red.identity.playerId).toBe('alice');
    expect(stranger.identity).toEqual({ playerId: 'ghost', confidence: 0.4 });
  });

  it('does not eliminate when the best scanned match is not clearly wrong (distance ≤ 0.65)', () => {
    const r = new IdentityResolver();
    // Different shirt but the same trousers as bob: distance exactly 0.65 → not "clearly someone else".
    const t = track(1, syntheticDescriptor(8, 26));
    r.update([t], [cand('alice', RED), cand('bob', BLUE), cand('ghost', null)], 0);
    expect(t.identity.playerId).toBeNull();
  });

  it('names no stranger as the unscanned player when several people match nobody', () => {
    const r = new IdentityResolver();
    const a = track(1, GREEN_ORANGE);
    const b = track(2, syntheticDescriptor(10, 5));
    const cands = [cand('alice', RED), cand('bob', BLUE), cand('ghost', null)];
    r.update([a, b], cands, 0);
    expect([a.identity.playerId, b.identity.playerId]).toEqual([null, null]);
    // Identified while alone: keeps the name when the other person comes back.
    observe(a);
    r.update([a], cands, 0);
    expect(a.identity.playerId).toBe('ghost');
    observe(a, b);
    r.update([a, b], cands, 0);
    expect([a.identity.playerId, b.identity.playerId]).toEqual(['ghost', null]);
  });

  it('does not eliminate with two unscanned players, and unscanned players get no direct assignment', () => {
    const r = new IdentityResolver();
    const red = track(1, RED);
    const stranger = track(2, GREEN_ORANGE);
    r.update([red, stranger], [cand('alice', RED), cand('g1', null), cand('g2', null)], 0);
    expect(red.identity.playerId).toBe('alice');
    expect(stranger.identity.playerId).toBeNull();
  });

  it('leaves a person without descriptor unidentified when several players are scanned', () => {
    const r = new IdentityResolver();
    const t = track(1, null);
    r.update([t], [cand('alice', RED), cand('bob', BLUE)], 0);
    expect(t.identity.playerId).toBeNull();
  });
});

describe('IdentityResolver — bookkeeping', () => {
  it('drops the evidence of tracks that disappeared', () => {
    const r = new IdentityResolver();
    const a = track(1, RED);
    const b = track(2, BLUE);
    const cands = [cand('alice', RED), cand('bob', BLUE)];
    r.update([a, b], cands, 0);
    expect(r.evidence(1, 'alice')).not.toBeNull();
    r.update([b], cands, 0);
    expect(r.evidence(1, 'alice')).toBeNull();
    expect(r.evidence(2, 'bob')).not.toBeNull();
  });

  it('restarts the evidence of a player who re-scanned their outfit', () => {
    const r = new IdentityResolver();
    const t = track(1, RED);
    r.update([t], [cand('alice', BLUE), cand('bob', GREEN_ORANGE)], 0);
    expect(r.evidence(1, 'alice')).toBeCloseTo(0.35, 9);
    observe(t);
    // Alice re-scans: her new signature matches perfectly; the old evidence must not dilute it.
    r.update([t], [cand('alice', RED), cand('bob', GREEN_ORANGE)], 0);
    expect(r.evidence(1, 'alice')).toBeCloseTo(1, 9);
    expect(t.identity.playerId).toBe('alice');
  });

  it('ignores duplicate candidates and reset() forgets everything', () => {
    const r = new IdentityResolver();
    const t = track(1, RED);
    r.update([t], [cand('alice', RED), cand('alice', BLUE), cand('bob', BLUE)], 0);
    expect(t.identity.playerId).toBe('alice');
    r.reset();
    expect(r.evidence(1, 'alice')).toBeNull();
  });

  it('only rewrites track.identity when it changes', () => {
    const r = new IdentityResolver();
    const t = track(1, RED);
    const cands = [cand('alice', RED)];
    r.update([t], cands, 0);
    const before = t.identity;
    r.update([t], cands, 0);
    expect(t.identity).toBe(before);
  });
});

describe('IdentityResolver — only the face visible', () => {
  /** A track at horizontal position `cx`, first and last seen at `time`. */
  const at = (id: number, descriptor: number[] | null, cx: number, time: number): Track => ({
    ...track(id, descriptor),
    landmarks: uprightPose({ cx, shoulderY: 0.9, shoulderW: 0.2, torsoH: 0.6, thighH: 0.4 }),
    firstSeen: time,
    lastSeen: time,
  });
  const single = [cand('alice', RED)];
  const several = [cand('alice', RED), cand('bob', BLUE)];

  for (const [name, cands] of [['one candidate', single], ['several candidates', several]] as const) {
    it(`hands the identity to the track that replaces a lost person (${name})`, () => {
      const r = new IdentityResolver();
      const seen = at(1, RED, 0.5, 1000);
      r.update([seen], [...cands], 1000);
      expect(seen.identity.playerId).toBe('alice');
      seen.stale = true;
      const face = at(2, null, 0.55, 1200);
      r.update([seen, face], [...cands], 1200);
      expect([seen.identity.playerId, face.identity.playerId]).toEqual([null, 'alice']);
      expect(face.identity.confidence).toBeLessThanOrEqual(0.5);
      // Kept for as long as no outfit is seen ...
      for (let i = 0; i < 10; i++) {
        observe(face);
        r.update([face], [...cands], 1300 + i * 100);
      }
      expect(face.identity.playerId).toBe('alice');
      // ... and dropped once the outfit says it is somebody else.
      face.descriptor = GREEN_ORANGE;
      for (let i = 0; i < 20; i++) {
        observe(face);
        r.update([face], [...cands], 3000 + i * 100);
      }
      expect(face.identity.playerId).toBeNull();
    });

    it(`does not hand over to far, late, ambiguous or already present people (${name})`, () => {
      const heirs: Track[][] = [
        [at(2, null, 0.9, 1200)],
        [at(2, null, 0.5, 2600)],
        [at(2, null, 0.45, 1200), at(3, null, 0.55, 1200)],
        [at(2, null, 0.5, 900)],
      ];
      for (const others of heirs) {
        const r = new IdentityResolver();
        r.update([at(1, RED, 0.5, 1000)], [...cands], 1000);
        r.update(others, [...cands], 1200);
        expect(others.map((t) => t.identity.playerId)).toEqual(others.map(() => null));
      }
    });

    it(`an outfit match wins over an identity kept without outfit (${name})`, () => {
      const r = new IdentityResolver();
      const seen = at(1, RED, 0.5, 1000);
      r.update([seen], [...cands], 1000);
      const face = at(2, null, 0.5, 1200);
      r.update([face], [...cands], 1200);
      expect(face.identity.playerId).toBe('alice');
      const alice = at(3, RED, 0.8, 1300);
      observe(face);
      r.update([face, alice], [...cands], 1300);
      expect([face.identity.playerId, alice.identity.playerId]).toEqual([null, 'alice']);
    });
  }
});
