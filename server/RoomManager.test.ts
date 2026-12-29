import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_JOIN_FAILURES_PER_MIN,
  MSG_BURST,
  MSG_RATE_PER_SEC,
  LONELY_ROOM_TTL_MS,
  PROTOCOL_VERSION,
  RECONNECT_GRACE_MS,
  ROOM_CODE_ALPHABET,
} from '../shared/constants';
import type { ServerMessage } from '../shared/protocol';
import type { IdSource } from './ids';
import { Room } from './Room';
import { CLOSE_REPLACED, RoomManager, type ClientSession, type ClientTransport, type Logger, type RoomManagerOptions } from './RoomManager';

type Msg<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>;

class FakeTransport implements ClientTransport {
  inbox: ServerMessage[] = [];
  closedWith: { code: number; reason: string } | null = null;
  send(data: string): void {
    this.inbox.push(JSON.parse(data) as ServerMessage);
  }
  close(code: number, reason: string): void {
    this.closedWith = { code, reason };
  }
  all<T extends ServerMessage['t']>(t: T): Msg<T>[] {
    return this.inbox.filter((m) => m.t === t) as Msg<T>[];
  }
  last<T extends ServerMessage['t']>(t: T): Msg<T> {
    const list = this.all(t);
    const m = list[list.length - 1];
    if (!m) throw new Error(`no "${t}" message; got ${this.inbox.map((x) => x.t).join(',')}`);
    return m;
  }
  errors(): string[] {
    return this.all('error').map((e) => e.code);
  }
  clear(): void {
    this.inbox = [];
  }
}

interface Client {
  t: FakeTransport;
  s: ClientSession;
  send(msg: unknown): void;
}

function setup(opts: { maxRooms?: number; codes?: string[]; addressLimits?: RoomManagerOptions['addressLimits']; logger?: Logger } = {}) {
  const clock = { now: 1_700_000_000_000 };
  const codes = [...(opts.codes ?? ['ABCD', 'EFGH', 'JKLM', 'NPQR', 'STUV'])];
  let p = 0;
  let k = 0;
  const ids: IdSource = {
    playerId: () => `player${++p}`,
    token: () => `tok${++k}`,
    roomCode: () => codes.shift() ?? 'WXYZ',
  };
  const mgr = new RoomManager({ clock: () => clock.now, ids, maxRooms: opts.maxRooms, addressLimits: opts.addressLimits, logger: opts.logger });
  const client = (address: string | null = null): Client => {
    const t = new FakeTransport();
    const s = mgr.connect(t, address);
    return { t, s, send: (msg: unknown) => mgr.message(s, typeof msg === 'string' ? msg : JSON.stringify(msg)) };
  };
  return { mgr, clock, client };
}

const v = PROTOCOL_VERSION;

describe('RoomManager', () => {
  let env: ReturnType<typeof setup>;
  beforeEach(() => {
    env = setup();
  });

  it('answers ping without a room', () => {
    const c = env.client();
    c.send({ t: 'ping', id: 7, clientTime: 123 });
    expect(c.t.inbox).toEqual([{ t: 'pong', id: 7, clientTime: 123, serverTime: env.clock.now }]);
  });

  it('create -> welcome with a new room; join (any case / spacing) -> welcome + snapshot to the host', () => {
    const host = env.client();
    host.send({ t: 'create', v, name: 'Host' });
    const w = host.t.last('welcome');
    expect(w.playerId).toBe('player1');
    expect(w.token).toBe('tok1');
    expect(w.room.code).toBe('ABCD');
    expect(w.room.hostId).toBe('player1');
    expect(env.mgr.roomCount).toBe(1);

    const guest = env.client();
    guest.send({ t: 'join', v, code: ' ab-cd ', name: 'Guest' });
    const gw = guest.t.last('welcome');
    expect(gw.room.players.map((p) => p.name)).toEqual(['Host', 'Guest']);
    expect(host.t.last('room').room.players).toHaveLength(2);
    expect(env.mgr.stats()).toEqual({ rooms: 1, players: 2, connections: 2 });
  });

  it('skips room codes that are already in use', () => {
    env = setup({ codes: ['ABCD', 'ABCD', 'EFGH'] });
    const a = env.client();
    const b = env.client();
    a.send({ t: 'create', v, name: 'A' });
    b.send({ t: 'create', v, name: 'B' });
    expect(b.t.last('welcome').room.code).toBe('EFGH');
  });

  it('error codes: ROOM_NOT_FOUND, ROOM_FULL, VERSION_MISMATCH, BAD_REQUEST, NOT_IN_ROOM, INVALID_STATE', () => {
    const c = env.client();
    c.send({ t: 'join', v, code: 'ZZZZ', name: 'x' });
    c.send({ t: 'join', v: 99, code: 'ZZZZ', name: 'x' });
    c.send('{bad json');
    c.send({ t: 'warp' });
    c.send({ t: 'ready', ready: true });
    c.send({ t: 'leave' });
    c.send({ t: 'create', v, name: 'C' });
    c.send({ t: 'create', v, name: 'C' });
    c.send({ t: 'join', v, code: 'ABCD', name: 'C' });
    expect(c.t.errors()).toEqual([
      'ROOM_NOT_FOUND',
      'VERSION_MISMATCH',
      'BAD_REQUEST',
      'BAD_REQUEST',
      'NOT_IN_ROOM',
      'NOT_IN_ROOM',
      'INVALID_STATE',
      'INVALID_STATE',
    ]);
    for (let i = 0; i < 7; i++) env.client().send({ t: 'join', v, code: 'ABCD', name: `P${i}` });
    const late = env.client();
    late.send({ t: 'join', v, code: 'ABCD', name: 'Late' });
    expect(late.t.errors()).toEqual(['ROOM_FULL']);
  });

  it('binary frames are rejected with BAD_REQUEST', () => {
    const c = env.client();
    env.mgr.message(c.s, null);
    expect(c.t.errors()).toEqual(['BAD_REQUEST']);
  });

  it('SERVER_FULL at maxRooms', () => {
    env = setup({ maxRooms: 1 });
    env.client().send({ t: 'create', v, name: 'A' });
    const b = env.client();
    b.send({ t: 'create', v, name: 'B' });
    expect(b.t.errors()).toEqual(['SERVER_FULL']);
  });

  it('too many failed joins per minute -> RATE_LIMITED, even for a valid code, until the window passes', () => {
    env.client().send({ t: 'create', v, name: 'Host' });
    const c = env.client();
    for (let i = 0; i < MAX_JOIN_FAILURES_PER_MIN; i++) c.send({ t: 'join', v, code: 'QQQQ', name: 'x' });
    c.send({ t: 'join', v, code: 'ABCD', name: 'x' });
    c.send({ t: 'resume', v, code: 'ABCD', playerId: 'player1', token: 'tok1' });
    const errs = c.t.errors();
    expect(errs.filter((e) => e === 'ROOM_NOT_FOUND')).toHaveLength(MAX_JOIN_FAILURES_PER_MIN);
    expect(errs.slice(-2)).toEqual(['RATE_LIMITED', 'RATE_LIMITED']);
    env.clock.now += 60_000;
    c.send({ t: 'join', v, code: 'ABCD', name: 'x' });
    expect(c.t.last('welcome').room.code).toBe('ABCD');
  });

  it('resume: wrong token / room / player -> SESSION_EXPIRED; success replaces the old socket', () => {
    const a = env.client();
    a.send({ t: 'create', v, name: 'A' });
    const { playerId, token } = a.t.last('welcome');
    const b = env.client();
    b.send({ t: 'join', v, code: 'ABCD', name: 'B' });

    const x = env.client();
    x.send({ t: 'resume', v, code: 'ABCD', playerId, token: 'nope' });
    x.send({ t: 'resume', v, code: 'EFGH', playerId, token });
    x.send({ t: 'resume', v, code: 'ABCD', playerId: 'ghost', token });
    expect(x.t.errors()).toEqual(['SESSION_EXPIRED', 'SESSION_EXPIRED', 'SESSION_EXPIRED']);

    // Page reload while the old socket is still open.
    const a2 = env.client();
    b.t.clear();
    a2.send({ t: 'resume', v, code: 'abcd', playerId, token });
    expect(a.t.last('left').reason).toBe('replaced');
    expect(a.t.closedWith?.code).toBe(CLOSE_REPLACED);
    const w = a2.t.last('welcome');
    expect(w.playerId).toBe(playerId);
    expect(w.token).toBe(token);
    expect(b.t.last('room').room.players.find((p) => p.id === playerId)?.connected).toBe(true);

    // The replaced socket closing later must not mark the player disconnected.
    env.mgr.disconnect(a.s);
    expect(env.mgr.getRoom('ABCD')?.player(playerId)?.connected).toBe(true);
    // And its messages are no longer routed to the room.
    a.send({ t: 'ready', ready: true });
    expect(env.mgr.getRoom('ABCD')?.player(playerId)?.ready).toBe(false);
  });

  it('resume after a disconnect restores the slot; a duplicate resume re-sends welcome', () => {
    const a = env.client();
    a.send({ t: 'create', v, name: 'A' });
    const b = env.client();
    b.send({ t: 'join', v, code: 'ABCD', name: 'B' });
    const { playerId, token } = b.t.last('welcome');
    env.mgr.disconnect(b.s);
    expect(a.t.last('room').room.players[1]?.connected).toBe(false);
    env.clock.now += RECONNECT_GRACE_MS - 1000;
    env.mgr.tick();
    const b2 = env.client();
    b2.send({ t: 'resume', v, code: 'ABCD', playerId, token });
    b2.send({ t: 'resume', v, code: 'ABCD', playerId, token });
    expect(b2.t.all('welcome')).toHaveLength(2);
    expect(b2.t.errors()).toEqual([]);
    expect(a.t.last('room').room.players[1]?.connected).toBe(true);
    b2.send({ t: 'resume', v, code: 'ABCD', playerId, token: 'other' });
    expect(b2.t.errors()).toEqual(['INVALID_STATE']);
  });

  it('expired sessions: after the grace period the slot is gone', () => {
    const a = env.client();
    a.send({ t: 'create', v, name: 'A' });
    const b = env.client();
    b.send({ t: 'join', v, code: 'ABCD', name: 'B' });
    const { playerId, token } = b.t.last('welcome');
    env.mgr.disconnect(b.s);
    env.clock.now += RECONNECT_GRACE_MS;
    env.mgr.tick();
    expect(a.t.last('room').room.players).toHaveLength(1);
    const b2 = env.client();
    b2.send({ t: 'resume', v, code: 'ABCD', playerId, token });
    expect(b2.t.errors()).toEqual(['SESSION_EXPIRED']);
  });

  it('leave -> left{left}, session unbound; the last player leaving deletes the room', () => {
    const a = env.client();
    a.send({ t: 'create', v, name: 'A' });
    const b = env.client();
    b.send({ t: 'join', v, code: 'ABCD', name: 'B' });
    b.send({ t: 'leave' });
    expect(b.t.last('left').reason).toBe('left');
    expect(a.t.last('room').room.players).toHaveLength(1);
    b.send({ t: 'ready', ready: true });
    expect(b.t.errors()).toEqual(['NOT_IN_ROOM']);
    a.send({ t: 'leave' });
    expect(env.mgr.roomCount).toBe(0);
    // A fresh room can be created on the same connection afterwards.
    a.send({ t: 'create', v, name: 'A' });
    expect(a.t.last('welcome').room.code).toBe('EFGH');
  });

  it('kick -> kicked connection gets left{kicked} and may not join that room again (SRV-5)', () => {
    const a = env.client();
    a.send({ t: 'create', v, name: 'A' });
    const b = env.client();
    b.send({ t: 'join', v, code: 'ABCD', name: 'B' });
    a.send({ t: 'kick', playerId: b.t.last('welcome').playerId });
    expect(b.t.last('left').reason).toBe('kicked');
    expect(a.t.last('room').room.players.map((p) => p.name)).toEqual(['A']);
    b.t.clear();
    b.send({ t: 'join', v, code: 'ABCD', name: 'B' });
    expect(b.t.all('welcome')).toHaveLength(0);
    expect(b.t.last('error')).toMatchObject({ code: 'INVALID_STATE', message: 'The host removed you from this room' });
    expect(env.mgr.getRoom('ABCD')?.playerCount).toBe(1);
    // Other rooms are still open to that connection.
    const c = env.client();
    c.send({ t: 'create', v, name: 'C' });
    b.send({ t: 'join', v, code: c.t.last('welcome').room.code, name: 'B' });
    expect(b.t.all('welcome')).toHaveLength(1);
  });

  it('room errors go only to the sender', () => {
    const a = env.client();
    a.send({ t: 'create', v, name: 'A' });
    const b = env.client();
    b.send({ t: 'join', v, code: 'ABCD', name: 'B' });
    a.t.clear();
    b.send({ t: 'start' });
    expect(b.t.errors()).toEqual(['NOT_HOST']);
    expect(a.t.inbox).toEqual([]);
  });

  it('an empty room (all disconnected) is deleted once its players expire', () => {
    const a = env.client();
    a.send({ t: 'create', v, name: 'A' });
    env.mgr.disconnect(a.s);
    expect(env.mgr.roomCount).toBe(1);
    env.clock.now += RECONNECT_GRACE_MS;
    env.mgr.tick();
    expect(env.mgr.roomCount).toBe(0);
    expect(env.mgr.stats()).toEqual({ rooms: 0, players: 0, connections: 0 });
  });

  it('idle rooms are ticked at most once per second, running rooms on every tick', () => {
    const a = env.client();
    a.send({ t: 'create', v, name: 'A' });
    const b = env.client();
    b.send({ t: 'join', v, code: 'ABCD', name: 'B' });
    const room = env.mgr.getRoom('ABCD')!;
    const spy = vi.spyOn(room, 'tick');
    env.mgr.tick();
    env.clock.now += 100;
    env.mgr.tick();
    expect(spy).toHaveBeenCalledTimes(1);
    env.clock.now += 1000;
    env.mgr.tick();
    expect(spy).toHaveBeenCalledTimes(2);
    a.send({ t: 'start' });
    env.clock.now += 100;
    env.mgr.tick();
    env.clock.now += 100;
    env.mgr.tick();
    expect(spy).toHaveBeenCalledTimes(4);
  });

  it('token bucket: a burst of MSG_BURST passes, then messages are dropped with an occasional RATE_LIMITED', () => {
    const c = env.client();
    for (let i = 0; i < MSG_BURST + 20; i++) c.send({ t: 'ping', id: i, clientTime: 0 });
    expect(c.t.all('pong')).toHaveLength(MSG_BURST);
    expect(c.t.errors()).toEqual(['RATE_LIMITED']); // one notice per second, not one per drop
    // Refills at MSG_RATE_PER_SEC.
    env.clock.now += 500;
    c.t.clear();
    for (let i = 0; i < MSG_RATE_PER_SEC; i++) c.send({ t: 'ping', id: i, clientTime: 0 });
    expect(c.t.all('pong')).toHaveLength(MSG_RATE_PER_SEC / 2);
    expect(c.t.errors()).toEqual([]); // notice interval not over yet
    env.clock.now += 1000;
    c.t.clear();
    for (let i = 0; i < MSG_BURST; i++) c.send({ t: 'ping', id: i, clientTime: 0 });
    expect(c.t.all('pong')).toHaveLength(MSG_RATE_PER_SEC);
    expect(c.t.errors()).toEqual(['RATE_LIMITED']);
  });

  it('a crash inside a room handler is contained and reported to the sender only', () => {
    const a = env.client();
    a.send({ t: 'create', v, name: 'A' });
    const spy = vi.spyOn(Room.prototype, 'handle').mockImplementation(() => {
      throw new Error('boom');
    });
    try {
      a.send({ t: 'ready', ready: true });
      expect(a.t.errors()).toEqual(['BAD_REQUEST']);
    } finally {
      spy.mockRestore();
    }
    a.send({ t: 'ready', ready: true });
    expect(a.t.last('room').room.players[0]?.ready).toBe(true);
  });

  it('closeAll closes every transport', () => {
    const a = env.client();
    const b = env.client();
    env.mgr.closeAll(1001, 'bye');
    expect(a.t.closedWith).toEqual({ code: 1001, reason: 'bye' });
    expect(b.t.closedWith).toEqual({ code: 1001, reason: 'bye' });
  });
});

describe('RoomManager: room-creation flood (SRV-1, ADR-0017)', () => {
  function floodSetup(opts: { maxRooms: number; createRatePerSec?: number; createBurst?: number }) {
    const clock = { now: 1_700_000_000_000 };
    let n = 0;
    const A = ROOM_CODE_ALPHABET;
    const ids: IdSource = {
      playerId: () => `player${++n}`,
      token: () => `tok${n}`,
      // Sequential valid codes: never collide.
      roomCode: () => {
        const i = n++;
        return A[i % 32]! + A[Math.floor(i / 32) % 32]! + A[Math.floor(i / 1024) % 32]! + A[Math.floor(i / 32768) % 32]!;
      },
    };
    const mgr = new RoomManager({ clock: () => clock.now, ids, ...opts });
    const client = (): Client => {
      const t = new FakeTransport();
      const s = mgr.connect(t);
      return { t, s, send: (msg: unknown) => mgr.message(s, JSON.stringify(msg)) };
    };
    return { mgr, clock, client };
  }

  it('create-then-close rooms expire after LONELY_ROOM_TTL_MS, so a legitimate create succeeds again', () => {
    const { mgr, clock, client } = floodSetup({ maxRooms: 50, createRatePerSec: 1000, createBurst: 1000 });
    for (let i = 0; i < 50; i++) {
      const c = client();
      c.send({ t: 'create', v, name: 'x' });
      mgr.disconnect(c.s);
    }
    expect(mgr.roomCount).toBe(50);
    const early = client();
    early.send({ t: 'create', v, name: 'Real' });
    expect(early.t.errors()).toEqual(['SERVER_FULL']);
    clock.now += LONELY_ROOM_TTL_MS;
    mgr.tick(clock.now);
    expect(mgr.roomCount).toBe(0);
    early.send({ t: 'create', v, name: 'Real' });
    expect(early.t.all('welcome')).toHaveLength(1);
  });

  it('a server-wide token bucket refuses a burst of creates with RATE_LIMITED, then refills', () => {
    const clock = { now: 1_700_000_000_000 };
    const warn = vi.fn();
    const mgr = new RoomManager({
      clock: () => clock.now,
      maxRooms: 1000,
      createRatePerSec: 10,
      createBurst: 50,
      logger: { info() {}, warn, error() {} },
    });
    const createOnce = (): string => {
      const t = new FakeTransport();
      const s = mgr.connect(t);
      mgr.message(s, JSON.stringify({ t: 'create', v, name: 'x' }));
      mgr.disconnect(s);
      return t.inbox[0]?.t === 'welcome' ? 'ok' : (t.inbox[0] as Msg<'error'>).code;
    };
    const results = Array.from({ length: 60 }, createOnce);
    expect(results.filter((r) => r === 'ok')).toHaveLength(50);
    expect(results.slice(50)).toEqual(Array(10).fill('RATE_LIMITED'));
    expect(warn).toHaveBeenCalledTimes(1); // throttled log line
    clock.now += 1000; // 10 tokens back
    expect(Array.from({ length: 11 }, createOnce)).toEqual([...Array(10).fill('ok'), 'RATE_LIMITED']);
  });

  it('a throttled lobby snapshot goes out on the next fast tick after the interval (not the 1 s idle tick)', () => {
    const { mgr, clock, client } = floodSetup({ maxRooms: 10 });
    const a = client();
    a.send({ t: 'create', v, name: 'A' });
    const b = client();
    b.send({ t: 'join', v, code: a.t.last('welcome').room.code, name: 'B' });
    mgr.tick(clock.now); // idle tick at T
    clock.now += 500;
    a.t.clear();
    b.send({ t: 'ready', ready: true }); // T+500: immediate
    clock.now += 300;
    b.send({ t: 'ready', ready: false }); // T+800: throttled
    expect(a.t.all('room')).toHaveLength(1);
    clock.now += 200;
    mgr.tick(clock.now); // T+1000: idle tick, interval not over yet
    expect(a.t.all('room')).toHaveLength(1);
    clock.now += 500;
    mgr.tick(clock.now); // T+1500: interval over, idle tick not due: the fast tick flushes it
    expect(a.t.all('room')).toHaveLength(2);
    expect(a.t.last('room').room.players.find((p) => p.name === 'B')?.ready).toBe(false);
  });

});

describe('RoomManager: protocol versions and bonus relay (ADR-0034)', () => {
  let env: ReturnType<typeof setup>;
  beforeEach(() => {
    env = setup();
  });

  it('protocol versions (ADR-0034): v1 clients still join; the room knows each connection\'s protocol', () => {
    const host = env.client();
    host.send({ t: 'create', v: 2, name: 'Host' });
    const old = env.client();
    old.send({ t: 'join', v: 1, code: 'ABCD', name: 'Old' });
    expect(old.t.errors()).toEqual([]);
    const w = old.t.last('welcome');
    const room = env.mgr.getRoom('ABCD')!;
    expect(room.player('player1')?.protocol).toBe(2);
    expect(room.player(w.playerId)?.protocol).toBe(1);
    expect(w.room.players.map((p) => p.protocol)).toEqual([2, 1]);
    // A reload into a new build resumes with v2.
    const back = env.client();
    back.send({ t: 'resume', v: 2, code: 'ABCD', playerId: w.playerId, token: w.token });
    expect(back.t.errors()).toEqual([]);
    expect(room.player(w.playerId)?.protocol).toBe(2);
    const future = env.client();
    future.send({ t: 'join', v: PROTOCOL_VERSION + 1, code: 'ABCD', name: 'Future' });
    expect(future.t.errors()).toEqual(['VERSION_MISMATCH']);
  });

  it('a nova shot is serialized separately for v1 connections (as rail)', () => {
    const e = new RoomManager({
      clock: () => env.clock.now,
      ids: { playerId: (() => { let i = 0; return () => `q${++i}`; })(), token: () => 'tk', roomCode: () => 'ABCD' },
      bonusConfig: { firstMs: 500, intervalMs: 500, forceReward: 'weapon' },
    });
    const mk = () => {
      const t = new FakeTransport();
      const s = e.connect(t);
      return { t, send: (m: unknown) => e.message(s, JSON.stringify(m)) };
    };
    const host = mk();
    host.send({ t: 'create', v: 2, name: 'Host' });
    const old = mk();
    old.send({ t: 'join', v: 1, code: 'ABCD', name: 'Old' });
    host.send({ t: 'start' });
    for (let i = 0; i < 40; i++) {
      env.clock.now += 100;
      e.tick(env.clock.now);
    }
    const spawn = host.t.last('bonus_spawn');
    env.clock.now += 400;
    host.send({ t: 'shot', seq: 1, weapon: 'blaster', hit: null, bonus: spawn.id });
    expect(host.t.last('bonus_claimed').reward.kind).toBe('weapon');
    host.t.clear();
    old.t.clear();
    env.clock.now += 1000;
    host.send({ t: 'shot', seq: 2, weapon: 'nova', hit: { targetId: 'q2', zone: 'torso', anchor: null } });
    expect(host.t.last('shot')).toMatchObject({ weapon: 'nova', hit: { damage: 70 } });
    expect(old.t.last('shot')).toMatchObject({ weapon: 'rail', hit: { damage: 70 } });
    expect(old.t.inbox.some((m) => m.t.startsWith('bonus') || m.t === 'reward_end')).toBe(false);
  });
});

describe('limits per client address (ADR-0046)', () => {
  const A = '198.51.100.7';
  const B = '198.51.100.8';

  it('new rooms: the address is refused, others are not, and it recovers', () => {
    const env = setup({ addressLimits: { createBurst: 2, createPerSec: 0.5 } });
    const create = (address: string | null): string => {
      const c = env.client(address);
      c.send({ t: 'create', v, name: 'x' });
      return c.t.errors()[0] ?? 'ok';
    };
    expect([create(A), create(A), create(A)]).toEqual(['ok', 'ok', 'RATE_LIMITED']);
    expect(create(B)).toBe('ok');
    expect(create(null)).toBe('ok');
    env.clock.now += 2000;
    expect(create(A)).toBe('ok');
  });

  it('wrong codes: reconnecting does not reset the count, resume and other addresses go on', () => {
    const warnings: string[] = [];
    const env = setup({ addressLimits: { joinFailureBurst: 5, joinFailurePerSec: 1 }, logger: { info() {}, warn: (m) => void warnings.push(m), error() {} } });
    const host = env.client(A);
    host.send({ t: 'create', v, name: 'Host' });
    const { playerId, token } = host.t.last('welcome');
    const join = (address: string, code: string): string => {
      const c = env.client(address);
      c.send({ t: 'join', v, code, name: 'x' });
      env.mgr.disconnect(c.s);
      return c.t.errors()[0] ?? 'ok';
    };
    for (let i = 0; i < 5; i++) expect(join(A, 'QQQQ')).toBe('ROOM_NOT_FOUND');
    expect(join(A, 'ABCD')).toBe('RATE_LIMITED');
    expect(join(B, 'ABCD')).toBe('ok');
    env.mgr.disconnect(host.s);
    const back = env.client(A);
    back.send({ t: 'resume', v, code: 'ABCD', playerId, token });
    expect(back.t.last('welcome').playerId).toBe(playerId);
    env.clock.now += 1000;
    expect(join(A, 'ABCD')).toBe('ok');
    expect(warnings).toEqual([expect.stringMatching(/^client [0-9a-f]{8}: too many wrong room codes$/)]);
  });

  it('players in rooms: over the limit create and join are refused, resume is not', () => {
    const env = setup({ addressLimits: { maxInRoom: 2 } });
    const enter = (address: string, msg: object): Client => {
      const c = env.client(address);
      c.send({ v, name: 'x', ...msg });
      return c;
    };
    const host = enter(A, { t: 'create' });
    const { playerId, token } = host.t.last('welcome');
    env.mgr.disconnect(host.s); // lost the connection; others take the places meanwhile
    const guest = enter(A, { t: 'join', code: 'ABCD' });
    expect(enter(A, { t: 'join', code: 'ABCD' }).t.errors()).toEqual([]);
    expect(enter(A, { t: 'join', code: 'ABCD' }).t.errors()).toEqual(['RATE_LIMITED']);
    expect(enter(A, { t: 'create' }).t.errors()).toEqual(['RATE_LIMITED']);
    expect(enter(B, { t: 'join', code: 'ABCD' }).t.errors()).toEqual([]);
    expect(enter(A, { t: 'resume', code: 'ABCD', playerId, token }).t.last('welcome').playerId).toBe(playerId);
    guest.send({ t: 'leave' });
    expect(enter(A, { t: 'create' }).t.errors()).toEqual(['RATE_LIMITED']); // still two in rooms
  });

  it('a socket closed to make room gets nothing any more and cannot act', () => {
    const env = setup({ addressLimits: { maxWaiting: 1 } });
    const old = env.client(A);
    env.client(A);
    expect(old.t.closedWith?.code).toBe(1013);
    old.send({ t: 'create', v, name: 'x' });
    expect(old.t.inbox).toEqual([]);
    expect(env.mgr.stats()).toMatchObject({ rooms: 0, connections: 1 });
  });

  it('after a restart many players on one address fail to resume, and can still join', () => {
    const env = setup({ codes: ['ABCD'] });
    for (let i = 0; i < 300; i++) env.client(A).send({ t: 'resume', v, code: 'QQQQ', playerId: 'p', token: 't' });
    const host = env.client(A);
    host.send({ t: 'create', v, name: 'Host' });
    const guest = env.client(A);
    guest.send({ t: 'join', v, code: 'ABCD', name: 'Guest' });
    expect(guest.t.errors()).toEqual([]);
  });

  it('twenty full rooms on one address, with a wrong code from most players, are not limited', () => {
    const codes = Array.from({ length: 20 }, (_, i) => `AB${ROOM_CODE_ALPHABET[i]}C`);
    const env = setup({ codes: [...codes] });
    for (const code of codes) {
      env.client(A).send({ t: 'create', v, name: 'Host' });
      for (let i = 1; i < 8; i++) {
        const c = env.client(A);
        // 100 wrong codes at the same moment.
        if (i < 6) c.send({ t: 'join', v, code: 'ZZZZ', name: 'x' });
        c.send({ t: 'join', v, code, name: 'x' });
        expect(c.t.all('welcome')).toHaveLength(1);
      }
    }
    expect(env.mgr.stats()).toMatchObject({ rooms: 20, players: 160 });
  });
});
