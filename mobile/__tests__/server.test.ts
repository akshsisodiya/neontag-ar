// The app's own services against the REAL game server (server/), started from the sources of this repository.
// Needs the packages of the repository root (npm ci there).

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';

jest.mock('../modules/neontag-native/src', () => jest.requireActual('./helpers/nativeModules'));

import { AppController } from '../src/app/controller';
import { createServices, storeServer, type Services } from '../src/app/services';
import { DESCRIPTOR_LENGTH, MOTION_WHY, MatchEngine, type DetectedPose } from '../src/logic';
import { LobbyMovement } from '../src/motion';
import { createStorage } from '../src/platform/storage';
import { OUTFIT, fakePorts, person, picture } from '../../client/src/game/test-helpers';
import { NeonTagMotion, NeonTagStorage, NeonTagVision } from './helpers/nativeModules';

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

it('the room learns who shares movement: the yes, the no and the change of mind', async () => {
  const phone = (name: string): ReturnType<typeof startApp> => {
    NeonTagStorage.clear();
    storeServer(createStorage(NeonTagStorage), address);
    const started = startApp();
    started.app.saveName(name);
    return started;
  };
  const asha = phone('Asha');
  asha.app.create();
  await until('room created', () => asha.app.route.name === 'lobby');
  const bo = phone('Bo');
  bo.app.setJoinCode(asha.services.store.room?.code ?? '');
  bo.app.join();
  await until('joined', () => bo.app.route.name === 'lobby');
  const boId = bo.services.store.myId ?? '';
  const seen = (): unknown[] => [asha.services.store.player(boId)?.ready, asha.services.store.player(boId)?.motion];
  const batches: unknown[] = [];
  asha.services.conn.onMessage((m) => void (m.t === 'motions' && batches.push(m)));

  NeonTagMotion.nowMs = () => NeonTagVision.nowMs();
  NeonTagMotion.steady = { x: 0, y: 0, z: 0, w: 1 };
  jest.spyOn(NeonTagVision, 'nowMs').mockImplementation(() => performance.now() + 5000);
  const movement = new LobbyMovement(bo.services);
  const timer = setInterval(() => movement.tick(), 50);
  try {
    bo.app.afterMovementQuestion(() => movement.sendReady(true));
    expect(bo.app.dialog?.text).toContain(MOTION_WHY);
    await new Promise((r) => setTimeout(r, 300));
    expect([seen(), NeonTagMotion.running]).toEqual([[false, 'none'], false]);
    bo.app.confirmDialog();
    await until('the room knows that the phone moves', () => seen()[0] === true && seen()[1] === 'ok');
    bo.app.setMovement(false);
    await until('the room knows that it stopped', () => seen()[1] === 'none');
    expect([seen(), NeonTagMotion.running, batches]).toEqual([[true, 'none'], false, []]);
    // Both have a good estimate of the server's clock by now.
    expect([asha.services.clock.ready, bo.services.clock.ready]).toEqual([true, true]);
    expect(Math.abs(bo.services.clock.toServer(performance.now()) - Date.now())).toBeLessThan(100);
  } finally {
    clearInterval(timer);
    movement.release();
    NeonTagMotion.steady = null;
    jest.restoreAllMocks();
  }
}, 40_000);

/** The match of one phone: the shared engine on the app's own connection, with a pretended camera picture. */
function play({ services }: { services: Services }) {
  const now = (): number => performance.now();
  const { ports, state } = fakePorts(now, services.conn, services.store);
  const engine = new MatchEngine(ports, { mode: 'online' });
  engine.setScreen(844, 390, 2);
  engine.start();
  const people: DetectedPose[] = [];
  let frames = 0;
  const loop = setInterval(() => {
    if (frames++ % 6 === 0) engine.onDetection(picture(now() - 40, ...people));
    engine.frame(now());
  }, 16);
  const stop = (): void => {
    clearInterval(loop);
    engine.stop();
  };
  open.push({ dispose: stop });
  return { engine, state, people, stop };
}

it('two phones play a match through the real server: hit, kill, respawn, results', async () => {
  const phone = (name: string, signature: number[]): { app: AppController; services: Services } => {
    NeonTagStorage.clear();
    storeServer(createStorage(NeonTagStorage), address);
    const started = startApp();
    started.app.saveName(name);
    started.app.saveOutfit({ signature, swatch: '#aabbcc', quality: 1, samples: 12 });
    return started;
  };
  const asha = phone('Asha', OUTFIT.anna);
  asha.app.create();
  await until('room created', () => asha.app.route.name === 'lobby');
  const bo = phone('Bo', OUTFIT.bo);
  bo.app.setJoinCode(asha.services.store.room?.code ?? '');
  bo.app.join();
  await until('joined', () => bo.app.route.name === 'lobby');
  const [ashaId, boId] = [asha.services.store.myId ?? '', bo.services.store.myId ?? ''];
  await until('outfits shared', () => !!bo.services.store.player(ashaId)?.signature && !!asha.services.store.player(boId)?.signature);
  bo.app.send({ t: 'ready', ready: true });
  asha.app.send({ t: 'settings', settings: { place: 'private', bonuses: false, respawnSec: 3 } });
  await until('ready', () => asha.services.store.player(boId)?.ready === true && bo.services.store.room?.settings.place === 'private');
  asha.app.send({ t: 'start' });
  await until('countdown', () => bo.services.store.room?.phase === 'countdown' && asha.services.store.room?.phase === 'countdown');

  const a = play(asha);
  const b = play(bo);
  a.people.push(person(0.5, OUTFIT.bo));
  b.people.push(person(0.5, OUTFIT.anna));
  await until('match runs', () => a.state.hud?.fireState === 'ready' && b.state.hud?.fireState === 'ready');
  await until('both see each other', () => a.state.drawn[0] === 'Bo' && b.state.drawn[0] === 'Asha');
  expect(a.state.calls).toEqual(expect.arrayContaining(['sfx.play countdown', 'sfx.play go']));

  // Asha shoots until Bo is out (the first shots may still meet his protection).
  const shoot = async (p: ReturnType<typeof play>, what: string, done: () => boolean): Promise<void> => {
    const trigger = setInterval(() => {
      p.engine.fireDown();
      p.engine.fireUp();
    }, 350);
    await until(what, done, 20_000).finally(() => clearInterval(trigger));
  };
  await shoot(a, 'first hit', () => a.engine.debug().hitsConfirmed > 0);
  await until('Bo feels it', () => (b.state.hud?.health ?? 100) < 100);
  expect(b.state.calls).toEqual(expect.arrayContaining(['fx.damageTaken', 'sfx.play hurt', 'fx.remoteFire']));
  await shoot(a, 'kill', () => a.state.hud?.kills === 1);
  await until('Bo is out', () => b.state.hud?.fireState === 'dead');
  expect(a.state.calls).toEqual(expect.arrayContaining(['fx.confirmHit', 'sfx.play kill', 'hud.addKill']));
  const { shotsFired } = b.engine.debug();
  b.engine.fireDown();
  b.engine.fireUp();
  await until('Bo is back', () => b.state.calls.includes('fx.respawn') && b.state.hud?.fireState === 'ready');
  expect(b.state.hud).toMatchObject({ health: 100, deaths: 1 });
  expect(b.engine.debug().shotsFired).toBe(shotsFired);
  await shoot(b, 'Bo hits back', () => b.engine.debug().hitsConfirmed > 0);

  asha.app.send({ t: 'end' });
  await until('results', () => asha.services.store.room?.results != null && bo.services.store.room?.results != null);
  await until('the engines know', () => a.state.args.get('hud.setCenterMessage')?.[0] === 'MATCH OVER' && b.state.hud?.fireState === 'locked');
  expect(bo.services.store.room?.results?.winnerIds).toEqual([ashaId]);
  expect(bo.services.store.room?.results?.standings.map((s) => [s.name, s.kills, s.deaths])).toEqual([['Asha', 1, 0], ['Bo', 0, 1]]);
  a.stop();
  b.stop();
}, 90_000);
