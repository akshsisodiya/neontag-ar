import { beforeEach, describe, expect, it } from 'vitest';
import {
  COUNTDOWN_MS,
  DESCRIPTOR_LENGTH,
  EMPTY_ROOM_TTL_MS,
  HIT_ZONES,
  LONELY_ROOM_TTL_MS,
  MAX_NAME_LENGTH,
  LOOK_COUNT,
  MAX_PLAYERS,
  PLAYER_COLORS,
  RECONNECT_GRACE_MS,
  SHOT_BURST,
  SPAWN_PROTECTION_MS,
  WEAPONS,
  WEAPON_IDS,
  type GameSettings,
  type HitZone,
  type WeaponId,
} from '../shared/constants';
import type { LeftReason, RespawnEvent, RoomSnapshot, ServerMessage, ShotEvent } from '../shared/protocol';
import { weaponDef } from '../shared/rules';
import { Room, type RoomCommand, type RoomSink } from './Room';

type Msg<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>;

class RecordingSink implements RoomSink {
  sent: { to: string[]; msg: ServerMessage }[] = [];
  removed: { playerId: string; reason: LeftReason }[] = [];
  send(playerIds: readonly string[], msg: ServerMessage): void {
    this.sent.push({ to: [...playerIds], msg: structuredClone(msg) });
  }
  playerRemoved(playerId: string, reason: LeftReason): void {
    this.removed.push({ playerId, reason });
  }
  clear(): void {
    this.sent = [];
    this.removed = [];
  }
  all<T extends ServerMessage['t']>(t: T): { to: string[]; msg: Msg<T> }[] {
    return this.sent.filter((s) => s.msg.t === t) as { to: string[]; msg: Msg<T> }[];
  }
  types(): string[] {
    return this.sent.map((s) => s.msg.t);
  }
  lastRoom(): RoomSnapshot {
    const rooms = this.all('room');
    const last = rooms[rooms.length - 1];
    if (!last) throw new Error('no room snapshot sent');
    return last.msg.room;
  }
  shots(): ShotEvent[] {
    return this.all('shot').map((s) => s.msg);
  }
}

interface Harness {
  room: Room;
  sink: RecordingSink;
  clock: { now: number };
  ids: string[];
  advance(ms: number): void;
  /** advance + tick */
  tickBy(ms: number): void;
  cmd(playerId: string, msg: RoomCommand): ReturnType<Room['handle']>;
  add(name?: string): string;
}

function makeRoom(playerNames: string[] = ['Host', 'Bob'], settings?: Partial<GameSettings>): Harness {
  const clock = { now: 1_700_000_000_000 };
  const sink = new RecordingSink();
  let n = 0;
  let tk = 0;
  const room = new Room({
    code: 'ABCD',
    clock: () => clock.now,
    sink,
    ids: { playerId: () => `p${++n}`, token: () => `token-${++tk}` },
    settings: settings ? { mode: 'ffa', durationSec: 300, killLimit: 10, maxHealth: 100, respawnSec: 5, bonuses: true, place: 'public', ...settings } : undefined,
  });
  const h: Harness = {
    room,
    sink,
    clock,
    ids: [],
    advance(ms) {
      clock.now += ms;
    },
    tickBy(ms) {
      clock.now += ms;
      room.tick(clock.now);
    },
    cmd(playerId, msg) {
      return room.handle(playerId, msg);
    },
    add(name = 'X') {
      const r = room.addPlayer(name);
      if (!r.ok) throw new Error(r.error.code);
      room.sendWelcome(r.playerId);
      h.ids.push(r.playerId);
      return r.playerId;
    },
  };
  for (const name of playerNames) h.add(name);
  sink.clear();
  return h;
}

/** Lets a killed player respawn (tick at the respawn time) and their spawn protection run out. */
function recover(h: Harness, respawnSec: number): void {
  h.tickBy(respawnSec * 1000);
  h.tickBy(SPAWN_PROTECTION_MS);
}

/** Host starts, countdown elapses -> playing. */
function startMatch(h: Harness): void {
  expect(h.cmd(h.ids[0]!, { t: 'start' })).toBeNull();
  h.tickBy(COUNTDOWN_MS);
  expect(h.room.phase).toBe('playing');
  h.sink.clear();
}

let seq = 0;
/** Fires after enough time for the rate limit of `weapon`. */
function shoot(h: Harness, shooter: string, target: string | null, zone: HitZone = 'torso', weapon: WeaponId = 'blaster', anchor: unknown = { u: 0, v: 0.5 }) {
  h.advance(WEAPONS[weapon].fireIntervalMs);
  return h.cmd(shooter, {
    t: 'shot',
    seq: ++seq,
    weapon,
    hit: target === null ? null : ({ targetId: target, zone, anchor } as never),
  });
}

describe('Room: membership and lobby', () => {
  let h: Harness;
  beforeEach(() => {
    h = makeRoom([]);
  });

  it('first player becomes host; snapshot has the joined player with defaults', () => {
    const id = h.add('Alice');
    const snap = h.room.snapshot();
    expect(snap.hostId).toBe(id);
    expect(snap.code).toBe('ABCD');
    expect(snap.phase).toBe('lobby');
    expect(snap.phaseEndsAt).toBeNull();
    expect(snap.results).toBeNull();
    expect(snap.teamScores).toBeNull();
    expect(snap.serverNow).toBe(h.clock.now);
    expect(snap.players).toHaveLength(1);
    expect(snap.players[0]).toEqual({
      id,
      name: 'Alice',
      color: PLAYER_COLORS[0],
      team: null,
      connected: true,
      ready: false,
      health: 100,
      alive: true,
      respawnAt: null,
      protectedUntil: null,
      kills: 0,
      deaths: 0,
      shots: 0,
      hits: 0,
      headshots: 0,
      signature: null,
      outfit: null,
      swatch: null,
      joinedAt: h.clock.now,
      protocol: 3,
      motion: 'none',
      bonusPoints: 0,
      bonusClaims: 0,
      shield: null,
      special: null,
      look: 0,
    });
  });

  it('sendWelcome: welcome (with token) to the joiner, room snapshot to the others', () => {
    const a = h.add('A');
    h.sink.clear();
    const r = h.room.addPlayer('B');
    if (!r.ok) throw new Error('join failed');
    h.room.sendWelcome(r.playerId);
    const [welcome, room] = h.sink.sent;
    expect(welcome?.to).toEqual([r.playerId]);
    expect(welcome?.msg).toMatchObject({ t: 'welcome', playerId: r.playerId, token: r.token });
    expect((welcome?.msg as Msg<'welcome'>).room.players.map((p) => p.name)).toEqual(['A', 'B']);
    expect(room?.to).toEqual([a]);
    expect(room?.msg.t).toBe('room');
  });

  it('assigns colours in palette order and reuses freed colours', () => {
    const a = h.add('A');
    const b = h.add('B');
    h.add('C');
    expect(h.room.players().map((p) => p.color)).toEqual(PLAYER_COLORS.slice(0, 3));
    h.room.leave(b);
    const d = h.add('D');
    expect(h.room.player(d)?.color).toBe(PLAYER_COLORS[1]);
    expect(h.room.player(a)?.color).toBe(PLAYER_COLORS[0]);
  });

  it('sanitizes names, falls back to "Player N" and de-duplicates', () => {
    const a = h.add('  Al\u200Bex  ');
    const b = h.add('');
    const c = h.add('ALEX');
    const d = h.add('\u200B');
    const e = h.add('x'.repeat(40));
    const f = h.add('x'.repeat(40));
    expect(h.room.player(a)?.name).toBe('Alex');
    expect(h.room.player(b)?.name).toBe('Player 1');
    expect(h.room.player(c)?.name).toBe('ALEX 2');
    expect(h.room.player(d)?.name).toBe('Player 2');
    expect(h.room.player(e)?.name).toBe('x'.repeat(MAX_NAME_LENGTH));
    expect(h.room.player(f)?.name).toBe(`${'x'.repeat(MAX_NAME_LENGTH - 2)} 2`);
  });

  it('rejects joins beyond MAX_PLAYERS with ROOM_FULL', () => {
    for (let i = 0; i < MAX_PLAYERS; i++) h.add(`P${i}`);
    const r = h.room.addPlayer('Late');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('ROOM_FULL');
    expect(h.room.playerCount).toBe(MAX_PLAYERS);
  });

  it('name changes are sanitized, made unique and broadcast; empty keeps the current name', () => {
    const a = h.add('A');
    const b = h.add('B');
    h.sink.clear();
    expect(h.cmd(b, { t: 'name', name: '  a ' })).toBeNull();
    expect(h.room.player(b)?.name).toBe('a 2');
    expect(h.sink.all('room')).toHaveLength(1);
    expect(h.sink.all('room')[0]?.to.sort()).toEqual([a, b].sort());
    h.sink.clear();
    expect(h.cmd(b, { t: 'name', name: '\u200B ' })).toBeNull();
    expect(h.room.player(b)?.name).toBe('a 2');
    expect(h.sink.sent).toHaveLength(0); // unchanged -> no broadcast
    expect(h.cmd(a, { t: 'name', name: 'A' })).toBeNull();
    expect(h.room.player(a)?.name).toBe('A'); // own name is not a duplicate
  });

  it('lobby characters: everybody gets a free one, a pick is broadcast and validated, the name stays (ADR-0056)', () => {
    const [a, b, c] = [h.add('A'), h.add('B'), h.add('C')];
    expect([a, b, c].map((id) => h.room.player(id)?.look)).toEqual([0, 1, 2]);
    h.sink.clear();
    expect(h.cmd(b, { t: 'name', name: 'B', look: 7 })).toBeNull();
    expect(h.room.player(b)).toMatchObject({ name: 'B', look: 7 });
    expect(h.sink.all('room')).toHaveLength(1);
    // The freed character goes to the next player; two players may also pick the same one.
    expect(h.room.player(h.add('D'))?.look).toBe(1);
    expect(h.cmd(c, { t: 'name', name: 'C', look: 7 })).toBeNull();
    expect(h.room.player(c)?.look).toBe(7);
    h.sink.clear();
    expect(h.cmd(c, { t: 'name', name: 'C' })).toBeNull(); // an older client: keeps the character
    expect(h.room.player(c)?.look).toBe(7);
    expect(h.sink.sent).toHaveLength(0);
    expect(h.cmd(c, { t: 'name', name: 'C', look: LOOK_COUNT })?.code).toBe('BAD_REQUEST');
    expect(h.room.player(c)?.look).toBe(7);
  });

  it('ready toggles in the lobby only', () => {
    const a = h.add('A');
    h.add('B');
    h.sink.clear();
    expect(h.cmd(a, { t: 'ready', ready: true })).toBeNull();
    expect(h.room.player(a)?.ready).toBe(true);
    expect(h.sink.lastRoom().players[0]?.ready).toBe(true);
    startMatch(h);
    expect(h.cmd(a, { t: 'ready', ready: false })?.code).toBe('INVALID_STATE');
    // The report about the motion sensors can cross the Start: no error, and nothing changes.
    expect(h.cmd(a, { t: 'ready', ready: false, motion: true })).toBeNull();
  });

  it('signature: stored (rounded to 4 decimals) and broadcast; null clears; invalid -> BAD_REQUEST', () => {
    const a = h.add('A');
    h.sink.clear();
    const sig = Array.from({ length: DESCRIPTOR_LENGTH }, (_, i) => (i === 0 ? 0.123456789 : 1 / 3));
    expect(h.cmd(a, { t: 'signature', signature: sig, swatch: '#AABBCC' })).toBeNull();
    const p = h.room.player(a)!;
    expect(p.signature).toHaveLength(DESCRIPTOR_LENGTH);
    expect(p.signature?.[0]).toBe(0.1235);
    expect(p.signature?.[1]).toBe(0.3333);
    expect(p.swatch).toBe('#AABBCC');
    expect(h.sink.lastRoom().players[0]?.swatch).toBe('#AABBCC');
    expect(h.cmd(a, { t: 'signature', signature: null, swatch: null })).toBeNull();
    expect(h.room.player(a)?.signature).toBeNull();
    expect(h.cmd(a, { t: 'signature', signature: sig.slice(2), swatch: null })?.code).toBe('BAD_REQUEST');
    expect(h.cmd(a, { t: 'signature', signature: sig.map(() => 7), swatch: null })?.code).toBe('BAD_REQUEST');
    expect(h.cmd(a, { t: 'signature', signature: sig, swatch: 'blue' })?.code).toBe('BAD_REQUEST');
    expect(h.room.player(a)?.signature).toBeNull();
  });

  it('the newer description goes with its scan: an older app that scans again clears it', () => {
    const a = h.add('A');
    const signature = new Array<number>(DESCRIPTOR_LENGTH).fill(0.5);
    const outfit = `1:${'Ab+/'.repeat(24)}`;
    const other = `1:${'A'.repeat(96)}`;
    const scan = (extra: object): string | null | undefined => {
      h.cmd(a, { t: 'signature', signature, swatch: null, ...extra });
      return h.room.player(a)?.outfit;
    };
    expect([scan({ outfit }), scan({ outfit: other }), scan({}), scan({ outfit }), scan({ signature: null, outfit })]).toEqual([outfit, other, null, outfit, null]);
    expect(h.cmd(a, { t: 'signature', signature, swatch: null, outfit: 'x' })?.code).toBe('BAD_REQUEST');
  });

  it('signature can be updated in any phase', () => {
    h.add('A');
    h.add('B');
    startMatch(h);
    const sig = new Array<number>(DESCRIPTOR_LENGTH).fill(0.25);
    expect(h.cmd(h.ids[1]!, { t: 'signature', signature: sig, swatch: null })).toBeNull();
    expect(h.room.player(h.ids[1]!)?.signature?.[0]).toBe(0.25);
  });

  it('snapshots are copies: later changes do not leak into sent messages', () => {
    const a = h.add('A');
    const snap = h.room.snapshot();
    h.cmd(a, { t: 'name', name: 'Changed' });
    expect(snap.players[0]?.name).toBe('A');
  });

  it('unknown player id -> NOT_IN_ROOM', () => {
    h.add('A');
    expect(h.cmd('ghost', { t: 'ready', ready: true })?.code).toBe('NOT_IN_ROOM');
  });
});

describe('Room: settings and teams', () => {
  it('only the host may change settings, only in the lobby, only valid values', () => {
    const h = makeRoom(['Host', 'Bob']);
    const [host, bob] = h.ids as [string, string];
    expect(h.cmd(bob, { t: 'settings', settings: { durationSec: 600 } })?.code).toBe('NOT_HOST');
    expect(h.cmd(host, { t: 'settings', settings: { durationSec: 601 } })?.code).toBe('BAD_REQUEST');
    expect(h.cmd(host, { t: 'settings', settings: { foo: 1 } as never })?.code).toBe('BAD_REQUEST');
    expect(h.room.settings.durationSec).toBe(300);
    h.sink.clear();
    expect(h.cmd(host, { t: 'settings', settings: { durationSec: 600, killLimit: 20, respawnSec: 3 } })).toBeNull();
    expect(h.room.settings).toEqual({ mode: 'ffa', durationSec: 600, killLimit: 20, maxHealth: 100, respawnSec: 3, bonuses: true, place: 'private' });
    expect(h.sink.lastRoom().settings.durationSec).toBe(600);
    startMatch(h);
    expect(h.cmd(host, { t: 'settings', settings: { killLimit: 5 } })?.code).toBe('INVALID_STATE');
  });

  it('maxHealth applies to the lobby health shown in the player list', () => {
    const h = makeRoom(['Host', 'Bob']);
    h.cmd(h.ids[0]!, { t: 'settings', settings: { maxHealth: 200 } });
    expect(h.room.players().every((p) => p.health === 200)).toBe(true);
  });

  it('switching to teams auto-balances everyone in join order; back to FFA clears teams', () => {
    const h = makeRoom(['A', 'B', 'C', 'D', 'E']);
    h.cmd(h.ids[0]!, { t: 'settings', settings: { mode: 'teams' } });
    expect(h.room.players().map((p) => p.team)).toEqual([0, 1, 0, 1, 0]);
    expect(h.sink.lastRoom().players.map((p) => p.team)).toEqual([0, 1, 0, 1, 0]);
    h.cmd(h.ids[0]!, { t: 'settings', settings: { mode: 'ffa' } });
    expect(h.room.players().map((p) => p.team)).toEqual([null, null, null, null, null]);
  });

  it('re-sending mode=teams does not reshuffle chosen teams', () => {
    const h = makeRoom(['A', 'B', 'C']);
    h.cmd(h.ids[0]!, { t: 'settings', settings: { mode: 'teams' } });
    h.cmd(h.ids[2]!, { t: 'team', team: 1 });
    h.cmd(h.ids[0]!, { t: 'settings', settings: { mode: 'teams', killLimit: 5 } });
    expect(h.room.players().map((p) => p.team)).toEqual([0, 1, 1]);
  });

  it('new players join the smaller team (tie -> red)', () => {
    const h = makeRoom(['A'], { mode: 'teams' });
    expect(h.room.player(h.ids[0]!)?.team).toBe(0);
    const b = h.add('B');
    expect(h.room.player(b)?.team).toBe(1);
    const c = h.add('C');
    expect(h.room.player(c)?.team).toBe(0);
    h.cmd(c, { t: 'team', team: 1 }); // red 1, blue 2
    const d = h.add('D');
    expect(h.room.player(d)?.team).toBe(0);
  });

  it('team message: teams mode + lobby only, values 0/1', () => {
    const h = makeRoom(['A', 'B']);
    const [a, b] = h.ids as [string, string];
    expect(h.cmd(b, { t: 'team', team: 0 })?.code).toBe('INVALID_STATE'); // FFA
    h.cmd(a, { t: 'settings', settings: { mode: 'teams' } });
    expect(h.cmd(b, { t: 'team', team: 0 })).toBeNull();
    expect(h.room.player(b)?.team).toBe(0);
    expect(h.cmd(b, { t: 'team', team: 2 as never })?.code).toBe('BAD_REQUEST');
    h.cmd(b, { t: 'team', team: 1 });
    startMatch(h);
    expect(h.cmd(b, { t: 'team', team: 0 })?.code).toBe('INVALID_STATE');
  });

  it('start balances the teams when one team is empty', () => {
    const h = makeRoom(['A', 'B', 'C', 'D'], { mode: 'teams' });
    for (const id of h.ids) h.cmd(id, { t: 'team', team: 1 });
    expect(h.room.players().every((p) => p.team === 1)).toBe(true);
    startMatch(h);
    expect(h.room.players().map((p) => p.team)).toEqual([0, 1, 0, 1]);
  });

  it('start keeps unbalanced-but-non-empty teams as chosen', () => {
    const h = makeRoom(['A', 'B', 'C'], { mode: 'teams' });
    h.cmd(h.ids[2]!, { t: 'team', team: 0 }); // 2 red, 1 blue
    startMatch(h);
    expect(h.room.players().map((p) => p.team)).toEqual([0, 1, 0]);
  });
});

describe('Room: match lifecycle', () => {
  it('start: host only, lobby only, needs 2 connected players; resets everybody', () => {
    const h = makeRoom(['Host', 'Bob']);
    const [host, bob] = h.ids as [string, string];
    expect(h.cmd(bob, { t: 'start' })?.code).toBe('NOT_HOST');
    h.room.disconnect(bob);
    expect(h.cmd(host, { t: 'start' })?.code).toBe('INVALID_STATE');
    h.room.reconnect(bob);
    h.sink.clear();
    const t0 = h.clock.now;
    expect(h.cmd(host, { t: 'start' })).toBeNull();
    expect(h.room.phase).toBe('countdown');
    expect(h.room.phaseEndsAt).toBe(t0 + COUNTDOWN_MS);
    const snap = h.sink.lastRoom();
    expect(snap.phase).toBe('countdown');
    expect(snap.phaseEndsAt).toBe(t0 + COUNTDOWN_MS);
    expect(snap.results).toBeNull();
    expect(snap.teamScores).toBeNull();
    expect(snap.players.every((p) => p.alive && p.health === 100 && p.kills === 0 && p.shots === 0)).toBe(true);
    expect(h.cmd(host, { t: 'start' })?.code).toBe('INVALID_STATE');
  });

  it('countdown -> playing exactly when the countdown ends', () => {
    const h = makeRoom();
    h.cmd(h.ids[0]!, { t: 'start' });
    h.sink.clear();
    h.tickBy(COUNTDOWN_MS - 1);
    expect(h.room.phase).toBe('countdown');
    expect(h.sink.sent).toHaveLength(0);
    h.tickBy(1);
    expect(h.room.phase).toBe('playing');
    expect(h.room.phaseEndsAt).toBe(h.clock.now + 300_000);
    expect(h.sink.lastRoom().phase).toBe('playing');
  });

  it('time up -> ended(time) with results', () => {
    const h = makeRoom(['A', 'B'], { durationSec: 120 });
    startMatch(h);
    const [a, b] = h.ids as [string, string];
    shoot(h, a, b, 'torso');
    h.sink.clear();
    h.tickBy(120_000 - 1000);
    expect(h.room.phase).toBe('playing');
    h.tickBy(1000);
    expect(h.room.phase).toBe('ended');
    expect(h.room.phaseEndsAt).toBeNull();
    const results = h.room.results!;
    expect(results.reason).toBe('time');
    expect(results.endedAt).toBe(h.clock.now);
    expect(results.winnerIds).toEqual([]); // nobody has a kill
    expect(results.standings.map((s) => s.playerId)).toEqual([a, b]); // A has more hits
    expect(h.sink.lastRoom().phase).toBe('ended');
    expect(h.sink.all('room')).toHaveLength(1);
  });

  it('host can end a running match (countdown or playing); others cannot', () => {
    const h = makeRoom();
    const [host, bob] = h.ids as [string, string];
    expect(h.cmd(host, { t: 'end' })?.code).toBe('INVALID_STATE');
    h.cmd(host, { t: 'start' });
    expect(h.cmd(bob, { t: 'end' })?.code).toBe('NOT_HOST');
    expect(h.cmd(host, { t: 'end' })).toBeNull();
    expect(h.room.results?.reason).toBe('host_ended');
    h.cmd(host, { t: 'lobby' });
    startMatch(h);
    expect(h.cmd(host, { t: 'end' })).toBeNull();
    expect(h.room.phase).toBe('ended');
  });

  it('back to lobby: host only, after the end; ready reset, results kept until the next start', () => {
    const h = makeRoom();
    const [host, bob] = h.ids as [string, string];
    h.cmd(bob, { t: 'ready', ready: true });
    startMatch(h);
    expect(h.cmd(host, { t: 'lobby' })?.code).toBe('INVALID_STATE');
    shoot(h, host, bob, 'head', 'rail'); // kill
    h.cmd(host, { t: 'end' });
    expect(h.cmd(bob, { t: 'lobby' })?.code).toBe('NOT_HOST');
    const results = h.room.results;
    h.sink.clear();
    expect(h.cmd(host, { t: 'lobby' })).toBeNull();
    const snap = h.sink.lastRoom();
    expect(snap.phase).toBe('lobby');
    expect(snap.phaseEndsAt).toBeNull();
    expect(snap.results).toEqual(results);
    expect(snap.results?.winnerIds).toEqual([host]);
    expect(snap.players.every((p) => !p.ready && p.alive && p.health === 100 && p.respawnAt === null)).toBe(true);
    startMatch(h);
    expect(h.room.results).toBeNull();
    expect(h.room.players().every((p) => p.kills === 0 && p.deaths === 0)).toBe(true);
  });

  it('not enough players while playing -> ended(not_enough_players) on the next tick', () => {
    const h = makeRoom(['A', 'B']);
    startMatch(h);
    h.room.leave(h.ids[1]!);
    expect(h.room.phase).toBe('playing');
    h.tickBy(100);
    expect(h.room.phase).toBe('ended');
    expect(h.room.results?.reason).toBe('not_enough_players');
  });

  it('a disconnected player keeps the match alive until their grace period expires', () => {
    const h = makeRoom(['A', 'B']);
    startMatch(h);
    const b = h.ids[1]!;
    h.room.disconnect(b);
    h.tickBy(RECONNECT_GRACE_MS - 100);
    expect(h.room.phase).toBe('playing');
    expect(h.room.hasPlayer(b)).toBe(true);
    h.sink.clear();
    h.tickBy(100);
    expect(h.room.hasPlayer(b)).toBe(false);
    expect(h.sink.removed).toEqual([{ playerId: b, reason: 'expired' }]);
    expect(h.room.phase).toBe('ended');
    expect(h.room.results?.reason).toBe('not_enough_players');
  });

  it('the countdown is cancelled the same way when players drop out', () => {
    const h = makeRoom(['A', 'B']);
    h.cmd(h.ids[0]!, { t: 'start' });
    h.room.leave(h.ids[1]!);
    h.tickBy(10);
    expect(h.room.phase).toBe('ended');
    expect(h.room.results?.reason).toBe('not_enough_players');
  });
});

describe('Room: shots', () => {
  let h: Harness;
  let a: string;
  let b: string;
  beforeEach(() => {
    h = makeRoom(['A', 'B'], { maxHealth: 200 });
    [a, b] = h.ids as [string, string];
    startMatch(h);
  });

  it('applies WEAPONS damage for every weapon and zone', () => {
    for (const weapon of WEAPON_IDS) {
      for (const zone of HIT_ZONES) {
        const before = h.room.player(b)!.health;
        const dmg = WEAPONS[weapon].damage[zone];
        if (before <= dmg) {
          // Top up through a fresh match to keep the target alive.
          h.cmd(a, { t: 'end' });
          h.cmd(a, { t: 'lobby' });
          startMatch(h);
        }
        const hpBefore = h.room.player(b)!.health;
        const hitsBefore = h.room.player(a)!.hits;
        h.sink.clear();
        shoot(h, a, b, zone, weapon);
        const [ev] = h.sink.shots();
        expect(ev?.hit).toEqual({ targetId: b, zone, damage: dmg, health: hpBefore - dmg, killed: false, anchor: { u: 0, v: 0.5 } });
        expect(ev?.blocked).toBeNull();
        expect(ev?.weapon).toBe(weapon);
        expect(h.room.player(b)!.health).toBe(hpBefore - dmg);
        expect(h.room.player(a)!.hits).toBe(hitsBefore + 1);
      }
    }
  });

  it('broadcasts the shot event to everyone (shooter included) with seq and time', () => {
    const c = h.add('C');
    h.sink.clear();
    shoot(h, a, null);
    const [entry] = h.sink.all('shot');
    expect(entry?.to.sort()).toEqual([a, b, c].sort());
    expect(entry?.msg).toEqual({ t: 'shot', shooterId: a, weapon: 'blaster', seq, at: h.clock.now, hit: null, blocked: null });
    expect(h.room.player(a)!.shots).toBe(1);
    expect(h.room.player(a)!.hits).toBe(0);
    expect(h.sink.all('room')).toHaveLength(0); // misses do not cause snapshots
  });

  it('counts headshots', () => {
    shoot(h, a, b, 'head');
    shoot(h, a, b, 'torso');
    expect(h.room.player(a)).toMatchObject({ shots: 2, hits: 2, headshots: 1 });
  });

  it('kill: target dead with respawn time, deaths/kills counted, shot event then room snapshot', () => {
    h.cmd(a, { t: 'end' });
    h.cmd(a, { t: 'lobby' });
    h.cmd(a, { t: 'settings', settings: { maxHealth: 100, respawnSec: 8 } });
    startMatch(h);
    shoot(h, a, b, 'head', 'rail');
    expect(h.sink.types()).toEqual(['shot', 'room']);
    const ev = h.sink.shots()[0]!;
    expect(ev.hit).toMatchObject({ targetId: b, damage: 100, health: 0, killed: true });
    const target = h.room.player(b)!;
    expect(target.alive).toBe(false);
    expect(target.deaths).toBe(1);
    expect(target.health).toBe(0);
    expect(target.respawnAt).toBe(h.clock.now + 8000);
    expect(h.room.player(a)!.kills).toBe(1);
    expect(h.sink.lastRoom().players.find((p) => p.id === b)?.alive).toBe(false);
  });

  it('health never goes below zero', () => {
    shoot(h, a, b, 'head', 'rail'); // 200 -> 100
    shoot(h, a, b, 'torso', 'rail'); // 100 -> 45
    shoot(h, a, b, 'torso', 'rail'); // 45 -> 0 (not -10)
    const ev = h.sink.shots().at(-1)!;
    expect(ev.hit).toMatchObject({ damage: 55, health: 0, killed: true });
    expect(h.room.player(b)!.health).toBe(0);
  });

  it('respawn after respawnSec with full health and spawn protection; respawn event then room', () => {
    shoot(h, a, b, 'head', 'rail');
    shoot(h, a, b, 'head', 'rail');
    const diedAt = h.clock.now;
    h.sink.clear();
    h.tickBy(5000 - 1);
    expect(h.room.player(b)!.alive).toBe(false);
    expect(h.sink.sent).toHaveLength(0);
    h.tickBy(1);
    const p = h.room.player(b)!;
    expect(p.alive).toBe(true);
    expect(p.health).toBe(200);
    expect(p.respawnAt).toBeNull();
    expect(p.protectedUntil).toBe(diedAt + 5000 + SPAWN_PROTECTION_MS);
    expect(h.sink.types()).toEqual(['respawn', 'room']);
    const ev = h.sink.all('respawn')[0]!.msg as RespawnEvent;
    expect(ev).toEqual({ t: 'respawn', playerId: b, health: 200, protectedUntil: p.protectedUntil, at: h.clock.now });
  });

  it('spawn protection blocks damage until it expires, then is cleared silently', () => {
    shoot(h, a, b, 'head', 'rail');
    shoot(h, a, b, 'head', 'rail');
    h.tickBy(5000);
    const until = h.room.player(b)!.protectedUntil!;
    h.sink.clear();
    shoot(h, a, b, 'torso', 'rail', { u: 0.2, v: 0.4 });
    const ev = h.sink.shots()[0]!;
    expect(ev.hit).toBeNull();
    expect(ev.blocked).toEqual({ targetId: b, reason: 'protected', anchor: { u: 0.2, v: 0.4 } });
    expect(h.room.player(b)!.health).toBe(200);
    h.clock.now = until;
    h.room.tick(h.clock.now);
    expect(h.room.player(b)!.protectedUntil).toBeNull();
    shoot(h, a, b, 'torso', 'rail');
    expect(h.room.player(b)!.health).toBe(145);
  });

  it('blocks shots at dead, disconnected, unknown and self targets', () => {
    const c = h.add('C'); // joined mid-match: protected
    h.advance(SPAWN_PROTECTION_MS);
    shoot(h, a, b, 'head', 'rail');
    shoot(h, a, b, 'head', 'rail'); // b dead
    h.room.disconnect(c);
    h.sink.clear();
    shoot(h, a, b);
    shoot(h, a, c);
    shoot(h, a, 'nobody');
    shoot(h, a, a);
    const reasons = h.sink.shots().map((e) => [e.blocked?.targetId, e.blocked?.reason, e.hit]);
    expect(reasons).toEqual([
      [b, 'dead', null],
      [c, 'disconnected', null],
      ['nobody', 'unknown_target', null],
      [a, 'unknown_target', null],
    ]);
    expect(h.room.player(a)!.shots).toBe(6);
    expect(h.room.player(a)!.hits).toBe(2);
  });

  it('dead shooters cannot fire', () => {
    shoot(h, a, b, 'head', 'rail');
    shoot(h, a, b, 'head', 'rail');
    h.sink.clear();
    shoot(h, b, a, 'head', 'rail');
    expect(h.sink.sent).toHaveLength(0);
    expect(h.room.player(b)!.shots).toBe(0);
  });

  it('rate limit: a burst of SHOT_BURST shots, then one per fire interval; extra shots dropped silently', () => {
    const iv = WEAPONS.blaster.fireIntervalMs;
    let n = 0;
    const fire = (who: string, weapon: WeaponId = 'blaster') => h.cmd(who, { t: 'shot', seq: ++n, weapon, hit: null });
    for (let i = 0; i < SHOT_BURST + 2; i++) expect(fire(a)).toBeNull(); // dropped silently: no error either
    expect(h.sink.shots()).toHaveLength(SHOT_BURST);
    h.advance(iv - 1);
    fire(a);
    expect(h.sink.shots()).toHaveLength(SHOT_BURST);
    h.advance(1);
    fire(a);
    fire(a);
    expect(h.sink.shots()).toHaveLength(SHOT_BURST + 1);
    expect(h.room.player(a)!.shots).toBe(SHOT_BURST + 1);
    // Rate limits are per shooter.
    fire(b);
    expect(h.sink.shots().filter((s) => s.shooterId === b)).toHaveLength(1);
  });

  it('accepts every Pulse Rifle shot fired at the nominal rate despite network jitter and bunching (GAME-3)', () => {
    const iv = WEAPONS.rifle.fireIntervalMs;
    const t0 = h.clock.now;
    // Client fires exactly every fireIntervalMs; the network adds 0..200 ms (TCP keeps the order, so a late
    // shot holds up the ones behind it and they arrive bunched together).
    const delays = [0, 180, 20, 0, 200, 5, 90, 0, 150, 150, 0, 60, 200, 0, 0, 110, 30, 190, 0, 70];
    let last = t0;
    for (let k = 0; k < 200; k++) {
      const at = Math.max(last, t0 + k * iv + delays[k % delays.length]!);
      h.advance(at - h.clock.now);
      last = at;
      h.cmd(a, { t: 'shot', seq: k + 1, weapon: 'rifle', hit: null });
    }
    expect(h.sink.shots()).toHaveLength(200);
    expect(h.room.player(a)!.shots).toBe(200);
  });

  it('caps sustained over-rate spam at the long-run rate plus the burst', () => {
    const duration = 10_000;
    for (let t = 0, k = 1; t <= duration; t += 5, k++) {
      h.cmd(a, { t: 'shot', seq: k, weapon: 'rifle', hit: null });
      h.advance(5);
    }
    const accepted = h.sink.shots().length;
    expect(accepted).toBeLessThanOrEqual(Math.floor(duration / WEAPONS.rifle.fireIntervalMs) + SHOT_BURST);
    expect(accepted).toBeGreaterThanOrEqual(Math.floor(duration / WEAPONS.rifle.fireIntervalMs));
  });

  it('switching weapons on every shot does not raise the rate', () => {
    const duration = 10_000;
    const cycle: WeaponId[] = ['rail', 'rifle', 'blaster'];
    for (let t = 0, k = 0; t <= duration; t += 5, k++) {
      h.cmd(a, { t: 'shot', seq: k + 1, weapon: cycle[k % cycle.length]!, hit: null });
      h.advance(5);
    }
    const shots = h.sink.shots();
    const fireTime = shots.reduce((sum, s) => sum + weaponDef(s.weapon).fireIntervalMs, 0);
    expect(fireTime).toBeLessThanOrEqual(duration + SHOT_BURST * WEAPONS.rail.fireIntervalMs);
    expect(shots.filter((s) => s.weapon === 'rail').length).toBeLessThanOrEqual(
      Math.floor(duration / WEAPONS.rail.fireIntervalMs) + SHOT_BURST,
    );
    // Rifle tokens saved up are not worth rail shots: after a full rifle burst, the rail must wait.
    h.advance(10_000);
    h.sink.clear();
    for (let k = 0; k < SHOT_BURST; k++) h.cmd(a, { t: 'shot', seq: 1000 + k, weapon: 'rifle', hit: null });
    h.advance(WEAPONS.rifle.fireIntervalMs);
    h.cmd(a, { t: 'shot', seq: 2000, weapon: 'rail', hit: null });
    expect(h.sink.shots().map((s) => s.weapon)).toEqual(Array(SHOT_BURST).fill('rifle'));
  });

  it('the shot bucket is full again at the next match start', () => {
    for (let k = 0; k < SHOT_BURST; k++) h.cmd(a, { t: 'shot', seq: k + 1, weapon: 'rail', hit: null });
    expect(h.sink.shots()).toHaveLength(SHOT_BURST);
    h.cmd(a, { t: 'end' });
    h.cmd(a, { t: 'lobby' });
    startMatch(h); // countdown (3 s) alone would refill less than SHOT_BURST rail shots
    for (let k = 0; k < SHOT_BURST; k++) h.cmd(a, { t: 'shot', seq: 10 + k, weapon: 'rail', hit: null });
    expect(h.sink.shots()).toHaveLength(SHOT_BURST);
  });

  it('shots outside the playing phase are ignored', () => {
    h.cmd(a, { t: 'end' });
    h.sink.clear();
    shoot(h, a, b);
    h.cmd(a, { t: 'lobby' });
    shoot(h, a, b);
    h.cmd(a, { t: 'start' });
    h.sink.clear();
    shoot(h, a, b);
    expect(h.sink.shots()).toHaveLength(0);
    expect(h.room.player(a)!.shots).toBe(0);
  });

  it('anchors are clamped to [-4, 4]; invalid anchors become null', () => {
    shoot(h, a, b, 'torso', 'blaster', { u: 9, v: -9 });
    shoot(h, a, b, 'torso', 'blaster', { u: Number.NaN, v: 0 });
    shoot(h, a, 'ghost', 'torso', 'blaster', { u: -5, v: 5 });
    const evs = h.sink.shots();
    expect(evs[0]?.hit?.anchor).toEqual({ u: 4, v: -4 });
    expect(evs[1]?.hit?.anchor).toBeNull();
    expect(evs[2]?.blocked?.anchor).toEqual({ u: -4, v: 4 });
  });

  it('joining mid-match spawns alive, full health, spawn-protected', () => {
    const c = h.add('C');
    const p = h.room.player(c)!;
    expect(p).toMatchObject({ alive: true, health: 200, kills: 0, deaths: 0 });
    expect(p.protectedUntil).toBe(h.clock.now + SPAWN_PROTECTION_MS);
    shoot(h, a, c);
    expect(h.sink.shots().at(-1)?.blocked?.reason).toBe('protected');
  });

  it('joining during the countdown gets no spawn protection', () => {
    h.cmd(a, { t: 'end' });
    h.cmd(a, { t: 'lobby' });
    h.cmd(a, { t: 'start' });
    const c = h.add('C');
    expect(h.room.player(c)!.protectedUntil).toBeNull();
  });
});

describe('Room: kill limit, standings and winners', () => {
  it('FFA: reaching the kill limit ends the match; shot event precedes the single final snapshot', () => {
    const h = makeRoom(['A', 'B', 'C'], { killLimit: 5, respawnSec: 3, bonuses: false });
    const [a, b, c] = h.ids as [string, string, string];
    startMatch(h);
    for (let k = 1; k <= 5; k++) {
      const target = k % 2 === 0 ? c : b;
      h.sink.clear();
      shoot(h, a, target, 'head', 'rail');
      if (k < 5) {
        expect(h.room.phase).toBe('playing');
        recover(h, 3); // respawn + protection over
      }
    }
    expect(h.room.phase).toBe('ended');
    expect(h.sink.types()).toEqual(['shot', 'room']);
    const res = h.room.results!;
    expect(res.reason).toBe('kill_limit');
    expect(res.winnerIds).toEqual([a]);
    expect(res.winnerTeam).toBeNull();
    expect(res.teamScores).toBeNull();
    expect(res.standings[0]).toMatchObject({ playerId: a, kills: 5, rank: 1 });
    expect(res.standings.map((s) => s.playerId)).toEqual([a, c, b]); // c died 2x, b 3x
  });

  it('teams: team kills add up to the kill limit', () => {
    const h = makeRoom(['A', 'B', 'C', 'D'], { mode: 'teams', killLimit: 5, respawnSec: 3 });
    const [a, b, c, d] = h.ids as [string, string, string, string]; // a,c red; b,d blue
    startMatch(h);
    expect(h.room.teamScores).toEqual([0, 0]);
    const kill = (shooter: string, target: string) => {
      shoot(h, shooter, target, 'head', 'rail');
      if (h.room.phase === 'playing') recover(h, 3);
    };
    kill(a, b);
    kill(c, d);
    kill(b, a);
    expect(h.room.teamScores).toEqual([2, 1]);
    expect(h.sink.lastRoom().teamScores).toEqual([2, 1]);
    kill(a, d);
    kill(c, b);
    expect(h.room.phase).toBe('playing');
    kill(a, b);
    expect(h.room.phase).toBe('ended');
    const res = h.room.results!;
    expect(res.reason).toBe('kill_limit');
    expect(res.teamScores).toEqual([5, 1]);
    expect(res.winnerTeam).toBe(0);
    expect(res.winnerIds).toEqual([]);
    expect(h.room.player(a)!.kills).toBe(3);
  });

  it('teams: friendly fire is blocked and does not count', () => {
    const h = makeRoom(['A', 'B', 'C'], { mode: 'teams' });
    const [a, , c] = h.ids as [string, string, string]; // a, c red
    startMatch(h);
    shoot(h, a, c, 'head', 'rail');
    expect(h.sink.shots()[0]?.blocked).toEqual({ targetId: c, reason: 'friendly', anchor: { u: 0, v: 0.5 } });
    expect(h.room.player(c)!.health).toBe(100);
    expect(h.room.player(a)!.hits).toBe(0);
  });

  it('teams: time end with a draw -> winnerTeam null', () => {
    const h = makeRoom(['A', 'B'], { mode: 'teams', durationSec: 120 });
    startMatch(h);
    h.tickBy(120_000);
    expect(h.room.results).toMatchObject({ reason: 'time', winnerTeam: null, teamScores: [0, 0], winnerIds: [] });
  });

  it('killLimit 0 means time only', () => {
    const h = makeRoom(['A', 'B'], { killLimit: 0, respawnSec: 3 });
    const [a, b] = h.ids as [string, string];
    startMatch(h);
    for (let i = 0; i < 12; i++) {
      shoot(h, a, b, 'head', 'rail');
      recover(h, 3);
    }
    expect(h.room.phase).toBe('playing');
    expect(h.room.player(a)!.kills).toBe(12);
  });

  it('FFA ties at rank 1 produce several winners', () => {
    const h = makeRoom(['A', 'B', 'C'], { respawnSec: 3 });
    const [a, b, c] = h.ids as [string, string, string];
    startMatch(h);
    shoot(h, a, c, 'head', 'rail');
    recover(h, 3);
    shoot(h, b, c, 'head', 'rail');
    h.cmd(a, { t: 'end' });
    const res = h.room.results!;
    expect(res.winnerIds.sort()).toEqual([a, b].sort());
    expect(res.standings.map((s) => s.rank)).toEqual([1, 1, 3]);
  });
});

describe('Room: connections, host migration and kick', () => {
  it('disconnect keeps the slot (not ready, not connected) and broadcasts', () => {
    const h = makeRoom(['A', 'B']);
    const [a, b] = h.ids as [string, string];
    h.cmd(b, { t: 'ready', ready: true });
    h.sink.clear();
    h.room.disconnect(b);
    expect(h.room.player(b)).toMatchObject({ connected: false, ready: false });
    expect(h.sink.all('room')[0]?.to).toEqual([a]);
    expect(h.room.connectedCount).toBe(1);
  });

  it('resume within the grace period keeps the player state; token checked in constant time', () => {
    const h = makeRoom(['A', 'B']);
    const [a, b] = h.ids as [string, string];
    startMatch(h);
    shoot(h, b, a);
    h.room.disconnect(b);
    h.advance(RECONNECT_GRACE_MS - 1);
    expect(h.room.checkToken(b, 'token-2')).toBe(true);
    expect(h.room.checkToken(b, 'token-1')).toBe(false);
    expect(h.room.checkToken(b, 'token-22')).toBe(false);
    expect(h.room.checkToken('nobody', 'token-2')).toBe(false);
    expect(h.room.reconnect(b)).toBe(true);
    h.room.tick(h.clock.now + 10);
    expect(h.room.player(b)).toMatchObject({ connected: true, shots: 1, hits: 1 });
  });

  it('host leaving passes host to the earliest-joined connected player', () => {
    const h = makeRoom(['A', 'B', 'C']);
    const [a, b, c] = h.ids as [string, string, string];
    h.room.disconnect(b);
    h.room.leave(a);
    expect(h.sink.removed).toEqual([{ playerId: a, reason: 'left' }]);
    expect(h.room.hostId).toBe(c);
    expect(h.sink.lastRoom().hostId).toBe(c);
  });

  it('host disconnecting migrates; the old host does not get it back on resume', () => {
    const h = makeRoom(['A', 'B']);
    const [a, b] = h.ids as [string, string];
    h.room.disconnect(a);
    expect(h.room.hostId).toBe(b);
    h.room.reconnect(a);
    expect(h.room.hostId).toBe(b);
  });

  it('with nobody connected the earliest-joined player is host; the first to come back takes over', () => {
    const h = makeRoom(['A', 'B', 'C']);
    const [a, b, c] = h.ids as [string, string, string];
    h.room.disconnect(a); // host -> b
    h.room.disconnect(b); // host -> c
    expect(h.room.hostId).toBe(c);
    h.room.disconnect(c); // nobody connected -> earliest joined at all
    expect(h.room.hostId).toBe(a);
    h.room.reconnect(b);
    expect(h.room.hostId).toBe(b);
  });

  it('kick: host only, lobby only, not self, existing player; kicked player is removed', () => {
    const h = makeRoom(['A', 'B', 'C']);
    const [a, b, c] = h.ids as [string, string, string];
    expect(h.cmd(b, { t: 'kick', playerId: c })?.code).toBe('NOT_HOST');
    expect(h.cmd(a, { t: 'kick', playerId: a })?.code).toBe('BAD_REQUEST');
    expect(h.cmd(a, { t: 'kick', playerId: 'ghost' })?.code).toBe('BAD_REQUEST');
    h.sink.clear();
    expect(h.cmd(a, { t: 'kick', playerId: b })).toBeNull();
    expect(h.sink.removed).toEqual([{ playerId: b, reason: 'kicked' }]);
    expect(h.room.hasPlayer(b)).toBe(false);
    expect(h.sink.all('room')[0]?.to.sort()).toEqual([a, c].sort());
    startMatch(h);
    expect(h.cmd(a, { t: 'kick', playerId: c })?.code).toBe('INVALID_STATE');
  });

  it('expired players are removed in the lobby too, with a snapshot to the rest', () => {
    const h = makeRoom(['A', 'B']);
    const b = h.ids[1]!;
    h.room.disconnect(b);
    h.sink.clear();
    h.tickBy(RECONNECT_GRACE_MS);
    expect(h.room.hasPlayer(b)).toBe(false);
    expect(h.sink.removed).toEqual([{ playerId: b, reason: 'expired' }]);
    expect(h.sink.lastRoom().players).toHaveLength(1);
  });

  it('shouldDelete: no players, or nobody connected for EMPTY_ROOM_TTL_MS', () => {
    const h = makeRoom(['A', 'B']);
    const a = h.ids[0]!;
    h.room.disconnect(h.ids[1]!);
    expect(h.room.shouldDelete(h.clock.now)).toBe(false);
    h.room.disconnect(a);
    expect(h.room.shouldDelete(h.clock.now + EMPTY_ROOM_TTL_MS - 1)).toBe(false);
    expect(h.room.shouldDelete(h.clock.now + EMPTY_ROOM_TTL_MS)).toBe(true);
    h.room.reconnect(a);
    expect(h.room.shouldDelete(h.clock.now + EMPTY_ROOM_TTL_MS)).toBe(false);
    h.room.leave(a);
    h.room.leave(h.ids[1]!);
    expect(h.room.shouldDelete(h.clock.now)).toBe(true);
  });
});

describe('Room: abuse protection (ADR-0017, ADR-0018)', () => {
  it('a room that never had a second player is deleted LONELY_ROOM_TTL_MS after its creator disconnected', () => {
    const h = makeRoom(['A']);
    h.room.disconnect(h.ids[0]!);
    expect(h.room.shouldDelete(h.clock.now + LONELY_ROOM_TTL_MS - 1)).toBe(false);
    expect(h.room.shouldDelete(h.clock.now + LONELY_ROOM_TTL_MS)).toBe(true);
  });

  it('a room that had company keeps the long TTL even after the guest left', () => {
    const h = makeRoom(['A', 'B']);
    h.room.leave(h.ids[1]!);
    h.room.disconnect(h.ids[0]!);
    expect(h.room.shouldDelete(h.clock.now + LONELY_ROOM_TTL_MS)).toBe(false);
    expect(h.room.shouldDelete(h.clock.now + EMPTY_ROOM_TTL_MS)).toBe(true);
  });

  const sig = (v: number): number[] => Array.from({ length: DESCRIPTOR_LENGTH }, (_, i) => (i === 0 ? v : 0));

  it('an unchanged signature is not broadcast again', () => {
    const h = makeRoom(['A', 'B']);
    const [a] = h.ids as [string, string];
    expect(h.cmd(a, { t: 'signature', signature: sig(0.5), swatch: '#112233' })).toBeNull();
    h.sink.clear();
    h.advance(5000);
    expect(h.cmd(a, { t: 'signature', signature: sig(0.50001), swatch: '#112233' })).toBeNull(); // same after rounding
    expect(h.sink.all('room')).toHaveLength(0);
    expect(h.cmd(a, { t: 'signature', signature: sig(0.5), swatch: '#445566' })).toBeNull();
    expect(h.sink.all('room')).toHaveLength(1);
  });

  it('40 alternating signatures in one second reach a peer as at most 2 snapshots, the last state included', () => {
    const h = makeRoom(['A', 'B'], { mode: 'ffa' });
    const [a, b] = h.ids as [string, string];
    h.cmd(a, { t: 'start' });
    h.tickBy(3000); // playing: ticked every 100 ms
    h.sink.clear();
    for (let i = 0; i < 40; i++) {
      h.cmd(b, { t: 'signature', signature: i % 2 === 0 ? sig(0.9) : null, swatch: null });
      h.advance(25);
      if (i % 4 === 3) h.room.tick(h.clock.now);
    }
    const toA = h.sink.all('room').filter((m) => m.to.includes(a));
    expect(toA.length).toBeLessThanOrEqual(2);
    // The coalesced snapshot follows once the interval has passed and carries the final value (null).
    h.tickBy(1000);
    expect(h.sink.lastRoom().players.find((p) => p.id === b)?.signature).toBeNull();
  });

  it('ready spam in the lobby is coalesced, and a single change is still broadcast at once', () => {
    const h = makeRoom(['A', 'B']);
    const [a, b] = h.ids as [string, string];
    h.sink.clear();
    h.cmd(b, { t: 'ready', ready: true });
    expect(h.sink.all('room')).toHaveLength(1); // immediate
    for (let i = 0; i < 39; i++) h.cmd(b, { t: 'ready', ready: i % 2 === 0 ? false : true });
    expect(h.sink.all('room')).toHaveLength(1); // throttled, state applied
    h.tickBy(1000); // idle tick flushes one snapshot
    expect(h.sink.all('room')).toHaveLength(2);
    expect(h.sink.lastRoom().players.find((p) => p.id === b)?.ready).toBe(false);
    // Another player's own first change is not held back by b's spam.
    h.cmd(a, { t: 'ready', ready: true });
    expect(h.sink.all('room')).toHaveLength(3);
  });

  it('host settings: an unchanged patch is not broadcast, spam is coalesced', () => {
    const h = makeRoom(['A', 'B']);
    const [a] = h.ids as [string, string];
    h.sink.clear();
    expect(h.cmd(a, { t: 'settings', settings: { durationSec: 300 } })).toBeNull(); // the default already
    expect(h.sink.all('room')).toHaveLength(0);
    for (let i = 0; i < 40; i++) h.cmd(a, { t: 'settings', settings: { durationSec: i % 2 === 0 ? 120 : 600 } });
    expect(h.sink.all('room')).toHaveLength(1);
    h.tickBy(1000);
    expect(h.sink.all('room')).toHaveLength(2);
    expect(h.sink.lastRoom().settings.durationSec).toBe(600);
  });
});
