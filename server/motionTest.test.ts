import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  MT_CLOSE_ENDED, MT_CLOSE_REFUSED, MT_CLOSE_REPLACED, MT_HOST_GRACE_MS, MT_IDLE_MS, MT_MAX_PHONES, MT_MSG_BURST, MT_SESSION_MAX_MS,
  type MtServerMessage, type WireSample,
} from '../shared/motionTest';
import { createGameServer, type GameServer } from './app';
import { MotionRelay, createMotionTest, parseRelayMessage, type RelayClient, type RelayOptions } from './motionTest';
import { fakeClock, quietLogger, rawRequest, WsTestClient } from './test/helpers';

type Out<T extends MtServerMessage['t']> = Extract<MtServerMessage, { t: T }>;

interface Fake {
  client: RelayClient;
  out: MtServerMessage[];
  closed: number | null;
  backlog: number;
  send(m: unknown): void;
  last<T extends MtServerMessage['t']>(t: T): Out<T>;
}

function setup(opts: RelayOptions = {}) {
  const clock = fakeClock(1_800_000_000_000);
  const relay = new MotionRelay({ clock: clock.fn, ...opts });
  const connect = (): Fake => {
    const f = { out: [] as MtServerMessage[], closed: null, backlog: 0 } as unknown as Fake;
    f.client = relay.connect({
      send: (d) => f.out.push(JSON.parse(d) as MtServerMessage),
      close: (code) => {
        f.closed = code;
        relay.disconnect(f.client);
      },
      get backlog() {
        return f.backlog;
      },
    });
    f.send = (m) => relay.message(f.client, typeof m === 'string' ? m : JSON.stringify(m));
    f.last = (t) => {
      const m = [...f.out].reverse().find((x) => x.t === t);
      if (!m) throw new Error(`no ${t} in ${JSON.stringify(f.out)}`);
      return m as Out<typeof t>;
    };
    return f;
  };
  const film = connect();
  film.send({ t: 'host' });
  const code = film.last('hosting').code;
  const join = (extra: object = {}): Fake => {
    const p = connect();
    p.send({ t: 'join', code, ...extra });
    return p;
  };
  return { clock, relay, connect, film, code, join };
}

const s: WireSample[] = [[0, 100, -20, 3, 900], [60, 110, -22, 3, null]];
const motion = (t0: number, extra: object = {}): object => ({ t: 'motion', t0, s, compass: 'absolute', clockErr: 12, screen: 90, ...extra });

describe('parseRelayMessage', () => {
  it('returns a clean copy without unknown fields', () => {
    expect(parseRelayMessage(JSON.stringify(motion(5, { photo: 'x' })))).toEqual(motion(5));
    expect(parseRelayMessage('{"t":"host","extra":1}')).toEqual({ t: 'host' });
  });

  it.each([
    ['not JSON', '{'], ['a list', '[]'], ['null', 'null'], ['an unknown type', '{"t":"hit"}'],
    ['no samples', motion(1, { s: [] })], ['too many samples', motion(1, { s: Array.from({ length: 13 }, (_, i) => [i, 0, 0, 0, null]) })],
    ['times that do not grow', motion(1, { s: [[5, 0, 0, 0, null], [5, 0, 0, 0, null]] })],
    ['fractions', motion(1, { s: [[0, 1.5, 0, 0, null]] })], ['a tilt over 90 degrees', motion(1, { s: [[0, 0, 901, 0, null]] })],
    ['text as a number', motion(1, { s: [[0, '1', 0, 0, null]] })], ['an unknown compass', motion(1, { compass: 'gps' })],
    ['a wrong time', motion(-1)], ['a long name', { t: 'join', code: 'ABCDEF', name: 'x'.repeat(300) }],
    ['markup as a device', { t: 'join', code: 'ABCDEF', device: '<b>x</b>' }],
  ])('refuses %s', (_n, m) => {
    expect(parseRelayMessage(typeof m === 'string' ? m : JSON.stringify(m))).toBeNull();
  });
});

describe('MotionRelay', () => {
  it('passes movement from a player phone to its filming phone only', () => {
    const t = setup();
    const a = t.join(), b = t.join({ name: '  Kim <b> ', device: 'iOS 18, Safari 18' });
    const other = t.connect();
    other.send({ t: 'host' });
    expect(a.last('joined')).toMatchObject({ slot: 0, name: 'Player A' });
    expect(b.last('joined').slot).toBe(1);
    expect(t.film.last('phones').phones.map((p) => p.online)).toEqual([true, true]);
    expect(t.film.last('phones').phones[1].device).toBe('iOS 18, Safari 18');
    b.send(motion(t.clock.now));
    expect(t.film.last('motion')).toEqual({ ...motion(t.clock.now), slot: 1 });
    expect(a.out.some((m) => m.t === 'motion')).toBe(false);
    expect(other.out.some((m) => m.t === 'motion')).toBe(false);
  });

  it('answers pings with its clock', () => {
    const t = setup();
    t.film.send({ t: 'ping', id: 3, clientTime: 42 });
    expect(t.film.last('pong')).toEqual({ t: 'pong', id: 3, clientTime: 42, serverTime: t.clock.now });
  });

  it('gives a phone its place back with its key and nobody else', () => {
    const t = setup();
    const a = t.join(), b = t.join();
    a.send(motion(t.clock.now));
    b.send(motion(t.clock.now));
    const { key } = a.last('joined');
    const again = t.join({ key });
    expect(again.last('joined').slot).toBe(0);
    expect(a.closed).toBe(MT_CLOSE_REPLACED);
    expect(t.join({ key: 'wrong' }).last('joined').slot).toBe(2);
    t.relay.disconnect(again.client);
    // The place of a lost phone is not given away.
    expect(t.film.last('phones').phones.map((p) => p.online)).toEqual([false, true, true]);
    expect(t.join().last('joined').slot).toBe(3);
  });

  it('uses a place again that was left without sending anything', () => {
    const t = setup();
    const a = t.join({ name: 'Kim' });
    a.send(motion(t.clock.now));
    for (let i = 0; i < 10; i++) {
      const p = t.join();
      expect(p.last('joined').slot).toBe(1);
      t.relay.disconnect(p.client);
    }
    t.relay.disconnect(a.client);
    expect([t.join(), t.join()].map((p) => p.last('joined').slot)).toEqual([1, 2]);
    expect(t.film.last('phones').phones[0].name).toBe('Kim');
  });

  it('lets the filming phone come back, and ends the test when it does not', () => {
    const t = setup();
    const { key } = t.film.last('hosting');
    const a = t.join();
    t.relay.disconnect(t.film.client);
    expect(a.last('state').host).toBe(false);
    a.send(motion(t.clock.now)); // nowhere to go
    const thief = t.connect();
    thief.send({ t: 'host', code: t.code, key: 'x' });
    expect(thief.closed).toBe(MT_CLOSE_REFUSED);
    const back = t.connect();
    back.send({ t: 'host', code: t.code, key });
    expect(back.last('hosting').phones).toHaveLength(1);
    expect(a.last('state').host).toBe(true);
    t.relay.disconnect(back.client);
    t.clock.advance(MT_HOST_GRACE_MS + 1);
    t.relay.sweep();
    expect(a.closed).toBe(MT_CLOSE_ENDED);
    expect(t.relay.stats()).toEqual({ sessions: 0, connections: 0 });
  });

  it('tells the phones when they are recorded', () => {
    const t = setup();
    const a = t.join();
    a.send({ t: 'rec', on: true }); // not theirs to say
    expect(a.last('state').recording).toBe(false);
    t.film.send({ t: 'rec', on: true });
    expect(a.last('state').recording).toBe(true);
    t.relay.disconnect(t.film.client);
    expect(a.last('state')).toMatchObject({ host: false, recording: false });
  });

  it('limits phones, tests, wrong codes, idle sockets and the length of a test', () => {
    const t = setup({ maxSessions: 2 });
    for (let i = 0; i < MT_MAX_PHONES; i++) t.join();
    expect(t.join().closed).toBe(MT_CLOSE_REFUSED);
    t.connect().send({ t: 'host' });
    const third = t.connect();
    third.send({ t: 'host' });
    expect(third.last('error').code).toBe('BUSY');
    const codes = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const w = t.connect();
      w.send({ t: 'join', code: 'ZZZZZZ' });
      codes.add(w.last('error').code);
    }
    expect([...codes]).toEqual(['NOT_FOUND', 'BUSY']);
    const idle = t.connect();
    t.clock.advance(MT_IDLE_MS + 1);
    t.relay.sweep();
    expect(idle.closed).toBe(MT_CLOSE_REFUSED);
    t.clock.advance(MT_SESSION_MAX_MS);
    t.relay.sweep();
    expect(t.relay.stats().sessions).toBe(0);
  });

  it('drops a burst, and cuts off a flood and nonsense', () => {
    const t = setup();
    const a = t.join();
    for (let i = 0; i < MT_MSG_BURST + 50; i++) a.send(motion(t.clock.now + i));
    const got = t.film.out.filter((m) => m.t === 'motion').length;
    expect(got).toBeLessThanOrEqual(MT_MSG_BURST);
    expect(a.closed).toBeNull();
    for (let i = 0; i < 600; i++) a.send(motion(t.clock.now));
    expect(a.closed).toBe(MT_CLOSE_REFUSED);
    const b = t.join();
    b.send('{"t":"motion"}');
    expect(b.closed).toBe(MT_CLOSE_REFUSED);
    const c = t.join();
    t.relay.message(c.client, null);
    expect(c.closed).toBe(MT_CLOSE_REFUSED);
  });

  it('does not queue for a slow filming phone and drops impossible times', () => {
    const t = setup();
    const a = t.join();
    t.film.backlog = 1e6;
    a.send(motion(t.clock.now));
    t.film.backlog = 0;
    a.send(motion(t.clock.now - 5 * 60_000));
    expect(t.film.out.some((m) => m.t === 'motion')).toBe(false);
  });

  it('ends for everybody when the filming phone says goodbye', () => {
    const t = setup();
    const a = t.join();
    t.film.send({ t: 'bye' });
    expect(a.closed).toBe(MT_CLOSE_ENDED);
    expect(t.relay.stats()).toEqual({ sessions: 0, connections: 0 });
  });
});

describe('on the real server', () => {
  const servers: GameServer[] = [];
  const clients: WsTestClient[] = [];
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()));
    await Promise.all(servers.splice(0).map((x) => x.close()));
    vi.restoreAllMocks();
  });
  type Any = { t: string } & Record<string, unknown>;
  const next = async (c: WsTestClient, t: string): Promise<Any> => (await c.next(t as 'error')) as unknown as Any;

  it('relays over its own path, apart from the game, without writing anything to the log', async () => {
    const lines: string[] = [];
    const log = (m: unknown): void => void lines.push(String(m));
    const con = (['log', 'warn', 'error', 'info'] as const).map((k) => vi.spyOn(console, k));
    const server = createGameServer({ tickMs: 0, keepaliveMs: 0, logger: { info: log, warn: log, error: log } });
    servers.push(server);
    const { port } = await server.listen(0, '127.0.0.1');
    lines.length = 0;
    const open = async (path: string): Promise<WsTestClient> => {
      const c = await WsTestClient.connect(`ws://127.0.0.1:${port}${path}`);
      clients.push(c);
      return c;
    };
    const film = await open('/motion-test/ws'), phone = await open('/motion-test/ws');
    film.send({ t: 'host' });
    const { code } = await next(film, 'hosting');
    phone.send({ t: 'join', code: String(code).toLowerCase(), name: 'Secretname' });
    await next(phone, 'joined');
    const m = motion(Date.now());
    phone.send(m);
    expect(await next(film, 'motion')).toEqual({ ...m, slot: 0 });
    // A code of the test is no game room, and the game's messages mean nothing here.
    const game = await open('/ws');
    game.send({ t: 'join', v: 1, code, name: 'X' });
    await next(game, 'error');
    expect(server.rooms.stats().rooms).toBe(0);
    const big = await open('/motion-test/ws');
    big.sendRaw('x'.repeat(5000));
    expect((await big.closed).code).toBe(1009);
    expect(lines).toEqual([]);
    for (const c of con) expect(c).not.toHaveBeenCalled();
  });

  const start = async (opts: Parameters<typeof createGameServer>[0]): Promise<{ url: string }> => {
    const server = createGameServer({ tickMs: 0, keepaliveMs: 0, logger: quietLogger, ...opts });
    servers.push(server);
    const { port } = await server.listen(0, '127.0.0.1');
    return { url: `ws://127.0.0.1:${port}/motion-test/ws` };
  };

  it('ends idle sockets and old tests by itself', async () => {
    const clock = fakeClock();
    const { url } = await start({ clock: clock.fn, motionTest: { sweepMs: 20 } });
    const film = await WsTestClient.connect(url), idle = await WsTestClient.connect(url);
    clients.push(film, idle);
    film.send({ t: 'host' });
    await next(film, 'hosting');
    clock.advance(MT_IDLE_MS + 1);
    expect((await idle.closed).code).toBe(MT_CLOSE_REFUSED);
    clock.advance(MT_SESSION_MAX_MS);
    expect((await film.closed).code).toBe(MT_CLOSE_ENDED);
  });

  it('refuses one connection too many', async () => {
    const { url } = await start({ motionTest: { maxConnections: 2 } });
    clients.push(await WsTestClient.connect(url), await WsTestClient.connect(url));
    await expect(WsTestClient.connect(url)).rejects.toThrow('503');
    await clients[0].close();
    await vi.waitFor(async () => clients.push(await WsTestClient.connect(url)));
  });

  it('cuts off a dead socket, not a living one', async () => {
    const { url } = await start({ keepaliveMs: 60 });
    const good = await WsTestClient.connect(url), dead = await WsTestClient.connect(url, { autoPong: false });
    clients.push(good, dead);
    expect((await dead.closed).code).toBe(1006);
    expect(good.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('cuts off a client that does not read its answers', async () => {
    // The clock runs a second per question, so the rate limit does not step in.
    let now = Date.now();
    const relay = createMotionTest({ clock: () => (now += 1000), keepaliveMs: 0 });
    const http = createServer().on('upgrade', (req, socket, head) => relay.upgrade(req, socket, head));
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const c = await WsTestClient.connect(`ws://127.0.0.1:${(http.address() as AddressInfo).port}`);
    c.ws.pause();
    const ping = JSON.stringify({ t: 'ping', id: 1, clientTime: 1.2345678901234567e-300 });
    // The kernel holds some megabytes before the server's own memory fills.
    for (let i = 0; i < 400 && c.ws.readyState === WebSocket.OPEN; i++) {
      for (let k = 0; k < 1000; k++) c.ws.send(ping);
      await new Promise((r) => setTimeout(r, 5));
      if (relay.relay.stats().connections === 0) break;
    }
    expect(relay.relay.stats().connections).toBe(0);
    c.ws.terminate();
    relay.close(true);
    http.close();
  }, 60_000);

  it('asks for a WebSocket on plain requests and says goodbye on shutdown', async () => {
    const server = createGameServer({ tickMs: 0, keepaliveMs: 0, logger: quietLogger });
    const { port } = await server.listen(0, '127.0.0.1');
    expect((await rawRequest(port, '/motion-test/ws')).status).toBe(426);
    const c = await WsTestClient.connect(`ws://127.0.0.1:${port}/motion-test/ws`);
    c.send({ t: 'host' });
    await next(c, 'hosting');
    await server.close();
    expect((await c.closed).code).toBeGreaterThan(1000);
  });
});
