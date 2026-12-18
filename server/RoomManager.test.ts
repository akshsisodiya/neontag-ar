import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_JOIN_FAILURES_PER_MIN,
  MSG_BURST,
  MSG_RATE_PER_SEC,
  PROTOCOL_VERSION,
  RECONNECT_GRACE_MS,
} from '../shared/constants';
import type { ServerMessage } from '../shared/protocol';
import type { IdSource } from './ids';
import { Room } from './Room';
import { CLOSE_REPLACED, RoomManager, type ClientSession, type ClientTransport } from './RoomManager';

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

function setup(opts: { maxRooms?: number; codes?: string[] } = {}) {
  const clock = { now: 1_700_000_000_000 };
  const codes = [...(opts.codes ?? ['ABCD', 'EFGH', 'JKLM', 'NPQR', 'STUV'])];
  let p = 0;
  let k = 0;
  const ids: IdSource = {
    playerId: () => `player${++p}`,
    token: () => `tok${++k}`,
    roomCode: () => codes.shift() ?? 'WXYZ',
  };
  const mgr = new RoomManager({ clock: () => clock.now, ids, maxRooms: opts.maxRooms });
  const client = (): Client => {
    const t = new FakeTransport();
    const s = mgr.connect(t);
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

  it('kick -> kicked connection gets left{kicked} and may join again', () => {
    const a = env.client();
    a.send({ t: 'create', v, name: 'A' });
    const b = env.client();
    b.send({ t: 'join', v, code: 'ABCD', name: 'B' });
    a.send({ t: 'kick', playerId: b.t.last('welcome').playerId });
    expect(b.t.last('left').reason).toBe('kicked');
    expect(a.t.last('room').room.players.map((p) => p.name)).toEqual(['A']);
    b.send({ t: 'join', v, code: 'ABCD', name: 'B' });
    expect(b.t.all('welcome')).toHaveLength(2);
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
