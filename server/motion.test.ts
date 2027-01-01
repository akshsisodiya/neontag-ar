// Phone movement in the game (`motion` -> `motions`, PlayerState.motion, room setting `place`): what is passed on, to whom,
// and what a careless or hostile client can do with it.

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COUNTDOWN_MS,
  MAX_MESSAGE_BYTES,
  MOTION_MAX_AGE_MS,
  MOTION_MAX_AHEAD_MS,
  MOTION_MAX_BACKLOG_BYTES,
  MOTION_MAX_PENDING,
  MOTION_MSG_BURST,
  MOTION_SILENT_MS,
  MOTION_STATE_INTERVAL_MS,
  PROTOCOL_VERSION,
  RECONNECT_GRACE_MS,
  SERVER_TICK_MS,
  type Place,
} from '../shared/constants';
import { MOTION_BATCH_MS, type MotionBatch, type WireSample } from '../shared/motionWire';
import type { ServerMessage } from '../shared/protocol';
import { createGameServer, type GameServer } from './app';
import { RoomManager, type ClientTransport } from './RoomManager';
import { fakeClock, quietLogger, WsTestClient, type Msg } from './test/helpers';

const s: WireSample[] = [[0, 100, -20, 3, 900], [60, 110, -22, 3, null]];
const batch = (t0: number, extra: Partial<MotionBatch> = {}): MotionBatch => ({ t0, s, compass: 'absolute', clockErr: 12, screen: 90, ...extra });

class Phone {
  inbox: ServerMessage[] = [];
  backlog = 0;
  id = '';
  token = '';
  readonly transport: ClientTransport;
  private readonly session;
  constructor(private readonly rooms: RoomManager, private readonly clock: { now: number }) {
    const self = this;
    this.transport = {
      send: (d) => void self.inbox.push(JSON.parse(d) as ServerMessage),
      close: () => undefined,
      get backlog() {
        return self.backlog;
      },
    };
    this.session = rooms.connect(this.transport);
  }
  send(msg: unknown): void {
    this.rooms.message(this.session, JSON.stringify(msg));
  }
  enter(msg: object): this {
    this.send(msg);
    const w = this.all('welcome').at(-1);
    if (!w) throw new Error(JSON.stringify(this.inbox));
    this.id = w.playerId;
    this.token = w.token;
    return this;
  }
  drop(): void {
    this.rooms.disconnect(this.session);
  }
  move(extra: Partial<MotionBatch> = {}): void {
    this.send({ t: 'motion', ...batch(this.clock.now, extra) });
  }
  all<T extends ServerMessage['t']>(t: T): Msg<T>[] {
    return this.inbox.filter((m) => m.t === t) as Msg<T>[];
  }
  /** Ids in the received `motions` messages, in order. */
  heard(): string[] {
    return this.all('motions').flatMap((m) => m.from.map((b) => b.id));
  }
}

function setup(opts: { place?: Place; versions?: number[]; start?: boolean } = {}) {
  const clock = fakeClock(1_800_000_000_000);
  const rooms = new RoomManager({ clock: clock.fn });
  const connect = (): Phone => new Phone(rooms, clock);
  const versions = opts.versions ?? [PROTOCOL_VERSION, PROTOCOL_VERSION, PROTOCOL_VERSION];
  const phones: Phone[] = [];
  const host = connect().enter({ t: 'create', v: versions[0], name: 'P0' });
  phones.push(host);
  const code = host.all('welcome')[0]!.room.code;
  const join = (v: number = PROTOCOL_VERSION): Phone => connect().enter({ t: 'join', v, code, name: 'P' });
  for (const v of versions.slice(1)) phones.push(join(v));
  host.send({ t: 'settings', settings: { place: opts.place ?? 'public' } });
  const run = (ms: number, each: () => void = () => undefined): void => {
    for (let t = 0; t < ms; t += SERVER_TICK_MS) {
      clock.advance(SERVER_TICK_MS);
      each();
      rooms.tick();
    }
  };
  const clear = (): void => phones.forEach((p) => (p.inbox = []));
  if (opts.start !== false) host.send({ t: 'start' });
  const room = rooms.getRoom(code)!;
  clear();
  return { clock, rooms, room, code, phones, host, connect, join, run, clear, state: (p: Phone) => room.player(p.id)?.motion };
}

describe('motion relay', () => {
  it('passes batches on to everybody else, unchanged, once, from the countdown on', () => {
    const { phones, run, room, clock } = setup();
    expect(room.phase).toBe('countdown');
    const sent = batch(clock.now);
    phones[0]!.send({ t: 'motion', ...sent, secret: 'x' });
    phones[1]!.move();
    run(MOTION_BATCH_MS + SERVER_TICK_MS);
    expect(phones[1]!.all('motions')).toEqual([{ t: 'motions', from: [{ id: phones[0]!.id, ...sent }] }]);
    expect(phones[0]!.heard()).toEqual([phones[1]!.id]);
    expect(phones[2]!.heard()).toEqual([phones[0]!.id, phones[1]!.id]);
    run(1000);
    expect(phones[2]!.all('motions')).toHaveLength(1);
    expect(JSON.stringify(room.snapshot())).not.toContain('clockErr');
  });

  it('sends about 4 messages per second, however many players move', () => {
    const { phones, run } = setup();
    let n = 0;
    run(10_000, () => {
      if (n++ % 3 === 0) phones.forEach((p) => p.move());
    });
    const got = phones[0]!.all('motions');
    expect(got.length).toBeGreaterThanOrEqual(33);
    expect(got.length).toBeLessThanOrEqual(41);
    expect(phones[0]!.heard()).not.toContain(phones[0]!.id);
    expect(phones.flatMap((p) => p.all('error'))).toEqual([]);
  });

  it('ignores movement in the lobby, in a private place and after the match, without an error', () => {
    const lobby = setup({ start: false });
    const priv = setup({ place: 'private' });
    const ended = setup();
    ended.phones[0]!.move(); // waiting when the match ends: gone
    ended.host.send({ t: 'end' });
    for (const env of [lobby, priv, ended]) {
      env.run(1000, () => env.phones[0]!.move());
      expect(env.phones.flatMap((p) => [...p.all('motions'), ...p.all('error')])).toEqual([]);
      expect(env.state(env.phones[0]!)).toBe('none');
    }
    expect(priv.room.settings.place).toBe('private');
    // Nothing of the old match arrives in the next one.
    ended.host.send({ t: 'lobby' });
    ended.host.send({ t: 'start' });
    ended.run(1000);
    expect(ended.phones[1]!.heard()).toEqual([]);
  });

  it('limits a flood per player: few batches pass, the newest ones, and only the sender loses messages', () => {
    const { phones, run } = setup();
    for (let i = 0; i < 1000; i++) phones[0]!.move({ clockErr: Math.min(i, MOTION_MSG_BURST + 5) });
    phones[1]!.move();
    run(MOTION_BATCH_MS + SERVER_TICK_MS);
    const from = phones[2]!.all('motions')[0]!.from;
    expect(from.filter((b) => b.id === phones[0]!.id).map((b) => b.clockErr)).toEqual(
      Array.from({ length: MOTION_MAX_PENDING }, (_, i) => MOTION_MSG_BURST - MOTION_MAX_PENDING + i),
    );
    expect(from.filter((b) => b.id === phones[1]!.id)).toHaveLength(1);
    expect(phones[0]!.all('error').map((e) => e.code)).toEqual(['RATE_LIMITED']);
    expect(phones[1]!.all('error')).toEqual([]);
    // A steady flood: 4 per second in the long run.
    phones[2]!.inbox = [];
    run(10_000, () => phones[0]!.move());
    expect(phones[2]!.heard().length).toBeLessThanOrEqual(42);
  });

  it('refuses broken and oversized batches', () => {
    const { phones, run, clock } = setup();
    const many = Array.from({ length: 300 }, (_, i) => [i, 0, 0, 0, null]);
    for (const extra of [{ s: many }, { s: [] }, { compass: 'x' }, { t0: 'now' }]) phones[0]!.send({ t: 'motion', ...batch(clock.now), ...extra });
    expect(phones[0]!.all('error').map((e) => e.code)).toEqual(['BAD_REQUEST', 'BAD_REQUEST', 'BAD_REQUEST', 'BAD_REQUEST']);
    run(1000);
    expect(phones[1]!.heard()).toEqual([]);
  });

  it('drops batches whose clock is wrong', () => {
    const { phones, run, clock } = setup();
    for (const t0 of [clock.now - MOTION_MAX_AGE_MS - 1, clock.now + MOTION_MAX_AHEAD_MS + 1, 0]) phones[0]!.move({ t0 });
    phones[0]!.move({ t0: clock.now - MOTION_MAX_AGE_MS });
    run(1000);
    expect(phones[1]!.heard()).toEqual([phones[0]!.id]);
  });

  it('skips a slow reader without queueing, but still sends it everything else', () => {
    const { phones, run, host } = setup();
    phones[1]!.backlog = MOTION_MAX_BACKLOG_BYTES + 1;
    run(1000, () => phones[0]!.move());
    expect(phones[1]!.heard()).toEqual([]);
    expect(phones[2]!.heard().length).toBeGreaterThan(0);
    host.send({ t: 'end' });
    expect(phones[1]!.all('room').at(-1)?.room.phase).toBe('ended');
    // Reads again: only new batches.
    phones[1]!.backlog = 0;
    host.send({ t: 'lobby' });
    host.send({ t: 'start' });
    run(1000);
    expect(phones[1]!.heard()).toEqual([]);
  });

  it('forgets the waiting batches of a player who leaves, is lost or comes back', () => {
    const { phones, run, connect, code, rooms } = setup();
    const [a, b, c] = phones as [Phone, Phone, Phone];
    b.move();
    b.send({ t: 'leave' });
    b.move(); // on its way when the player left
    c.move();
    c.drop();
    run(500);
    expect(a.heard()).toEqual([]);
    expect(b.all('error')).toEqual([]);
    // Comes back on a new connection: receives and sends again.
    const c2 = connect().enter({ t: 'resume', v: PROTOCOL_VERSION, code, playerId: c.id, token: c.token });
    a.move();
    c2.move();
    run(500);
    expect(c2.heard()).toEqual([a.id]);
    expect(a.heard()).toEqual([c.id]);
    expect(c.heard()).toEqual([]);
    // Never comes back.
    c2.move();
    c2.drop();
    expect(() => run(RECONNECT_GRACE_MS + 1000)).not.toThrow();
    expect(rooms.getRoom(code)?.phase).toBe('ended');
  });

  it('keeps room in the message limit for a player who fires, pings and moves', () => {
    const { phones, run, clock } = setup();
    run(COUNTDOWN_MS + SERVER_TICK_MS);
    let seq = 0;
    let n = 0;
    run(30_000, () => {
      phones[0]!.send({ t: 'shot', seq: ++seq, weapon: 'rifle', hit: null });
      if (n % 5 === 0) phones[0]!.move();
      if (n % 5 === 2) phones[0]!.move();
      if (n++ % 20 === 0) phones[0]!.send({ t: 'ping', id: n, clientTime: clock.now });
    });
    expect(phones[0]!.all('error')).toEqual([]);
  });
});

describe('older clients', () => {
  it('never receive movement, but play in public rooms and can be the host', () => {
    const { phones, run, room, state } = setup({ versions: [2, PROTOCOL_VERSION, 1] });
    run(COUNTDOWN_MS + 1000, () => phones[1]!.move());
    expect(room.phase).toBe('playing');
    expect(room.settings.place).toBe('public');
    expect(phones[0]!.all('motions')).toEqual([]);
    expect(phones[2]!.all('motions')).toEqual([]);
    expect(phones.map(state)).toEqual(['none', 'ok', 'none']);
  });

  it('settings and ready work without the new fields; the new ones are checked', () => {
    const { host, phones, room, state } = setup({ start: false });
    host.send({ t: 'settings', settings: { killLimit: 5 } });
    phones[1]!.send({ t: 'ready', ready: true });
    expect(room.settings).toMatchObject({ killLimit: 5, place: 'public' });
    expect(room.player(phones[1]!.id)).toMatchObject({ ready: true, motion: 'none' });
    phones[1]!.send({ t: 'settings', settings: { place: 'private' } });
    host.send({ t: 'settings', settings: { place: 'park' } });
    phones[1]!.send({ t: 'ready', ready: true, motion: 'ok' });
    expect(phones[1]!.all('error').map((e) => e.code)).toEqual(['NOT_HOST', 'BAD_REQUEST']);
    expect(host.all('error').map((e) => e.code)).toEqual(['BAD_REQUEST']);
    expect(room.settings.place).toBe('public');
    expect(state(phones[1]!)).toBe('none');
  });

  it('a player who comes back with an older client has no movement any more', () => {
    const { phones, connect, code, state } = setup({ start: false });
    const p = phones[1]!;
    p.send({ t: 'ready', ready: true, motion: true });
    expect(state(p)).toBe('ok');
    p.drop();
    connect().enter({ t: 'resume', v: 2, code, playerId: p.id, token: p.token });
    expect(state(p)).toBe('none');
  });
});

describe('PlayerState.motion', () => {
  it('is told in the lobby with `ready`, and tells the others at once', () => {
    const { phones, host, state } = setup({ start: false });
    phones[1]!.send({ t: 'ready', ready: true, motion: true });
    expect(host.all('room')).toHaveLength(1);
    expect(host.all('room')[0]!.room.players[1]).toMatchObject({ ready: true, motion: 'ok' });
    phones[1]!.send({ t: 'ready', ready: false }); // says nothing about movement
    expect(state(phones[1]!)).toBe('ok');
  });

  it('follows the batches during a public match: up after a few, down after a silence', () => {
    const { phones, run, state } = setup({ start: false });
    const [a, b] = phones as [Phone, Phone];
    b.send({ t: 'ready', ready: true, motion: true });
    a.send({ t: 'start' });
    a.move();
    run(500);
    expect(state(a)).toBe('none'); // one batch is not enough
    run(1000, () => a.move());
    expect(state(a)).toBe('ok');
    expect(state(b)).toBe('ok'); // promised, not heard yet
    run(MOTION_SILENT_MS, () => a.move());
    expect(state(a)).toBe('ok');
    expect(state(b)).toBe('none');
    // Kept after the match.
    a.send({ t: 'end' });
    run(MOTION_SILENT_MS * 2);
    expect(state(a)).toBe('ok');
  });

  it('cannot be used to flood the room with snapshots', () => {
    const { phones, run, host } = setup({ start: false });
    let on = false;
    run(30_000, () => phones[1]!.send({ t: 'ready', ready: false, motion: (on = !on) }));
    const rooms = host.all('room');
    let changes = 0;
    for (let i = 1; i < rooms.length; i++) if (rooms[i]!.room.players[1]!.motion !== rooms[i - 1]!.room.players[1]!.motion) changes++;
    expect(changes).toBeLessThanOrEqual(30_000 / MOTION_STATE_INTERVAL_MS);
    expect(rooms.length).toBeLessThanOrEqual(30_000 / MOTION_STATE_INTERVAL_MS + 1);
  });

  it('applies a change that came too early later on', () => {
    const { phones, run, host, state } = setup({ start: false });
    phones[1]!.send({ t: 'ready', ready: true, motion: true });
    phones[1]!.send({ t: 'ready', ready: true, motion: false });
    expect(state(phones[1]!)).toBe('ok');
    run(MOTION_STATE_INTERVAL_MS + 1500);
    expect(state(phones[1]!)).toBe('none');
    expect(host.all('room').at(-1)!.room.players[1]!.motion).toBe('none');
  });
});

describe('over real sockets', () => {
  const servers: GameServer[] = [];
  const clients: WsTestClient[] = [];
  afterEach(async () => {
    for (const c of clients.splice(0)) c.ws.terminate();
    await Promise.all(servers.splice(0).map((x) => x.close()));
  });

  it('relays, cuts off an oversized frame, and does not queue for a client that stops reading', async () => {
    const clock = fakeClock();
    const server = createGameServer({ clock: clock.fn, tickMs: 0, keepaliveMs: 0, logger: quietLogger });
    servers.push(server);
    const connected = vi.spyOn(server.rooms, 'connect');
    const { port } = await server.listen(0, '127.0.0.1');
    const connect = async (): Promise<WsTestClient> => {
      const c = await WsTestClient.connect(`ws://127.0.0.1:${port}/ws`);
      clients.push(c);
      return c;
    };
    const a = await connect();
    a.send({ t: 'create', v: PROTOCOL_VERSION, name: 'A' });
    const { room, playerId } = await a.next('welcome');
    const b = await connect();
    b.send({ t: 'join', v: PROTOCOL_VERSION, code: room.code, name: 'B' });
    await b.next('welcome');
    a.send({ t: 'settings', settings: { place: 'public' } });
    a.send({ t: 'start' });
    await b.next('room', (m) => m.room.phase === 'countdown');

    const step = async (): Promise<void> => {
      a.send({ t: 'motion', ...batch(clock.now) });
      a.send({ t: 'ping', id: clock.now, clientTime: 0 });
      await a.next('pong', (m) => m.id === clock.now); // the batch has arrived
      clock.advance(MOTION_BATCH_MS + 1);
      server.rooms.tick();
    };
    await step();
    expect((await b.next('motions')).from).toMatchObject([{ id: playerId, s }]);

    // B stops reading: the first big message fills the socket buffers.
    b.ws.pause();
    const transport = connected.mock.calls[1]![0];
    transport.send(JSON.stringify({ t: 'filler', x: 'x'.repeat(32 * 1024 * 1024) }));
    const before = transport.backlog ?? 0;
    expect(before).toBeGreaterThan(MOTION_MAX_BACKLOG_BYTES);
    const send = vi.spyOn(transport, 'send');
    await step();
    await step();
    expect(send).not.toHaveBeenCalled();
    expect(transport.backlog).toBeLessThanOrEqual(before);

    a.send({ t: 'motion', ...batch(clock.now), x: 'x'.repeat(MAX_MESSAGE_BYTES) });
    expect((await a.closed).code).toBe(1009);
  });
});
