// Bonus targets, rewards and score (ADR-0034): server rules with a fake clock and a seeded random source.

import { describe, expect, it } from 'vitest';
import {
  BONUS_AFTER_RESPAWN_MS,
  BONUS_AFTER_RESUME_MS,
  BONUS_CLAIM_GRACE_MS,
  BONUS_FIRST_MAX_MS,
  BONUS_FIRST_MIN_MS,
  BONUS_INTERVAL_MAX_MS,
  BONUS_INTERVAL_MIN_MS,
  BONUS_LIFETIME_MS,
  BONUS_MIN_CLAIM_MS,
  BONUS_NO_SPAWN_LAST_MS,
  BONUS_POINTS,
  BONUS_WEAPONS,
  COUNTDOWN_MS,
  SERVER_TICK_MS,
  SHIELD_MS,
  SHOT_BURST,
  SPAWN_PROTECTION_MS,
  WEAPONS,
  type AnyWeaponId,
  type GameSettings,
  type HitZone,
} from '../shared/constants';
import { catchupFactor, crowdFactor } from '../shared/bonus';
import type { LeftReason, ServerMessage, ShotEvent } from '../shared/protocol';
import { Room, type BonusConfig, type RoomCommand, type RoomSink } from './Room';

type Msg<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>;

class RecordingSink implements RoomSink {
  sent: { to: string[]; msg: ServerMessage }[] = [];
  send(playerIds: readonly string[], msg: ServerMessage): void {
    this.sent.push({ to: [...playerIds], msg: structuredClone(msg) });
  }
  playerRemoved(_playerId: string, _reason: LeftReason): void {}
  clear(): void {
    this.sent = [];
  }
  all<T extends ServerMessage['t']>(t: T): { to: string[]; msg: Msg<T> }[] {
    return this.sent.filter((s) => s.msg.t === t) as { to: string[]; msg: Msg<T> }[];
  }
  /** Messages delivered to `id`. */
  inbox(id: string): ServerMessage[] {
    return this.sent.filter((s) => s.to.includes(id)).map((s) => s.msg);
  }
  types(): string[] {
    return this.sent.map((s) => s.msg.t);
  }
  shots(): ShotEvent[] {
    return this.all('shot').map((s) => s.msg);
  }
}

/** Deterministic PRNG (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Opts {
  settings?: Partial<GameSettings>;
  bonus?: BonusConfig;
  seed?: number;
  /** Protocol per player (default 2 for everyone). */
  protocols?: number[];
  /** Random source (default: seeded(seed)). */
  random?: () => number;
}

function makeRoom(names: string[] = ['Host', 'Bob'], opts: Opts = {}) {
  const clock = { now: 1_700_000_000_000 };
  const sink = new RecordingSink();
  let n = 0;
  let tk = 0;
  const room = new Room({
    code: 'ABCD',
    clock: () => clock.now,
    sink,
    ids: { playerId: () => `p${++n}`, token: () => `token-${++tk}` },
    settings: { mode: 'ffa', durationSec: 300, killLimit: 10, maxHealth: 100, respawnSec: 5, bonuses: true, place: 'public', ...opts.settings },
    random: opts.random ?? seeded(opts.seed ?? 1),
    bonusConfig: opts.bonus,
  });
  let seq = 0;
  const h = {
    room,
    sink,
    clock,
    ids: [] as string[],
    advance(ms: number) {
      clock.now += ms;
    },
    /** advance + tick in SERVER_TICK_MS steps (like the real loop). */
    run(ms: number) {
      const end = clock.now + ms;
      while (clock.now < end) {
        clock.now = Math.min(end, clock.now + SERVER_TICK_MS);
        room.tick(clock.now);
      }
    },
    cmd(playerId: string, msg: RoomCommand) {
      return room.handle(playerId, msg);
    },
    add(name = 'X', protocol = 2) {
      const r = room.addPlayer(name, protocol);
      if (!r.ok) throw new Error(r.error.code);
      room.sendWelcome(r.playerId);
      h.ids.push(r.playerId);
      return r.playerId;
    },
    start() {
      expect(room.handle(h.ids[0]!, { t: 'start' })).toBeNull();
      clock.now += COUNTDOWN_MS;
      room.tick(clock.now);
      expect(room.phase).toBe('playing');
    },
    /** Ticks until `id` has an active bonus target (fails after `max` ms); returns its bonus_spawn. */
    waitSpawn(id: string, max = 120_000): Msg<'bonus_spawn'> {
      const end = clock.now + max;
      while (clock.now < end) {
        clock.now += SERVER_TICK_MS;
        room.tick(clock.now);
        if (room.activeBonus(id)) {
          const spawns = sink.all('bonus_spawn').filter((s) => s.to.includes(id));
          return spawns[spawns.length - 1]!.msg;
        }
      }
      throw new Error(`no bonus for ${id} within ${max} ms`);
    },
    /** Claim shot (no time advance unless `wait`). */
    claim(id: string, bonus: number, weapon: AnyWeaponId = 'blaster') {
      return room.handle(id, { t: 'shot', seq: ++seq, weapon, hit: null, bonus });
    },
    shoot(shooter: string, target: string | null, zone: HitZone = 'torso', weapon: AnyWeaponId = 'blaster') {
      return room.handle(shooter, {
        t: 'shot',
        seq: ++seq,
        weapon,
        hit: target === null ? null : { targetId: target, zone, anchor: { u: 0, v: 0.5 } },
      });
    },
    rec(id: string) {
      return room.player(id)!;
    },
  };
  const protocols = opts.protocols ?? [];
  names.forEach((name, i) => h.add(name, protocols[i] ?? 2));
  sink.clear();
  return h;
}

type H = ReturnType<typeof makeRoom>;

/** Spawns a bonus for `id` and claims it right at the earliest allowed time. */
function spawnAndClaim(h: H, id: string, weapon: AnyWeaponId = 'blaster'): Msg<'bonus_spawn'> {
  const b = h.waitSpawn(id);
  h.advance(BONUS_MIN_CLAIM_MS);
  h.claim(id, b.id, weapon);
  return b;
}

const FAST: BonusConfig = { firstMs: 1000, intervalMs: 2000 };

describe('bonus targets: scheduling', () => {
  it('first spawns are per player, staggered, within [first min, first max] after the match starts', () => {
    const starts: number[] = [];
    for (let seed = 1; seed <= 6; seed++) {
      const h = makeRoom(['A', 'B'], { seed });
      const [a, b] = h.ids as [string, string];
      h.start();
      const t0 = h.clock.now;
      h.run(BONUS_FIRST_MAX_MS + SERVER_TICK_MS);
      const spawns = h.sink.all('bonus_spawn');
      expect(spawns.map((s) => s.to)).toEqual(expect.arrayContaining([[a], [b]]));
      expect(spawns).toHaveLength(2);
      for (const s of spawns) {
        // The schedule starts in the first playing tick (t0); a spawn happens on the tick at or after the due time.
        expect(s.msg.at - t0).toBeGreaterThanOrEqual(BONUS_FIRST_MIN_MS);
        expect(s.msg.at - t0).toBeLessThanOrEqual(BONUS_FIRST_MAX_MS + SERVER_TICK_MS);
        expect(s.msg.expiresAt - s.msg.at).toBe(BONUS_LIFETIME_MS);
        starts.push(s.msg.at - t0);
      }
      expect(spawns[0]!.msg.id).not.toBe(spawns[1]!.msg.id);
    }
    // Staggered: not everyone at the same moment.
    expect(new Set(starts).size).toBeGreaterThan(6);
  });

  it('bonus_spawn goes to the owner only, and never to protocol-1 players', () => {
    const h = makeRoom(['A', 'Old', 'B'], { bonus: FAST, protocols: [2, 1, 2] });
    const [a, old, b] = h.ids as [string, string, string];
    h.start();
    h.run(60_000);
    const spawns = h.sink.all('bonus_spawn');
    expect(spawns.length).toBeGreaterThan(4);
    for (const s of spawns) expect(s.to.length).toBe(1);
    expect(spawns.some((s) => s.to[0] === a)).toBe(true);
    expect(spawns.some((s) => s.to[0] === b)).toBe(true);
    expect(h.sink.inbox(old).some((m) => m.t.startsWith('bonus') || m.t === 'reward_end')).toBe(false);
    expect(h.room.activeBonus(old)).toBeNull();
    expect(h.room.nextBonusAt(old)).toBeNull();
  });

  it('nothing with bonuses off', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST, settings: { bonuses: false } });
    h.start();
    h.run(120_000);
    expect(h.sink.types().filter((t) => t.startsWith('bonus') || t === 'reward_end')).toEqual([]);
  });

  it('nothing in the countdown or the lobby', () => {
    const h = makeRoom(['A', 'B'], { bonus: { firstMs: 500, intervalMs: 500 } });
    h.run(10_000);
    expect(h.cmd(h.ids[0]!, { t: 'start' })).toBeNull();
    h.run(COUNTDOWN_MS - SERVER_TICK_MS);
    expect(h.room.phase).toBe('countdown');
    expect(h.sink.all('bonus_spawn')).toEqual([]);
  });

  it('none in the last BONUS_NO_SPAWN_LAST_MS of the match', () => {
    const h = makeRoom(['A', 'B'], { bonus: { firstMs: 120_000 - BONUS_NO_SPAWN_LAST_MS }, settings: { durationSec: 120 } });
    h.start();
    h.run(120_000 - BONUS_NO_SPAWN_LAST_MS - SERVER_TICK_MS);
    expect(h.sink.all('bonus_spawn')).toEqual([]);
    h.run(BONUS_NO_SPAWN_LAST_MS + 1000);
    expect(h.room.phase).toBe('ended');
    expect(h.sink.all('bonus_spawn')).toEqual([]);
  });

  it('a mid-match joiner gets the "next" delay, never an immediate bonus', () => {
    // Clearly different hooks: a joiner given the 'first' delay would spawn after 1 s, not 20 s.
    const h = makeRoom(['A', 'B'], { bonus: { firstMs: 1000, intervalMs: 20_000 } });
    h.start();
    h.run(5000);
    h.sink.clear();
    const late = h.add('Late');
    const joinedAt = h.clock.now;
    h.run(SERVER_TICK_MS);
    expect(h.room.nextBonusAt(late)).toBe(joinedAt + SERVER_TICK_MS + 20_000);
    const b = h.waitSpawn(late);
    expect(b.at - joinedAt).toBeGreaterThanOrEqual(20_000);
    expect(b.at - joinedAt).toBeLessThanOrEqual(20_000 + 2 * SERVER_TICK_MS);
  });

  it('a mid-match joiner with the random delays: within the "next" range', () => {
    const h = makeRoom(['A', 'B'], { seed: 3 });
    h.start();
    h.run(240_000); // minute 4: a 'first' schedule from match start would be long overdue
    h.sink.clear();
    const late = h.add('Late');
    const joinedAt = h.clock.now;
    const b = h.waitSpawn(late);
    expect(b.at - joinedAt).toBeGreaterThanOrEqual(Math.floor(BONUS_INTERVAL_MIN_MS * 0.85));
    expect(b.at - joinedAt).toBeLessThanOrEqual(Math.ceil(BONUS_INTERVAL_MAX_MS * 1.15 * 1.05) + SERVER_TICK_MS);
  });

  it('the crowd and catch-up factors reach the schedule (leader waits longer, bigger rooms wait longer)', () => {
    const mid = (BONUS_INTERVAL_MIN_MS + BONUS_INTERVAL_MAX_MS) / 2; // uniform() at rng 0.5
    /** A claims (with a kill lead when `lead`) in a room of `n`; returns A's (and B's) next delay. */
    const delays = (n: number, lead: boolean) => {
      const names = ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, n);
      const h = makeRoom(names, { random: () => 0.5 });
      const [a, b] = h.ids as [string, string];
      h.start();
      h.advance(SPAWN_PROTECTION_MS + 1000);
      if (lead) {
        h.shoot(a, b, 'head', 'rail');
        expect(h.rec(b).alive).toBe(false);
      }
      spawnAndClaim(h, a);
      const dA = h.room.nextBonusAt(a)! - h.clock.now;
      let dB: number | null = null;
      if (lead) {
        spawnAndClaim(h, b);
        expect(h.rec(b).bonusClaims).toBe(1);
        dB = h.room.nextBonusAt(b)! - h.clock.now;
      }
      expect(h.rec(a).bonusClaims).toBe(1);
      return { dA, dB };
    };
    const two = delays(2, true);
    expect(two.dA).toBe(Math.round(mid * crowdFactor(2) * catchupFactor(0))); // the leader: x1.15
    expect(two.dB).toBe(Math.round(mid * crowdFactor(2) * catchupFactor(1))); // the last player: x0.85
    expect(two.dA).toBeGreaterThan(two.dB!);
    // Without kills A still leads after the claim (25 points): only the crowd factor differs between 2 and 6.
    const small = delays(2, false).dA;
    const big = delays(6, false).dA;
    expect(crowdFactor(6)).toBeGreaterThan(1);
    expect(big).toBe(Math.round(mid * crowdFactor(6) * catchupFactor(0)));
    expect(small).toBe(Math.round(mid * crowdFactor(2) * catchupFactor(0)));
  });

  it('not while disconnected; the next one waits BONUS_AFTER_RESUME_MS after a resume', () => {
    const h = makeRoom(['A', 'B', 'C'], { bonus: FAST });
    const [, b] = h.ids as [string, string, string];
    h.start();
    h.room.disconnect(b);
    h.run(30_000);
    expect(h.sink.all('bonus_spawn').some((s) => s.to.includes(b))).toBe(false);
    h.room.reconnect(b, 2);
    const back = h.clock.now;
    const s = h.waitSpawn(b);
    expect(s.at - back).toBeGreaterThanOrEqual(BONUS_AFTER_RESUME_MS);
    expect(s.at - back).toBeLessThanOrEqual(BONUS_AFTER_RESUME_MS + SERVER_TICK_MS);
  });

  it('disconnecting withdraws the active bonus silently and reschedules', () => {
    const h = makeRoom(['A', 'B', 'C'], { bonus: FAST });
    const [, b] = h.ids as [string, string, string];
    h.start();
    const spawn = h.waitSpawn(b);
    h.sink.clear();
    h.room.disconnect(b);
    expect(h.room.activeBonus(b)).toBeNull();
    expect(h.room.nextBonusAt(b)).toBe(h.clock.now + FAST.intervalMs!);
    expect(h.sink.all('bonus_end')).toEqual([]);
    // A claim from the old id after coming back is unknown: silent.
    h.room.reconnect(b, 2);
    h.sink.clear();
    h.claim(b, spawn.id);
    expect(h.rec(b).bonusClaims).toBe(0);
    expect(h.sink.types()).toEqual(['shot']);
  });

  it('a resume that replaces a live socket withdraws the bonus; a duplicate resume re-sends bonus_spawn', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST });
    const [a] = h.ids as [string, string];
    h.start();
    const s = h.waitSpawn(a);
    // Duplicate resume of the same connection: welcome + the active bonus again.
    h.sink.clear();
    h.room.sendWelcome(a);
    expect(h.sink.inbox(a).map((m) => m.t)).toEqual(['welcome', 'bonus_spawn']);
    expect(h.sink.all('bonus_spawn')[0]!.msg).toEqual(s);
    // Resume on another socket (no disconnect in between): withdrawn, gated.
    h.room.reconnect(a, 2);
    expect(h.room.activeBonus(a)).toBeNull();
    h.sink.clear();
    h.room.sendWelcome(a);
    expect(h.sink.inbox(a).map((m) => m.t)).toEqual(['welcome']);
  });

  it('a resume with protocol 1 stops the bonuses for that player; back to 2 restarts them with the next delay', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST });
    const [a] = h.ids as [string, string];
    h.start();
    h.waitSpawn(a);
    h.room.disconnect(a);
    h.room.reconnect(a, 1);
    expect(h.room.player(a)?.protocol).toBe(1);
    h.sink.clear();
    h.run(30_000);
    expect(h.sink.inbox(a).filter((m) => m.t.startsWith('bonus'))).toEqual([]);
    h.room.disconnect(a);
    h.room.reconnect(a, 2);
    const back = h.clock.now;
    const s = h.waitSpawn(a);
    expect(s.at - back).toBeGreaterThanOrEqual(Math.max(BONUS_AFTER_RESUME_MS, FAST.intervalMs!));
  });

  it('a resume with protocol 1 takes the shield and the bonus weapon (that client cannot show or use them)', () => {
    for (const kind of ['shield', 'weapon'] as const) {
      const h = makeRoom(['A', 'B'], { bonus: { ...FAST, forceReward: kind } });
      const [a, b] = h.ids as [string, string];
      h.start();
      spawnAndClaim(h, a);
      expect(kind === 'shield' ? h.rec(a).shield : h.rec(a).special).not.toBeNull();
      h.room.disconnect(a);
      h.room.reconnect(a, 1);
      h.sink.clear();
      h.room.sendWelcome(a);
      expect(h.rec(a).shield).toBeNull();
      expect(h.rec(a).special).toBeNull();
      const snap = h.sink.all('room').find((s) => s.to.includes(b))!.msg.room.players.find((p) => p.id === a)!;
      expect(snap.shield).toBeNull();
      expect(snap.special).toBeNull();
      // Hits reach health at once; a nova shot is dropped.
      h.advance(2000);
      h.shoot(b, a, 'torso', 'blaster');
      expect(h.sink.shots().at(-1)!.hit?.shielded ?? 0).toBe(0);
      expect(h.sink.shots().at(-1)!.hit?.damage).toBeGreaterThan(0);
      h.sink.clear();
      h.shoot(a, b, 'torso', 'nova');
      expect(h.sink.shots()).toEqual([]);
    }
  });

  it('a protocol-1 creator starts the room with bonuses off; a protocol-2 creator with them on', () => {
    const old = makeRoom(['Old', 'B'], { protocols: [1, 2] });
    expect(old.room.settings.bonuses).toBe(false);
    const fresh = makeRoom(['A', 'Old'], { protocols: [2, 1] });
    expect(fresh.room.settings.bonuses).toBe(true);
  });

  it('host migration does not disturb anyone’s bonus schedule', () => {
    const h = makeRoom(['A', 'B', 'C'], { bonus: FAST });
    const [a, b] = h.ids as [string, string, string];
    h.start();
    const s = h.waitSpawn(b);
    h.room.disconnect(a);
    expect(h.room.hostId).toBe(b);
    expect(h.room.activeBonus(b)?.id).toBe(s.id);
    h.advance(BONUS_MIN_CLAIM_MS);
    h.claim(b, s.id);
    expect(h.rec(b).bonusClaims).toBe(1);
  });
});

describe('bonus targets: expiry and claims', () => {
  it('expiry after expiresAt + grace: bonus_end{expired} to the owner, next one rescheduled', () => {
    const h = makeRoom(['A', 'B'], { seed: 9 });
    const [a] = h.ids as [string, string];
    h.start();
    const s = h.waitSpawn(a);
    h.sink.clear();
    h.run(BONUS_LIFETIME_MS + BONUS_CLAIM_GRACE_MS);
    expect(h.room.activeBonus(a)?.id).toBe(s.id); // still within grace
    h.run(SERVER_TICK_MS);
    expect(h.room.activeBonus(a)).toBeNull();
    const ends = h.sink.all('bonus_end');
    expect(ends).toEqual([{ to: [a], msg: { t: 'bonus_end', id: s.id, reason: 'expired' } }]);
    const delay = h.room.nextBonusAt(a)! - h.clock.now;
    expect(delay).toBeGreaterThanOrEqual(Math.floor(BONUS_INTERVAL_MIN_MS * 0.85));
    expect(delay).toBeLessThanOrEqual(Math.ceil(BONUS_INTERVAL_MAX_MS * 1.15));
    // No snapshots for bonus traffic.
    expect(h.sink.all('room')).toEqual([]);
  });

  it('a valid claim: points, claims, shots and hits; bonus_claimed to every v2 player only', () => {
    const h = makeRoom(['A', 'B', 'Old'], { bonus: { ...FAST, forceReward: 'shield' }, protocols: [2, 2, 1] });
    const [a, b, old] = h.ids as [string, string, string];
    h.start();
    const s = h.waitSpawn(a);
    h.sink.clear();
    h.advance(BONUS_MIN_CLAIM_MS);
    h.claim(a, s.id);
    const p = h.rec(a);
    expect(p).toMatchObject({ bonusPoints: BONUS_POINTS, bonusClaims: 1, shots: 1, hits: 1 });
    expect(h.room.activeBonus(a)).toBeNull();
    expect(h.room.nextBonusAt(a)).toBe(h.clock.now + FAST.intervalMs!);
    const claimed = h.sink.all('bonus_claimed');
    expect(claimed).toHaveLength(1);
    expect(claimed[0]!.to.sort()).toEqual([a, b].sort());
    expect(claimed[0]!.msg).toMatchObject({ playerId: a, id: s.id, points: BONUS_POINTS, bonusPoints: BONUS_POINTS, at: h.clock.now });
    // The shot event (a miss) first; the v1 player learns the new score from a snapshot.
    expect(h.sink.types()).toEqual(['shot', 'bonus_claimed', 'room']);
    expect(h.sink.inbox(old).map((m) => m.t)).toEqual(['shot', 'room']);
    expect(h.sink.shots()[0]!.hit).toBeNull();
  });

  it('without a v1 player a claim sends no snapshot', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST });
    const [a] = h.ids as [string, string];
    h.start();
    h.sink.clear();
    spawnAndClaim(h, a);
    expect(h.sink.types().filter((t) => t === 'room')).toEqual([]);
  });

  it('forced reward kinds', () => {
    for (const kind of ['weapon', 'shield', 'heal'] as const) {
      const h = makeRoom(['A', 'B'], { bonus: { ...FAST, forceReward: kind }, settings: { maxHealth: 150 } });
      const [a, b] = h.ids as [string, string];
      h.start();
      if (kind === 'heal') {
        h.advance(1000);
        h.shoot(b, a, 'head', 'rail'); // 150 -> 50
      }
      spawnAndClaim(h, a);
      const reward = h.sink.all('bonus_claimed')[0]!.msg.reward;
      const p = h.rec(a);
      if (kind === 'weapon') {
        expect(reward).toEqual({ kind: 'weapon', weapon: 'nova', until: h.clock.now + BONUS_WEAPONS.nova.durationMs, charges: 6 });
        expect(p.special).toEqual({ weapon: 'nova', until: h.clock.now + BONUS_WEAPONS.nova.durationMs, charges: 6 });
      } else if (kind === 'shield') {
        expect(reward).toEqual({ kind: 'shield', hp: 75, max: 75, until: h.clock.now + SHIELD_MS });
        expect(p.shield).toEqual({ hp: 75, max: 75, until: h.clock.now + SHIELD_MS });
      } else {
        expect(reward).toEqual({ kind: 'heal', amount: 60, health: 110 });
        expect(p.health).toBe(110);
      }
    }
  });

  it('a forced reward list is cycled per player claim (test hook)', () => {
    const h = makeRoom(['A', 'B'], { bonus: { ...FAST, forceReward: ['shield', 'weapon'] } });
    const [a] = h.ids as [string, string];
    h.start();
    const kinds: string[] = [];
    for (let i = 0; i < 3; i++) {
      h.sink.clear();
      spawnAndClaim(h, a);
      kinds.push(h.sink.all('bonus_claimed')[0]!.msg.reward.kind);
    }
    expect(kinds).toEqual(['shield', 'weapon', 'shield']);
  });

  it('rolled rewards: heal never at full health; all three kinds occur', () => {
    const kinds = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const h = makeRoom(['A', 'B'], { bonus: FAST, seed });
      const [a, b] = h.ids as [string, string];
      h.start();
      const hurt = seed % 2 === 0;
      if (hurt) {
        h.advance(1000);
        h.shoot(b, a, 'torso', 'rail'); // 100 -> 45
      }
      spawnAndClaim(h, a);
      const r = h.sink.all('bonus_claimed')[0]!.msg.reward;
      kinds.add(r.kind);
      if (!hurt) expect(r.kind).not.toBe('heal');
    }
    expect([...kinds].sort()).toEqual(['heal', 'shield', 'weapon']);
  });

  it('foreign, fake and duplicate ids are dropped silently', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST });
    const [a, b] = h.ids as [string, string];
    h.start();
    const sa = h.waitSpawn(a);
    h.waitSpawn(b);
    h.advance(BONUS_MIN_CLAIM_MS);
    h.sink.clear();
    h.advance(1000);
    h.claim(b, sa.id); // A's bonus
    h.advance(1000);
    h.claim(b, 9999); // made up
    expect(h.rec(b).bonusClaims).toBe(0);
    expect(h.sink.types()).toEqual(['shot', 'shot']);
    expect(h.room.activeBonus(a)?.id).toBe(sa.id);
    h.claim(a, sa.id);
    h.advance(1000);
    h.claim(a, sa.id); // duplicate
    expect(h.rec(a).bonusClaims).toBe(1);
    expect(h.rec(a).bonusPoints).toBe(BONUS_POINTS);
    expect(h.sink.all('bonus_claimed')).toHaveLength(1);
    expect(h.sink.all('bonus_end')).toEqual([]);
  });

  it('too early: silent, and the bonus stays claimable', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST });
    const [a] = h.ids as [string, string];
    h.start();
    const s = h.waitSpawn(a);
    h.sink.clear();
    h.advance(BONUS_MIN_CLAIM_MS - 1);
    h.claim(a, s.id);
    expect(h.sink.types()).toEqual(['shot']);
    expect(h.room.activeBonus(a)?.id).toBe(s.id);
    h.advance(1);
    h.claim(a, s.id);
    expect(h.rec(a).bonusClaims).toBe(1);
  });

  it('a late claim within the grace is accepted; after it, bonus_end{expired}', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST });
    const [a, b] = h.ids as [string, string];
    h.start();
    const sa = h.waitSpawn(a);
    const sb = h.waitSpawn(b);
    // No ticks: the claim itself has to judge the time.
    h.clock.now = sa.expiresAt + BONUS_CLAIM_GRACE_MS;
    h.claim(a, sa.id);
    expect(h.rec(a).bonusClaims).toBe(1);
    h.clock.now = sb.expiresAt + BONUS_CLAIM_GRACE_MS + 1;
    h.sink.clear();
    h.claim(b, sb.id);
    expect(h.rec(b).bonusClaims).toBe(0);
    expect(h.room.activeBonus(b)).toBeNull();
    expect(h.sink.all('bonus_end')).toEqual([{ to: [b], msg: { t: 'bonus_end', id: sb.id, reason: 'expired' } }]);
    expect(h.room.nextBonusAt(b)).toBe(h.clock.now + FAST.intervalMs!);
  });

  it('claims go through the shot rate limit', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST });
    const [a] = h.ids as [string, string];
    h.start();
    const s = h.waitSpawn(a);
    h.advance(BONUS_MIN_CLAIM_MS);
    for (let i = 0; i < SHOT_BURST; i++) h.shoot(a, null, 'torso', 'rail');
    h.sink.clear();
    h.claim(a, s.id, 'rail');
    expect(h.sink.types()).toEqual([]);
    expect(h.rec(a).bonusClaims).toBe(0);
    expect(h.room.activeBonus(a)?.id).toBe(s.id);
    h.advance(WEAPONS.rail.fireIntervalMs);
    h.claim(a, s.id, 'rail');
    expect(h.rec(a).bonusClaims).toBe(1);
  });

  it('claims from dead players, outside "playing" or with bonuses off do nothing', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST, settings: { respawnSec: 3 } });
    const [a, b] = h.ids as [string, string];
    h.start();
    const s = h.waitSpawn(a);
    h.advance(1000);
    h.shoot(b, a, 'head', 'rail'); // kill A: the bonus is withdrawn
    h.advance(1000);
    h.claim(a, s.id);
    expect(h.rec(a).bonusClaims).toBe(0);
    h.cmd(a, { t: 'end' });
    h.claim(a, s.id);
    expect(h.rec(a).bonusClaims).toBe(0);
  });

  it('a claim that reaches the score limit ends the match (reason kill_limit)', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST, settings: { killLimit: 5, respawnSec: 3 } });
    const [a, b] = h.ids as [string, string];
    h.start();
    // 4 kills (400 points).
    for (let k = 0; k < 4; k++) {
      h.advance(WEAPONS.rail.fireIntervalMs);
      h.shoot(a, b, 'head', 'rail');
      expect(h.rec(b).alive).toBe(false);
      h.run(3000 + SPAWN_PROTECTION_MS);
    }
    expect(h.room.phase).toBe('playing');
    // 3 claims (475), then the 4th reaches 500.
    for (let c = 0; c < 3; c++) spawnAndClaim(h, a);
    expect(h.room.phase).toBe('playing');
    expect(h.rec(a).bonusPoints).toBe(75);
    const last = h.waitSpawn(a);
    h.advance(BONUS_MIN_CLAIM_MS);
    h.sink.clear();
    h.claim(a, last.id);
    expect(h.room.phase).toBe('ended');
    expect(h.room.results?.reason).toBe('kill_limit');
    expect(h.room.results?.winnerIds).toEqual([a]);
    expect(h.room.results?.standings[0]).toMatchObject({ playerId: a, kills: 4, bonusPoints: 100, bonusClaims: 4, score: 500 });
    // Every bonus / reward message precedes the final snapshot; B's live target ends with the match.
    const types = h.sink.types();
    expect(types.slice(0, 2)).toEqual(['shot', 'bonus_claimed']);
    expect(types.at(-1)).toBe('room');
    expect(types.filter((t) => t === 'room')).toHaveLength(1);
    for (const e of h.sink.all('bonus_end')) expect(e.msg.reason).toBe('match_end');
  });

  it('with bonuses on, 10 kills still reach the default limit (1000 points)', () => {
    const h = makeRoom(['A', 'B'], { settings: { killLimit: 10, respawnSec: 3 } });
    const [a, b] = h.ids as [string, string];
    h.start();
    for (let k = 0; k < 10; k++) {
      expect(h.room.phase).toBe('playing');
      h.advance(WEAPONS.rail.fireIntervalMs);
      h.shoot(a, b, 'head', 'rail');
      if (k < 9) h.run(3000 + SPAWN_PROTECTION_MS);
    }
    expect(h.room.phase).toBe('ended');
    expect(h.room.results?.reason).toBe('kill_limit');
  });
});

describe('bonus weapon (Nova Cannon)', () => {
  function withNova() {
    const h = makeRoom(['A', 'B'], { bonus: { ...FAST, forceReward: 'weapon' }, settings: { maxHealth: 200 } });
    const [a, b] = h.ids as [string, string];
    h.start();
    spawnAndClaim(h, a);
    expect(h.rec(a).special?.charges).toBe(6);
    return { h, a, b };
  }

  it('without a pickup a nova shot is dropped and takes no token', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST });
    const [a, b] = h.ids as [string, string];
    h.start();
    h.advance(10_000);
    h.sink.clear();
    h.shoot(a, b, 'torso', 'nova');
    expect(h.sink.types()).toEqual([]);
    expect(h.rec(a).shots).toBe(0);
    // The bucket is still full: a whole burst goes through at the same instant.
    for (let i = 0; i < SHOT_BURST; i++) h.shoot(a, null, 'torso', 'rail');
    expect(h.sink.shots()).toHaveLength(SHOT_BURST);
  });

  it('deals its own damage (70 torso) and is relayed with weapon "nova"', () => {
    const { h, a, b } = withNova();
    h.advance(1000);
    h.sink.clear();
    h.shoot(a, b, 'torso', 'nova');
    const e = h.sink.shots()[0]!;
    expect(e.weapon).toBe('nova');
    expect(e.hit).toMatchObject({ targetId: b, damage: 70, health: 130 });
    expect(h.rec(a).special?.charges).toBe(5);
  });

  it('6 charges: the 6th shot sends reward_end{depleted}; the 7th is dropped', () => {
    const { h, a } = withNova();
    h.advance(1000);
    h.sink.clear();
    for (let i = 0; i < 6; i++) {
      h.advance(BONUS_WEAPONS.nova.fireIntervalMs);
      h.shoot(a, null, 'torso', 'nova');
    }
    expect(h.sink.types()).toEqual(['shot', 'shot', 'shot', 'shot', 'shot', 'shot', 'reward_end']);
    expect(h.sink.all('reward_end')[0]!.msg).toEqual({ t: 'reward_end', playerId: a, kind: 'weapon', reason: 'depleted', at: h.clock.now });
    expect(h.rec(a).special).toBeNull();
    h.advance(5000);
    h.sink.clear();
    h.shoot(a, null, 'torso', 'nova');
    expect(h.sink.types()).toEqual([]);
  });

  it('the depleting shot that also kills to the limit: reward_end before the final snapshot', () => {
    const h = makeRoom(['A', 'B'], { bonus: { ...FAST, forceReward: 'weapon' }, settings: { killLimit: 5, respawnSec: 3 } });
    const [a, b] = h.ids as [string, string];
    h.start();
    for (let k = 0; k < 4; k++) {
      h.advance(WEAPONS.rail.fireIntervalMs);
      h.shoot(a, b, 'head', 'rail');
      h.run(3000 + SPAWN_PROTECTION_MS);
    }
    // Make sure no claim can complete the limit first: use a single bonus whose reward is the nova.
    spawnAndClaim(h, a); // 425 points
    for (let i = 0; i < 5; i++) {
      h.advance(BONUS_WEAPONS.nova.fireIntervalMs);
      h.shoot(a, null, 'torso', 'nova');
    }
    h.advance(BONUS_WEAPONS.nova.fireIntervalMs);
    h.sink.clear();
    h.shoot(a, b, 'head', 'nova'); // 6th charge, kill -> 525 >= 500
    expect(h.room.phase).toBe('ended');
    expect(h.sink.types()).toEqual(['shot', 'reward_end', 'room']);
  });

  it('nova shots are rate-limited at the nova\'s own interval (one shared bucket)', () => {
    const { h, a } = withNova();
    h.advance(10_000); // the bank refills to SHOT_BURST nova shots
    h.sink.clear();
    for (let i = 0; i < SHOT_BURST; i++) h.shoot(a, null, 'torso', 'nova');
    expect(h.sink.shots()).toHaveLength(SHOT_BURST);
    h.shoot(a, null, 'torso', 'nova');
    expect(h.sink.shots()).toHaveLength(SHOT_BURST);
    const interval = BONUS_WEAPONS.nova.fireIntervalMs;
    h.advance(interval - 1);
    h.shoot(a, null, 'torso', 'nova');
    expect(h.sink.shots()).toHaveLength(SHOT_BURST);
    h.advance(1);
    h.shoot(a, null, 'torso', 'nova');
    expect(h.sink.shots()).toHaveLength(SHOT_BURST + 1);
    expect(h.sink.shots().every((e) => e.weapon === 'nova')).toBe(true);
  });

  it('dropped after until + grace (even before the tick clears it)', () => {
    const { h, a } = withNova();
    const until = h.rec(a).special!.until;
    h.clock.now = until + BONUS_CLAIM_GRACE_MS;
    h.sink.clear();
    h.shoot(a, null, 'torso', 'nova');
    expect(h.sink.shots()).toHaveLength(1);
    h.clock.now += 700;
    h.sink.clear();
    h.shoot(a, null, 'torso', 'nova');
    expect(h.sink.types()).toEqual([]);
  });

  it('expires in the tick: reward_end{weapon, expired} to v2 players', () => {
    const { h, a } = withNova();
    h.sink.clear();
    h.run(BONUS_WEAPONS.nova.durationMs + BONUS_CLAIM_GRACE_MS);
    expect(h.rec(a).special).not.toBeNull();
    h.run(SERVER_TICK_MS);
    expect(h.rec(a).special).toBeNull();
    const ends = h.sink.all('reward_end');
    expect(ends).toHaveLength(1);
    expect(ends[0]!.msg).toMatchObject({ playerId: a, kind: 'weapon', reason: 'expired' });
    expect(ends[0]!.to.sort()).toEqual(h.ids.slice().sort());
  });

  it('a claim fired with the nova uses a charge', () => {
    const { h, a } = withNova();
    const s = h.waitSpawn(a);
    h.advance(BONUS_MIN_CLAIM_MS);
    h.claim(a, s.id, 'nova');
    // Forced reward 'weapon' again: a refresh replaces the special (full charges).
    expect(h.rec(a).bonusClaims).toBe(2);
    expect(h.rec(a).special?.charges).toBe(6);
  });

  it('the nova shot reaches protocol-1 players as "rail" (two sends); v1 gets no bonus or reward messages', () => {
    const h = makeRoom(['A', 'B', 'Old'], { bonus: { ...FAST, forceReward: 'weapon' }, protocols: [2, 2, 1] });
    const [a, b, old] = h.ids as [string, string, string];
    h.start();
    spawnAndClaim(h, a);
    h.advance(1000);
    h.sink.clear();
    h.shoot(a, old, 'torso', 'nova');
    const sends = h.sink.all('shot');
    expect(sends).toHaveLength(2);
    expect(sends[0]!.to.sort()).toEqual([a, b].sort());
    expect(sends[0]!.msg.weapon).toBe('nova');
    expect(sends[1]!.to).toEqual([old]);
    expect(sends[1]!.msg).toEqual({ ...sends[0]!.msg, weapon: 'rail' });
    // Regular shots stay a single send.
    h.advance(1000);
    h.sink.clear();
    h.shoot(a, null, 'torso', 'blaster');
    expect(h.sink.all('shot')).toHaveLength(1);
    expect(h.sink.all('shot')[0]!.to.sort()).toEqual([a, b, old].sort());
    // Over a whole match the v1 player never receives a bonus / reward message.
    h.run(60_000);
    expect(h.sink.inbox(old).filter((m) => m.t.startsWith('bonus') || m.t === 'reward_end')).toEqual([]);
  });
});

describe('bonus shield', () => {
  function withShield(maxHealth = 100) {
    const h = makeRoom(['A', 'B'], { bonus: { ...FAST, forceReward: 'shield' }, settings: { maxHealth } });
    const [a, b] = h.ids as [string, string];
    h.start();
    spawnAndClaim(h, a);
    return { h, a, b };
  }

  it('absorbs damage before health', () => {
    const { h, a, b } = withShield();
    h.advance(1000);
    h.sink.clear();
    h.shoot(b, a, 'torso', 'blaster');
    expect(h.sink.shots()[0]!.hit).toEqual({ targetId: a, zone: 'torso', damage: 0, health: 100, killed: false, anchor: { u: 0, v: 0.5 }, shielded: 20, shield: 30 });
    expect(h.rec(a).shield?.hp).toBe(30);
    expect(h.rec(a).health).toBe(100);
    expect(h.rec(b).hits).toBe(1); // still a hit for the shooter
    expect(h.sink.types()).toEqual(['shot']);
  });

  it('overflow reaches health; a broken shield sends reward_end{shield, depleted}', () => {
    const { h, a, b } = withShield();
    h.advance(1000);
    h.shoot(b, a, 'torso', 'rail'); // 55 vs 50
    h.sink.clear();
    expect(h.rec(a).shield).toBeNull();
    expect(h.rec(a).health).toBe(95);
    h.advance(2000);
    h.shoot(b, a, 'torso', 'blaster');
    expect(h.sink.shots()[0]!.hit).toMatchObject({ damage: 20, health: 75 });
    expect(h.sink.shots()[0]!.hit?.shielded).toBeUndefined();
    expect(h.sink.shots()[0]!.hit?.shield).toBeUndefined();
  });

  it('the breaking hit: shot event first, then reward_end', () => {
    const { h, a, b } = withShield();
    h.advance(1000);
    h.sink.clear();
    h.shoot(b, a, 'head', 'rail'); // 100 vs 50: 50 shield, 50 health
    expect(h.sink.types()).toEqual(['shot', 'reward_end']);
    expect(h.sink.shots()[0]!.hit).toMatchObject({ damage: 50, health: 50, shielded: 50, shield: 0 });
    expect(h.sink.all('reward_end')[0]!.msg).toMatchObject({ playerId: a, kind: 'shield', reason: 'depleted' });
  });

  it('spawn protection takes precedence (the shield is untouched)', () => {
    const { h, a, b } = withShield();
    // Kill A, let them respawn (protected), then give them a shield again.
    h.advance(1000);
    h.shoot(b, a, 'head', 'rail');
    h.advance(2000);
    h.shoot(b, a, 'head', 'rail');
    expect(h.rec(a).alive).toBe(false);
    expect(h.rec(a).shield).toBeNull();
    h.run(5000);
    expect(h.rec(a).alive).toBe(true);
    const shieldBefore = { hp: 50, max: 50, until: h.clock.now + SHIELD_MS };
    (h.room.player(a) as { shield: unknown }).shield = { ...shieldBefore };
    h.advance(500);
    h.sink.clear();
    h.shoot(b, a, 'torso', 'blaster');
    expect(h.sink.shots()[0]!.blocked?.reason).toBe('protected');
    expect(h.rec(a).shield).toEqual(shieldBefore);
  });

  it('expires after SHIELD_MS: reward_end{shield, expired}; later hits reach health', () => {
    const { h, a, b } = withShield();
    h.sink.clear();
    h.run(SHIELD_MS + SERVER_TICK_MS);
    expect(h.rec(a).shield).toBeNull();
    expect(h.sink.all('reward_end').map((m) => m.msg)).toEqual([
      expect.objectContaining({ playerId: a, kind: 'shield', reason: 'expired' }),
    ]);
    h.shoot(b, a, 'torso', 'blaster');
    expect(h.rec(a).health).toBe(80);
  });

  it('a shield that ran out but was not cleared yet absorbs nothing', () => {
    const { h, a, b } = withShield();
    h.clock.now = h.rec(a).shield!.until; // no tick
    h.shoot(b, a, 'torso', 'blaster');
    expect(h.rec(a).health).toBe(80);
    expect(h.sink.shots().at(-1)!.hit?.shielded).toBeUndefined();
  });
});

describe('death, match end and lobby', () => {
  it('death clears rewards, withdraws the bonus (after the shot event), no reward_end; rescheduled after the respawn', () => {
    const h = makeRoom(['A', 'B'], { bonus: { firstMs: 1000, intervalMs: 3000, forceReward: 'weapon' }, settings: { respawnSec: 5 } });
    const [a, b] = h.ids as [string, string];
    h.start();
    spawnAndClaim(h, a); // nova
    (h.room.player(a) as { shield: unknown }).shield = { hp: 50, max: 50, until: h.clock.now + SHIELD_MS };
    const s = h.waitSpawn(a);
    h.advance(1000);
    h.shoot(b, a, 'head', 'rail'); // shield 50 + 50 health
    h.sink.clear();
    h.advance(2000);
    h.shoot(b, a, 'head', 'rail'); // kill
    const p = h.rec(a);
    expect(p.alive).toBe(false);
    expect(p.special).toBeNull();
    expect(p.shield).toBeNull();
    expect(h.room.activeBonus(a)).toBeNull();
    expect(h.sink.types()).toEqual(['shot', 'bonus_end', 'room']);
    expect(h.sink.all('bonus_end')[0]).toEqual({ to: [a], msg: { t: 'bonus_end', id: s.id, reason: 'withdrawn' } });
    expect(h.room.nextBonusAt(a)).toBe(p.respawnAt! + BONUS_AFTER_RESPAWN_MS + 3000);
  });

  it('the shield that breaks on the killing shot sends no reward_end', () => {
    const h = makeRoom(['A', 'B'], { bonus: { ...FAST, forceReward: 'shield' } });
    const [a, b] = h.ids as [string, string];
    h.start();
    spawnAndClaim(h, a);
    h.advance(1000);
    h.shoot(b, a, 'head', 'rail'); // 50 shield + 50 health
    (h.room.player(a) as { shield: unknown }).shield = { hp: 10, max: 50, until: h.clock.now + SHIELD_MS };
    h.advance(2000);
    h.sink.clear();
    h.shoot(b, a, 'head', 'rail'); // 10 shield + 90 health -> dead
    expect(h.rec(a).alive).toBe(false);
    expect(h.sink.types()).toEqual(['shot', 'room']);
    expect(h.sink.shots()[0]!.hit).toMatchObject({ killed: true, shielded: 10, shield: 0, damage: 90 });
  });

  it('no bonus while dead or within BONUS_AFTER_RESPAWN_MS of the respawn', () => {
    // The schedule falls due while A is dead: only the respawn gate holds the spawn back.
    const h = makeRoom(['A', 'B'], { bonus: { firstMs: 3000, intervalMs: 500 }, settings: { respawnSec: 3 } });
    const [a, b] = h.ids as [string, string];
    h.start();
    h.run(SERVER_TICK_MS);
    expect(h.room.nextBonusAt(a)).not.toBeNull();
    h.run(1000);
    h.advance(SPAWN_PROTECTION_MS);
    expect(h.room.activeBonus(a)).toBeNull();
    h.shoot(b, a, 'head', 'rail');
    expect(h.rec(a).alive).toBe(false);
    h.sink.clear();
    let respawnedAt = 0;
    for (let i = 0; i < 1000 && !h.rec(a).alive; i++) h.run(SERVER_TICK_MS);
    expect(h.rec(a).alive).toBe(true);
    respawnedAt = h.clock.now;
    expect(h.sink.all('bonus_spawn').filter((s) => s.to.includes(a))).toEqual([]);
    // Already due at the respawn: without the gate it would spawn on this very tick.
    expect(h.room.nextBonusAt(a)!).toBeLessThanOrEqual(respawnedAt);
    const s = h.waitSpawn(a);
    expect(s.at - respawnedAt).toBeGreaterThanOrEqual(BONUS_AFTER_RESPAWN_MS);
    expect(s.at - respawnedAt).toBeLessThanOrEqual(BONUS_AFTER_RESPAWN_MS + SERVER_TICK_MS);
  });

  it('match end: bonus_end{match_end} to owners, rewards and schedules cleared; snapshot after', () => {
    const h = makeRoom(['A', 'B'], { bonus: { firstMs: 1000, intervalMs: 1000, forceReward: 'shield' } });
    const [a, b] = h.ids as [string, string];
    h.start();
    spawnAndClaim(h, a);
    const sb = h.waitSpawn(b);
    h.sink.clear();
    expect(h.cmd(a, { t: 'end' })).toBeNull();
    expect(h.sink.types()).toEqual(['bonus_end', 'room']);
    expect(h.sink.all('bonus_end')[0]).toEqual({ to: [b], msg: { t: 'bonus_end', id: sb.id, reason: 'match_end' } });
    const snap = h.sink.all('room')[0]!.msg.room;
    expect(snap.players.every((p) => p.shield === null && p.special === null)).toBe(true);
    expect(h.room.nextBonusAt(a)).toBeNull();
    expect(h.room.activeBonus(b)).toBeNull();
    expect(snap.results?.bonuses).toBe(true);
    expect(snap.results?.standings.find((s) => s.playerId === a)).toMatchObject({ bonusPoints: 25, bonusClaims: 1, score: 25 });
    expect(snap.results?.winnerIds).toEqual([a]);
    // Nothing more while ended / in the lobby.
    h.sink.clear();
    h.run(10_000);
    expect(h.cmd(a, { t: 'lobby' })).toBeNull();
    h.run(10_000);
    expect(h.sink.types().filter((t) => t !== 'room')).toEqual([]);
    expect(h.room.snapshot().results?.bonuses).toBe(true); // kept in the lobby
  });

  it('start resets bonus points, claims, rewards and the schedule', () => {
    const h = makeRoom(['A', 'B'], { bonus: { firstMs: 1000, intervalMs: 1000, forceReward: 'weapon' } });
    const [a] = h.ids as [string, string];
    h.start();
    spawnAndClaim(h, a);
    h.cmd(a, { t: 'end' });
    h.cmd(a, { t: 'lobby' });
    h.start();
    expect(h.rec(a)).toMatchObject({ bonusPoints: 0, bonusClaims: 0, shield: null, special: null, shots: 0, hits: 0 });
    const t0 = h.clock.now;
    const s = h.waitSpawn(a);
    expect(s.at - t0).toBeLessThanOrEqual(1000 + SERVER_TICK_MS);
  });

  it('the host can switch bonuses off in the lobby; the toggle is in the snapshot', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST });
    const [a, b] = h.ids as [string, string];
    expect(h.cmd(b, { t: 'settings', settings: { bonuses: false } })?.code).toBe('NOT_HOST');
    expect(h.cmd(a, { t: 'settings', settings: { bonuses: false } })).toBeNull();
    expect(h.room.snapshot().settings.bonuses).toBe(false);
    h.start();
    expect(h.cmd(a, { t: 'settings', settings: { bonuses: true } })?.code).toBe('INVALID_STATE');
    h.run(30_000);
    expect(h.sink.all('bonus_spawn')).toEqual([]);
    h.cmd(a, { t: 'end' });
    expect(h.room.results?.bonuses).toBe(false);
  });
});

describe('teams: team points', () => {
  it('kills add 100 and claims 25 to the team; live in snapshots, in the results; team points decide', () => {
    const h = makeRoom(['A', 'B', 'C', 'D'], { bonus: FAST, settings: { mode: 'teams', killLimit: 0 } });
    const [a, b, c] = h.ids as [string, string, string, string]; // a, c red; b, d blue
    h.start();
    expect(h.room.snapshot().teamPoints).toEqual([0, 0]);
    h.advance(1000);
    h.shoot(b, a, 'head', 'rail'); // blue kill
    expect(h.room.teamScores).toEqual([0, 1]);
    expect(h.room.teamPoints).toEqual([0, 100]);
    for (let i = 0; i < 5; i++) {
      spawnAndClaim(h, c);
    }
    expect(h.room.teamPoints).toEqual([125, 100]);
    expect(h.room.snapshot().teamPoints).toEqual([125, 100]);
    h.cmd(a, { t: 'end' });
    expect(h.room.results).toMatchObject({ teamScores: [0, 1], teamPoints: [125, 100], winnerTeam: 0, bonuses: true });
  });

  it('team score limit: killLimit x 100 team points', () => {
    const h = makeRoom(['A', 'B'], { bonus: FAST, settings: { mode: 'teams', killLimit: 5, respawnSec: 3 } });
    const [a, b] = h.ids as [string, string];
    h.start();
    for (let k = 0; k < 4; k++) {
      h.advance(WEAPONS.rail.fireIntervalMs);
      h.shoot(a, b, 'head', 'rail');
      h.run(3000 + SPAWN_PROTECTION_MS);
    }
    for (let i = 0; i < 4; i++) spawnAndClaim(h, a);
    expect(h.room.phase).toBe('ended');
    expect(h.room.results).toMatchObject({ reason: 'kill_limit', winnerTeam: 0, teamPoints: [500, 0] });
  });

  it('no team points in FFA or with bonuses off', () => {
    const ffa = makeRoom(['A', 'B']);
    ffa.start();
    expect(ffa.room.snapshot().teamPoints).toBeNull();
    const off = makeRoom(['A', 'B'], { settings: { mode: 'teams', bonuses: false } });
    off.start();
    expect(off.room.snapshot().teamPoints).toBeNull();
    expect(off.room.teamScores).toEqual([0, 0]);
  });
});

describe('snapshots', () => {
  it('shield / special in snapshots are copies', () => {
    const h = makeRoom(['A', 'B'], { bonus: { ...FAST, forceReward: 'weapon' } });
    const [a] = h.ids as [string, string];
    h.start();
    spawnAndClaim(h, a);
    const snap = h.room.snapshot();
    const mine = snap.players.find((p) => p.id === a)!;
    expect(mine.special?.charges).toBe(6);
    h.advance(1000);
    h.shoot(a, null, 'torso', 'nova');
    expect(mine.special?.charges).toBe(6);
    expect(h.rec(a).special?.charges).toBe(5);
    expect(mine.protocol).toBe(2);
  });
});
