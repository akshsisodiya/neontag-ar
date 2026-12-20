import { describe, expect, it } from 'vitest';
import {
  BONUS_CLAIM_GRACE_MS,
  BONUS_LIFETIME_MS,
  BONUS_MIN_CLAIM_MS,
  BONUS_POINTS,
  BONUS_WEAPONS,
  PRACTICE_BONUS_FIRST_MS,
  PRACTICE_BONUS_INTERVAL_MAX_MS,
  PRACTICE_BONUS_INTERVAL_MIN_MS,
  SHIELD_MS,
  SHOT_BURST,
  WEAPONS,
  type WeaponId,
} from '../../../shared/constants';
import type { RespawnEvent, ShotEvent } from '../../../shared/protocol';
import { createShotBucket, takeShotToken } from '../../../shared/rules';
import type { BonusMessage } from '../types';
import { DUMMY_ADOPT_MS, PRACTICE_PLAYER_ID, PRACTICE_RESPAWN_MS, PracticeAuthority } from './PracticeAuthority';
import { clampAnchor } from './targeting';

function setup(latencyMs = 0) {
  let clock = 1_000_000;
  const auth = new PracticeAuthority({ now: () => clock, latencyMs });
  const shots: ShotEvent[] = [];
  const respawns: RespawnEvent[] = [];
  auth.onShot((e) => shots.push(e));
  auth.onRespawn((e) => respawns.push(e));
  return {
    auth,
    shots,
    respawns,
    advance(ms: number) {
      clock += ms;
      auth.update();
    },
    get now() {
      return clock;
    },
  };
}

const tracks = (...ids: number[]) => ids.map((id) => ({ id }));

describe('PracticeAuthority dummies', () => {
  it('creates one numbered dummy per visible track', () => {
    const { auth } = setup();
    auth.syncTracks(tracks(4, 7));
    const a = auth.dummyForTrack(4);
    const b = auth.dummyForTrack(7);
    expect(a).toMatchObject({ playerId: 'dummy-4', name: 'DUMMY 1', health: 100, maxHealth: 100, alive: true });
    expect(b).toMatchObject({ playerId: 'dummy-7', name: 'DUMMY 2' });
    expect(auth.dummy('dummy-7')).toBe(b);
    expect(auth.dummies().map((d) => d.number)).toEqual([1, 2]);
  });

  it('lets a re-detected person (new track id) take over a recently lost dummy, keeping health and id', () => {
    const s = setup();
    s.auth.syncTracks(tracks(1));
    s.auth.sendShot(1, 'blaster', { targetId: 'dummy-1', zone: 'torso', anchor: { u: 0, v: 0.5 } });
    s.advance(16);
    s.auth.syncTracks(tracks());
    s.advance(1000);
    s.auth.syncTracks(tracks(9));
    const d = s.auth.dummyForTrack(9);
    expect(d).toMatchObject({ playerId: 'dummy-1', name: 'DUMMY 1', health: 80, trackId: 9 });
    expect(s.auth.dummies()).toHaveLength(1);
  });

  it('forgets dummies that stayed out of view and reuses their number', () => {
    const s = setup();
    s.auth.syncTracks(tracks(1, 2));
    s.auth.syncTracks(tracks(2));
    s.advance(DUMMY_ADOPT_MS + 10);
    s.auth.syncTracks(tracks(2));
    expect(s.auth.dummy('dummy-1')).toBeUndefined();
    s.auth.syncTracks(tracks(2, 3));
    expect(s.auth.dummyForTrack(3)).toMatchObject({ playerId: 'dummy-3', name: 'DUMMY 1', health: 100 });
  });

  it('does not let a new person take over a dummy that is still in view', () => {
    const s = setup();
    s.auth.syncTracks(tracks(1));
    s.auth.syncTracks(tracks(1, 2));
    expect(s.auth.dummyForTrack(2)).toMatchObject({ playerId: 'dummy-2', name: 'DUMMY 2' });
  });
});

describe('PracticeAuthority shots', () => {
  it('applies weapon damage and delivers the ShotEvent on the next update, not synchronously', () => {
    const s = setup();
    s.auth.syncTracks(tracks(1));
    s.auth.sendShot(7, 'blaster', { targetId: 'dummy-1', zone: 'head', anchor: { u: 0.1, v: -0.9 } });
    expect(s.shots).toHaveLength(0);
    s.advance(0);
    expect(s.shots).toEqual([
      {
        t: 'shot',
        shooterId: s.auth.myId,
        weapon: 'blaster',
        seq: 7,
        at: s.now,
        hit: { targetId: 'dummy-1', zone: 'head', damage: 34, health: 66, killed: false, anchor: { u: 0.1, v: -0.9 } },
        blocked: null,
      },
    ]);
    expect(s.auth.stats).toEqual({ shots: 1, hits: 1, headshots: 1, kills: 0 });
  });

  it('honours the simulated latency', () => {
    const s = setup(50);
    s.auth.syncTracks(tracks(1));
    s.auth.sendShot(1, 'rifle', null);
    s.advance(30);
    expect(s.shots).toHaveLength(0);
    s.advance(25);
    expect(s.shots).toHaveLength(1);
    expect(s.shots[0].hit).toBeNull();
    expect(s.shots[0].blocked).toBeNull();
  });

  it('kills at 0 HP, blocks shots at the dead dummy and respawns it after 3 s without protection', () => {
    const s = setup();
    s.auth.syncTracks(tracks(1));
    for (let i = 0; i < 2; i++) {
      s.auth.sendShot(i + 1, 'rail', { targetId: 'dummy-1', zone: 'torso', anchor: null });
      s.advance(WEAPONS.rail.fireIntervalMs);
    }
    const kill = s.shots[1];
    expect(kill.hit).toMatchObject({ targetId: 'dummy-1', damage: 55, health: 0, killed: true });
    const d = s.auth.dummy('dummy-1');
    expect(d?.alive).toBe(false);
    expect(d?.respawnAt).toBe(kill.at + PRACTICE_RESPAWN_MS);
    s.auth.sendShot(3, 'rail', { targetId: 'dummy-1', zone: 'torso', anchor: null });
    s.advance(WEAPONS.rail.fireIntervalMs);
    expect(s.shots[2].hit).toBeNull();
    expect(s.shots[2].blocked).toEqual({ targetId: 'dummy-1', reason: 'dead', anchor: null });
    expect(s.respawns).toHaveLength(0);
    s.advance(PRACTICE_RESPAWN_MS);
    expect(s.respawns).toHaveLength(1);
    const r = s.respawns[0];
    expect(r).toMatchObject({ t: 'respawn', playerId: 'dummy-1', health: 100 });
    expect(r.protectedUntil).toBeLessThanOrEqual(r.at);
    expect(s.auth.dummy('dummy-1')).toMatchObject({ alive: true, health: 100, respawnAt: null });
    expect(s.auth.stats.kills).toBe(1);
  });

  it('reports unknown targets as blocked and drops shots that come too fast', () => {
    const s = setup();
    s.auth.sendShot(1, 'blaster', { targetId: 'player-x', zone: 'torso', anchor: { u: 0, v: 0 } });
    // The bucket starts full: SHOT_BURST shots at the same instant, the rest dropped.
    for (let i = 2; i <= SHOT_BURST + 2; i++) s.auth.sendShot(i, 'blaster', null);
    s.advance(WEAPONS.blaster.fireIntervalMs - 1);
    s.auth.sendShot(100, 'blaster', null); // still too fast: dropped
    s.advance(1);
    s.auth.sendShot(101, 'blaster', null);
    s.advance(0);
    const burst = Array.from({ length: SHOT_BURST - 1 }, (_, i) => i + 2);
    expect(s.shots.map((e) => e.seq)).toEqual([1, ...burst, 101]);
    expect(s.shots[0].blocked).toMatchObject({ targetId: 'player-x', reason: 'unknown_target' });
    expect(s.auth.stats.shots).toBe(SHOT_BURST + 1);
    // reset() refills the bucket.
    s.auth.reset();
    for (let i = 0; i < SHOT_BURST + 1; i++) s.auth.sendShot(200 + i, 'rail', null);
    s.advance(0);
    expect(s.auth.stats.shots).toBe(SHOT_BURST);
  });

  it('applies the same shot rate rule as the server (shared token bucket)', () => {
    let x = 12345;
    const rnd = () => {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      return x / 2 ** 32;
    };
    const weapons: WeaponId[] = ['rifle', 'rifle', 'rifle', 'blaster', 'rail'];
    const s = setup();
    const bucket = createShotBucket();
    const expected: number[] = [];
    for (let seq = 1; seq <= 1000; seq++) {
      s.advance(Math.floor(rnd() * 150));
      const w = weapons[Math.floor(rnd() * weapons.length)]!;
      if (takeShotToken(bucket, w, s.now)) expected.push(seq);
      s.auth.sendShot(seq, w, null);
    }
    s.advance(0);
    expect(expected.length).toBeGreaterThan(100);
    expect(expected.length).toBeLessThan(1000);
    expect(s.shots.map((e) => e.seq)).toEqual(expected);
  });

  it('accepts Pulse Rifle shots fired at the nominal rate even when frames bunch them (GAME-3)', () => {
    const s = setup();
    const iv = WEAPONS.rifle.fireIntervalMs;
    const jitter = [0, 90, 10, 0, 150, 0, 40, 200, 0, 0];
    const t0 = s.now;
    let last = t0;
    for (let k = 0; k < 100; k++) {
      const at = Math.max(last, t0 + k * iv + jitter[k % jitter.length]!);
      s.advance(at - s.now);
      last = at;
      s.auth.sendShot(k + 1, 'rifle', null);
    }
    s.advance(0);
    expect(s.shots).toHaveLength(100);
  });

  it('clamps anchors like the server and keeps delivering to other listeners when one throws', () => {
    expect(clampAnchor({ u: 9, v: -12 })).toEqual({ u: 4, v: -4 });
    expect(clampAnchor({ u: Number.NaN, v: 0 })).toBeNull();
    expect(clampAnchor(null)).toBeNull();
    const s = setup();
    const errors: unknown[] = [];
    const orig = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try {
      s.auth.onShot(() => {
        throw new Error('boom');
      });
      s.auth.syncTracks(tracks(1));
      s.auth.sendShot(1, 'blaster', { targetId: 'dummy-1', zone: 'limb', anchor: { u: 6, v: 1 } });
      s.advance(0);
    } finally {
      console.error = orig;
    }
    expect(s.shots).toHaveLength(1);
    expect(s.shots[0].hit?.anchor).toEqual({ u: 4, v: 1 });
    expect(errors).toHaveLength(1);
  });

  it('reset() clears dummies, queue and stats; unsubscribe stops delivery', () => {
    const s = setup();
    s.auth.syncTracks(tracks(1));
    s.auth.sendShot(1, 'blaster', { targetId: 'dummy-1', zone: 'torso', anchor: null });
    s.auth.reset();
    s.advance(10);
    expect(s.shots).toHaveLength(0);
    expect(s.auth.dummies()).toHaveLength(0);
    expect(s.auth.stats.shots).toBe(0);
    const got: ShotEvent[] = [];
    const off = s.auth.onShot((e) => got.push(e));
    off();
    s.auth.sendShot(2, 'blaster', null);
    s.advance(10);
    expect(got).toHaveLength(0);
  });
});

describe('PracticeAuthority virtual dummies (practice drones)', () => {
  it('survive syncTracks, are never bound to tracks and keep a separate number space', () => {
    const s = setup();
    const v = s.auth.addVirtual('drone-1', 'DRONE 1', '#FF7A1A', 60);
    expect(v).toMatchObject({ playerId: 'drone-1', name: 'DRONE 1', health: 60, maxHealth: 60, alive: true, visible: true, virtual: true });
    s.auth.syncTracks([]);
    s.advance(DUMMY_ADOPT_MS * 3);
    s.auth.syncTracks([]);
    expect(s.auth.dummy('drone-1')).toBe(v);
    // A person appearing gets DUMMY 1 and does not take over the drone.
    s.auth.syncTracks(tracks(5));
    expect(s.auth.dummyForTrack(5)).toMatchObject({ playerId: 'dummy-5', name: 'DUMMY 1', virtual: false });
    expect(s.auth.dummy('drone-1')?.trackId).toBe(-1);
  });

  it('take hits with the weapon damage table, die, count in the stats and respawn after 3 s', () => {
    const s = setup();
    s.auth.addVirtual('drone-2', 'DRONE 2', '#FF7A1A', 60);
    const head = WEAPONS.blaster.damage.head;
    s.auth.sendShot(1, 'blaster', { targetId: 'drone-2', zone: 'head', anchor: { u: 0, v: 0 } });
    s.advance(400);
    expect(s.shots[0].hit).toMatchObject({ targetId: 'drone-2', zone: 'head', damage: head, health: 60 - head, killed: false });
    s.auth.sendShot(2, 'blaster', { targetId: 'drone-2', zone: 'head', anchor: { u: 0, v: 0 } });
    s.advance(10);
    expect(s.shots[1].hit).toMatchObject({ killed: true, health: 0 });
    expect(s.auth.dummy('drone-2')?.alive).toBe(false);
    expect(s.auth.stats).toMatchObject({ shots: 2, hits: 2, headshots: 2, kills: 1 });
    // Shots at a dead drone are blocked.
    s.advance(400);
    s.auth.sendShot(3, 'blaster', { targetId: 'drone-2', zone: 'torso', anchor: null });
    s.advance(10);
    expect(s.shots[2].blocked).toMatchObject({ targetId: 'drone-2', reason: 'dead' });
    s.advance(PRACTICE_RESPAWN_MS);
    expect(s.respawns.map((r) => r.playerId)).toEqual(['drone-2']);
    expect(s.auth.dummy('drone-2')).toMatchObject({ alive: true, health: 60 });
  });

  it('removeVirtual / reset forget them; removeVirtual never removes a person dummy', () => {
    const s = setup();
    s.auth.addVirtual('drone-1', 'DRONE 1', '#FF7A1A', 60);
    s.auth.syncTracks(tracks(3));
    s.auth.removeVirtual('dummy-3');
    expect(s.auth.dummy('dummy-3')).toBeDefined();
    s.auth.removeVirtual('drone-1');
    expect(s.auth.dummy('drone-1')).toBeUndefined();
    s.auth.addVirtual('drone-1', 'DRONE 1', '#FF7A1A', 60);
    s.auth.reset();
    expect(s.auth.dummies()).toHaveLength(0);
  });
});

describe('PracticeAuthority bonus targets (ADR-0034)', () => {
  function bonusSetup(opts: { firstMs?: number; intervalMs?: number; rewards?: Array<'weapon' | 'shield' | 'heal'> } = {}) {
    let clock = 1_000_000;
    let seed = 7;
    const rng = (): number => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const auth = new PracticeAuthority({ now: () => clock, bonus: opts, rng });
    const msgs: BonusMessage[] = [];
    const shots: ShotEvent[] = [];
    auth.onBonus((m) => msgs.push(m));
    auth.onShot((e) => shots.push(e));
    return {
      auth,
      msgs,
      shots,
      advance(ms: number) {
        clock += ms;
        auth.update();
      },
      get now() {
        return clock;
      },
    };
  }

  it('first bonus after PRACTICE_BONUS_FIRST_MS, then every 15-22 s; expiry sends bonus_end', () => {
    const s = bonusSetup();
    s.advance(0);
    expect(s.auth.nextBonusTime).toBe(s.now + PRACTICE_BONUS_FIRST_MS);
    s.advance(PRACTICE_BONUS_FIRST_MS - 1);
    expect(s.msgs).toEqual([]);
    s.advance(1);
    expect(s.msgs[0]).toEqual({ t: 'bonus_spawn', id: 1, at: s.now, expiresAt: s.now + BONUS_LIFETIME_MS });
    expect(s.auth.bonus()).toEqual({ id: 1, spawnAt: s.now, expiresAt: s.now + BONUS_LIFETIME_MS });
    s.advance(BONUS_LIFETIME_MS + BONUS_CLAIM_GRACE_MS + 1);
    expect(s.msgs[1]).toEqual({ t: 'bonus_end', id: 1, reason: 'expired' });
    expect(s.auth.bonus()).toBeNull();
    const gap = s.auth.nextBonusTime! - s.now;
    expect(gap).toBeGreaterThanOrEqual(PRACTICE_BONUS_INTERVAL_MIN_MS);
    expect(gap).toBeLessThanOrEqual(PRACTICE_BONUS_INTERVAL_MAX_MS);
  });

  it('rotates weapon then shield (once), never heals, and validates claims like the server', () => {
    const s = bonusSetup({ firstMs: 100, intervalMs: 100, rewards: ['weapon', 'shield', 'heal'] });
    s.advance(0);
    s.advance(100);
    const id = s.auth.bonus()!.id;
    // Too early: silent, the bonus stays.
    s.auth.sendShot(1, 'blaster', null, id);
    s.advance(0);
    expect(s.msgs.filter((m) => m.t === 'bonus_claimed')).toEqual([]);
    expect(s.auth.bonus()?.id).toBe(id);
    // Unknown id: silent.
    s.advance(BONUS_MIN_CLAIM_MS);
    s.auth.sendShot(2, 'blaster', null, id + 5);
    s.advance(0);
    expect(s.auth.bonus()?.id).toBe(id);
    s.auth.sendShot(3, 'blaster', null, id);
    s.advance(0);
    const claimed = s.msgs.find((m) => m.t === 'bonus_claimed');
    expect(claimed).toMatchObject({ playerId: PRACTICE_PLAYER_ID, id, points: BONUS_POINTS, bonusPoints: BONUS_POINTS, reward: { kind: 'weapon', weapon: 'nova', charges: 6 } });
    expect(s.auth.myRewards.special).toMatchObject({ weapon: 'nova', charges: 6 });
    expect(s.auth.stats).toMatchObject({ shots: 3, hits: 1 });
    // The shot event comes first, the claim right after it.
    expect(s.shots.at(-1)).toMatchObject({ seq: 3, hit: null });
    // Second claim: the shield.
    s.advance(100);
    s.advance(BONUS_MIN_CLAIM_MS);
    s.auth.sendShot(4, 'nova', null, s.auth.bonus()!.id);
    s.advance(0);
    const second = s.msgs.filter((m) => m.t === 'bonus_claimed')[1];
    expect(second).toMatchObject({ reward: { kind: 'shield', hp: 50, max: 50 }, bonusPoints: 2 * BONUS_POINTS });
    expect(s.auth.myRewards.special?.charges).toBe(5); // the claim shot used a nova charge
    // Many more claims: never a heal, and no more shields (a practice shield cannot absorb anything).
    for (let i = 0; i < 30; i++) {
      s.advance(100);
      s.advance(BONUS_MIN_CLAIM_MS + 1000);
      s.auth.sendShot(10 + i, 'blaster', null, s.auth.bonus()!.id);
      s.advance(0);
    }
    const kinds = s.msgs.filter((m): m is Extract<BonusMessage, { t: 'bonus_claimed' }> => m.t === 'bonus_claimed').map((m) => m.reward.kind);
    expect(kinds).not.toContain('heal');
    expect(kinds.slice(0, 2)).toEqual(['weapon', 'shield']);
    expect(new Set(kinds.slice(2))).toEqual(new Set(['weapon']));
  });

  it('a late claim after the grace ends the bonus as expired', () => {
    const s = bonusSetup({ firstMs: 0 });
    s.advance(0);
    const b = s.auth.bonus()!;
    s.advance(BONUS_LIFETIME_MS + BONUS_CLAIM_GRACE_MS + 1 - 0);
    // update() already expired it; a claim now is 'unknown' (silent).
    expect(s.msgs.at(-1)).toEqual({ t: 'bonus_end', id: b.id, reason: 'expired' });
  });

  it('nova: only while held, 6 charges then reward_end{depleted}, shared shot bucket, nova damage', () => {
    const s = bonusSetup({ firstMs: 0, rewards: ['weapon'] });
    s.auth.addVirtual('drone-1', 'DRONE 1', '#f00', 1000);
    s.advance(0);
    // Without a pickup a nova shot is dropped and takes no token.
    s.auth.sendShot(1, 'nova', { targetId: 'drone-1', zone: 'torso', anchor: null });
    s.advance(0);
    expect(s.shots).toEqual([]);
    s.advance(BONUS_MIN_CLAIM_MS);
    s.auth.sendShot(2, 'blaster', null, s.auth.bonus()!.id);
    s.advance(0);
    for (let i = 0; i < 6; i++) {
      s.advance(BONUS_WEAPONS.nova.fireIntervalMs);
      s.auth.sendShot(10 + i, 'nova', { targetId: 'drone-1', zone: 'torso', anchor: null });
    }
    s.advance(0);
    const novaHits = s.shots.filter((e) => e.weapon === 'nova');
    expect(novaHits).toHaveLength(6);
    expect(novaHits[0].hit?.damage).toBe(BONUS_WEAPONS.nova.damage.torso);
    expect(s.msgs.at(-1)).toMatchObject({ t: 'reward_end', kind: 'weapon', reason: 'depleted' });
    expect(s.auth.myRewards.special).toBeNull();
    s.advance(BONUS_WEAPONS.nova.fireIntervalMs);
    s.auth.sendShot(20, 'nova', { targetId: 'drone-1', zone: 'torso', anchor: null });
    s.advance(0);
    expect(s.shots.filter((e) => e.weapon === 'nova')).toHaveLength(6);
  });

  it('rewards expire on the clock; bonus: false turns everything off; reset forgets it', () => {
    const s = bonusSetup({ firstMs: 0, rewards: ['shield'] });
    s.advance(0);
    s.advance(BONUS_MIN_CLAIM_MS);
    s.auth.sendShot(1, 'blaster', null, s.auth.bonus()!.id);
    s.advance(0);
    expect(s.auth.myRewards.shield).toMatchObject({ hp: 50, max: 50 });
    s.advance(SHIELD_MS);
    expect(s.msgs.at(-1)).toMatchObject({ t: 'reward_end', kind: 'shield', reason: 'expired' });
    s.auth.reset();
    expect(s.auth.myRewards).toEqual({ shield: null, special: null, bonusPoints: 0, bonusClaims: 0 });
    expect(s.auth.bonus()).toBeNull();

    let clock = 0;
    const off = new PracticeAuthority({ now: () => clock, bonus: false });
    const got: BonusMessage[] = [];
    off.onBonus((m) => got.push(m));
    for (let i = 0; i < 100; i++) {
      clock += 1000;
      off.update();
    }
    expect(got).toEqual([]);
    expect(off.bonusesEnabled).toBe(false);
  });
});
