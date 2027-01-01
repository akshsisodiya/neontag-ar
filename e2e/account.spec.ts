// Optional sign-in (ADR-0059) in the web app, against answers written by hand from shared/account.ts: what the player sees in every
// state, also those a real server only gets into with bad luck. The whole way with a real server: account-server.spec.ts.
import { expect, test, type Page } from '@playwright/test';
import type { AccountErrorCode, AccountProfile, AccountStatus, AuthProvider, Revocation, SignInResult } from '../shared/account';
import { ACCOUNT_ERRORS } from '../shared/account';
import { LANDSCAPE, SMALL_LANDSCAPE, closeSheet, screenshot } from './helpers';

/** No service worker: every start comes from this build, and page.route sees every request. */
test.use({ serviceWorkers: 'block', viewport: LANDSCAPE, permissions: [] });

interface FakeServer {
  status: AccountStatus;
  providers: AuthProvider[];
  account: AccountProfile | null;
  /** The next answers to changes: an error, or no answer at all. */
  fail: AccountErrorCode | 'offline' | null;
  revocation: Revocation;
  calls: string[];
}

async function fakeServer(page: Page, over: Partial<FakeServer> = {}): Promise<FakeServer> {
  const s: FakeServer = { status: 'ready', providers: ['apple', 'google'], account: null, fail: null, revocation: 'done', calls: [], ...over };
  await page.route('**/api/**', async (r) => {
    const req = r.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    s.calls.push(`${method} ${path}${req.postData() ? ` ${req.postData()}` : ''}`);
    const error = (code: AccountErrorCode): Promise<void> => r.fulfill({ status: ACCOUNT_ERRORS[code], json: { error: code } });
    if (path === '/api/auth/options') return r.fulfill({ json: { v: 1, status: s.status, providers: s.status === 'ready' ? s.providers : [] } });
    if (s.fail === 'offline' && method !== 'GET') return r.abort();
    if (s.fail && s.fail !== 'offline' && method !== 'GET') return error(s.fail);
    if (!s.account) return error('NOT_SIGNED_IN');
    if (path === '/api/auth/signout') {
      s.account = null;
      return r.fulfill({ status: 204 });
    }
    if (method === 'DELETE') {
      s.account = null;
      return r.fulfill({ json: { revocation: s.revocation } });
    }
    if (method === 'PATCH') Object.assign(s.account, req.postDataJSON());
    return r.fulfill({ json: { account: s.account } });
  });
  return s;
}

async function open(page: Page, path = '/'): Promise<void> {
  await page.goto(path);
  await page.locator('[data-testid=conn-status][data-state=open]').waitFor();
}

const toast = (page: Page, text: string): Promise<void> => expect(page.getByTestId('toast').filter({ hasText: text })).toBeVisible();
const ANA = (provider: AuthProvider = 'apple'): AccountProfile => ({ provider, name: 'Ana', look: 2 });

/** Everything in the open sheet can be seen without scrolling, and every button is a full tap target. */
async function checkSheet(page: Page, testid: string): Promise<void> {
  const sheet = page.getByTestId(testid);
  await expect(sheet).toBeVisible();
  await expect.poll(() => sheet.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length)).toBe(0);
  const size = page.viewportSize();
  const at = `${testid} at ${size?.width}x${size?.height}`;
  const panel = await sheet.locator('.ui-sheet__panel').evaluate((p) => ({ over: p.scrollHeight - p.clientHeight, side: p.scrollWidth - p.clientWidth, top: p.getBoundingClientRect().top }));
  expect(panel.over, at).toBeLessThanOrEqual(0);
  expect(panel.side, at).toBeLessThanOrEqual(0);
  expect(panel.top, at).toBeGreaterThanOrEqual(0);
  for (const b of await sheet.locator('button:visible').all()) {
    const box = await b.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0), `${await b.innerText()} ${at}`).toBeGreaterThanOrEqual(43.9);
    const cut = await b.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(cut, `${await b.innerText()} cut ${at}`).toBeLessThanOrEqual(0);
  }
}

test('a server without sign-in: nothing to see, and nothing is asked about an account', async ({ page }) => {
  for (const status of ['off', 'down'] as const) {
    const s = await fakeServer(page, { status });
    await open(page);
    await expect.poll(() => s.calls).toContain('GET /api/auth/options');
    await expect(page.getByTestId('home-account')).toBeHidden();
    await page.getByTestId('home-settings').click();
    await expect(page.getByTestId('settings-sheet')).toBeVisible();
    await expect(page.getByTestId('settings-account')).toBeHidden();
    await expect(page.getByText(/sign in/i)).toHaveCount(0);
    expect(s.calls.filter((c) => !c.endsWith('/options'))).toEqual([]);
    await page.unrouteAll();
  }
});

test('an older server answers with its start page: nothing to see', async ({ page }) => {
  await page.route('**/api/**', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Light Ops</title>' }));
  await open(page);
  await page.waitForTimeout(300);
  await expect(page.getByTestId('home-account')).toBeHidden();
});

test('a guest: quiet entry, equal buttons, and the way to Apple keeps the room code', async ({ page }) => {
  await fakeServer(page);
  const left: string[] = [];
  await page.route('**/auth/start/**', (r) => {
    left.push(r.request().url());
    return r.fulfill({ status: 303, headers: { location: '/?signin=cancelled' } });
  });
  await page.goto('/');
  await page.getByTestId('home-account').waitFor();
  for (const size of [LANDSCAPE, { width: 780, height: 360 }, SMALL_LANDSCAPE]) {
    await page.setViewportSize(size);
    const before = await page.getByTestId('home-name').boundingBox();
    await page.getByTestId('home-account').evaluate((el) => el.toggleAttribute('hidden', true));
    expect(await page.getByTestId('home-name').boundingBox(), 'the entry moves nothing').toEqual(before);
    await page.getByTestId('home-account').evaluate((el) => el.toggleAttribute('hidden', false));
    await page.getByTestId('home-account').click();
    await checkSheet(page, 'account-sheet');
    const [apple, google] = await Promise.all((['apple', 'google'] as const).map((p) => page.getByTestId(`account-${p}`).boundingBox()));
    expect([apple?.width, apple?.height]).toEqual([google?.width, google?.height]);
    expect((apple?.y ?? 0) * 10_000 + (apple?.x ?? 0), 'Apple first').toBeLessThan((google?.y ?? 0) * 10_000 + (google?.x ?? 0));
    await closeSheet(page);
  }
  await page.setViewportSize(LANDSCAPE);
  await page.getByTestId('home-code').fill('K7QX');
  // From Settings too.
  await page.getByTestId('home-settings').click();
  await page.getByTestId('settings-account').click();
  await expect(page.getByTestId('settings-sheet')).toHaveCount(0);
  await expect(page.getByTestId('account-apple')).toHaveText('Continue with Apple');
  await expect(page.getByTestId('account-google')).toHaveText('Continue with Google');
  await page.getByTestId('account-apple').click();
  await expect.poll(() => left).toHaveLength(1);
  expect(new URL(left[0]).pathname + new URL(left[0]).search).toBe('/auth/start/apple?client=web');
  // Cancelled: back where the player was, without a word, and the address is clean.
  await expect(page.getByTestId('home-code')).toHaveValue('K7QX');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('toast')).toHaveCount(0);
  await expect(page.getByTestId('home-account')).toHaveText('Sign in');
});

test('every way a sign-in can fail has its message', async ({ page }) => {
  await fakeServer(page);
  const messages: [SignInResult, string][] = [
    ['expired', 'Signing in took too long'],
    ['failed', 'Signing in did not work'],
    ['unavailable', 'not possible right now'],
    ['busy', 'Too many attempts'],
    // "ok" without a session, for example from a link somebody made up.
    ['ok', 'Signing in did not work'],
  ];
  for (const [result, text] of messages) {
    await open(page, `/?signin=${result}`);
    await toast(page, text);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId('home-create')).toBeEnabled();
  }
});

test('signed in: the name and character of the account, changes are saved, sign out', async ({ page }) => {
  const s = await fakeServer(page, { account: ANA() });
  await open(page, '/?signin=ok');
  await toast(page, 'Signed in with Apple');
  await expect(page.getByTestId('home-name')).toHaveValue('Ana');
  await expect(page.getByTestId('home-account')).toHaveText('Your account');
  await page.getByTestId('home-name').fill('Ana Maria');
  await expect.poll(() => s.calls).toContain('PATCH /api/account {"name":"Ana Maria"}');
  await page.getByTestId('home-account').click();
  await expect(page.getByTestId('account-name')).toHaveText('Ana Maria');
  await expect(page.getByTestId('account-note')).toHaveText(/are saved in your account/);

  s.fail = 'offline';
  await page.getByTestId('account-sign-out').click();
  await toast(page, 'Could not sign out');
  await expect(page.getByTestId('account-name')).toBeVisible();
  s.fail = null;
  await page.getByTestId('account-sign-out').click();
  await expect(page.getByTestId('account-sheet')).toHaveCount(0);
  await toast(page, 'Signed out');
  await expect(page.getByTestId('home-account')).toHaveText('Sign in');
  // The phone keeps the name.
  await expect(page.getByTestId('home-name')).toHaveValue('Ana Maria');
});

test('deleting asks first, survives a failure, and says what is left to do', async ({ page }) => {
  const s = await fakeServer(page, { account: ANA('google'), revocation: 'none' });
  await open(page);
  await expect(page.getByTestId('home-account')).toHaveText('Your account');
  for (const size of [LANDSCAPE, { width: 780, height: 360 }, SMALL_LANDSCAPE]) {
    await page.setViewportSize(size);
    await page.getByTestId('home-account').click();
    await checkSheet(page, 'account-sheet');
    await page.getByTestId('account-delete').click();
    await checkSheet(page, 'account-delete-sheet');
    // Escape answers the question with no and leaves the profile open.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('account-delete-sheet')).toHaveCount(0);
    await expect(page.getByTestId('account-name')).toBeVisible();
    await closeSheet(page);
  }
  const remove = async (): Promise<void> => {
    await page.getByTestId('account-delete').click();
    await page.getByTestId('confirm-sheet-ok').click();
  };
  await page.getByTestId('home-account').click();
  s.fail = 'UNAVAILABLE';
  await remove();
  await toast(page, 'Could not delete the account');
  await expect(page.getByTestId('account-delete')).toBeEnabled();
  s.fail = null;
  await remove();
  await toast(page, 'Google may still list Light Ops');
  expect(s.calls).toContain('DELETE /api/account {"confirm":true}');
  await expect(page.getByTestId('home-account')).toHaveText('Sign in');
  await expect(page.getByTestId('home-name')).toHaveValue('Ana');
});

test('the account cannot be reached: it stays visible and the game goes on', async ({ page }) => {
  const s = await fakeServer(page, { account: ANA() });
  await open(page);
  await expect(page.getByTestId('home-account')).toHaveText('Your account');
  s.status = 'down';
  await page.reload();
  await page.locator('[data-testid=conn-status][data-state=open]').waitFor();
  await page.getByTestId('home-account').click();
  await expect(page.getByTestId('account-note')).toHaveText(/cannot be reached right now/);
  await closeSheet(page);
  await page.getByTestId('home-create').click();
  await expect(page.getByTestId('lobby-code')).toBeVisible();
});

test('pictures', async ({ page }) => {
  const s = await fakeServer(page);
  for (const size of [LANDSCAPE, SMALL_LANDSCAPE]) {
    const shot = (name: string): Promise<void> => screenshot(page, `account-${name}${size === LANDSCAPE ? '' : `-${size.width}x${size.height}`}.png`);
    await page.setViewportSize(size);
    s.account = null;
    await open(page);
    await page.getByTestId('home-account').waitFor();
    await page.getByTestId('home-name').fill('Ana');
    await shot('home');
    await page.getByTestId('home-account').click();
    await checkSheet(page, 'account-sheet');
    await shot('sign-in');
    s.account = ANA();
    await open(page);
    await page.getByTestId('home-account').click();
    await checkSheet(page, 'account-sheet');
    await expect.poll(() => page.locator('.acc-face .lob-fig__pose.is-on').count()).toBe(1);
    await shot('profile');
    await page.getByTestId('account-delete').click();
    await checkSheet(page, 'account-delete-sheet');
    await shot('delete');
  }
});
