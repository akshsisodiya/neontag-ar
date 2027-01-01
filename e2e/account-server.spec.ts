// Optional sign-in (ADR-0059), the whole way: this build, a real game server of its own with accounts in memory, and a pretended Apple
// and Google. With the service worker, which must leave the callback to the server.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { startFakeProviders } from '../server/test/fakeProviders';
import { LANDSCAPE, ROOT, closeSheet, waitRoute } from './helpers';

const PORT = Number(process.env.E2E_PORT ?? 8795) + 1;
const ORIGIN = `http://localhost:${PORT}`;

let providers: Awaited<ReturnType<typeof startFakeProviders>>;
let server: ChildProcess;

test.beforeAll(async () => {
  providers = await startFakeProviders();
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  server = spawn(process.execPath, ['dist/server/index.mjs', '--http', '--no-qr'], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      STATIC_DIR: 'dist/client',
      NEONTAG_TEST_HOOKS: '1',
      DATABASE_URL: 'memory:',
      AUTH_PUBLIC_ORIGIN: ORIGIN,
      AUTH_SECRET: randomBytes(32).toString('base64'),
      AUTH_TEST_PROVIDER_URL: providers.url,
      AUTH_APPLE_SERVICES_ID: 'com.lightops.test',
      AUTH_APPLE_TEAM_ID: 'TESTTEAM01',
      AUTH_APPLE_KEY_ID: 'TESTKEY001',
      AUTH_APPLE_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      AUTH_GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com',
      AUTH_GOOGLE_CLIENT_SECRET: 'throw-away',
    },
  });
  await expect
    .poll(async () => fetch(`${ORIGIN}/api/auth/options`).then((r) => r.json(), () => null), { message: 'the server offers sign-in' })
    .toEqual({ v: 1, status: 'ready', providers: ['apple', 'google'] });
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await once(server, 'exit');
  }
  await providers?.close();
});

/** A phone of its own: nothing shared with the others. */
async function phone(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: ORIGIN, viewport: LANDSCAPE, permissions: [] });
  const page = await context.newPage();
  await page.goto('/');
  await page.getByTestId('home-account').waitFor();
  return page;
}

async function toProvider(page: Page, provider: 'apple' | 'google'): Promise<void> {
  await page.getByTestId('home-account').click();
  await page.getByTestId(`account-${provider}`).click();
  await page.getByTestId('fake-continue').waitFor();
}

async function signIn(page: Page, provider: 'apple' | 'google', subject: string): Promise<void> {
  await toProvider(page, provider);
  await page.getByTestId('fake-subject').fill(subject);
  await page.getByTestId('fake-continue').click();
  await expect(page.getByTestId('home-account')).toHaveText('Your account');
  await expect(page).toHaveURL(`${ORIGIN}/`);
}

test('sign in, play, the same name and character on a second phone, sign out', async ({ browser }) => {
  const one = await phone(browser);
  // From now on the service worker answers page loads: the callback must still reach the server.
  await one.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await one.getByTestId('home-name').fill('Ana');
  await signIn(one, 'apple', 'ana-1');
  await one.getByTestId('home-create').click();
  await waitRoute(one, 'lobby');
  await expect(one.getByTestId('lobby-player-name')).toHaveText('Ana');
  const look = one.locator('.lob-player.is-me');
  await look.click();
  const sheet = one.getByTestId('lobby-look-sheet');
  await sheet.getByRole('radio').nth(7).click();
  await closeSheet(one);

  const two = await phone(browser);
  await two.getByTestId('home-name').fill('Somebody');
  // The character is saved a moment after it was picked.
  await two.waitForTimeout(2_500);
  await signIn(two, 'apple', 'ana-1');
  await expect(two.getByTestId('home-name')).toHaveValue('Ana');
  expect(await two.evaluate(() => (JSON.parse(localStorage.getItem('neontag.settings') ?? '{}') as { look?: number }).look)).toBe(7);

  // A reload stays signed in, and the page itself cannot read the session.
  await two.reload();
  await expect(two.getByTestId('home-account')).toHaveText('Your account');
  expect(await two.evaluate(() => document.cookie)).toBe('');
  await two.getByTestId('home-account').click();
  await two.getByTestId('account-sign-out').click();
  await expect(two.getByTestId('home-account')).toHaveText('Sign in');
  await two.reload();
  await expect(two.getByTestId('home-account')).toHaveText('Sign in');
  await one.context().close();
  await two.context().close();
});

test('cancelling comes back quietly with the room code', async ({ browser }) => {
  const page = await phone(browser);
  await page.getByTestId('home-code').fill('K7QX');
  await toProvider(page, 'google');
  await page.getByTestId('fake-cancel').click();
  await expect(page.getByTestId('home-code')).toHaveValue('K7QX');
  await expect(page.getByTestId('home-account')).toHaveText('Sign in');
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await page.context().close();
});

test('deleting the account signs out every phone and forgets the name', async ({ browser }) => {
  const one = await phone(browser);
  await one.getByTestId('home-name').fill('Ben');
  await signIn(one, 'google', 'ben-1');
  const two = await phone(browser);
  await signIn(two, 'google', 'ben-1');
  await expect(two.getByTestId('home-name')).toHaveValue('Ben');

  await one.getByTestId('home-account').click();
  await one.getByTestId('account-delete').click();
  await one.getByTestId('confirm-sheet-ok').click();
  await expect(one.getByTestId('toast').filter({ hasText: 'Account deleted' })).toBeVisible();
  await expect(one.getByTestId('home-account')).toHaveText('Sign in');
  await two.reload();
  await expect(two.getByTestId('home-account')).toHaveText('Sign in');

  // Signing in again makes a new account: it takes what this phone has now.
  await one.getByTestId('home-name').fill('Benno');
  await signIn(one, 'google', 'ben-1');
  await expect(one.getByTestId('home-name')).toHaveValue('Benno');
  await one.context().close();
  await two.context().close();
});
