// PWA lifecycle on the production build (ADR-0027, ADR-0028, ADR-0029):
// - the AR data (WASM runtime + pose model) downloads on the first load, with progress on Home, so practice then
//   starts with the network off;
// - a new deploy shows "Update available" (not in a game; after it), Update reloads once into the new version, a
//   second tab follows, and a changed MODEL_VERSION downloads the AR data again;
// - iPhone: the "Add to Home Screen" sheet opens by itself in Safari, not again right after it was dismissed, never
//   in the installed app, and tells in-app browsers to open Safari.
import { chromium, devices, expect, test, type Browser, type Page } from '@playwright/test';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE_URL, PORTRAIT, ROOT, closePlayers, launchPlayer, waitForDebug, waitRoute, type Player } from './helpers';

const AR_FILES = ['/mediapipe/wasm/vision_wasm_module_internal.js', '/mediapipe/wasm/vision_wasm_module_internal.wasm', '/models/pose_landmarker_lite.task'];

/** Paths stored in every `neontag-models-*` cache, by cache name. */
function modelCaches(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(async () => {
    const out: Record<string, string[]> = {};
    for (const name of await caches.keys()) {
      if (!name.startsWith('neontag-models-')) continue;
      const cache = await caches.open(name);
      out[name] = (await cache.keys()).map((r) => new URL(r.url).pathname).sort();
    }
    return out;
  });
}

async function waitAssetsReady(page: Page): Promise<void> {
  await page.locator('[data-testid=home-assets][data-state=ready]').waitFor({ timeout: 120_000 });
}

test('PWA: AR data downloads on the first load; practice then starts offline', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('solo', 'solo_portrait', PORTRAIT);
    const { page, context } = player;
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.goto('/');
    await page.getByTestId('screen-home').waitFor();

    // The download starts by itself once the service worker controls the page, shows progress, ends "ready".
    const assets = page.getByTestId('home-assets');
    await expect(assets).toHaveAttribute('data-state', /checking|downloading|ready/, { timeout: 30_000 });
    await waitAssetsReady(page);
    await expect(assets).toContainText('AR ready');
    const stored = Object.values(await modelCaches(page));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toEqual([...AR_FILES].sort());

    // Network off: practice must load the runtime and the model from the cache alone.
    await context.setOffline(true);
    await page.getByTestId('home-practice').click();
    await waitRoute(page, 'game');
    const state = await waitForDebug(page, (s) => s.mode === 'practice' && s.inWorker !== null && s.visionFps > 0, 'pose detection runs offline', 120_000);
    expect(state.inWorker).toBe(true);
    expect(pageErrors).toEqual([]);
  } finally {
    await closePlayers([player]);
  }
});

test('PWA: update prompt after a deploy, not during a game; Update reloads once', async () => {
  const swFile = join(ROOT, 'dist', 'client', 'sw.js');
  const original = readFileSync(swFile, 'utf8');
  const compressed = ['.br', '.gz'].map((ext) => swFile + ext).filter((f) => existsSync(f));
  let player: Player | undefined;
  try {
    player = await launchPlayer('updater', 'solo_portrait', PORTRAIT);
    const a = player.page;
    let loadsA = 0;
    a.on('load', () => loadsA++);
    await a.goto('/');
    await a.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await waitAssetsReady(a);
    const oldModelCache = Object.keys(await modelCaches(a))[0];
    // The first install is not an update.
    await expect(a.getByTestId('update-banner')).toBeHidden();

    // A is playing (practice) when the new version is deployed.
    await a.getByTestId('home-practice').click();
    await waitRoute(a, 'game');

    // "Deploy": a new build stamps a new VERSION; this one also changes the AR runtime (MODEL_VERSION). The server
    // prefers the precompressed copies, so move them aside.
    for (const f of compressed) renameSync(f, `${f}.e2e-bak`);
    writeFileSync(
      swFile,
      original.replace(/const VERSION = '[^']*';/, "const VERSION = 'e2e-next-version';").replace(/const MODEL_VERSION = '[^']*';/, "const MODEL_VERSION = 'e2e-next-model';"),
    );

    // A second tab opens the app: its start-up check finds the new worker, which waits.
    const b = await player.context.newPage();
    let loadsB = 0;
    b.on('load', () => loadsB++);
    await b.goto('/');
    await expect(b.getByTestId('update-banner')).toBeVisible({ timeout: 30_000 });
    // Never during a game...
    await expect(a.getByTestId('update-banner')).toBeHidden();
    expect(await a.evaluate(() => navigator.serviceWorker.controller?.state)).toBe('activated');

    // ...but right after it.
    await a.getByTestId('hud-exit').click();
    const confirm = a.getByTestId('confirm-sheet-ok');
    if (await confirm.isVisible().catch(() => false)) await confirm.click();
    await waitRoute(a, 'home');
    await expect(a.getByTestId('update-banner')).toBeVisible();
    const loadsBefore = { a: loadsA, b: loadsB };

    // Update: A reloads exactly once into the new version; B (on Home) follows.
    await a.getByTestId('update-apply').click();
    await expect.poll(() => loadsA - loadsBefore.a, { timeout: 30_000 }).toBe(1);
    await expect.poll(() => loadsB - loadsBefore.b, { timeout: 30_000 }).toBe(1);
    await a.getByTestId('screen-home').waitFor();
    const cacheNames = await a.evaluate(() => caches.keys());
    expect(cacheNames).toContain('neontag-shell-e2e-next-version');
    expect(cacheNames).not.toContain(oldModelCache);
    await expect(a.getByTestId('update-banner')).toBeHidden();
    await a.waitForTimeout(2_000);
    expect(loadsA - loadsBefore.a).toBe(1);

    // The new MODEL_VERSION starts with an empty model cache: the AR data downloads again.
    await waitAssetsReady(a);
    expect((await modelCaches(a))['neontag-models-e2e-next-model']).toEqual([...AR_FILES].sort());
  } finally {
    writeFileSync(swFile, original);
    for (const f of compressed) if (existsSync(`${f}.e2e-bak`)) renameSync(`${f}.e2e-bak`, f);
    await closePlayers([player]);
  }
});

test('PWA: iPhone "Add to Home Screen" sheet', async () => {
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const iphone = { ...devices['iPhone 13'], baseURL: BASE_URL };

    // Safari: opens by itself on the first visit; dismissed → not again on the next start; Home keeps an entry.
    const ctx = await browser.newContext(iphone);
    const page = await ctx.newPage();
    await page.goto('/');
    await expect(page.getByTestId('ios-install-sheet')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('ios-install-steps')).toHaveAttribute('data-method', 'safari');
    await expect(page.getByTestId('ios-install-steps')).toContainText('Add to Home Screen');
    // Safari look-alikes (link previews in other apps) get a hint and the Copy link action.
    await expect(page.getByTestId('ios-install-lookalike')).toBeVisible();
    await expect(page.getByTestId('ios-install-copy')).toBeVisible();
    // In a Safari tab the AR data waits: the installed app has its own storage and would download it again.
    await expect(page.getByTestId('home-assets')).toHaveAttribute('data-state', 'paused', { timeout: 30_000 });
    await expect(page.getByTestId('home-assets')).toContainText('Add to Home Screen first');
    await page.getByTestId('ios-install-done').click();
    await expect(page.getByTestId('ios-install-sheet')).toHaveCount(0);
    await page.reload();
    await page.getByTestId('screen-home').waitFor();
    await page.waitForTimeout(2_500);
    await expect(page.getByTestId('ios-install-sheet')).toHaveCount(0);
    await page.getByTestId('home-ios-install').click();
    await expect(page.getByTestId('ios-install-sheet')).toBeVisible();
    await ctx.close();

    // Installed (standalone): neither the sheet nor the Home entry.
    const installed = await browser.newContext(iphone);
    await installed.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true }));
    const app = await installed.newPage();
    await app.goto('/');
    await app.getByTestId('screen-home').waitFor();
    await app.waitForTimeout(2_500);
    await expect(app.getByTestId('ios-install-sheet')).toHaveCount(0);
    await expect(app.getByTestId('home-ios-install')).toBeHidden();
    // The installed app downloads the AR data by itself.
    await expect(app.getByTestId('home-assets')).toHaveAttribute('data-state', /checking|downloading|ready/, { timeout: 30_000 });
    await installed.close();

    // iPhone SE (1st gen) Safari viewport: the first step is readable without scrolling, above the actions.
    const small = await browser.newContext({ ...iphone, viewport: { width: 320, height: 460 } });
    const se = await small.newPage();
    await se.goto('/');
    await expect(se.getByTestId('ios-install-sheet')).toBeVisible({ timeout: 10_000 });
    const firstStep = await se.locator('[data-testid=ios-install-steps] li').first().boundingBox();
    const done = await se.getByTestId('ios-install-done').boundingBox();
    expect(firstStep).not.toBeNull();
    expect(firstStep!.y + firstStep!.height).toBeLessThanOrEqual(460);
    if (done) expect(done.y).toBeGreaterThanOrEqual(firstStep!.y + firstStep!.height);
    await small.close();

    // An in-app browser (no Safari token): "open in Safari".
    const inApp = await browser.newContext({
      ...iphone,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 309.0.0.40.113',
    });
    const web = await inApp.newPage();
    await web.goto('/');
    await expect(web.getByTestId('ios-install-steps')).toHaveAttribute('data-method', 'open-in-safari', { timeout: 10_000 });
    await expect(web.getByTestId('ios-install-copy')).toBeVisible();
    await inApp.close();
  } finally {
    await browser?.close();
  }
});
