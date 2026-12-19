import { describe, expect, it } from 'vitest';
import { SHOT_BURST, WEAPONS, type WeaponId } from '../../../shared/constants';
import type { RespawnEvent, ShotEvent } from '../../../shared/protocol';
import { createShotBucket, takeShotToken } from '../../../shared/rules';
import { DUMMY_ADOPT_MS, PRACTICE_RESPAWN_MS, PracticeAuthority } from './PracticeAuthority';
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
