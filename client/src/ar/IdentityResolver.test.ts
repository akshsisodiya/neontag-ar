import { describe, expect, it } from 'vitest';
import type { IdentityCandidate, Track } from '../types';
import { blendDescriptors, descriptorDistance } from './descriptor';
import { IdentityResolver } from './IdentityResolver';
import { syntheticDescriptor, uprightPose } from './test-helpers';

// Shirt bins: 0 = red, 8 = green, 16 = blue; trousers bin 26 = grey, 5 = orange.
const RED = syntheticDescriptor(0, 26);
const BLUE = syntheticDescriptor(16, 26);
const GREEN = syntheticDescriptor(8, 5);
const PINK = syntheticDescriptor(10, 5);

const cand = (playerId: string, signature: number[] | null): IdentityCandidate => ({ playerId, signature });
/** The red outfit with a share of blue shirt: distance to RED grows with `share`. */
const reddish = (share: number): number[] => blendDescriptors(RED, BLUE, share) as number[];

interface Body {
  x: number;
  outfit: number[] | null;
  partial?: boolean;
  w?: number;
}

/** A room seen by the camera: named people with their current look; each step is one detection frame (100 ms). */
class Room {
  readonly resolver = new IdentityResolver();
  readonly tracks = new Map<string, Track>();
  now = 1000;
  private nextId = 1;

  constructor(public cands: IdentityCandidate[]) {}

  /** `frames` detection frames in which exactly these people are detected. */
  see(people: Record<string, Body>, frames = 1): this {
    for (let i = 0; i < frames; i++) {
      this.now += 100;
      for (const [name, t] of this.tracks) {
        if (people[name]) continue;
        t.stale = true;
        if (this.now - t.lastSeen > 450) this.tracks.delete(name);
      }
      for (const [name, b] of Object.entries(people)) {
        let t = this.tracks.get(name);
        if (!t) {
          t = {
            id: this.nextId++,
            landmarks: [],
            descriptor: null,
            descriptorPartial: false,
            descriptorSeq: 0,
            firstSeen: this.now,
            lastSeen: this.now,
            matchedFrames: 0,
            stale: false,
            alpha: 1,
            identity: { playerId: null, confidence: 0 },
          };
          this.tracks.set(name, t);
        }
        const w = b.w ?? 0.1;
        t.landmarks = uprightPose({ cx: b.x, shoulderY: 0.4, shoulderW: w, torsoH: w * 2.5, thighH: w * 2 });
        t.lastSeen = this.now;
        t.stale = false;
        t.matchedFrames++;
        if (b.outfit) {
          t.descriptor = b.outfit;
          t.descriptorPartial = b.partial === true;
          t.descriptorSeq++;
        }
      }
      this.render();
    }
    return this;
  }

  render(): void {
    this.resolver.update([...this.tracks.values()], this.cands, this.now);
  }

  who(name: string): string | null | undefined {
    return this.tracks.get(name)?.identity.playerId;
  }

  confidence(name: string): number | undefined {
    return this.tracks.get(name)?.identity.confidence;
  }
}

const scanned = (): IdentityCandidate[] => [cand('alice', RED)];
const unscanned = (): IdentityCandidate[] => [cand('alice', null)];
const several = (): IdentityCandidate[] => [cand('alice', RED), cand('bob', BLUE)];

describe('IdentityResolver — naming people by outfit', () => {
  it('names a person after 3 matching readings, however often it is called in between', () => {
    const r = new Room(scanned()).see({ a: { x: 0.5, outfit: RED } }, 2);
    for (let i = 0; i < 10; i++) r.render();
    expect(r.who('a')).toBeNull();
    r.see({ a: { x: 0.5, outfit: RED } });
    expect(r.who('a')).toBe('alice');
    expect(r.confidence('a')).toBe(1);
  });

  it('confidence is 1 − distance, at least 0.3', () => {
    const look = reddish(0.3);
    const r = new Room(scanned()).see({ a: { x: 0.5, outfit: look } }, 3);
    expect(r.confidence('a')).toBeCloseTo(Math.max(0.3, 1 - (descriptorDistance(RED, look) as number)), 9);
  });

  it('gives several people their own names', () => {
    const r = new Room(several()).see({ a: { x: 0.3, outfit: BLUE }, b: { x: 0.7, outfit: RED } }, 3);
    expect([r.who('a'), r.who('b')]).toEqual(['bob', 'alice']);
  });

  it('does not name a person in another shirt, even with the same trousers', () => {
    for (const cands of [scanned(), [cand('alice', RED), cand('carol', PINK)]]) {
      const r = new Room(cands).see({ a: { x: 0.5, outfit: BLUE } }, 20);
      expect(r.who('a')).toBeNull();
    }
  });

  it('is stricter with bystanders around than with one opponent alone', () => {
    const look = reddish(0.65);
    const d = descriptorDistance(RED, look) as number;
    expect(d).toBeGreaterThan(0.5);
    expect(d).toBeLessThan(0.6);
    expect(new Room(scanned()).see({ a: { x: 0.5, outfit: look } }, 5).who('a')).toBe('alice');
    const crowd = new Room(scanned()).see({ a: { x: 0.3, outfit: look }, z: { x: 0.8, outfit: GREEN } }, 5);
    expect(crowd.who('a')).toBeNull();
    // Still strict shortly after the bystander left the picture.
    expect(crowd.see({ a: { x: 0.3, outfit: look } }, 5).who('a')).toBeNull();
  });

  it('labels one person at most, the clearly better match', () => {
    const r = new Room(scanned()).see(
      { p: { x: 0.2, outfit: reddish(0.3) }, q: { x: 0.5, outfit: RED }, s: { x: 0.8, outfit: null } },
      10,
    );
    expect([r.who('p'), r.who('q'), r.who('s')]).toEqual([null, 'alice', null]);
  });

  it('names nobody when two people or two players look the same', () => {
    const twins = new Room(scanned()).see({ a: { x: 0.3, outfit: RED }, b: { x: 0.7, outfit: RED } }, 20);
    expect([twins.who('a'), twins.who('b')]).toEqual([null, null]);
    const sameScan = new Room([cand('alice', RED), cand('bob', RED)]).see({ a: { x: 0.3, outfit: RED } }, 20);
    expect(sameScan.who('a')).toBeNull();
  });

  it('is not confused by a duplicate pose of the same person', () => {
    const r = new Room(scanned()).see({ a: { x: 0.5, outfit: RED }, dup: { x: 0.52, outfit: RED } }, 5);
    expect([r.who('a'), r.who('dup')].filter((x) => x === 'alice')).toHaveLength(1);
  });

  it('names nobody without candidates, and ignores malformed and duplicate ones', () => {
    expect(new Room([]).see({ a: { x: 0.5, outfit: RED } }, 5).who('a')).toBeNull();
    const r = new Room([cand('alice', RED), cand('alice', BLUE), cand('bob', [1, 2, 3])]);
    expect(r.see({ a: { x: 0.5, outfit: RED } }, 5).who('a')).toBe('alice');
  });
});

describe('IdentityResolver — keeping and correcting names', () => {
  it('one missed frame does not hand the name to a look-alike', () => {
    const real = { x: 0.7, outfit: reddish(0.2) };
    const lookAlike = { x: 0.3, outfit: reddish(0.35) };
    const r = new Room(scanned()).see({ real, lookAlike }, 5);
    expect(r.who('real')).toBe('alice');
    r.see({ lookAlike }).see({ real, lookAlike }, 10);
    expect([r.who('real'), r.who('lookAlike')]).toEqual(['alice', null]);
  });

  it('moves the name to a better match within a second, also when it is only a little better', () => {
    const lookAlike = { x: 0.3, outfit: reddish(0.35) };
    const real = { x: 0.7, outfit: reddish(0.2) };
    const r = new Room(scanned()).see({ lookAlike }, 5);
    expect(r.who('lookAlike')).toBe('alice');
    r.see({ lookAlike, real }, 10);
    expect([r.who('lookAlike'), r.who('real')]).toEqual([null, 'alice']);
  });

  it('drops a name after 4 full views of another outfit, never because of partial ones', () => {
    const r = new Room(several()).see({ a: { x: 0.5, outfit: RED } }, 5);
    r.see({ a: { x: 0.5, outfit: GREEN, partial: true } }, 20);
    expect(r.who('a')).toBe('alice');
    r.see({ a: { x: 0.5, outfit: GREEN } }, 3);
    expect(r.who('a')).toBe('alice');
    r.see({ a: { x: 0.5, outfit: GREEN } });
    expect(r.who('a')).toBeNull();
    // Good evidence brings it back.
    r.see({ a: { x: 0.5, outfit: RED } }, 3);
    expect(r.who('a')).toBe('alice');
  });

  it('starts over for a player who scanned again, but not for an equal copy of the scan', () => {
    const r = new Room(scanned()).see({ a: { x: 0.5, outfit: RED } }, 5);
    r.cands = [cand('alice', RED.slice())];
    r.see({ a: { x: 0.5, outfit: RED } });
    expect(r.who('a')).toBe('alice');
    r.cands = [cand('alice', GREEN)];
    r.see({ a: { x: 0.5, outfit: RED } });
    expect(r.who('a')).toBeNull();
  });

  it('forgets the name of a player who left, and everything on reset()', () => {
    const r = new Room(several()).see({ a: { x: 0.5, outfit: RED } }, 5);
    r.cands = [cand('bob', BLUE)];
    r.see({ a: { x: 0.5, outfit: RED } });
    expect(r.who('a')).toBeNull();
    const s = new Room(scanned()).see({ a: { x: 0.5, outfit: RED } }, 5);
    s.resolver.reset();
    s.render();
    expect(s.who('a')).toBeNull();
  });

  it('only rewrites track.identity when it changes', () => {
    const r = new Room(scanned()).see({ a: { x: 0.5, outfit: RED } }, 5);
    const before = r.tracks.get('a')!.identity;
    r.see({ a: { x: 0.5, outfit: RED } });
    expect(r.tracks.get('a')!.identity).toBe(before);
  });
});

describe('IdentityResolver — only the face visible', () => {
  for (const [title, cands] of [['one opponent', scanned], ['several opponents', several]] as const) {
    it(`keeps the name while no outfit is visible (${title})`, () => {
      const r = new Room(cands()).see({ a: { x: 0.5, outfit: RED } }, 5).see({ a: { x: 0.5, outfit: null } }, 100);
      expect(r.who('a')).toBe('alice');
    });

    it(`recognises a face framing by the part of the shirt in the picture (${title})`, () => {
      const r = new Room(cands()).see({ a: { x: 0.5, outfit: reddish(0.2), partial: true } }, 3);
      expect(r.who('a')).toBe('alice');
    });

    it(`hands the name to the track that replaces a lost person (${title})`, () => {
      const r = new Room(cands()).see({ a: { x: 0.5, outfit: RED } }, 5).see({}, 2).see({ face: { x: 0.55, outfit: null } });
      expect(r.who('face')).toBe('alice');
      expect(r.who('a')).toBeNull();
      expect(r.confidence('face')).toBe(0.5);
      r.see({ face: { x: 0.55, outfit: GREEN } }, 2);
      expect(r.who('face')).toBeNull();
    });

    it(`does not hand it over to far, late, much smaller or ambiguous people (${title})`, () => {
      const lost = (): Room => new Room(cands()).see({ a: { x: 0.5, outfit: RED }, z: { x: 0.95, outfit: GREEN } }, 5);
      const z = { x: 0.95, outfit: GREEN };
      expect(lost().see({ z }, 2).see({ z, f: { x: 0.75, outfit: null } }, 10).who('f')).toBeNull();
      expect(lost().see({ z }, 20).see({ z, f: { x: 0.5, outfit: null } }, 10).who('f')).toBeNull();
      expect(lost().see({ z }, 2).see({ z, f: { x: 0.5, outfit: null, w: 0.05 } }, 10).who('f')).toBeNull();
      const two = lost().see({ z }, 2).see({ z, f: { x: 0.44, outfit: null }, g: { x: 0.56, outfit: null } }, 10);
      expect([two.who('f'), two.who('g')]).toEqual([null, null]);
    });
  }

  it('gives each of two lost players their own name back, whatever the room order', () => {
    const a = { x: 0.43, w: 0.12, outfit: RED };
    const b = { x: 0.57, w: 0.12, outfit: BLUE };
    const faceA = { ...a, outfit: null };
    const faceB = { ...b, outfit: null };
    for (const cands of [several(), several().reverse()]) {
      const oneByOne = new Room(cands).see({ a, b }, 5).see({}, 7).see({ faceB }, 3).see({ faceB, faceA }, 5);
      expect([oneByOne.who('faceA'), oneByOne.who('faceB')]).toEqual(['alice', 'bob']);
      const together = new Room(cands).see({ a, b }, 5).see({}, 7).see({ faceB, faceA }, 5);
      expect([together.who('faceA'), together.who('faceB')]).toEqual(['alice', 'bob']);
      // A face halfway between them could be either.
      const middle = new Room(cands).see({ a, b }, 5).see({}, 7).see({ m: { x: 0.5, w: 0.12, outfit: null } }, 5);
      expect(middle.who('m')).toBeNull();
    }
  });

  it('gives the name back to the player when a stranger took over their track and shows only the face', () => {
    for (const cands of [scanned(), several()]) {
      const r = new Room(cands).see({ track: { x: 0.4, outfit: RED } }, 8);
      // The same track now shows a stranger's face; the player stands beside them in full view.
      r.see({ track: { x: 0.45, outfit: null }, player: { x: 0.7, outfit: reddish(0.05) } }, 20);
      expect([r.who('track'), r.who('player')]).toEqual([null, 'alice']);
      // Somebody who only resembles the player does not get it that way.
      const s = new Room(cands).see({ track: { x: 0.4, outfit: RED } }, 8);
      s.see({ track: { x: 0.45, outfit: null }, other: { x: 0.7, outfit: reddish(0.4) } }, 40);
      expect(s.who('track')).toBe('alice');
      expect(s.who('other')).not.toBe('alice');
    }
  });

  it('assumes a lone face is the only opponent, until somebody else shows up', () => {
    const r = new Room(scanned()).see({ a: { x: 0.4, outfit: null } }, 3);
    expect(r.who('a')).toBe('alice');
    expect(r.confidence('a')).toBe(0.4);
    r.see({ a: { x: 0.4, outfit: null }, z: { x: 0.8, outfit: null } });
    expect([r.who('a'), r.who('z')]).toEqual([null, null]);
  });

  it('does not guess between several opponents', () => {
    expect(new Room(several()).see({ a: { x: 0.4, outfit: null } }, 20).who('a')).toBeNull();
  });
});

describe('IdentityResolver — opponents without a scan', () => {
  const a = { x: 0.3, outfit: RED };
  const z = { x: 0.7, outfit: GREEN };

  it('names a person who is alone in view, and nobody in a crowd', () => {
    expect(new Room(unscanned()).see({ a }, 3).who('a')).toBe('alice');
    const crowd = new Room(unscanned()).see({ a, z }, 20);
    expect([crowd.who('a'), crowd.who('z')]).toEqual([null, null]);
  });

  it('learns the outfit, so the opponent is found again beside a bystander', () => {
    const r = new Room(unscanned()).see({ a }, 15).see({ a, z }, 5).see({ z }, 10);
    expect(r.who('z')).toBeNull();
    r.see({ a, z }, 3);
    expect([r.who('a'), r.who('z')]).toEqual(['alice', null]);
  });

  it('forgets a learned outfit after 10 s without that person', () => {
    const r = new Room(unscanned()).see({ a }, 15).see({ z }, 50);
    expect(r.who('z')).toBeNull();
    r.see({ z }, 70);
    expect(r.who('z')).toBe('alice');
  });

  it('a new scan replaces the learned outfit', () => {
    const r = new Room(unscanned()).see({ a }, 15);
    r.cands = [cand('alice', GREEN)];
    r.see({ a, z }, 5);
    expect([r.who('a'), r.who('z')]).toEqual([null, 'alice']);
  });

  it('several opponents: the only unscanned one is assumed only for a clear mismatch, not in a crowd', () => {
    const cands = [cand('alice', RED), cand('bob', BLUE), cand('ghost', null)];
    expect(new Room(cands).see({ z }, 3).who('z')).toBe('ghost');
    const two = new Room(cands).see({ z, y: { x: 0.2, outfit: PINK } }, 20);
    expect([two.who('z'), two.who('y')]).toEqual([null, null]);
    const crowd = { a, z, c: { x: 0.5, outfit: BLUE }, y: { x: 0.95, outfit: PINK } };
    expect(new Room(cands).see(crowd, 20).see({ z }, 20).who('z')).toBeNull();
    expect(new Room([cand('alice', RED), cand('g1', null), cand('g2', null)]).see({ z }, 20).who('z')).toBeNull();
  });
});
