// Integration tests: the real HTTP + WebSocket server in-process on a random port, driven by `ws`
// clients. A fake clock replaces real waiting (countdown, respawn, grace periods); the room loop is
// ticked by hand unless a test checks the automatic loop.

import { afterEach, describe, expect, it } from 'vitest';
import {
  CLOSE_SERVER_RESTART,
  COUNTDOWN_MS,
  MAX_MESSAGE_BYTES,
  MSG_BURST,
  PROTOCOL_VERSION,
  RECONNECT_GRACE_MS,
  SPAWN_PROTECTION_MS,
  WEAPONS,
} from '../shared/constants';
import { createGameServer, type GameServer, type GameServerOptions } from './app';
import { fakeClock, quietLogger, rawRequest, WsTestClient } from './test/helpers';

const v = PROTOCOL_VERSION;
const servers: GameServer[] = [];
const clients: WsTestClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function start(opts: GameServerOptions = {}) {
  const clock = fakeClock();
  const server = createGameServer({ clock: clock.fn, tickMs: 0, keepaliveMs: 0, logger: quietLogger, ...opts });
  servers.push(server);
  const { port } = await server.listen(0, '127.0.0.1');
  const url = `ws://127.0.0.1:${port}/ws`;
  const connect = async (o?: Parameters<typeof WsTestClient.connect>[1]) => {
    const c = await WsTestClient.connect(url, o);
    clients.push(c);
    return c;
  };
  return { server, clock, port, url, connect };
}

/** Host creates a room and a guest joins it. */
async function hostAndGuest(env: Awaited<ReturnType<typeof start>>) {
  const host = await env.connect();
  host.send({ t: 'create', v, name: 'Hosty' });
  const hw = await host.next('welcome');
  const guest = await env.connect();
  guest.send({ t: 'join', v, code: hw.room.code.toLowerCase(), name: 'Guesty' });
  const gw = await guest.next('welcome');
  await host.next('room', (m) => m.room.players.length === 2);
  return { host, guest, code: hw.room.code, hostId: hw.playerId, guestId: gw.playerId, guestToken: gw.token, hostToken: hw.token };
}

describe('game server: WebSocket protocol', () => {
  it('plays a full match: create, join, ready, settings, countdown, hits, kill, respawn, kill limit, lobby', async () => {
    const env = await start();
    const { host, guest, code, hostId, guestId } = await hostAndGuest(env);
    expect(code).toMatch(/^[A-Z2-9]{4}$/);

    guest.send({ t: 'ready', ready: true });
    const readyRoom = await host.next('room', (m) => m.room.players[1]?.ready === true);
    expect(readyRoom.room.players.map((p) => p.name)).toEqual(['Hosty', 'Guesty']);

    host.send({ t: 'settings', settings: { killLimit: 5, respawnSec: 3 } });
    await guest.next('room', (m) => m.room.settings.killLimit === 5);
    host.drain();
    guest.drain();

    host.send({ t: 'start' });
    const countdown = await guest.next('room', (m) => m.room.phase === 'countdown');
    expect(countdown.room.phaseEndsAt).toBe(env.clock.now + COUNTDOWN_MS);
    await host.next('room', (m) => m.room.phase === 'countdown');

    env.clock.advance(COUNTDOWN_MS);
    env.server.rooms.tick();
    const playing = await host.next('room', (m) => m.room.phase === 'playing');
    expect(playing.room.phaseEndsAt).toBe(env.clock.now + 300_000);
    await guest.next('room', (m) => m.room.phase === 'playing');

    // Guest hits the host in the torso: everyone sees the shot event.
    guest.send({ t: 'shot', seq: 1, weapon: 'blaster', hit: { targetId: hostId, zone: 'torso', anchor: { u: 0.1, v: 0.6 } } });
    for (const c of [host, guest]) {
      const shot = await c.next('shot');
      expect(shot).toEqual({
        t: 'shot',
        shooterId: guestId,
        weapon: 'blaster',
        seq: 1,
        at: env.clock.now,
        hit: { targetId: hostId, zone: 'torso', damage: WEAPONS.blaster.damage.torso, health: 80, killed: false, anchor: { u: 0.1, v: 0.6 } },
        blocked: null,
      });
    }

    // The host misses once, then kills the guest with a rail head shot.
    host.send({ t: 'shot', seq: 1, weapon: 'rifle', hit: null });
    expect((await guest.next('shot')).hit).toBeNull();
    env.clock.advance(1000);
    host.send({ t: 'shot', seq: 2, weapon: 'rail', hit: { targetId: guestId, zone: 'head', anchor: null } });
    const kill = await guest.next('shot', (m) => m.seq === 2);
    expect(kill.hit).toMatchObject({ targetId: guestId, damage: 100, health: 0, killed: true });
    const afterKill = await guest.next('room', (m) => m.room.players[1]?.alive === false);
    expect(afterKill.room.players[1]).toMatchObject({ deaths: 1, respawnAt: env.clock.now + 3000 });
    expect(afterKill.room.players[0]).toMatchObject({ kills: 1, shots: 2, hits: 1, headshots: 1 });

    // A dead guest cannot shoot; shots at the dead guest are blocked.
    env.clock.advance(500);
    host.send({ t: 'shot', seq: 3, weapon: 'blaster', hit: { targetId: guestId, zone: 'torso', anchor: null } });
    expect((await guest.next('shot', (m) => m.seq === 3)).blocked).toEqual({ targetId: guestId, reason: 'dead', anchor: null });

    // Respawn with spawn protection.
    env.clock.advance(2500);
    env.server.rooms.tick();
    const respawn = await host.next('respawn');
    expect(respawn).toEqual({ t: 'respawn', playerId: guestId, health: 100, protectedUntil: env.clock.now + SPAWN_PROTECTION_MS, at: env.clock.now });
    await host.next('room', (m) => m.room.players[1]?.alive === true);
    env.clock.advance(200);
    host.send({ t: 'shot', seq: 4, weapon: 'blaster', hit: { targetId: guestId, zone: 'head', anchor: null } });
    expect((await host.next('shot', (m) => m.seq === 4)).blocked?.reason).toBe('protected');

    // Four more kills reach the kill limit.
    for (let k = 0; k < 4; k++) {
      env.clock.advance(3000 + SPAWN_PROTECTION_MS);
      env.server.rooms.tick();
      env.clock.advance(SPAWN_PROTECTION_MS);
      env.server.rooms.tick();
      host.send({ t: 'shot', seq: 10 + k, weapon: 'rail', hit: { targetId: guestId, zone: 'head', anchor: null } });
      await host.next('shot', (m) => m.seq === 10 + k && m.hit?.killed === true);
    }
    const ended = await guest.next('room', (m) => m.room.phase === 'ended');
    expect(ended.room.results).toMatchObject({ reason: 'kill_limit', winnerIds: [hostId], winnerTeam: null });
    expect(ended.room.results?.standings.map((s) => [s.playerId, s.kills, s.deaths, s.rank])).toEqual([
      [hostId, 5, 0, 1],
      [guestId, 0, 5, 2],
    ]);

    host.send({ t: 'lobby' });
    const lobby = await guest.next('room', (m) => m.room.phase === 'lobby');
    expect(lobby.room.results?.reason).toBe('kill_limit');
    expect(lobby.room.players.every((p) => !p.ready)).toBe(true);
  });

  it('runs the room loop automatically (countdown ends without manual ticks)', async () => {
    const env = await start({ tickMs: 10 });
    const { host } = await hostAndGuest(env);
    host.send({ t: 'start' });
    await host.next('room', (m) => m.room.phase === 'countdown');
    env.clock.advance(COUNTDOWN_MS);
    const playing = await host.next('room', (m) => m.room.phase === 'playing', 2000);
    expect(playing.room.phase).toBe('playing');
  });

  it('snapshots carry the full room state', async () => {
    const env = await start();
    const { host, guest, code, hostId, guestId } = await hostAndGuest(env);
    guest.send({ t: 'name', name: 'Gus' });
    const { room } = await host.next('room', (m) => m.room.players[1]?.name === 'Gus');
    expect(room).toMatchObject({
      code,
      hostId,
      phase: 'lobby',
      phaseEndsAt: null,
      settings: { mode: 'ffa', durationSec: 300, killLimit: 10, maxHealth: 100, respawnSec: 5, bonuses: true, place: 'private' },
      teamScores: null,
      teamPoints: null,
      results: null,
      serverNow: env.clock.now,
    });
    expect(room.players[1]).toMatchObject({ id: guestId, name: 'Gus', color: '#E2A9C8', team: null, connected: true, health: 100, alive: true });
    expect(Object.keys(room.players[0]!).sort()).toEqual(
      ['id', 'name', 'color', 'team', 'connected', 'ready', 'health', 'alive', 'respawnAt', 'protectedUntil', 'kills', 'motion', 'deaths', 'shots', 'hits', 'headshots', 'signature', 'outfit', 'swatch', 'joinedAt', 'protocol', 'bonusPoints', 'bonusClaims', 'shield', 'special', 'look'].sort(),
    );
    // Tokens are never broadcast.
    expect(JSON.stringify(room)).not.toContain('token');
  });

  it('old and new apps in one room: each scan arrives with what its app knows', async () => {
    const env = await start();
    const { host, guest } = await hostAndGuest(env);
    const signature = new Array<number>(56).fill(0.5);
    const outfit = `1:${'Ab+/'.repeat(24)}`;
    host.send({ t: 'signature', signature, swatch: null, outfit });
    guest.send({ t: 'signature', signature, swatch: null });
    const { room } = await guest.next('room', (m) => m.room.players.every((p) => p.signature !== null));
    expect(room.players.map((p) => [p.signature, p.outfit])).toEqual([[signature, outfit], [signature, null]]);
    host.send({ t: 'signature', signature, swatch: null, outfit: 'x'.repeat(98) } as never);
    expect((await host.next('error')).code).toBe('BAD_REQUEST');
  });

  it('resume after a dropped connection; host migration while away', async () => {
    const env = await start();
    const { host, guest, code, hostId, hostToken, guestId } = await hostAndGuest(env);
    await host.close();
    const migrated = await guest.next('room', (m) => m.room.players[0]?.connected === false);
    expect(migrated.room.hostId).toBe(guestId);

    const back = await env.connect();
    back.send({ t: 'resume', v, code, playerId: hostId, token: hostToken });
    const w = await back.next('welcome');
    expect(w.playerId).toBe(hostId);
    expect(w.room.hostId).toBe(guestId); // host stays with the guest
    const room = await guest.next('room', (m) => m.room.players[0]?.connected === true);
    expect(room.room.players).toHaveLength(2);
  });

  it('resume on a new socket replaces the old one (left{replaced} + close 4000)', async () => {
    const env = await start();
    const { guest, code, guestId, guestToken } = await hostAndGuest(env);
    const second = await env.connect();
    second.send({ t: 'resume', v, code, playerId: guestId, token: guestToken });
    expect((await second.next('welcome')).playerId).toBe(guestId);
    expect((await guest.next('left')).reason).toBe('replaced');
    expect((await guest.closed).code).toBe(4000);
  });

  it('expired sessions and bad tokens get SESSION_EXPIRED', async () => {
    const env = await start();
    const { guest, code, guestId, guestToken } = await hostAndGuest(env);
    await guest.close();
    env.clock.advance(RECONNECT_GRACE_MS);
    env.server.rooms.tick();
    const late = await env.connect();
    late.send({ t: 'resume', v, code, playerId: guestId, token: guestToken });
    expect(await late.nextError()).toBe('SESSION_EXPIRED');
    late.send({ t: 'resume', v, code: 'QQQQ', playerId: 'x', token: 'y' });
    expect(await late.nextError()).toBe('SESSION_EXPIRED');
  });

  it('leave and kick', async () => {
    const env = await start();
    const { host, guest, guestId } = await hostAndGuest(env);
    host.send({ t: 'kick', playerId: guestId });
    expect((await guest.next('left')).reason).toBe('kicked');
    expect((await host.next('room', (m) => m.room.players.length === 1)).room.players[0]?.name).toBe('Hosty');
    host.send({ t: 'leave' });
    expect((await host.next('left')).reason).toBe('left');
    expect(env.server.rooms.roomCount).toBe(0);
    // Both connections stay open and usable.
    guest.send({ t: 'ping', id: 1, clientTime: 5 });
    expect((await guest.next('pong')).id).toBe(1);
  });

  it('error codes are sent to the offending connection only', async () => {
    const env = await start();
    const { host, guest } = await hostAndGuest(env);
    guest.send({ t: 'start' });
    expect(await guest.nextError()).toBe('NOT_HOST');
    guest.send({ t: 'kick', playerId: 'x' });
    expect(await guest.nextError()).toBe('NOT_HOST');
    host.send({ t: 'lobby' });
    expect(await host.nextError()).toBe('INVALID_STATE');
    host.send({ t: 'start' });
    await host.next('room', (m) => m.room.phase === 'countdown');
    guest.send({ t: 'ready', ready: true });
    expect(await guest.nextError()).toBe('INVALID_STATE');
    await host.expectSilence('error');

    const stranger = await env.connect();
    stranger.send({ t: 'join', v, code: 'QQQQ', name: 'x' });
    expect(await stranger.nextError()).toBe('ROOM_NOT_FOUND');
    stranger.send({ t: 'ready', ready: true });
    expect(await stranger.nextError()).toBe('NOT_IN_ROOM');
    stranger.send({ t: 'create', v: v + 1, name: 'x' });
    expect(await stranger.nextError()).toBe('VERSION_MISMATCH');
  });

  it('ROOM_FULL when 8 players are in', async () => {
    const env = await start();
    const { code } = await hostAndGuest(env);
    for (let i = 0; i < 6; i++) {
      const c = await env.connect();
      c.send({ t: 'join', v, code, name: `P${i}` });
      await c.next('welcome');
    }
    const ninth = await env.connect();
    ninth.send({ t: 'join', v, code, name: 'Nine' });
    expect(await ninth.nextError()).toBe('ROOM_FULL');
  });

  it('malformed JSON, unknown types and binary frames -> BAD_REQUEST, connection stays open', async () => {
    const env = await start();
    const c = await env.connect();
    c.sendRaw('{"t":');
    expect(await c.nextError()).toBe('BAD_REQUEST');
    c.sendRaw('[1,2,3]');
    expect(await c.nextError()).toBe('BAD_REQUEST');
    c.send({ t: 'teleport' });
    expect(await c.nextError()).toBe('BAD_REQUEST');
    c.sendRaw(Buffer.from([1, 2, 3]), true);
    expect(await c.nextError()).toBe('BAD_REQUEST');
    c.send({ t: 'ping', id: 9, clientTime: 1 });
    expect((await c.next('pong')).id).toBe(9);
  });

  it('oversized messages close the socket with 1009; the server keeps working', async () => {
    const env = await start();
    const c = await env.connect();
    c.sendRaw(JSON.stringify({ t: 'name', name: 'x'.repeat(MAX_MESSAGE_BYTES) }));
    expect((await c.closed).code).toBe(1009);
    const d = await env.connect();
    d.send({ t: 'ping', id: 1, clientTime: 2 });
    expect((await d.next('pong')).serverTime).toBe(env.clock.now);
  });

  it('rate limits floods: MSG_BURST messages pass, the rest are dropped with RATE_LIMITED', async () => {
    const env = await start(); // the fake clock does not move: no refill
    const c = await env.connect();
    for (let i = 0; i < MSG_BURST + 40; i++) c.send({ t: 'ping', id: i, clientTime: 0 });
    expect(await c.nextError()).toBe('RATE_LIMITED');
    await c.next('pong', (m) => m.id === MSG_BURST - 1);
    const earlier = c.drain('pong').map((m) => (m.t === 'pong' ? m.id : -1));
    expect(earlier).toEqual(Array.from({ length: MSG_BURST - 1 }, (_, i) => i));
    await c.expectSilence('pong'); // nothing beyond the burst gets through
    await c.expectSilence('error'); // and only one notice for the whole flood
  });

  it('ping -> pong with the server time, without a room', async () => {
    const env = await start();
    const c = await env.connect();
    c.send({ t: 'ping', id: 42, clientTime: 1234.5 });
    expect(await c.next('pong')).toEqual({ t: 'pong', id: 42, clientTime: 1234.5, serverTime: env.clock.now });
  });

  it('keepalive terminates clients that stop answering protocol pings', async () => {
    const env = await start({ keepaliveMs: 40 });
    const healthy = await env.connect();
    const silent = await env.connect({ autoPong: false });
    const { code } = await silent.closed;
    expect(code).toBe(1006); // terminated without a close frame
    healthy.send({ t: 'ping', id: 1, clientTime: 0 });
    expect((await healthy.next('pong')).id).toBe(1);
  });

  it('upgrades only on /ws', async () => {
    const env = await start();
    await expect(WsTestClient.connect(`ws://127.0.0.1:${env.port}/other`)).rejects.toThrow(/404/);
  });

  it('close() tells every client that the server restarts', async () => {
    const env = await start();
    const c = await env.connect();
    await env.server.close();
    expect((await c.closed).code).toBe(CLOSE_SERVER_RESTART);
  });
});

describe('game server: client addresses behind a proxy (ADR-0046)', () => {
  const clientAddress = { trust: { kind: 'hops', hops: 1 }, header: null } as const;
  const from = (ip: string) => ({ headers: { 'X-Forwarded-For': ip } });

  it('an address full of idle sockets does not keep a player out of a running match', async () => {
    const env = await start({ clientAddress, tickMs: 10, addressLimits: { maxWaiting: 5 } });
    const A = '198.51.100.7';
    const player = await env.connect(from(A));
    player.send({ t: 'create', v, name: 'Player' });
    const { room, playerId, token } = await player.next('welcome');
    const guest = await env.connect(from('198.51.100.8'));
    guest.send({ t: 'join', v, code: room.code, name: 'Guest' });
    await guest.next('welcome');
    player.send({ t: 'start' });
    await guest.next('room', (m) => m.room.phase === 'countdown');
    env.clock.advance(COUNTDOWN_MS);
    await guest.next('room', (m) => m.room.phase === 'playing');

    const idle: WsTestClient[] = [];
    // The part of the header that a client can invent does not help it.
    for (let i = 0; i < 12; i++) idle.push(await env.connect(from(`9.9.9.${i}, ${A}`)));
    await Promise.all(idle.slice(0, 7).map((c) => c.closed)); // the oldest had to go
    await player.close();
    await guest.next('room', (m) => m.room.players[0]?.connected === false);
    idle.push(await env.connect(from(A))); // takes the free place

    const back = await env.connect(from(A));
    back.send({ t: 'resume', v, code: room.code, playerId, token });
    const welcome = await back.next('welcome');
    expect(welcome.playerId).toBe(playerId);
    expect(welcome.room.phase).toBe('playing');
  });

  it('caps the movement test sockets of one address apart from the game, and frees them', async () => {
    const env = await start({ clientAddress, addressLimits: { maxTestSockets: 1 } });
    const testUrl = env.url.replace('/ws', '/motion-test/ws');
    const open = (ip: string) => WsTestClient.connect(testUrl, from(ip)).then((c) => (clients.push(c), c));
    const first = await open('198.51.100.7');
    await expect(open('198.51.100.7')).rejects.toThrow(/429/);
    await open('198.51.100.8');
    await env.connect(from('198.51.100.7'));
    await first.close();
    await expect.poll(() => open('198.51.100.7').then(() => true, () => false)).toBe(true);
  });

  it('without a usable address nobody is limited', async () => {
    const env = await start({ clientAddress, addressLimits: { maxInRoom: 1, maxWaiting: 1, createBurst: 1 } });
    for (let i = 0; i < 4; i++) {
      const c = await env.connect(i % 2 ? undefined : from('10.0.0.1'));
      c.send({ t: 'create', v, name: 'x' });
      await c.next('welcome');
    }
  });

  it('/healthz?client names the group of the caller, never the address', async () => {
    const env = await start({ clientAddress });
    const ask = async (ip?: string) => {
      const res = await rawRequest(env.port, '/healthz?client', ip === undefined ? {} : from(ip));
      expect(res.body.toString()).not.toContain('198.51');
      return (JSON.parse(res.body.toString()) as { client: { source: string; group: string | null } }).client;
    };
    const a = await ask('198.51.100.7');
    expect(a).toEqual({ source: 'forwarded', group: expect.stringMatching(/^[0-9a-f]{8}$/) });
    expect(await ask('1.2.3.4, 198.51.100.7')).toEqual(a);
    expect((await ask('198.51.100.8')).group).not.toBe(a.group);
    expect(await ask()).toEqual({ source: 'unknown', group: null });
  });
});

describe('game server: HTTP endpoints', () => {
  it('GET /healthz reports rooms, players and uptime', async () => {
    const env = await start();
    await hostAndGuest(env);
    env.clock.advance(5500);
    const res = await rawRequest(env.port, '/healthz');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(res.body.toString())).toEqual({ ok: true, rooms: 1, players: 2, uptimeSec: 5, commit: null });
    const head = await rawRequest(env.port, '/healthz', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.body.length).toBe(0);
    expect((await rawRequest(env.port, '/healthz', { method: 'POST' })).status).toBe(405);
  });

  it('GET /healthz tells the commit it was built from', async () => {
    const commit = '0517f98b934ccab104525ba683de7cf6b3fbc51e';
    const env = await start({ commit });
    expect(JSON.parse((await rawRequest(env.port, '/healthz')).body.toString())).toMatchObject({ ok: true, commit });
  });

  it('plain GET /ws -> 426; no static dir -> 404; security headers everywhere', async () => {
    const env = await start();
    const ws = await rawRequest(env.port, '/ws');
    expect(ws.status).toBe(426);
    const missing = await rawRequest(env.port, '/index.html');
    expect(missing.status).toBe(404);
    for (const r of [ws, missing, await rawRequest(env.port, '/healthz')]) {
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['referrer-policy']).toBe('no-referrer');
      expect(r.headers['permissions-policy']).toBe('camera=(self)');
      expect(r.headers['cross-origin-opener-policy']).toBe('same-origin');
    }
  });
});
