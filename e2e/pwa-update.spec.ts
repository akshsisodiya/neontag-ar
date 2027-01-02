// PWA lifecycle on the production build (ADR-0027, ADR-0028, ADR-0029):
// - the AR data (WASM runtime + pose model) downloads on the first load, with progress on Home, so practice then
//   starts with the network off;
// - a new deploy shows "Update available" (not in a game; after it); until Update, every page load (the first open
//   after the deploy, a reload after Later) still runs the OLD build; Update reloads once into the new version, a
//   second tab follows, and a changed MODEL_VERSION downloads the AR data again;
// - a release that crashes before the app boots (no update prompt possible) is replaced by the next deploy through
//   the boot-rescue script in index.html (ADR-0032);
// - iPhone: the "Add to Home Screen" sheet opens by itself in Safari, not again right after it was dismissed, never
//   in the installed app, and tells in-app browsers to open Safari.
import { chromium, devices, expect, test, type Browser, type Page } from '@playwright/test';
import { existsSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE_URL, LANDSCAPE, ROOT, closePlayers, launchPlayer, waitForDebug, waitRoute, type Player } from './helpers';

const AR_FILES = ['/mediapipe/wasm/vision_wasm_module_internal.js', '/mediapipe/wasm/vision_wasm_module_internal.wasm', '/models/pose_landmarker_lite.task'];
/** Loaded after them and in the background: "AR ready" does not wait for the person detector (ADR-0062). */
const ALL_FILES = [...AR_FILES, '/models/efficientdet_lite0_int8_v1.tflite'].sort();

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
    player = await launchPlayer('solo', 'solo_landscape', LANDSCAPE);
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
    await expect.poll(async () => Object.values(await modelCaches(page))).toEqual([ALL_FILES]);

    // Network off: practice must load the runtime and the model from the cache alone.
    await context.setOffline(true);
    await page.getByTestId('home-practice').click();
    await waitRoute(page, 'game');
    const state = await waitForDebug(page, (s) => s.mode === 'practice' && s.inWorker !== null && s.visionFps > 0, 'pose detection runs offline', 120_000);
    expect(state.inWorker).toBe(true);
    await waitForDebug(page, (s) => s.finder !== null, 'the person detector runs offline too');
    expect(pageErrors).toEqual([]);
  } finally {
    await closePlayers([player]);
  }
});

/** Marker the simulated deploy puts into the new index.html: present ⇔ the page runs the NEW build. */
const NEXT_BUILD = '<meta name="neontag-e2e-build" content="next">';
const runsNextBuild = (page: Page): Promise<boolean> => page.evaluate(() => document.querySelector('meta[name="neontag-e2e-build"]') !== null);

test('PWA: update prompt after a deploy, not during a game; old build until Update; Update reloads once', async () => {
  const swFile = join(ROOT, 'dist', 'client', 'sw.js');
  const htmlFile = join(ROOT, 'dist', 'client', 'index.html');
  const original = readFileSync(swFile, 'utf8');
  const originalHtml = readFileSync(htmlFile, 'utf8');
  const compressed = [swFile, htmlFile].flatMap((file) => ['.br', '.gz'].map((ext) => file + ext)).filter((f) => existsSync(f));
  let player: Player | undefined;
  try {
    player = await launchPlayer('updater', 'solo_landscape', LANDSCAPE);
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

    // "Deploy": a new build stamps a new VERSION and ships a new index.html; this one also changes the AR runtime
    // (MODEL_VERSION). The server prefers the precompressed copies, so move them aside.
    for (const f of compressed) renameSync(f, `${f}.e2e-bak`);
    expect(originalHtml).toContain('<head>');
    writeFileSync(htmlFile, originalHtml.replace('<head>', `<head>${NEXT_BUILD}`));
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
    // The first open after the deploy is answered by the OLD worker from its own shell: the old build runs, matching
    // the old worker's caches (a network-first answer would run the new index.html under the old worker).
    expect(await runsNextBuild(b)).toBe(false);
    // Later, then a plain reload: still the old build, and the update still waits.
    await b.getByTestId('update-later').click();
    await expect(b.getByTestId('update-banner')).toBeHidden();
    await b.reload();
    await b.getByTestId('screen-home').waitFor();
    expect(await runsNextBuild(b)).toBe(false);
    expect(await b.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state ?? null)).toBe('installed');
    expect(await b.evaluate(() => caches.has('neontag-shell-e2e-next-version'))).toBe(true);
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
    // Both pages now run the new build, from the new worker's shell.
    expect(await runsNextBuild(a)).toBe(true);
    await b.getByTestId('screen-home').waitFor();
    expect(await runsNextBuild(b)).toBe(true);
    const cacheNames = await a.evaluate(() => caches.keys());
    expect(cacheNames).toContain('neontag-shell-e2e-next-version');
    expect(cacheNames).not.toContain(oldModelCache);
    await expect(a.getByTestId('update-banner')).toBeHidden();
    await a.waitForTimeout(2_000);
    expect(loadsA - loadsBefore.a).toBe(1);

    // The new MODEL_VERSION starts with an empty model cache: the AR data downloads again.
    await waitAssetsReady(a);
    await expect.poll(async () => (await modelCaches(a))['neontag-models-e2e-next-model']).toEqual(ALL_FILES);
  } finally {
    writeFileSync(swFile, original);
    writeFileSync(htmlFile, originalHtml);
    for (const f of compressed) {
      if (!existsSync(`${f}.e2e-bak`)) continue;
      renameSync(`${f}.e2e-bak`, f);
      // The server ignores a precompressed copy older than its original (rewritten above): mark it fresh again.
      const now = new Date();
      utimesSync(f, now, now);
    }
    await closePlayers([player]);
  }
});

test('PWA: a broken release (crashes before boot) is replaced by the next deploy without the update prompt', async () => {
  const swFile = join(ROOT, 'dist', 'client', 'sw.js');
  const htmlFile = join(ROOT, 'dist', 'client', 'index.html');
  const brokenJs = join(ROOT, 'dist', 'client', 'assets', 'e2e-broken-build.js');
  const original = readFileSync(swFile, 'utf8');
  const originalHtml = readFileSync(htmlFile, 'utf8');
  const compressed = [swFile, htmlFile].flatMap((file) => ['.br', '.gz'].map((ext) => file + ext)).filter((f) => existsSync(f));
  const deploy = (version: string, html: string): void => {
    writeFileSync(htmlFile, html);
    writeFileSync(swFile, original.replace(/const VERSION = '[^']*';/, `const VERSION = '${version}';`));
  };
  let player: Player | undefined;
  try {
    player = await launchPlayer('rescued', 'solo_landscape', LANDSCAPE);
    const page = player.page;
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await page.getByTestId('screen-home').waitFor();

    // Deploy a broken release: its app bundle throws before boot() completes (the page stays on the boot splash).
    for (const f of compressed) renameSync(f, `${f}.e2e-bak`);
    writeFileSync(brokenJs, "throw new Error('e2e broken build');\n");
    const moduleTag = /<script type="module"[^>]*src="\/assets\/[^"]+"[^>]*><\/script>/;
    expect(originalHtml).toMatch(moduleTag);
    deploy('e2e-broken', originalHtml.replace(moduleTag, '<script type="module" crossorigin src="/assets/e2e-broken-build.js"></script>'));
    // The player reopens the app (still the good build): its start-up check finds the broken release; Update.
    await page.reload();
    await page.getByTestId('screen-home').waitFor();
    await expect(page.getByTestId('update-banner')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('update-apply').click();
    // The broken build now runs: no Home screen, no update prompt possible.
    await expect.poll(() => pageErrors.some((m) => m.includes('e2e broken build')), { timeout: 30_000 }).toBe(true);
    await expect(page.getByTestId('screen-home')).toHaveCount(0);
    expect(await page.evaluate(() => caches.has('neontag-shell-e2e-broken'))).toBe(true);

    // The owner deploys the fix. A plain reload still gets the broken shell from the broken worker, but the
    // boot-rescue script finds the new worker and activates it: the page reloads into the fixed build.
    deploy('e2e-fixed', originalHtml.replace('<head>', `<head>${NEXT_BUILD}`));
    await page.reload();
    await page.getByTestId('screen-home').waitFor({ timeout: 45_000 });
    expect(await runsNextBuild(page)).toBe(true);
    expect(await page.evaluate(() => (window as Window & { __neontagBooted?: boolean }).__neontagBooted)).toBe(true);
    const names = await page.evaluate(() => caches.keys());
    expect(names).toContain('neontag-shell-e2e-fixed');
    expect(names).not.toContain('neontag-shell-e2e-broken');
  } finally {
    writeFileSync(swFile, original);
    writeFileSync(htmlFile, originalHtml);
    rmSync(brokenJs, { force: true });
    for (const f of compressed) {
      if (!existsSync(`${f}.e2e-bak`)) continue;
      renameSync(`${f}.e2e-bak`, f);
      const now = new Date();
      utimesSync(f, now, now);
    }
    await closePlayers([player]);
  }
});

test('PWA: iPhone "Add to Home Screen" sheet', async () => {
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    // Held sideways: the app is landscape-only (ADR-0033); upright, the rotate prompt would cover the sheet.
    const iphone = { ...devices['iPhone 13 landscape'], baseURL: BASE_URL };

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

    // iPhone SE (1st gen) sideways: the first step is readable without scrolling, above the actions.
    const small = await browser.newContext({ ...iphone, viewport: { width: 568, height: 320 } });
    const se = await small.newPage();
    await se.goto('/');
    await expect(se.getByTestId('ios-install-sheet')).toBeVisible({ timeout: 10_000 });
    const firstStep = await se.locator('[data-testid=ios-install-steps] li').first().boundingBox();
    const done = await se.getByTestId('ios-install-done').boundingBox();
    expect(firstStep).not.toBeNull();
    expect(firstStep!.y + firstStep!.height).toBeLessThanOrEqual(320);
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
