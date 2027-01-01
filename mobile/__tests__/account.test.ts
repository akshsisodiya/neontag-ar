// Signing in with the app's own services against the REAL game server (server/) and the pretended Apple and Google of its tests. Only the
// browser is played here: it follows the redirects with the server's cookie.

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { AppState, Linking, Platform } from 'react-native';

jest.mock('../modules/neontag-native/src', () => jest.requireActual('./helpers/nativeModules'));

import { startFakeProviders, type FakeProviders } from '../../server/test/fakeProviders';
import { PENDING_SECRET, RETURN_WAIT_MS, TOKEN_SECRET } from '../src/account/Account';
import { AppController } from '../src/app/controller';
import { createServices, storeServer, type Services } from '../src/app/services';
import { ACCOUNT_STORAGE_KEY, type AuthProvider } from '../src/logic';
import { createStorage } from '../src/platform/storage';
import { NeonTagSignIn as phone, NeonTagStorage } from './helpers/nativeModules';

const ROOT = path.join(__dirname, '../..');
const TSX = path.join(ROOT, 'node_modules/tsx/dist/cli.mjs');

interface Server {
  address: string;
  stop(): Promise<void>;
}
let fakes: FakeProviders;
let server: Server;
/** Like the first one, but without any setting for accounts. */
let without: Server;
const open: Array<{ dispose(): void }> = [];

async function until(what: string, ok: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });

async function startServer(env: (origin: string) => Record<string, string>): Promise<Server> {
  const port = await freePort();
  const address = `http://127.0.0.1:${port}`;
  const child: ChildProcess = spawn(process.execPath, [TSX, 'server/index.ts', '--http', '--no-qr', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: ROOT,
    env: { ...process.env, ...env(address) },
    stdio: 'ignore',
  });
  let healthy = false;
  const probe = setInterval(() => void fetch(`${address}/healthz`).then((r) => (healthy = r.ok), () => undefined), 100);
  await until('server start', () => healthy, 30_000).finally(() => clearInterval(probe));
  return {
    address,
    async stop() {
      const gone = new Promise((r) => child.once('exit', r));
      child.kill();
      await gone;
    },
  };
}

beforeAll(async () => {
  if (!existsSync(TSX)) throw new Error('Run npm ci in the repository root first: this test starts the game server.');
  fakes = await startFakeProviders();
  [server, without] = await Promise.all([startServer((origin) => fakes.env(origin)), startServer(() => ({}))]);
}, 40_000);
afterAll(async () => {
  await Promise.all([server?.stop(), without?.stop(), fakes?.close()]);
});

let links: Array<(e: { url: string }) => void>;
let appState: Array<(s: string) => void>;
let initialUrl: string | null;
const os = Platform.OS;
beforeEach(() => {
  NeonTagStorage.clear();
  phone.reset();
  storeServer(createStorage(NeonTagStorage), server.address);
  links = [];
  appState = [];
  initialUrl = null;
  jest.spyOn(Linking, 'addEventListener').mockImplementation((_, cb) => {
    links.push(cb as never);
    return { remove: () => void (links = links.filter((l) => l !== (cb as never))) } as never;
  });
  jest.spyOn(Linking, 'getInitialURL').mockImplementation(() => Promise.resolve(initialUrl));
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, cb) => {
    appState.push(cb as never);
    return { remove: () => undefined } as never;
  });
});
afterEach(() => {
  while (open.length > 0) open.pop()?.dispose();
  jest.restoreAllMocks();
  (Platform as { OS: string }).OS = os;
});

interface Started {
  app: AppController;
  services: Services;
}
function startApp(): Started {
  const services = createServices();
  open.push(services);
  const app = new AppController(services);
  open.push(app);
  services.conn.connect();
  return { app, services };
}
const offered = async (p: Started): Promise<void> => until('sign-in offered', () => p.app.accountView.kind === 'sign-in');
const setOs = (to: 'ios' | 'android'): void => void ((Platform as { OS: string }).OS = to);

/** The system's browser and the person in it: from the address the app opened to the one that leads back into the app. */
async function trip(url: string, who: { subject?: string; cancel?: boolean } = {}): Promise<string> {
  const start = await fetch(url, { redirect: 'manual' });
  const cookie = (start.headers.get('set-cookie') ?? '').split(';')[0];
  const back = await fetch(fakes.decide(start.headers.get('location') ?? '', who), { redirect: 'manual', headers: { cookie } });
  expect(back.headers.get('set-cookie') ?? '').not.toContain('lo_session=');
  const to = back.headers.get('location') ?? /href="(com\.lightops\.app:[^"]+)"/.exec(await back.text())?.[1] ?? '';
  return to.replace(/&amp;/g, '&');
}
/** iPhone: signs in with the sheet of the system. */
async function signIn(p: Started, subject: string, provider: AuthProvider = 'apple'): Promise<void> {
  phone.browser = (url) => trip(url, { subject });
  await offered(p);
  p.app.signIn(provider);
  await until('signed in', () => p.app.accountView.kind === 'profile');
}
const note = (p: Started): string => {
  const view = p.app.accountView;
  return view.kind === 'profile' ? view.note : view.kind;
};

it('signs in on an iPhone; name and character follow the player to another phone, and deleting ends it everywhere', async () => {
  setOs('ios');
  const first = startApp();
  first.app.saveName('Asha');
  await signIn(first, 'person-1');
  expect(first.app.toast).toMatchObject({ text: 'Signed in with Apple', kind: 'success' });
  expect(phone.opened[0]).toMatch(new RegExp(`^${server.address}/auth/start/apple\\?client=ios&challenge=[\\w-]{43}&state=[\\w-]{43}$`));
  expect(phone.secrets.has(PENDING_SECRET)).toBe(false);
  // An empty account takes what the phone has.
  await until('name saved', () => note(first) === 'saved');
  first.services.saveSettings({ look: 3 });
  expect(note(first)).toBe('unsaved');
  await until('character saved', () => note(first) === 'saved');
  const firstPhone = new Map(phone.secrets);

  // A second phone with another guest's name.
  NeonTagStorage.clear();
  storeServer(createStorage(NeonTagStorage), server.address);
  phone.reset();
  const second = startApp();
  second.app.saveName('Somebody');
  await signIn(second, 'person-1');
  expect(second.services.settings).toMatchObject({ name: 'Asha', look: 3 });
  // Typed here, seen there.
  second.app.saveName('Asha K');
  await until('saved', () => note(second) === 'saved');
  await first.services.account.store.refresh();
  expect(first.services.settings.name).toBe('Asha K');

  second.app.openAccount();
  second.app.askDeleteAccount();
  expect(second.app.dialog?.title).toBe('Delete your account?');
  second.app.confirmDialog();
  await until('deleted', () => second.app.accountView.kind === 'sign-in');
  expect(second.app).toMatchObject({ accountOpen: false, toast: { text: 'Account deleted', kind: 'success' } });
  expect(fakes.revoked).toHaveLength(1);
  // The player goes on as a guest with the same name.
  expect(second.services.settings.name).toBe('Asha K');
  expect([...phone.secrets.keys()]).toEqual([]);
  // The first phone hears it from the server.
  phone.secrets.clear();
  for (const [k, v] of firstPhone) phone.secrets.set(k, v);
  await first.services.account.store.refresh();
  expect(first.app.accountView.kind).toBe('sign-in');
  expect(phone.secrets.has(TOKEN_SECRET)).toBe(false);
});

it('stays signed in after the app was closed, and signs out', async () => {
  setOs('ios');
  const before = startApp();
  before.app.saveName('Bo');
  await signIn(before, 'person-2', 'google');
  const secret = JSON.parse(phone.getSecret(TOKEN_SECRET) ?? '') as { server: string; token: string };
  expect(secret.server).toBe(server.address);
  // The token is only among the secrets.
  expect(JSON.stringify([ACCOUNT_STORAGE_KEY, 'neontag.settings', 'neontag.server'].map((k) => NeonTagStorage.getItem(k)))).not.toContain(secret.token);
  before.app.dispose();
  before.services.dispose();

  const again = startApp();
  // Known before the server answers.
  expect(again.app.accountView).toMatchObject({ kind: 'profile', provider: 'google', note: 'down' });
  await until('server asked', () => note(again) === 'saved');
  again.app.openAccount();
  await again.app.signOut();
  expect(again.app.accountView.kind).toBe('sign-in');
  expect(again.app).toMatchObject({ accountOpen: false, toast: { text: 'Signed out' } });
  expect(phone.secrets.size).toBe(0);
  const old = await fetch(`${server.address}/api/account`, { headers: { Authorization: `Bearer ${secret.token}` } });
  expect(old.status).toBe(401);
});

it('says nothing when the player closes the browser, here or on the page of Apple', async () => {
  setOs('ios');
  const p = startApp();
  await offered(p);
  p.app.signIn('apple');
  await until('closed', () => p.services.account.signingIn === null);
  phone.browser = (url) => trip(url, { cancel: true });
  p.app.signIn('google');
  expect(p.services.account.signingIn).toBe('google');
  await until('cancelled', () => p.services.account.signingIn === null);
  expect(p.app.toast).toBeNull();
  expect(phone.secrets.size).toBe(0);
  // No browser at all.
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  phone.browser = () => Promise.reject(new Error('no browser'));
  p.app.signIn('apple');
  await until('told', () => p.app.toast !== null);
  expect(p.app.toast?.text).toContain('did not work');
  expect(p.services.account.signingIn).toBeNull();
});

it('takes the answer on Android as a link, and only its own', async () => {
  setOs('android');
  const p = startApp();
  await offered(p);
  p.app.signIn('google');
  await until('browser opened', () => phone.opened.length === 1);
  const url = await trip(phone.opened[0], { subject: 'person-3' });
  // Another app tries its own code, or makes noise.
  const foreign = url.replace(/state=[\w-]{43}/, `state=${'x'.repeat(43)}`);
  for (const other of [foreign, 'com.lightops.app:/signin', 'com.lightops.app:/signin?error=cancelled', 'https://example.org/']) links.forEach((l) => l({ url: other }));
  expect(p.services.account.signingIn).toBe('google');
  expect(phone.secrets.has(PENDING_SECRET)).toBe(true);
  appState.forEach((l) => l('active'));
  links.forEach((l) => l({ url }));
  await until('signed in', () => p.app.accountView.kind === 'profile');
  expect(p.app.toast?.text).toBe('Signed in with Google');
  // The same link again does nothing.
  links.forEach((l) => l({ url }));
  expect(p.services.account.signingIn).toBeNull();
});

it('goes on when Android ended the app while the browser was in front', async () => {
  setOs('android');
  const before = startApp();
  await offered(before);
  before.app.signIn('apple');
  await until('browser opened', () => phone.opened.length === 1);
  before.app.dispose();
  before.services.dispose();
  initialUrl = await trip(phone.opened[0], { subject: 'person-4' });
  const after = startApp();
  await until('signed in', () => after.app.accountView.kind === 'profile');
  expect(after.app.toast?.text).toBe('Signed in with Apple');
  after.app.dispose();
  after.services.dispose();
  // The system hands the same address to the next start, too.
  const next = startApp();
  expect(next.services.account.expectsAnswer).toBe(false);
  await until('still signed in', () => note(next) === 'saved');
  expect(next.app.toast).toBeNull();
});

it('lets the player try again after coming back without an answer; a late answer still counts', async () => {
  setOs('android');
  const p = startApp();
  await offered(p);
  p.app.signIn('apple');
  await until('browser opened', () => phone.opened.length === 1);
  appState.forEach((l) => l('active'));
  expect(p.services.account.signingIn).toBe('apple');
  await until('buttons work again', () => p.services.account.signingIn === null, RETURN_WAIT_MS + 1000);
  const url = await trip(phone.opened[0], { subject: 'person-5' });
  links.forEach((l) => l({ url }));
  await until('signed in', () => p.app.accountView.kind === 'profile');
});

it('says why a code does not work, and that the server does not answer', async () => {
  setOs('ios');
  const p = startApp();
  await offered(p);
  // Somebody was faster: the code is used up.
  phone.browser = async (url) => {
    const back = await trip(url, { subject: 'person-6' });
    const code = /code=([\w-]{43})/.exec(back)?.[1];
    await fetch(`${server.address}/api/auth/exchange`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, verifier: 'y'.repeat(43) }) });
    return back;
  };
  p.app.signIn('apple');
  await until('told', () => p.app.toast !== null);
  expect(p.app.toast?.text).toContain('took too long');
  expect(p.app.accountView.kind).toBe('sign-in');
  // The provider fails.
  fakes.faults.tokenStatus = 500;
  phone.browser = (url) => trip(url);
  p.app.signIn('google');
  await until('told again', () => p.app.toast?.text.includes('not possible') === true);
  fakes.faults.tokenStatus = undefined;
  // An answer with another state.
  phone.browser = async (url) => (await trip(url)).replace(/state=[\w-]{43}/, `state=${'x'.repeat(43)}`);
  p.app.signIn('google');
  await until('told once more', () => p.app.toast?.text.includes('did not work') === true);
  expect(phone.secrets.size).toBe(0);
});

it('sends the token only to the server it came from', async () => {
  setOs('ios');
  const p = startApp();
  await signIn(p, 'person-7');
  p.app.dispose();
  p.services.dispose();
  storeServer(createStorage(NeonTagStorage), without.address);
  const sent = jest.spyOn(globalThis, 'fetch');
  const other = startApp();
  expect(phone.secrets.has(TOKEN_SECRET)).toBe(false);
  await until('options asked', () => other.services.account.store.state.options !== null);
  // This one has no accounts: nothing to see, one request without a token.
  expect(other.app.accountView.kind).toBe('none');
  other.app.openAccount();
  expect(other.app.accountOpen).toBe(false);
  expect(sent.mock.calls.map(([url, init]) => [url, init?.headers])).toEqual([[`${without.address}/api/auth/options`, {}]]);
});

it('forgets the secrets of an app that was deleted from the phone before', () => {
  phone.setSecret(TOKEN_SECRET, JSON.stringify({ server: server.address, token: 't'.repeat(43) }));
  const p = startApp();
  expect(phone.secrets.size).toBe(0);
  expect(p.app.accountView.kind).toBe('none');
});

it('is signed in until the app is closed when the phone cannot keep secrets', async () => {
  setOs('ios');
  phone.keeps = false;
  const p = startApp();
  await signIn(p, 'person-8');
  await until('asked', () => note(p) === 'saved');
  p.app.dispose();
  p.services.dispose();
  const next = startApp();
  await offered(next);
});
