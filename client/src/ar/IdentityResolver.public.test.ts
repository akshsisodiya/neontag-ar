// Public place: colours only suggest, movement or the user confirms. The rules of a private place: BestFit.test.ts.
import { describe, expect, it } from 'vitest';
import type { IdentityCandidate, Track } from '../types';
import { blendDescriptors } from './descriptor';
import { DEFAULT_IDENTITY_OPTIONS, IdentityResolver } from './IdentityResolver';
import type { Evidence, MovementSource } from './movement';
import { syntheticDescriptor, uprightPose } from './test-helpers';
import { DEFAULT_TRACKER_OPTIONS } from './Tracker';

const RED = syntheticDescriptor(0, 26);
const BLUE = syntheticDescriptor(16, 26);
const GREEN = syntheticDescriptor(8, 5);
/** Fits red about as well as red clothes usually do in another light. */
const REDDISH = blendDescriptors(RED, BLUE, 0.35) as number[];

const cand = (playerId: string, signature: number[] | null): IdentityCandidate => ({ playerId, signature });

class FakeMovement implements MovementSource {
  readonly scores = new Map<string, number>();
  readonly log: string[] = [];
  fresh = true;
  set(track: number, player: string, score: number): void {
    this.scores.set(`${track}/${player}`, score);
  }
  evidence(track: number, player: string): Evidence | null {
    const score = this.scores.get(`${track}/${player}`);
    return score === undefined ? null : { score, fresh: this.fresh };
  }
  crossed(track: number, apart: boolean): void {
    this.log.push(`crossed ${track}${apart ? ' apart' : ''}`);
    for (const [k, v] of this.scores) if (k.startsWith(`${track}/`)) this.scores.set(k, v / 2);
  }
  moved(from: number, to: number): void {
    this.log.push(`moved ${from} ${to}`);
    for (const [k, v] of [...this.scores]) if (k.startsWith(`${from}/`)) this.scores.set(k.replace(`${from}/`, `${to}/`), v / 2);
  }
  known(track: number, player: string | null): void {
    this.log.push(`known ${track} ${player}`);
  }
}

interface Body {
  x: number;
  outfit: number[] | null;
}

class Room {
  readonly resolver = new IdentityResolver();
  readonly movement = new FakeMovement();
  readonly tracks = new Map<string, Track>();
  now = 1000;
  private nextId = 1;

  constructor(readonly cands: IdentityCandidate[], movement = true) {
    this.resolver.setPlace('public');
    if (movement) this.resolver.setMovement(this.movement);
  }

  /** One picture every 100 ms; `delay`: how late it arrives, while the screen is drawn every 20 ms. */
  see(people: Record<string, Body>, frames = 1, delay = 0): this {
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
            id: this.nextId++, landmarks: [], descriptor: null, descriptorPartial: false, descriptorSeq: 0, firstSeen: this.now, lastSeen: this.now,
            matchedFrames: 0, stale: false, alpha: 1, identity: { playerId: null, confidence: 0 },
          };
          this.tracks.set(name, t);
        }
        t.landmarks = uprightPose({ cx: b.x, shoulderY: 0.4, shoulderW: 0.1, torsoH: 0.25, thighH: 0.2 });
        Object.assign(t, { lastSeen: this.now, stale: false, matchedFrames: t.matchedFrames + 1 });
        if (b.outfit) Object.assign(t, { descriptor: b.outfit, descriptorSeq: t.descriptorSeq + 1 });
      }
      for (let d = delay; d < 100 + delay; d += delay ? 20 : 100) this.resolver.update([...this.tracks.values()], this.cands, this.now + d);
    }
    return this;
  }

  id = (name: string): number => this.tracks.get(name)?.id ?? -1;
  who = (name: string): string | null | undefined => this.tracks.get(name)?.identity.playerId;
  maybe = (name: string): string | null => this.resolver.candidate(this.id(name));
  tap = (name: string, player = 'anna'): boolean => this.resolver.confirmByTap(this.id(name), player);
  fits(name: string, score: number, player = 'anna'): this {
    this.movement.set(this.id(name), player, score);
    return this;
  }
}

const one = (): IdentityCandidate[] => [cand('anna', RED)];
const two = (): IdentityCandidate[] => [cand('anna', RED), cand('ben', BLUE)];
const a = { x: 0.2, outfit: REDDISH };
const z = { x: 0.8, outfit: GREEN };
const { confirmAt, confirmLooseAt } = DEFAULT_IDENTITY_OPTIONS;
const ENOUGH = confirmAt + 1.5;

describe('IdentityResolver in a public place: candidates', () => {
  it('only suggests the person whom the colours name', () => {
    const r = new Room(two()).see({ a, z }, 2);
    expect(r.maybe('a')).toBeNull();
    r.see({ a, z }, 20);
    expect([r.who('a'), r.maybe('a'), r.who('z'), r.maybe('z')]).toEqual([null, 'anna', null, null]);
  });

  it('names nobody for being alone in view or for a face, but offers it for a tap', () => {
    for (const cands of [one(), [cand('anna', null)]]) {
      const r = new Room(cands).see({ a: { x: 0.5, outfit: null } }, 40);
      expect([r.who('a'), r.maybe('a')]).toEqual([null, 'anna']);
    }
    const other = new Room(one()).see({ z }, 20);
    expect(other.maybe('z')).toBeNull();
  });

  it('suggests the only player without a scan for people who are clearly none of the others', () => {
    const r = new Room([cand('anna', RED), cand('ben', null)]).see({ a, z }, 5);
    expect([r.maybe('a'), r.maybe('z')]).toEqual(['anna', 'ben']);
    expect(r.tap('z', 'ben')).toBe(true);
    // Ben has a name now: nobody else is offered as Ben.
    r.see({ a, z, y: { x: 0.5, outfit: GREEN } }, 5);
    expect([r.who('z'), r.maybe('y')]).toEqual(['ben', null]);
  });

  it('a private place, the default, knows no candidates; changing the place forgets everybody', () => {
    const r = new Room(one());
    r.resolver.setPlace('private');
    r.see({ a }, 5);
    expect([r.who('a'), r.maybe('a'), r.tap('a')]).toEqual(['anna', null, false]);
    r.resolver.setPlace('public');
    r.see({ a });
    expect(r.who('a')).toBeNull();
  });
});

describe('IdentityResolver in a public place: movement', () => {
  it('confirms a candidate from the limit on', () => {
    const r = new Room(two()).see({ a, z }, 5).fits('a', confirmAt - 1.5).see({ a, z });
    expect(r.who('a')).toBeNull();
    r.fits('a', ENOUGH).see({ a, z });
    expect([r.who('a'), r.maybe('a')]).toEqual(['anna', null]);
    expect(r.movement.log).toContain(`known ${r.id('a')} anna`);
  });

  it('never names a person whose colours do not fit', () => {
    const r = new Room(two()).see({ a, z }, 5).fits('z', 12).see({ a, z }, 5);
    expect([r.who('z'), r.who('a')]).toEqual([null, null]);
  });

  it('asks for more without outfit evidence', () => {
    const face = { a: { x: 0.5, outfit: null } };
    const r = new Room(one()).see(face, 5).fits('a', confirmLooseAt - 0.1).see(face);
    expect(r.who('a')).toBeNull();
    expect(r.fits('a', confirmLooseAt).see(face).who('a')).toBe('anna');
  });

  it('does not confirm while somebody else fits the phone, or another phone fits the person, as well', () => {
    const r = new Room(two()).see({ a, z }, 5).fits('a', ENOUGH).fits('z', ENOUGH).see({ a, z });
    expect(r.who('a')).toBeNull();
    r.fits('z', 0).fits('a', ENOUGH, 'ben').see({ a, z });
    expect(r.who('a')).toBeNull();
    expect(r.fits('a', 0, 'ben').see({ a, z }).who('a')).toBe('anna');
  });

  it('silence of the phone gives no new name and takes none away', () => {
    const r = new Room(one()).see({ a }, 5).fits('a', ENOUGH);
    r.movement.fresh = false;
    expect(r.see({ a }, 5).who('a')).toBeNull();
    r.movement.fresh = true;
    expect(r.see({ a }).who('a')).toBe('anna');
    r.movement.fresh = false;
    expect(r.fits('a', -3).see({ a }, 50).who('a')).toBe('anna');
  });

  it('keeps the name while the person stands still, and drops it on a clear contradiction; the tap stays possible', () => {
    const r = new Room(one()).see({ a }, 5).fits('a', ENOUGH).see({ a }).fits('a', 0).see({ a }, 50);
    expect(r.who('a')).toBe('anna');
    r.fits('a', -1).see({ a });
    expect([r.who('a'), r.maybe('a')]).toEqual([null, 'anna']);
  });

  it('a stranger in the same clothes does not keep the name from the person who moves like the phone', () => {
    const s = { x: 0.8, outfit: RED };
    const r = new Room(one()).see({ s }, 5);
    expect(r.maybe('s')).toBe('anna');
    r.see({ s, a }, 10);
    expect(r.maybe('a')).toBeNull();
    r.fits('s', -2).fits('a', ENOUGH).see({ s, a }, 10);
    expect([r.who('s'), r.who('a')]).toEqual([null, 'anna']);
  });

  it('hands a name that movement gave to somebody who fits clearly better', () => {
    const b = { x: 0.8, outfit: RED };
    const r = new Room(one()).see({ a }, 5).fits('a', ENOUGH).see({ a }).see({ a, b }, 5);
    expect(r.who('a')).toBe('anna');
    r.fits('a', 1).fits('b', 9).see({ a, b }, 10);
    expect([r.who('a'), r.who('b')]).toEqual([null, 'anna']);
  });
});

describe('IdentityResolver in a public place: tap', () => {
  it('confirms exactly the player who was shown, also without any movement data', () => {
    const r = new Room(two(), false).see({ a, z }, 5);
    expect([r.tap('a', 'ben'), r.tap('z'), r.who('a')]).toEqual([false, false, null]);
    expect(r.tap('a')).toBe(true);
    expect(r.who('a')).toBe('anna'); // at once, not only with the next picture
    expect(r.see({ a, z }, 30).who('a')).toBe('anna');
    expect(r.tap('a')).toBe(false);
  });

  it('wins against movement, and colours do not hand the name to somebody else', () => {
    const r = new Room(one()).see({ a }, 5);
    r.tap('a');
    r.fits('a', -4).see({ a, b: { x: 0.8, outfit: RED } }, 30);
    expect([r.who('a'), r.who('b')]).toEqual(['anna', null]);
  });

  it('after a wrong yes, somebody who fits the scan at least as well is suggested, and a new tap moves the name', () => {
    const worse = blendDescriptors(RED, BLUE, 0.45) as number[];
    const r = new Room(one()).see({ a }, 5);
    r.tap('a');
    r.see({ a, b: { x: 0.8, outfit: RED }, c: { x: 0.5, outfit: worse } }, 10);
    expect([r.maybe('b'), r.maybe('c'), r.who('a')]).toEqual(['anna', null, 'anna']);
    expect(r.tap('b')).toBe(true);
    r.see({ a, b: { x: 0.8, outfit: RED }, c: { x: 0.5, outfit: worse } }, 10);
    expect([r.who('a'), r.who('b'), r.maybe('a')]).toEqual([null, 'anna', null]);
  });

  it('after a wrong yes, somebody who moves clearly more like the phone is suggested too', () => {
    const other = { x: 0.8, outfit: BLUE };
    const r = new Room([cand('anna', null)]).see({ z }, 5);
    r.tap('z');
    r.see({ z, b: { ...other, x: 0.3 } }, 60).fits('z', -2).fits('b', confirmAt - 0.1);
    expect(r.see({ z, b: { ...other, x: 0.3 } }).maybe('b')).toBeNull();
    r.fits('b', ENOUGH).see({ z, b: { ...other, x: 0.3 } });
    expect([r.who('z'), r.maybe('b')]).toEqual(['anna', 'anna']);
  });

  it('ends when four full views show another outfit', () => {
    const r = new Room(one()).see({ a }, 5);
    r.tap('a');
    const other = { a: { x: 0.2, outfit: GREEN } };
    expect(r.see(other, 3).who('a')).toBe('anna');
    expect(r.see(other).who('a')).toBeNull();
  });

  it('a dismissed suggestion does not come back for that person, but for others', () => {
    const r = new Room(one()).see({ a }, 5);
    r.resolver.dismiss(r.id('a'), 'anna');
    r.fits('a', 12).see({ a }, 20);
    expect([r.who('a'), r.maybe('a')]).toEqual([null, null]);
    r.see({ a, b: { x: 0.8, outfit: REDDISH } }, 5);
    expect(r.maybe('b')).toBe('anna');
  });

  it('a wrong name can be dismissed too', () => {
    const r = new Room(one()).see({ a }, 5);
    r.tap('a');
    r.resolver.dismiss(r.id('a'), 'anna');
    expect([r.who('a'), r.maybe('a')]).toEqual([null, null]);
  });
});

describe('IdentityResolver in a public place: who a shot counts for, and picking a name', () => {
  const counts = (r: Room, name: string): string | null => r.resolver.countsFor(r.id(name));

  it('a shot counts without a name when the outfit fits, never for a face or somebody else', () => {
    const r = new Room(two()).see({ a, z, f: { x: 0.5, outfit: null } }, 5);
    expect([r.who('a'), counts(r, 'a'), counts(r, 'z'), counts(r, 'f')]).toEqual([null, 'anna', null, null]);
    r.resolver.dismiss(r.id('a'), 'anna');
    expect(counts(r, 'a')).toBeNull();
    const face = new Room(one()).see({ f: { x: 0.5, outfit: null } }, 20);
    expect([face.maybe('f'), counts(face, 'f')]).toEqual(['anna', null]);
  });

  it('pick() names anybody, also after a dismiss, and moves the name', () => {
    const r = new Room(two()).see({ a, z }, 5);
    expect(r.resolver.pick(r.id('z'), 'nobody')).toBe(false);
    expect(r.resolver.pick(99, 'anna')).toBe(false);
    r.resolver.dismiss(r.id('z'), 'anna');
    expect(r.resolver.pick(r.id('z'), 'anna')).toBe(true);
    expect([r.who('a'), r.who('z')]).toEqual([null, 'anna']);
    // The outfit seen now is a second reference: it does not speak against the name.
    expect(r.see({ a, z }, 30).who('z')).toBe('anna');
    expect(r.resolver.fit(r.id('z'))).toMatchObject({ playerId: 'anna', sure: true, reason: 'picked' });
  });

  it('says why somebody has no name', () => {
    const r = new Room(one()).see({ a, z }, 5);
    expect(r.resolver.describe(r.id('a'))).toMatchObject({ playerId: null, reason: 'not_confirmed' });
    expect(r.resolver.describe(r.id('z'))).toMatchObject({ playerId: null, reason: 'too_far', limit: 0.5 });
    r.resolver.dismiss(r.id('a'), 'anna');
    expect(r.resolver.fit(r.id('a'))?.reason).toBe('dismissed');
  });
});

describe('IdentityResolver in a public place: players without a scan', () => {
  const s = { x: 0.2, outfit: RED };
  const real = { x: 0.8, outfit: GREEN };
  const noScan = (): Room => new Room([cand('anna', null)]);

  it('a name taken back also forgets the clothes learned from it: the real player is suggested at once', () => {
    const r = noScan().see({ s }, 5);
    r.tap('s');
    r.see({ s }, 80).see({ s, real }, 5);
    expect([r.who('s'), r.maybe('real')]).toEqual(['anna', null]);
    r.resolver.dismiss(r.id('s'), 'anna');
    r.see({ s, real }, 3);
    expect([r.who('s'), r.maybe('s'), r.maybe('real')]).toEqual([null, null, 'anna']);
  });

  it('so does a name that the movement takes back', () => {
    for (const frames of [12, 80]) {
      const r = noScan().see({ s, real }, 5).fits('s', 7).see({ s, real }, frames);
      expect(r.who('s')).toBe('anna');
      r.fits('s', -3).see({ s, real }, 3);
      expect([r.who('s'), r.maybe('real')]).toEqual([null, 'anna']);
      expect(r.fits('real', 11).see({ s, real }, 2).who('real')).toBe('anna');
    }
  });

  it('a tap that moves the name drops the clothes of the wrong person: the real player keeps it', () => {
    const r = noScan().see({ s, real }, 5);
    r.tap('s');
    r.see({ s, real }, 70).fits('real', 7).fits('s', -1).see({ s, real });
    expect([r.who('s'), r.maybe('real'), r.tap('real')]).toEqual(['anna', 'anna', true]);
    expect([r.who('s'), r.who('real')]).toEqual([null, 'anna']);
    r.fits('real', 3).see({ s, real }, 20);
    expect([r.who('real'), r.maybe('s')]).toEqual(['anna', null]);
  });

  it('✕ still holds when the learned clothes are forgotten', () => {
    const r = noScan().see({ s, real }, 5);
    r.resolver.dismiss(r.id('s'), 'anna');
    r.tap('real');
    r.see({ s, real }, 70).see({ s }, 40);
    expect(r.maybe('s')).toBeNull();
  });

  it('is suggested again soon after the wrong person is gone', () => {
    const r = noScan().see({ s }, 5);
    r.tap('s');
    r.see({ s }, 80).see({ real }, 35);
    expect(r.maybe('real')).toBe('anna');
  });

  it('several of them: one name after the other is suggested, ✕ goes on to the next', () => {
    const r = new Room([cand('anna', null), cand('ben', null)]).see({ s }, 5);
    expect(r.maybe('s')).toBe('anna');
    r.resolver.dismiss(r.id('s'), 'anna');
    expect(r.see({ s }).maybe('s')).toBe('ben');
    expect(r.tap('s', 'ben')).toBe(true);
    r.see({ s, real }, 5);
    expect([r.who('s'), r.maybe('real')]).toEqual(['ben', 'anna']);
    r.resolver.dismiss(r.id('real'), 'anna');
    expect(r.see({ s, real }).maybe('real')).toBeNull();
  });

  it('several of them: the movement decides who is suggested, without jumping, and can confirm', () => {
    const r = new Room([cand('anna', null), cand('ben', null)]).see({ s }, 5);
    r.fits('s', 1, 'ben').see({ s });
    expect(r.maybe('s')).toBe('anna');
    r.fits('s', 3, 'ben').see({ s });
    expect(r.maybe('s')).toBe('ben');
    r.fits('s', 2, 'anna').see({ s });
    expect(r.maybe('s')).toBe('ben');
    r.fits('s', confirmLooseAt, 'ben').see({ s });
    expect(r.who('s')).toBe('ben');
  });
});

describe('IdentityResolver in a public place: out of view and crossings', () => {
  const back = { b: { x: 0.24, outfit: REDDISH } };

  it('a person who comes back at the same place within 1.5 s keeps the confirmation', () => {
    for (const by of ['tap', 'movement']) {
      const r = new Room(one()).see({ a }, 5);
      if (by === 'tap') r.tap('a');
      else r.fits('a', ENOUGH).see({ a });
      const old = r.id('a');
      r.see({}, 8).see(back, 4);
      expect(r.who('b')).toBe('anna');
      expect(r.movement.log).toContain(`moved ${old} ${r.id('b')}`);
    }
  });

  it('later or elsewhere, a name that movement gave starts anew', () => {
    const elsewhere = { b: { x: 0.7, outfit: REDDISH } };
    for (const [gap, where] of [[17, back], [8, elsewhere]] as const) {
      const r = new Room(one()).see({ a }, 5).fits('a', ENOUGH).see({ a });
      expect(r.see({}, gap).see(where, 5).who('b')).toBeNull();
      expect(r.maybe('b')).toBe('anna');
    }
  });

  it('a picked person is known again by the outfit, later and elsewhere, until the match ends; another outfit is not', () => {
    const elsewhere = { b: { x: 0.7, outfit: REDDISH } };
    for (const [gap, where] of [[17, back], [60, elsewhere]] as const) {
      const r = new Room(one()).see({ a }, 5);
      r.tap('a');
      expect(r.see({}, gap).see(where, 3).who('b')).toBe('anna');
    }
    const other = new Room(one()).see({ a }, 5);
    other.tap('a');
    expect(other.see({}, 17).see({ b: { x: 0.24, outfit: GREEN } }, 20).who('b')).toBeNull();
    const ended = new Room(one()).see({ a }, 5);
    ended.tap('a');
    ended.resolver.reset();
    expect(ended.see({}, 17).see(back, 20).who('b')).toBeNull();
  });

  it('two people who might be the ones coming back: nobody inherits what movement gave', () => {
    const r = new Room(one()).see({ a }, 5).fits('a', ENOUGH).see({ a });
    r.see({}, 8).see({ ...back, c: { x: 0.12, outfit: GREEN } }, 5);
    expect([r.who('b'), r.who('c')]).toEqual([null, null]);
  });

  /** z walks behind a and is not detected there. */
  const walkBehind = (r: Room): Room => {
    for (let x = 0.5; x > 0.24; x -= 0.05) r.see({ a, z: { x, outfit: GREEN } });
    return r.see({ a }, 3);
  };

  it('a crossing ends a tap and halves the evidence', () => {
    const r = new Room(one()).see({ a, z }, 5);
    r.tap('a');
    expect(walkBehind(r).who('a')).toBeNull();
    expect(r.maybe('a')).toBe('anna');
    expect(r.movement.log).toContain(`crossed ${r.id('a')} apart`);
    const weak = new Room(one()).see({ a, z }, 5).fits('a', ENOUGH).see({ a, z });
    expect(walkBehind(weak).who('a')).toBeNull();
    const strong = new Room(one()).see({ a, z }, 5).fits('a', 2 * confirmAt + 1).see({ a, z });
    expect(walkBehind(strong).who('a')).toBe('anna');
  });

  it('counts a crossing once, and people side by side not at all', () => {
    const r = walkBehind(new Room(one()).see({ a, z }, 5)).see({ a }, 10);
    expect(r.movement.log.filter((l) => l.startsWith(`crossed ${r.id('a')}`))).toHaveLength(1);
    const beside = new Room(one()).see({ a, z: { x: 0.33, outfit: GREEN } }, 30);
    expect(beside.movement.log).toEqual([]);
  });

  it('a person who is missed in one picture beside somebody else has not crossed', () => {
    const near = { a, z: { x: 0.27, outfit: GREEN } };
    const r = new Room(one()).see(near, 5);
    r.tap('a');
    expect(r.see({ a }).see(near, 5).who('a')).toBe('anna');
    // The picture arrives late and the screen is drawn in between.
    const late = new Room(one()).see(near, 5, 70);
    late.tap('a');
    expect(late.see({ a }, 1, 70).see(near, 5, 70).who('a')).toBe('anna');
    expect(late.see({ a }, 3, 70).who('a')).toBeNull();
  });
});
