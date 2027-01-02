// A player in view must have a name and can be hit (issue #110, docs/design/recognition.md). Real MatchEngine, Tracker and
// IdentityResolver; only the connection, the clock and the people are made up.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Place } from '../../../shared/constants';
import type { PlayerState, RoomSnapshot, ServerMessage } from '../../../shared/protocol';
import { blendDescriptors, descriptorDistance } from '../ar/descriptor';
import { makeDetected, syntheticDescriptor, wear, type Worn } from '../ar/test-helpers';
import { RoomStore } from '../state/RoomStore';
import type { DetectedPose } from '../types';
import { PersonFinder } from '../ar/personFinder';
import { MatchEngine } from './MatchEngine';
import { FakeConn, OUTFIT, fakePorts, person, picture, testPlayer, testRoom } from './test-helpers';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'], now: 1_000_000 });
  vi.advanceTimersByTime(1000);
});
afterEach(() => vi.useRealTimers());
const now = (): number => performance.now();

const anna = (signature: number[] | null = OUTFIT.anna): PlayerState => testPlayer('p2', { name: 'Anna', signature });
const bo = (signature: number[] | null = OUTFIT.bo): PlayerState => testPlayer('p3', { name: 'Bo', signature });

function match(place: Place, others: PlayerState[] = [anna()]) {
  const conn = new FakeConn(now);
  const store = new RoomStore(conn, { storage: null });
  const base = testRoom();
  const room = testRoom({ settings: { ...base.settings, place, bonuses: false }, players: [base.players[0], ...others] });
  conn.receive({ t: 'welcome', playerId: 'p1', token: 't', room } as ServerMessage);
  const { ports, state } = fakePorts(now, conn, store);
  const engine = new MatchEngine(ports, { mode: 'online', bonus: false, seed: 4 });
  engine.setScreen(844, 390, 2);
  engine.start();
  let people: DetectedPose[] = [];
  let n = 0;
  /** About 10 analysed pictures a second. */
  const run = (ms: number): void => {
    for (let i = 0; i < ms / 16; i++) {
      vi.advanceTimersByTime(16);
      if (n++ % 6 === 0) engine.onDetection(picture(now() - 40, ...people));
      engine.frame(now());
    }
  };
  const press = (): void => {
    engine.fireDown();
    run(16);
    engine.fireUp();
  };
  const shots = () => conn.sent.filter((m) => m.t === 'shot');
  return {
    engine,
    conn,
    state,
    run,
    press,
    shots,
    lastHit: () => shots().at(-1)?.hit?.targetId ?? null,
    see: (...p: DetectedPose[]) => void (people = p),
    names: () => state.drawn.filter((x) => x !== null),
    /** Who stands at this x (0..1 of the picture), as far as the game knows. */
    at: (x: number) => engine.debug().targets.find((t) => Math.abs(t.origin.x / 844 - x) < 0.06)?.name || null,
    who: () => engine.debug().who,
    join: (code: string) => conn.receive({ t: 'welcome', playerId: 'p1', token: 't', room: { ...(store.room as RoomSnapshot), code } } as ServerMessage),
    push: (patch: Partial<RoomSnapshot>) => conn.receive({ t: 'room', room: { ...(store.room as RoomSnapshot), ...patch } }),
  };
}

/** An outfit at about this distance from Anna's scan. */
function wornAt(distance: number, towards = OUTFIT.bo): number[] {
  for (let w = 0; w <= 1; w += 0.005) {
    const d = blendDescriptors(OUTFIT.anna, towards, w) as number[];
    if ((descriptorDistance(OUTFIT.anna, d) ?? 0) >= distance) return d;
  }
  throw new Error('not reachable');
}

/** Nobody's outfit. */
const GREY = syntheticDescriptor(9, 24);
const OTHERS = { 'one opponent': [anna()], 'several opponents': [anna(), bo()] };

describe('private place: a player in view has a name', () => {
  for (const [title, others] of Object.entries(OTHERS)) {
    for (const [gap, back] of [[2000, 0.5], [2000, 0.8], [700, 0.8], [300, 0.52]]) {
      it(`undetected for ${gap} ms, found again at ${back}: the name is back within half a second (${title})`, () => {
        const m = match('private', others);
        m.see(person(0.5, OUTFIT.anna));
        m.run(1500);
        expect(m.names()).toEqual(['Anna']);
        m.see();
        m.run(gap);
        m.see(person(back, wornAt(0.3)));
        m.run(500);
        expect(m.at(back)).toBe('Anna');
      });
    }

    it(`in other light beside a stranger (${title})`, () => {
      const m = match('private', others);
      m.see(person(0.4, wornAt(0.55, GREY)), person(0.75, OUTFIT.me));
      m.run(1000);
      expect(m.names()).toEqual(['Anna']);
    });
  }

  it('whose outfit cannot be read, or who has not scanned: the name is a guess, and can be hit', () => {
    for (const others of [[anna()], [anna(null)]]) {
      const m = match('private', others);
      m.see(person(0.5, null));
      m.run(600);
      expect(m.engine.debug().targets[0]).toMatchObject({ name: 'Anna', sure: false });
      expect(m.state.crosshair).toBe('enemy');
      m.press();
      expect(m.lastHit()).toBe('p2');
    }
  });

  it('a stranger has the name first; the real player takes it within half a second', () => {
    for (const stranger of [null, wornAt(0.65)]) {
      const m = match('private');
      m.see(person(0.3, stranger));
      m.run(3000);
      expect(m.at(0.3)).toBe('Anna');
      m.see(person(0.3, stranger), person(0.7, OUTFIT.anna));
      m.run(500);
      expect([m.at(0.3), m.at(0.7)]).toEqual([null, 'Anna']);
    }
  });

  it('two similar opponents: both have a name, and each keeps their own', () => {
    const m = match('private', [anna(), bo(wornAt(0.3))]);
    m.see(person(0.3, OUTFIT.anna), person(0.7, wornAt(0.25)));
    m.run(500);
    for (let i = 0; i < 20; i++) {
      m.run(100);
      expect([m.at(0.3), m.at(0.7)]).toEqual(['Anna', 'Bo']);
    }
  });
});

describe('a person without a name is never without the WHO? button either', () => {
  it('public: the outfit was read once or twice and then no more', () => {
    for (const others of Object.values(OTHERS)) {
      for (const readings of [1, 2]) {
        const m = match('public', others);
        m.see(person(0.5, OUTFIT.anna));
        m.run(96 * readings);
        m.see(person(0.5, null));
        m.run(600);
        expect([m.names(), m.who()?.kind]).toEqual([[], 'who']);
        m.run(1000);
        expect(m.engine.peopleInView()[0].reason).not.toBe('second_reading');
      }
    }
  });

  it('two players in line: each has a name and can be hit', () => {
    const m = match('private', [anna(), bo()]);
    m.see(person(0.46, OUTFIT.anna), person(0.5, OUTFIT.bo));
    m.run(1000);
    expect(m.names().sort()).toEqual(['Anna', 'Bo']);
    m.press();
    expect(m.lastHit()).toBe('p3');
  });

  it('found twice at the same place: WHO? is there for the second one', () => {
    const m = match('private', [anna(), bo()]);
    m.see(person(0.455, OUTFIT.anna), person(0.5, wornAt(0.3)));
    m.run(1000);
    expect(m.names()).toHaveLength(1);
    for (const p of m.engine.peopleInView()) if (p.playerId === null) expect(p.reason).toBe('same_place');
    expect(m.who()).not.toBeNull();
  });

  it('does not flash up before the name of somebody who has just appeared', () => {
    const m = match('private', [anna(), bo()]);
    m.see(person(0.5, OUTFIT.anna));
    for (let i = 0; i < 40; i++) {
      m.run(16);
      expect(m.who()?.kind).not.toBe('who');
    }
    expect(m.names()).toEqual(['Anna']);
  });
});

describe('the other players of the room', () => {
  const teams = (m: ReturnType<typeof match>, bobs: number[] | null): void =>
    m.push({
      settings: { ...testRoom().settings, place: 'private', mode: 'teams', bonuses: false },
      players: [testPlayer('p1', { team: 0 }), { ...anna(), team: 0 }, { ...bo(bobs), team: 1 }],
    });

  it('teams: an enemy without a scan is not taken for a teammate; WHO? names them and the shot counts', () => {
    const m = match('private', [anna(), bo(null)]);
    teams(m, null);
    m.see(person(0.5, wornAt(0.7, GREY)));
    m.run(1000);
    expect([m.names(), m.state.crosshair, m.who()?.kind]).toEqual([[], 'unknown', 'who']);
    m.engine.pressWho();
    m.engine.pickWho('p3');
    m.run(50);
    m.press();
    expect(m.lastHit()).toBe('p3');
  });

  it('teams: a teammate who fits is shown as one', () => {
    const m = match('private', [anna(), bo()]);
    teams(m, OUTFIT.bo);
    m.see(person(0.5, wornAt(0.3)));
    m.run(1000);
    expect([m.names(), m.state.crosshair]).toEqual([['Anna'], 'ally']);
  });

  it('somebody closed the app: the last opponent is named without a scan and can be hit', () => {
    const m = match('private', [anna(null), bo()]);
    m.see(person(0.5, OUTFIT.me));
    m.run(1000);
    expect(m.names()).toEqual([]);
    m.push({ players: [testPlayer('p1'), anna(null), { ...bo(), connected: false }] });
    m.run(500);
    m.press();
    expect([m.names(), m.lastHit()]).toEqual([['Anna'], 'p2']);
  });
});

describe('FIRE always shoots', () => {
  it('a stranger without a name who is nearer to the crosshair does not take the shot from Anna within the aim assist', () => {
    const m = match('private');
    // How far beside the crosshair Anna alone is still hit.
    let x = 0.38;
    for (; x < 0.5; x += 0.004) {
      m.see(person(x, OUTFIT.anna));
      m.run(300);
      m.press();
      if (m.lastHit()) break;
    }
    m.see(person(x, OUTFIT.anna), person(0.5, OUTFIT.bo));
    m.run(600);
    expect([m.at(x), m.at(0.5)]).toEqual(['Anna', null]);
    m.press();
    expect(m.lastHit()).toBe('p2');
    // The button is about the person in the middle.
    expect(m.who()).toMatchObject({ kind: 'who', name: null });
  });

  for (const place of ['public', 'private'] as const) {
    it(`whoever shoots at a fitting opponent without a pause hits (${place})`, () => {
      const m = match(place);
      m.see(person(0.5, OUTFIT.anna));
      for (let i = 0; i < 18; i++) {
        m.press();
        m.run(270);
      }
      // All but the first few pictures count.
      expect(m.shots().length).toBeGreaterThan(8);
      expect(m.shots().filter((s) => s.hit?.targetId === 'p2').length).toBeGreaterThan(m.shots().length - 4);
    });
  }

  it('public: a shot gives nobody a name, neither a stranger whose outfit could not be read nor the opponent', () => {
    const m = match('public');
    m.see(person(0.5, null));
    m.run(1500);
    m.press();
    expect([m.shots().length, m.lastHit()]).toEqual([1, null]);
    m.see(person(0.5, null), person(0.8, OUTFIT.anna));
    m.run(1000);
    expect(m.names()).toEqual([]);
  });

  it('several shots at nobody: a hint, and not while somebody is there', () => {
    const m = match('private');
    const five = (): void => {
      for (let i = 0; i < 5; i++) {
        m.press();
        m.run(300);
      }
    };
    five();
    expect(m.state.hud?.hint).toBe('nobody_found');
    m.run(5000);
    expect(m.state.hud?.hint).toBeNull();
    m.see(person(0.5, OUTFIT.anna));
    m.run(600);
    five();
    expect(m.state.hud?.hint).toBeNull();
  });

  it('whoever shoots on and on at nobody sees the hint now and then; whoever misses somebody does not see it', () => {
    const shown = (x: number | null): number => {
      const m = match('private');
      if (x !== null) m.see(person(x, OUTFIT.anna));
      m.run(600);
      let n = 0;
      for (let i = 0; i < 80; i++) {
        m.press();
        m.run(300);
        if (m.state.hud?.hint === 'nobody_found') n++;
      }
      return n;
    };
    // 25 seconds: once, for 4 seconds.
    expect(shown(null)).toBeGreaterThan(8);
    expect(shown(null)).toBeLessThan(16);
    expect(shown(0.72)).toBe(0);
    expect(shown(0.97)).toBeGreaterThan(8);
  });
});

describe('WHO? and NOT ANNA', () => {
  it('one opponent: one press names, one press takes the name away, a double tap does not undo it', () => {
    const m = match('private');
    // Somebody else was there a moment ago: alone, a person in other clothes has the name too.
    m.see(person(0.5, OUTFIT.bo), person(0.8, OUTFIT.me));
    m.run(300);
    m.see(person(0.5, OUTFIT.bo));
    m.run(300);
    expect([m.names(), m.who()?.kind, m.state.hud?.hint]).toEqual([[], 'who', 'looks_different']);
    m.engine.pressWho();
    m.run(50);
    expect([m.names(), m.state.hud?.who]).toEqual([['Anna'], { kind: 'not', name: 'Anna', choices: null }]);
    m.run(500);
    m.engine.pressWho();
    m.run(50);
    m.engine.pressWho();
    m.run(1000);
    expect([m.names(), m.who()?.kind]).toEqual([[], 'who']);
  });

  it('no scan at all, a stranger was seen first: WHO? on the real player moves the name for good', () => {
    const m = match('private', [anna(null)]);
    m.see(person(0.3, OUTFIT.bo));
    m.run(3000);
    m.see(person(0.3, OUTFIT.bo), person(0.5, OUTFIT.anna));
    m.run(1000);
    expect([m.at(0.3), m.at(0.5)]).toEqual(['Anna', null]);
    m.engine.pressWho();
    m.run(1000);
    expect([m.at(0.3), m.at(0.5)]).toEqual([null, 'Anna']);
    m.see(person(0.3, OUTFIT.bo));
    m.run(3000);
    m.see(person(0.3, OUTFIT.bo), person(0.8, OUTFIT.anna));
    m.run(500);
    expect([m.at(0.3), m.at(0.8)]).toEqual([null, 'Anna']);
  });

  it('several opponents: the list stays with the person, also when the phone moves; the chosen name holds', () => {
    const m = match('private', [anna(), bo()]);
    m.see(person(0.5, OUTFIT.me));
    m.run(600);
    expect(m.names()).toEqual([]);
    m.engine.pressWho();
    m.run(50);
    expect(m.state.hud?.who?.choices?.map((c) => c.name).sort()).toEqual(['Anna', 'Bo']);
    m.see(person(0.6, OUTFIT.me), person(0.45, OUTFIT.anna));
    m.run(2000);
    expect(m.engine.pickWho('p3')).toBe(true);
    m.run(1000);
    expect([m.at(0.6), m.at(0.45)]).toEqual(['Bo', 'Anna']);
    expect(m.state.hud?.who?.choices ?? null).toBeNull();
  });

  it('the person is lost while the list is open: it stays, and the next person under the crosshair gets the name', () => {
    const m = match('private', [anna(), bo()]);
    m.see(person(0.5, OUTFIT.me));
    m.run(600);
    m.engine.pressWho();
    m.see();
    m.run(2000);
    expect(m.engine.pickWho('p3')).toBe(false);
    expect(m.who()?.choices).toHaveLength(2);
    m.see(person(0.5, OUTFIT.me));
    m.run(600);
    expect(m.engine.pickWho('p3')).toBe(true);
    m.run(50);
    expect(m.names()).toEqual(['Bo']);
  });

  it('NOT ANNA with several opponents: the name goes at once, the list offers the others, closing it names nobody', () => {
    const m = match('private', [anna(), bo(wornAt(0.95))]);
    m.see(person(0.5, OUTFIT.anna));
    m.run(600);
    expect(m.who()).toMatchObject({ kind: 'not', name: 'Anna' });
    m.engine.pressWho();
    m.run(300);
    expect(m.names()).toEqual([]);
    expect(m.who()?.choices?.map((c) => c.name)).toEqual(['Bo']);
    m.engine.closeWho();
    m.run(1000);
    expect([m.names(), m.who()]).toMatchObject([[], { kind: 'who', choices: null }]);
  });

  it('a wrong pick is corrected once: the wrong name does not come back with the outfit', () => {
    for (const place of ['private', 'public'] as const) {
      const m = match(place, [anna(), bo()]);
      const pick = (id: string): void => {
        m.engine.pressWho();
        m.run(50);
        if (!m.who()?.choices) m.engine.pressWho();
        expect(m.engine.pickWho(id)).toBe(true);
        m.run(500);
      };
      const away = (): void => {
        m.see();
        m.run(4000);
        m.see(person(0.5, OUTFIT.bo));
        m.run(1000);
      };
      m.see(person(0.5, OUTFIT.bo));
      m.run(1000);
      pick('p2');
      expect(m.names()).toEqual(['Anna']);
      away();
      pick('p3');
      for (let i = 0; i < 3; i++) {
        away();
        expect([place, m.names()]).toEqual([place, ['Bo']]);
      }
    }
  });

  it('two players fit equally: a guess, with WHO? instead of NOT, and picking makes it sure', () => {
    const m = match('private', [anna(), bo(OUTFIT.anna)]);
    m.see(person(0.5, OUTFIT.anna));
    m.run(600);
    expect(m.names()).toHaveLength(1);
    expect(m.who()?.kind).toBe('who');
    m.engine.pressWho();
    m.engine.pickWho('p3');
    m.run(50);
    expect(m.engine.debug().targets[0]).toMatchObject({ name: 'Bo', sure: true });
    expect(m.who()?.kind).toBe('not');
  });

  it('public: a picked name comes back with the outfit after a gap', () => {
    for (const [gap, back] of [[2000, 0.5], [700, 0.8]]) {
      const m = match('public');
      m.see(person(0.5, OUTFIT.anna));
      m.run(1500);
      expect(m.names()).toEqual([]);
      m.engine.pressWho();
      m.run(200);
      expect(m.names()).toEqual(['Anna']);
      m.see();
      m.run(gap);
      m.see(person(back, OUTFIT.anna));
      m.run(1000);
      expect(m.names()).toEqual(['Anna']);
    }
  });

  it('public: the button is there for everybody without a name, whoever they fit', () => {
    for (const [worn, other] of [[wornAt(0.55), OUTFIT.me], [wornAt(0.2), wornAt(0.22)], [OUTFIT.bo, OUTFIT.anna], [null, null]]) {
      const m = match('public');
      m.see(person(0.5, worn), person(0.8, other));
      m.run(2000);
      expect(m.who()).toMatchObject({ kind: 'who' });
      m.engine.pressWho();
      m.run(50);
      expect(m.names()).toEqual(['Anna']);
    }
  });
});

describe('what is forgotten', () => {
  /** A stranger picked as Anna, whose outfit is now known as hers. */
  const picked = () => {
    const m = match('private');
    // Somebody else was there a moment ago: alone, a person in other clothes has the name too.
    m.see(person(0.5, OUTFIT.bo), person(0.8, OUTFIT.me));
    m.run(300);
    m.see(person(0.5, OUTFIT.bo));
    m.run(300);
    m.engine.pressWho();
    m.run(1000);
    expect(m.names()).toEqual(['Anna']);
    return m;
  };

  it('the page was hidden: people are new, what the user said about the outfit stays', () => {
    const m = picked();
    m.engine.pause();
    m.engine.resume();
    m.run(600);
    expect(m.names()).toEqual(['Anna']);
  });

  it('the end of the match, or another room: everything', () => {
    for (const end of ['end', 'room']) {
      const m = picked();
      if (end === 'room') m.join('WXYZ');
      else {
        m.push({ phase: 'ended', phaseEndsAt: null });
        m.run(50);
        expect(m.who()).toBeNull();
        m.push({ phase: 'countdown', phaseEndsAt: m.conn.serverNow() + 500 });
        m.run(500);
        m.push({ phase: 'playing', phaseEndsAt: m.conn.serverNow() + 60_000 });
      }
      m.see(person(0.5, OUTFIT.bo), person(0.8, OUTFIT.me));
      m.run(1000);
      expect([end, m.names()]).toEqual([end, []]);
    }
  });

  it('a new scan: what was known about that player', () => {
    const m = picked();
    m.push({ players: [testRoom().players[0], anna(OUTFIT.me)] });
    m.run(1000);
    expect(m.names()).toEqual([]);
  });
});

it('the report of testers: numbers and a reason for everybody in view', () => {
  const m = match('private', [anna(), bo(null)]);
  m.see(person(0.5, wornAt(0.3)), person(0.8, OUTFIT.me), person(0.2, null));
  m.run(1000);
  const x = (t: number): number => m.engine.debug().tracks.find((d) => d.id === t)!.x;
  const [unread, a, stranger] = m.engine.peopleInView().sort((p, q) => x(p.trackId) - x(q.trackId));
  expect(a).toMatchObject({ playerId: 'p2', countsFor: 'p2', reason: 'named', sure: true, outfit: 'full', foundBy: 'skeleton', lost: false, aimed: true });
  expect(a.distances[0].distance).toBeCloseTo(0.3, 1);
  expect(a.distances[1]).toEqual({ playerId: 'p3', distance: null });
  expect(a.height).toBeGreaterThan(0.3);
  expect(a.height).toBeLessThan(1);
  expect(stranger).toMatchObject({ playerId: null, countsFor: null, reason: 'too_far' });
  expect(unread).toMatchObject({ playerId: null, reason: 'not_read', outfit: 'none' });
});

describe('old and new apps in one room', () => {
  const RED = { top: [190, 30, 40], legs: [70, 90, 130] } as const;
  const STRIPED = { top: [30, 40, 90], middle: [235, 235, 230], legs: [25, 25, 28] } as const;
  /** The daylight of the scan, and a lamp. */
  const LAMP = [0.85, 0.7, 0.5] as const;
  const scans = { Anna: wear(RED), Bo: wear(STRIPED) };
  const seen = { Anna: wear({ ...RED, light: LAMP, seed: 2 }), Bo: wear({ ...STRIPED, light: LAMP, seed: 2 }) };
  /** undefined = an older server; null = an older app of that player. */
  const scanned = (p: PlayerState, w: Worn, app: 'old' | 'new', server: 'old' | 'new'): PlayerState => ({
    ...p,
    signature: w.descriptor,
    outfit: server === 'old' ? undefined : app === 'old' ? null : w.text,
  });
  const inView = (x: number, w: Worn, mine: 'old' | 'new'): DetectedPose => ({ ...person(x, w.descriptor), outfit: mine === 'new' ? w.outfit : null });
  const both = ['old', 'new'] as const;

  for (const server of both) {
    for (const mine of both) {
      for (const annas of both) {
        for (const bos of both) {
          it(`server ${server}, my app ${mine}, Anna's ${annas}, Bo's ${bos}: names are right, hits count, WHO? works`, () => {
            const others = [scanned(anna(), scans.Anna, annas, server), scanned(bo(), scans.Bo, bos, server)];
            const m = match('private', others);
            m.see(inView(0.5, seen.Anna, mine), inView(0.8, seen.Bo, mine));
            m.run(1500);
            expect([m.at(0.5), m.at(0.8)]).toEqual(['Anna', 'Bo']);
            m.press();
            expect(m.lastHit()).toBe('p2');
            m.see(inView(0.5, seen.Bo, mine));
            m.run(2500);
            expect(m.at(0.5)).toBe('Bo');
            m.press();
            expect(m.lastHit()).toBe('p3');

            const p = match('public', others);
            p.see(inView(0.5, seen.Bo, mine));
            p.run(1000);
            expect(p.who()?.kind).toBe('who');
            p.engine.pressWho();
            // The one who fits best is at the top of the list.
            expect(p.who()?.choices?.map((c) => c.playerId)).toEqual(['p3', 'p2']);
            p.engine.pickWho('p3');
            p.run(200);
            expect(p.names()).toEqual(['Bo']);
            p.press();
            expect(p.lastHit()).toBe('p3');
          });
        }
      }
    }
  }

  it('a scan that changes from old to new, or back, during the match takes no name away', () => {
    const list = (app: 'old' | 'new') => [testPlayer('p1'), scanned(anna(), scans.Anna, app, 'new'), scanned(bo(), scans.Bo, 'new', 'new')];
    const m = match('private', list('old').slice(1));
    m.see(inView(0.5, seen.Anna, 'new'));
    m.run(1000);
    for (const app of ['new', 'old'] as const) {
      m.push({ players: list(app) });
      m.run(500);
      expect(m.names()).toEqual(['Anna']);
    }
  });
});

describe('somebody whom only the person detector finds', () => {
  /** What the detector side hands on for a box around x (0..1), as in poseEngine.ts. */
  function boxed(x: number, outfit: number[] | null): DetectedPose {
    const finder = new PersonFinder();
    const box = { x0: 640 * x - 30, y0: 120, x1: 640 * x + 30, y1: 290 };
    for (let i = 0; i < 2; i++) {
      finder.begin(640, 360);
      finder.look([{ ...box, tile: 0, score: 0.8 }], []);
    }
    const [found] = finder.finish();
    return { ...makeDetected(found.landmarks, outfit), guessed: true };
  }

  it('has a name in a private place, and can be hit in both', () => {
    for (const place of ['private', 'public'] as const) {
      const m = match(place, [anna(), bo()]);
      m.see(boxed(0.5, OUTFIT.anna));
      m.run(1500);
      // In a public place the name needs more than clothes (ADR-0044), as for everybody.
      expect([place, m.names()]).toEqual([place, place === 'private' ? ['Anna'] : []]);
      m.press();
      expect(m.lastHit()).toBe('p2');
      expect(m.engine.debug().tracks[0].foundBy).toBe('box');
    }
  });

  it('whose clothes cannot be read has a name in a private place', () => {
    const m = match('private');
    m.see(boxed(0.5, null));
    m.run(600);
    expect(m.names()).toEqual(['Anna']);
  });

  it('keeps name and number when the skeleton comes and goes', () => {
    const m = match('private', [anna(), bo()]);
    const ids = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const box = boxed(0.5, OUTFIT.anna);
      m.see(i % 2 ? box : { ...makeDetected(box.landmarks.map((l) => ({ ...l, v: 0.9 })), OUTFIT.anna) });
      m.run(200);
      if (i < 3) continue;
      expect(m.names()).toEqual(['Anna']);
      for (const t of m.engine.debug().tracks) ids.add(t.id);
    }
    expect(ids.size).toBe(1);
  });
});
