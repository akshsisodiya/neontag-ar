// The real client connection and store against the real server, which restarts during a match (#22).
import { afterEach, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createGameServer, type GameServer } from '../../../server/app';
import { Connection, type SocketLike } from '../net/Connection';
import { leftMessage } from '../ui/errors';
import { RoomStore } from './RoomStore';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

function socket(url: string): SocketLike {
  const ws = new WebSocket(url);
  const s: SocketLike = {
    get readyState() {
      return ws.readyState;
    },
    send: (d) => ws.send(d),
    close: (code, reason) => ws.close(code, reason),
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,
  };
  ws.on('open', () => s.onopen?.());
  ws.on('close', (code) => s.onclose?.({ code, reason: '' }));
  ws.on('message', (d) => s.onmessage?.({ data: String(d) }));
  ws.on('error', () => s.onerror?.());
  return s;
}

function player(port: number) {
  const conn = new Connection(`ws://127.0.0.1:${port}/ws`, { socketFactory: socket, minBackoffMs: 50, maxBackoffMs: 100 });
  const store = new RoomStore(conn, { storage: null });
  const events: string[] = [];
  store.onServerRestart(() => events.push('restart'));
  store.onLeft((r) => events.push(r));
  cleanup.push(() => conn.close());
  conn.connect();
  return { conn, store, events };
}

async function serve(port: number): Promise<{ server: GameServer; port: number }> {
  const server = createGameServer({});
  cleanup.push(() => server.close());
  return { server, port: (await server.listen(port, '127.0.0.1')).port };
}

it('players in a match are told that the server restarts, then that their room has ended, and can play again', async () => {
  const { server, port } = await serve(0);
  const host = player(port);
  host.store.create('Asha');
  await expect.poll(() => host.store.room?.code).toBeTruthy();
  const code = host.store.room!.code;
  const guest = player(port);
  guest.store.join(code, 'Bo');
  await expect.poll(() => host.store.room?.players.length).toBe(2);
  host.conn.send({ t: 'start' });
  await expect.poll(() => guest.store.room?.phase).toBe('countdown');

  await server.close();
  await expect.poll(() => [host.events, guest.events]).toEqual([['restart'], ['restart']]);
  expect(host.conn.status).toBe('reconnecting');
  await serve(port);
  await expect.poll(() => [host.events, guest.events], { timeout: 5000 }).toEqual([['restart', 'restarted'], ['restart', 'restarted']]);
  expect(leftMessage('restarted', code).text).toContain('The server was updated');

  host.store.create('Asha');
  await expect.poll(() => host.store.room?.players.length).toBe(1);
});
