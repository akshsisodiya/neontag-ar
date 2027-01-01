// The rules of a private place, the default. A public place: IdentityResolver.public.test.ts.
import { describe, expect, it, vi } from 'vitest';
import type { IdentityCandidate, Track } from '../types';
import { DEFAULT_BEST_FIT } from './BestFit';
import { Clothes, OLD_SCALE } from './clothes';
import { blendDescriptors, descriptorDistance } from './descriptor';
import { IdentityResolver } from './IdentityResolver';
import { syntheticDescriptor, uprightPose, wear } from './test-helpers';
import { COMPARED_AT_ONCE } from './spread';
import { DEFAULT_TRACKER_OPTIONS } from './Tracker';

// Shirt bins: 0 = red, 8 = green, 16 = blue; trousers bin 26 = grey, 5 = orange.
const RED = syntheticDescriptor(0, 26);
const BLUE = syntheticDescriptor(16, 26);
const GREEN = syntheticDescriptor(8, 5);
const ORANGE = syntheticDescriptor(3, 14);

const cand = (playerId: string, signature: number[] | null): IdentityCandidate => ({ playerId, signature });
/** The red outfit with a share of blue shirt: distance to RED grows with `share`. */
const reddish = (share: number): number[] => blendDescriptors(RED, BLUE, share) as number[];

interface Body {
  x: number;
  outfit: number[] | null;
  /** The newer description. */
  worn?: Uint8Array;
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
        if (this.now - t.lastSeen > DEFAULT_TRACKER_OPTIONS.coastMs) this.tracks.delete(name);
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
          t.outfit = b.worn ?? null;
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

  id = (name: string): number => this.tracks.get(name)?.id ?? -1;
  sure = (name: string): boolean | undefined => this.tracks.get(name)?.identity.sure;
  why = (name: string): string | undefined => this.resolver.fit(this.id(name))?.reason;
  pick = (name: string, player = 'alice'): boolean => this.resolver.pick(this.id(name), player);
  not = (name: string, player = 'alice'): void => this.resolver.dismiss(this.id(name), player);
  /** Everybody who has a name. */
  names(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, t] of this.tracks) if (t.identity.playerId) out[name] = t.identity.playerId;
    return out;
  }
}

const scanned = (): IdentityCandidate[] => [cand('alice', RED)];
const unscanned = (): IdentityCandidate[] => [cand('alice', null)];
const several = (): IdentityCandidate[] => [cand('alice', RED), cand('bob', BLUE)];

/** The red outfit as another light shows it: at about this distance from the scan. */
function redAt(distance: number, towards = BLUE): number[] {
  for (let w = 0; w <= 1; w += 0.002) {
    const d = blendDescriptors(RED, towards, w) as number[];
    if ((descriptorDistance(RED, d) as number) >= distance) return d;
  }
  throw new Error('not reachable');
}

describe('BestFit: one opponent', () => {
  it('gives the name after 2 pictures, however often it is drawn in between', () => {
    const r = new Room(scanned()).see({ a: { x: 0.5, outfit: RED } });
    for (let i = 0; i < 10; i++) r.render();
    expect([r.who('a'), r.why('a')]).toEqual([null, 'second_reading']);
    r.see({ a: { x: 0.5, outfit: RED } });
    expect([r.who('a'), r.sure('a'), r.why('a')]).toEqual(['alice', true, 'named']);
  });

  it('also in other light, and beside strangers', () => {
    const others = { y: { x: 0.2, outfit: GREEN }, z: { x: 0.8, outfit: GREEN } };
    const r = new Room(scanned()).see({ ...others, a: { x: 0.5, outfit: redAt(0.7) } }, 2);
    expect([r.names(), r.sure('a')]).toEqual([{ a: 'alice' }, false]);
  });

  it('not to somebody in clearly other clothes, as long as others are around', () => {
    const r = new Room(scanned()).see({ z: { x: 0.5, outfit: GREEN }, y: { x: 0.9, outfit: ORANGE } }, 10);
    expect([r.who('z'), r.why('z')]).toEqual([null, 'too_far']);
    // Alone in view, but y was there a moment ago.
    r.see({ z: { x: 0.5, outfit: GREEN } }, 95);
    expect(r.who('z')).toBeNull();
    // Nobody else for 10 s: there is no stranger who could take the name from the player.
    r.see({ z: { x: 0.5, outfit: GREEN } }, 10);
    expect([r.who('z'), r.sure('z')]).toEqual(['alice', false]);
    // Somebody else comes: the usual limits hold again.
    r.see({ z: { x: 0.5, outfit: GREEN }, y: { x: 0.9, outfit: ORANGE } }, 5);
    expect(r.names()).toEqual({});
  });

  it('alone in very different light: a name by the newer description too, but not with nothing in common', () => {
    const scan = wear({ top: [190, 30, 40], legs: [70, 90, 130] });
    const named = (top: [number, number, number], legs: [number, number, number]): unknown[] => {
      const seen = wear({ top, legs });
      const r = new Room([{ ...cand('alice', scan.descriptor), outfit: scan.text }]).see({ a: { x: 0.5, outfit: seen.descriptor, worn: seen.outfit } }, 5);
      const fit = OLD_SCALE.slope * (OLD_SCALE.neutral - (r.resolver.describe(r.id('a'))?.distances[0].distance as number));
      return [fit < DEFAULT_BEST_FIT.floor, fit < DEFAULT_BEST_FIT.aloneFloor, r.who('a')];
    };
    expect(named([190, 30, 40], [240, 240, 235])).toEqual([false, false, 'alice']);
    expect(named([120, 20, 90], [40, 40, 60])).toEqual([true, false, 'alice']);
    expect(named([40, 190, 60], [240, 240, 90])).toEqual([true, true, null]);
  });

  it('a second pose found on the same person is no company', () => {
    const r = new Room(scanned()).see({ a: { x: 0.5, outfit: GREEN }, twice: { x: 0.51, outfit: GREEN } }, 4);
    expect(Object.values(r.names())).toEqual(['alice']);
  });

  it('whose outfit cannot be read, or who has no scan: somebody in view has the name, unsure', () => {
    const face = { a: { x: 0.5, outfit: null }, z: { x: 0.8, outfit: null } };
    for (const r of [new Room(scanned()).see(face, 2), new Room(unscanned()).see(face, 2), new Room(unscanned()).see({ a: { x: 0.5, outfit: RED } }, 2)]) {
      expect(Object.values(r.names())).toEqual(['alice']);
      expect(r.sure(Object.keys(r.names())[0])).toBe(false);
    }
  });

  it('a stranger has the name; the real player appears and takes it at once', () => {
    for (const [stranger, real] of [[null, RED], [null, redAt(0.6)], [redAt(0.6), redAt(0.45)], [redAt(0.8, GREEN), redAt(0.6)]]) {
      const s = { s: { x: 0.3, outfit: stranger } };
      const r = new Room(scanned()).see(s, 30);
      expect(r.names()).toEqual({ s: 'alice' });
      expect(r.see({ ...s, a: { x: 0.7, outfit: real } }, 2).names()).toEqual({ a: 'alice' });
      expect(r.why('s')).toBe('better_elsewhere');
    }
  });

  it('two who fit equally: one of them keeps the name', () => {
    const r = new Room(scanned()).see({ a: { x: 0.3, outfit: RED }, b: { x: 0.7, outfit: RED } }, 2);
    const first = r.names();
    expect(Object.values(first)).toEqual(['alice']);
    for (let i = 0; i < 20; i++) expect(r.see({ a: { x: 0.3, outfit: redAt(0.05 * (i % 2)) }, b: { x: 0.7, outfit: RED } }).names()).toEqual(first);
  });
});

describe('BestFit: several opponents', () => {
  it('the best pairs first, one name per person', () => {
    const a = { x: 0.3, outfit: redAt(0.3) };
    const b = { x: 0.7, outfit: redAt(0.6) };
    expect(new Room(several()).see({ a, b }, 2).names()).toEqual({ a: 'alice', b: 'bob' });
  });

  it('two similar opponents both keep a name, and the better pair wins when one was wrong', () => {
    const cands = [cand('alice', RED), cand('bob', redAt(0.25))];
    const r = new Room(cands);
    // Only Bob is there, in light that makes him look like Alice.
    r.see({ b: { x: 0.7, outfit: redAt(0.05) } }, 5);
    expect([r.names(), r.sure('b')]).toEqual([{ b: 'alice' }, true]);
    r.see({ b: { x: 0.7, outfit: redAt(0.2) }, a: { x: 0.3, outfit: RED } }, 3);
    for (let i = 0; i < 20; i++) expect(Object.values(r.see({ b: { x: 0.7, outfit: redAt(0.2) }, a: { x: 0.3, outfit: RED } }).names()).sort()).toEqual(['alice', 'bob']);
  });

  it('is unsure when two players fit equally', () => {
    const r = new Room([cand('alice', RED), cand('bob', RED)]).see({ a: { x: 0.5, outfit: RED } }, 3);
    expect([Object.keys(r.names()), r.sure('a')]).toEqual([['a'], false]);
  });

  it('says why a person has no name; a player without a scan is only named by the user', () => {
    const r = new Room([cand('alice', RED), cand('bob', null)]).see({ f: { x: 0.2, outfit: null }, z: { x: 0.8, outfit: GREEN } }, 20);
    expect([r.names(), r.why('f'), r.why('z')]).toEqual([{}, 'not_read', 'too_far']);
    expect(r.pick('z', 'bob')).toBe(true);
    expect(r.names()).toEqual({ z: 'bob' });
    const none = new Room([cand('alice', null), cand('bob', null)]).see({ z: { x: 0.8, outfit: GREEN } }, 20);
    expect([none.names(), none.why('z')]).toEqual([{}, 'no_scan']);
    expect(new Room([]).see({ z: { x: 0.8, outfit: GREEN } }, 5).resolver.describe(1)).toMatchObject({ playerId: null, reason: 'no_players', distances: [] });
  });

  it('a second pose found on the same person gets no second name', () => {
    const r = new Room(several()).see({ a: { x: 0.5, outfit: RED }, dup: { x: 0.52, outfit: redAt(0.4) } }, 10);
    expect([r.names(), r.why('dup')]).toEqual([{ a: 'alice' }, 'same_place']);
  });

  it('two players in line, one behind the other: their outfits differ, so both have a name', () => {
    const r = new Room(several()).see({ a: { x: 0.5, outfit: RED }, b: { x: 0.54, outfit: BLUE } }, 2);
    expect(r.names()).toEqual({ a: 'alice', b: 'bob' });
  });

  it('ignores malformed and duplicate players', () => {
    const r = new Room([cand('alice', RED), cand('alice', BLUE), cand('bob', [1, 2, 3])]);
    expect(r.see({ a: { x: 0.5, outfit: RED } }, 2).names()).toEqual({ a: 'alice' });
  });
});

describe('BestFit: gaps', () => {
  for (const [title, cands] of [['one opponent', scanned], ['several opponents', several]] as const) {
    it(`undetected for 2 s: named again within 2 pictures, here or elsewhere (${title})`, () => {
      for (const x of [0.52, 0.9]) {
        const r = new Room(cands()).see({ a: { x: 0.5, outfit: RED } }, 10).see({}, 20);
        expect(r.names()).toEqual({});
        expect(r.see({ b: { x, outfit: redAt(0.3) } }, 2).names()).toEqual({ b: 'alice' });
      }
    });

    it(`undetected for less than a second, found again elsewhere: the lost track does not block the name (${title})`, () => {
      const r = new Room(cands()).see({ a: { x: 0.2, outfit: RED } }, 10).see({}, 2);
      expect(r.see({ b: { x: 0.8, outfit: redAt(0.15) } }, 2).names()).toEqual({ b: 'alice' });
    });

    it(`keeps the name while no outfit or only a part of it is visible, and hands it to a face at the same place (${title})`, () => {
      const r = new Room(cands()).see({ a: { x: 0.5, outfit: RED } }, 5).see({ a: { x: 0.5, outfit: null } }, 50);
      expect(r.see({ a: { x: 0.5, outfit: GREEN, partial: true } }, 20).names()).toEqual({ a: 'alice' });
      const back = new Room(cands()).see({ a: { x: 0.5, outfit: RED } }, 5).see({}, 15).see({ face: { x: 0.55, outfit: null } });
      expect([back.names(), back.sure('face')]).toEqual([{ face: 'alice' }, false]);
    });

    it(`recognises a close face by the part of the shirt in the picture (${title})`, () => {
      expect(new Room(cands()).see({ a: { x: 0.5, outfit: redAt(0.3), partial: true } }, 2).names()).toEqual({ a: 'alice' });
    });
  }

  it('one missed picture does not hand the name to a look-alike', () => {
    const a = { x: 0.7, outfit: redAt(0.2) };
    const l = { x: 0.3, outfit: redAt(0.35) };
    const r = new Room(scanned()).see({ a, l }, 5).see({ l }, 3);
    expect(r.names()).toEqual({ a: 'alice' });
    expect(r.see({ a, l }, 5).names()).toEqual({ a: 'alice' });
  });

  it('who comes back looking much less like the scan than before is named as fast as anybody', () => {
    const others = { y: { x: 0.2, outfit: GREEN }, z: { x: 0.8, outfit: GREEN } };
    for (const around of [{}, others]) {
      for (const picked of [false, true]) {
        const r = new Room(scanned()).see({ ...around, a: { x: 0.5, outfit: redAt(0.1) } }, 20);
        if (picked) r.pick('a');
        r.see(around, 40);
        expect(r.see({ ...around, b: { x: 0.5, outfit: redAt(0.7) } }, 2).names()).toEqual({ b: 'alice' });
      }
    }
  });

  it('a name goes after 4 pictures of somebody else, and comes back with the outfit', () => {
    const r = new Room(several()).see({ a: { x: 0.5, outfit: RED } }, 5);
    const z = { a: { x: 0.5, outfit: GREEN } };
    expect(r.see(z, 3).who('a')).toBe('alice');
    expect(r.see(z).who('a')).toBeNull();
    expect(r.see({ a: { x: 0.5, outfit: RED } }, 2).who('a')).toBe('alice');
  });
});

describe('BestFit: what the user says', () => {
  const s = { x: 0.3, outfit: GREEN };
  const a = { x: 0.7, outfit: RED };

  it('a picked name is shown at once, holds on the person and moves away from the other one', () => {
    const r = new Room(scanned()).see({ s, a }, 5);
    expect(r.names()).toEqual({ a: 'alice' });
    expect([r.pick('s'), r.names(), r.why('s')]).toEqual([true, { s: 'alice' }, 'picked']);
    expect(r.see({ s, a }, 50).names()).toEqual({ s: 'alice' });
    expect(r.see({ s: { x: 0.3, outfit: BLUE }, a }, 20).names()).toEqual({ s: 'alice' });
    expect([r.pick('s', 'nobody'), r.resolver.pick(99, 'alice')]).toEqual([false, false]);
  });

  it('their outfit in this light is known for the rest of the match, also when it was read only later', () => {
    const dark = { x: 0.9, outfit: GREEN };
    for (const first of [GREEN, null]) {
      const r = new Room(several()).see({ s: { ...s, outfit: first } }, 3);
      r.pick('s');
      r.see({ s }, 5).see({}, 30);
      expect(r.see({ dark }, 2).names()).toEqual({ dark: 'alice' });
      expect(r.sure('dark')).toBe(true);
    }
    const r = new Room(several()).see({ s }, 3);
    r.pick('s');
    r.resolver.forgetPeople();
    expect(r.see({}, 20).see({ dark }, 2).names()).toEqual({ dark: 'alice' });
    r.resolver.reset();
    expect(r.see({}, 20).see({ dark }, 20).names()).toEqual({});
  });

  it('nobody has to fit as well as a picked person: the scan still counts', () => {
    const r = new Room(scanned()).see({ s }, 3);
    r.pick('s');
    expect(r.see({ s }, 50).see({}, 30).see({ a: { x: 0.7, outfit: redAt(0.3) } }, 2).names()).toEqual({ a: 'alice' });
  });

  it('NOT: the name goes at once, does not come back to them, and is free for the real player', () => {
    const r = new Room(scanned()).see({ s: { ...s, outfit: null } }, 5);
    expect(r.names()).toEqual({ s: 'alice' });
    r.not('s');
    expect([r.names(), r.why('s')]).toEqual([{}, 'dismissed']);
    r.see({ s: { ...s, outfit: RED } }, 30);
    expect(r.names()).toEqual({});
    expect(r.see({ s: { ...s, outfit: RED }, a: { x: 0.7, outfit: redAt(0.5) } }, 2).names()).toEqual({ a: 'alice' });
    // A pick says otherwise.
    r.pick('s');
    expect(r.see({ s: { ...s, outfit: RED }, a }, 10).names()).toEqual({ s: 'alice' });
  });

  it('NOT after a pick forgets what the pick taught', () => {
    const r = new Room(several()).see({ s }, 3);
    r.pick('s');
    r.not('s');
    expect(r.see({}, 20).see({ b: { x: 0.9, outfit: GREEN } }, 20).names()).toEqual({});
  });

  it('a wrong pick that is corrected does not come back', () => {
    const b = { x: 0.5, outfit: BLUE };
    const r = new Room(several()).see({ b }, 5);
    r.pick('b', 'alice');
    r.see({}, 30).see({ b }, 5);
    r.pick('b', 'bob');
    for (let i = 0; i < 3; i++) expect(r.see({}, 30).see({ b }, 2).names()).toEqual({ b: 'bob' });
    // Also when the correction came before the outfit was read again.
    const q = new Room(several()).see({ b }, 5);
    q.pick('b', 'alice');
    q.see({}, 15).see({ c: { x: 0.5, outfit: null } });
    expect(q.names()).toEqual({ c: 'alice' });
    q.pick('c', 'bob');
    expect(q.see({}, 30).see({ b }, 2).names()).toEqual({ b: 'bob' });
  });

  it('no scan at all: the user picks, and the player is found again beside strangers', () => {
    const r = new Room(unscanned()).see({ s, a }, 5);
    r.pick('a');
    expect(r.see({ s, a }, 5).see({ s }, 30).names()).toEqual({});
    expect(r.see({ s, b: { x: 0.9, outfit: redAt(0.3) } }, 2).names()).toEqual({ b: 'alice' });
  });
});

describe('BestFit: players at whom a shot does not count', () => {
  const ally = (signature: number[] | null): IdentityCandidate => ({ ...cand('alice', signature), ally: true });
  const away = (playerId: string, signature: number[] | null): IdentityCandidate => ({ ...cand(playerId, signature), away: true });

  it('a teammate needs a good fit: an enemy who was not scanned is nobody, not the teammate', () => {
    const r = new Room([ally(RED), cand('bob', null)]).see({ z: { x: 0.5, outfit: redAt(0.7) } }, 20);
    expect([r.names(), r.why('z')]).toEqual([{}, 'too_far']);
    expect(r.see({ z: { x: 0.5, outfit: redAt(0.4) } }, 2).names()).toEqual({ z: 'alice' });
    // Kept with a little less, and while nothing can be read.
    expect(r.see({ z: { x: 0.5, outfit: redAt(0.55) } }, 20).see({ z: { x: 0.5, outfit: null } }, 20).names()).toEqual({ z: 'alice' });
    expect(r.see({ z: { x: 0.5, outfit: redAt(0.7) } }, 4).names()).toEqual({});
  });

  it('a weak fit with a teammate does not keep an enemy from their name', () => {
    const r = new Room([ally(RED), cand('bob', GREEN)]).see({ b: { x: 0.5, outfit: blendDescriptors(RED, GREEN, 0.6) as number[] } }, 2);
    expect(r.resolver.describe(r.id('b'))?.distances[0].distance).toBeLessThan(0.75);
    expect(r.names()).toEqual({ b: 'bob' });
  });

  it('a teammate who was lost is named again where they stood, also without an outfit', () => {
    const r = new Room([ally(RED), cand('bob', BLUE)]).see({ a: { x: 0.5, outfit: RED } }, 5).see({}, 15);
    expect(r.see({ f: { x: 0.52, outfit: null } }, 10).names()).toEqual({ f: 'alice' });
  });

  it('an enemy close up, where a teammate was lost, does not stay the teammate', () => {
    const r = new Room([ally(RED), cand('bob', BLUE)]).see({ a: { x: 0.5, outfit: RED } }, 5).see({}, 13);
    expect(r.see({ b: { x: 0.5, outfit: null } }, 2).names()).toEqual({ b: 'alice' });
    const worn = blendDescriptors(BLUE, GREEN, 0.3) as number[];
    expect(descriptorDistance(BLUE, worn)).toBeGreaterThan(0.2);
    expect(r.see({ b: { x: 0.5, outfit: worn, partial: true } }, 2).names()).toEqual({ b: 'bob' });
  });

  it('a teammate who fits moderately is nobody, not an enemy who fits worse', () => {
    const worn = redAt(0.6);
    let share = 0;
    while ((descriptorDistance(blendDescriptors(worn, GREEN, share), worn) ?? 0) < 0.78) share += 0.01;
    const bobs = blendDescriptors(worn, GREEN, share) as number[];
    const see = { a: { x: 0.5, outfit: worn } };
    const r = new Room([ally(RED), cand('bob', bobs)]).see(see, 20);
    expect(r.names()).toEqual({});
    // The user knows better.
    r.resolver.dismiss(r.id('a'), 'alice');
    expect(r.see(see, 2).names()).toEqual({ a: 'bob' });
    // The teammate is somebody else in view, so this one can be the enemy.
    const both = new Room([ally(RED), cand('bob', bobs)]).see({ x: { x: 0.2, outfit: RED }, a: { x: 0.8, outfit: worn } }, 5);
    expect(both.names()).toEqual({ x: 'alice', a: 'bob' });
  });

  it('an opponent without a connection: the other one counts as the only one, and comes first', () => {
    const r = new Room([cand('alice', null), away('bob', BLUE)]).see({ a: { x: 0.5, outfit: RED } }, 2);
    expect(r.names()).toEqual({ a: 'alice' });
    const near = new Room([cand('alice', RED), away('bob', redAt(0.3))]).see({ a: { x: 0.5, outfit: redAt(0.35) } }, 2);
    expect(near.names()).toEqual({ a: 'alice' });
  });

  it('a short loss of the connection takes no name away and forgets no pick', () => {
    const r = new Room(several()).see({ a: { x: 0.3, outfit: RED }, b: { x: 0.7, outfit: BLUE } }, 5);
    r.pick('b', 'bob');
    for (const c of [[cand('alice', RED), away('bob', BLUE)], several(), [away('alice', RED), away('bob', BLUE)], several()]) {
      r.cands = c;
      expect(r.see({ a: { x: 0.3, outfit: RED }, b: { x: 0.7, outfit: BLUE } }, 5).names()).toEqual({ a: 'alice', b: 'bob' });
      expect(r.why('b')).toBe('picked');
    }
  });

  it('the only opponent loses the connection: the guess stays', () => {
    const r = new Room(unscanned()).see({ a: { x: 0.5, outfit: RED } }, 5);
    r.cands = [away('alice', null)];
    expect(r.see({ a: { x: 0.5, outfit: RED } }, 20).names()).toEqual({ a: 'alice' });
  });
});

describe('BestFit: the players in the room', () => {
  it('starts over for a player who scanned again, but not for an equal copy of the scan', () => {
    const r = new Room(scanned()).see({ a: { x: 0.5, outfit: BLUE } }, 3);
    r.pick('a');
    r.cands = [cand('alice', RED.slice())];
    expect(r.see({ a: { x: 0.5, outfit: BLUE } }).who('a')).toBe('alice');
    r.cands = [cand('alice', GREEN)];
    expect(r.see({ a: { x: 0.5, outfit: BLUE }, y: { x: 0.9, outfit: ORANGE } }, 10).who('a')).toBeNull();
  });

  it('forgets a player who left, not what is known about the others', () => {
    const r = new Room(several()).see({ a: { x: 0.3, outfit: GREEN }, b: { x: 0.7, outfit: BLUE } }, 5);
    r.pick('a');
    r.cands = [cand('alice', RED)];
    expect(r.see({ a: { x: 0.3, outfit: GREEN }, b: { x: 0.7, outfit: BLUE } }, 5).names()).toEqual({ a: 'alice' });
  });

  it('a full room is compared in several steps, and an unchanged room costs nothing', () => {
    const shades = Array.from({ length: 7 }, (_, i) => reddish(i / 7));
    const room = (): IdentityCandidate[] => shades.map((d, i) => cand(`p${i}`, d.slice()));
    const people = Object.fromEntries([0, 2, 4, 6].map((k, i) => [`p${k}`, { x: 0.15 + 0.23 * i, outfit: shades[k] }]));
    const r = new Room(room());
    const compared = vi.spyOn(Clothes.prototype, 'distance');
    const count = (step: () => void): number => {
      compared.mockClear();
      step();
      return compared.mock.calls.length;
    };
    try {
      expect(count(() => r.see(people))).toBe(28);
      r.see(people);
      expect(r.names()).toEqual({ p0: 'p0', p2: 'p2', p4: 'p4', p6: 'p6' });
      for (let i = 0; i < 5; i++) r.render();
      expect(count(() => r.see(people))).toBe(COMPARED_AT_ONCE);
      expect([1, 2, 3].map(() => count(() => r.render()))).toEqual([12, 4, 0]);
      // A picture with every step: everybody is still compared in turn.
      expect([1, 2, 3].map(() => count(() => r.see(people)))).toEqual([12, 12, 12]);
      expect(r.names()).toEqual({ p0: 'p0', p2: 'p2', p4: 'p4', p6: 'p6' });
      while (count(() => r.render()) > 0);
      r.cands = room();
      expect(count(() => r.render())).toBe(0);
      r.cands = [...room(), cand('new', GREEN)];
      expect(count(() => r.render())).toBe(4);
    } finally {
      compared.mockRestore();
    }
  });

  it('only rewrites track.identity when it changes', () => {
    const r = new Room(scanned()).see({ a: { x: 0.5, outfit: RED } }, 5);
    const before = r.tracks.get('a')!.identity;
    r.see({ a: { x: 0.5, outfit: RED } });
    expect(r.tracks.get('a')!.identity).toBe(before);
  });

  it('tells the testers distance and limit', () => {
    const r = new Room(several()).see({ a: { x: 0.5, outfit: RED } }, 2);
    const d = r.resolver.describe(r.id('a'));
    expect(d).toMatchObject({ playerId: 'alice', sure: true, reason: 'named', distances: [{ playerId: 'alice', distance: 0 }, { playerId: 'bob' }] });
    expect(d?.limit).toBeCloseTo(0.86);
  });
});
