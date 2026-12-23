// The app's own services against the REAL game server (server/), started from the sources of this repository.
// Needs the packages of the repository root (npm ci there).

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';

jest.mock('../modules/neontag-native/src', () => jest.requireActual('./helpers/nativeModules'));

import { AppController } from '../src/app/controller';
import { createServices, storeServer, type Services } from '../src/app/services';
import { DESCRIPTOR_LENGTH } from '../src/logic';
import { createStorage } from '../src/platform/storage';
import { NeonTagStorage } from './helpers/nativeModules';

const ROOT = path.join(__dirname, '../..');
const TSX = path.join(ROOT, 'node_modules/tsx/dist/cli.mjs');

let server: ChildProcess;
let output = '';
let address = '';
const open: Array<{ dispose(): void }> = [];

async function until(what: string, ok: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}\n${output}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

function startApp(): { app: AppController; services: Services } {
  const services = createServices();
  open.push(services);
  const app = new AppController(services);
  open.push(app);
  services.conn.connect();
  return { app, services };
}

beforeAll(async () => {
  if (!existsSync(TSX)) throw new Error('Run npm ci in the repository root first: this test starts the game server.');
  const port = await freePort();
  address = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [TSX, 'server/index.ts', '--http', '--no-qr', '--host', '127.0.0.1', '--port', String(port)], { cwd: ROOT });
  const log = (d: Buffer): void => void (output += d.toString());
  server.stdout?.on('data', log);
  server.stderr?.on('data', log);
  let healthy = false;
  const probe = setInterval(() => {
    fetch(`${address}/healthz`).then(
      (r) => (healthy = r.ok),
      () => undefined,
    );
  }, 100);
  await until('server start', () => healthy, 30_000).finally(() => clearInterval(probe));
}, 40_000);

afterAll(async () => {
  for (const s of open) s.dispose();
  if (server?.exitCode === null) {
    const gone = new Promise((r) => server.once('exit', r));
    server.kill();
    await gone;
  }
});

it('creates, joins, gets ready, resumes after a relaunch, and follows a match without disturbing it', async () => {
  NeonTagStorage.clear();
  storeServer(createStorage(NeonTagStorage), address);
  const host = startApp();
  host.app.saveName('Asha');
  host.app.create();
  await until('room created', () => host.app.route.name === 'lobby');
  const code = host.services.store.room?.code ?? '';
  const hostSession = NeonTagStorage.getItem('neontag.session.last');
  expect(hostSession).toContain(code);

  // A second phone: its own storage.
  NeonTagStorage.clear();
  storeServer(createStorage(NeonTagStorage), address);
  const guest = startApp();
  guest.app.saveName('Bo');
  guest.app.setJoinCode(code.toLowerCase());
  guest.app.join();
  await until('joined', () => guest.app.route.name === 'lobby');
  const guestId = guest.services.store.myId;
  guest.app.send({ t: 'ready', ready: true });
  await until('host sees the guest ready', () => host.services.store.player(guestId ?? '')?.ready === true);
  const signature = new Array<number>(DESCRIPTOR_LENGTH).fill(0);
  signature[0] = 1;
  signature[28] = 1;
  expect(guest.app.saveOutfit({ signature, swatch: '#aabbcc', quality: 1, samples: 12 })).toBe(true);
  await until('outfit shared', () => host.services.store.player(guestId ?? '')?.swatch === '#aabbcc');

  // The guest's app is closed and started again: same player, same room, without a tap.
  guest.services.store.stampSession();
  guest.app.dispose();
  guest.services.dispose();
  await until('guest offline', () => host.services.store.player(guestId ?? '')?.connected === false);
  const again = startApp();
  await until('resumed', () => again.app.route.name === 'lobby');
  expect(again.services.store.myId).toBe(guestId);
  expect(again.app.toast?.text).toBe(`Back in room ${code}`);
  await until('guest online', () => host.services.store.player(guestId ?? '')?.connected === true);

  host.app.send({ t: 'settings', settings: { durationSec: 120 } });
  host.app.send({ t: 'start' });
  await until('match runs', () => host.services.store.room?.phase === 'playing' && again.services.store.room?.phase === 'playing');
  expect([host.app.route.name, again.app.route.name]).toEqual(['match', 'match']);
  expect(host.services.store.room?.players.map((p) => [p.connected, p.shots])).toEqual([[true, 0], [true, 0]]);

  again.app.askLeave();
  again.app.confirmDialog();
  expect(again.app.route.name).toBe('home');
  await until('match ends without opponents', () => host.services.store.room?.phase === 'ended');
  host.app.send({ t: 'lobby' });
  await until('host back in the lobby', () => host.app.route.name === 'lobby');
}, 40_000);
