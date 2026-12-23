// Installable PWA checks on the production build: valid web app manifest with real icons, a service worker that
// controls the page, and an offline reload of the home screen after the first visit.
import { chromium, expect, test, type Browser } from '@playwright/test';
import { BASE_URL, LANDSCAPE } from './helpers';

interface ManifestIcon {
  src: string;
  sizes: string;
  type?: string;
  purpose?: string;
}

interface WebManifest {
  name?: string;
  short_name?: string;
  start_url?: string;
  scope?: string;
  display?: string;
  theme_color?: string;
  background_color?: string;
  icons?: ManifestIcon[];
}

/** Width and height from a PNG header (IHDR chunk). */
function pngSize(buf: Buffer): { w: number; h: number } {
  expect(buf.subarray(1, 4).toString('latin1')).toBe('PNG');
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

test('PWA: manifest, service worker and offline start', async () => {
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ baseURL: BASE_URL, viewport: LANDSCAPE, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto('/');
    await page.getByTestId('screen-home').waitFor();

    // ---- Manifest -----------------------------------------------------------------------------------------
    const href = await page.locator('link[rel=manifest]').getAttribute('href');
    expect(href).toBeTruthy();
    const manifestUrl = new URL(href!, BASE_URL).toString();
    const res = await page.request.get(manifestUrl);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('application/manifest+json');
    const manifest = (await res.json()) as WebManifest;
    expect(manifest.name).toBe('NeonTag AR');
    expect(manifest.short_name).toBeTruthy();
    expect(['fullscreen', 'standalone']).toContain(manifest.display);
    expect(manifest.start_url).toBe('/');
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    const icons = manifest.icons ?? [];
    for (const size of [192, 512]) {
      const icon = icons.find((i) => i.sizes.split(/\s+/).includes(`${size}x${size}`) && (i.purpose ?? 'any').split(/\s+/).includes('any'));
      expect(icon, `an "any" icon of ${size}x${size}`).toBeTruthy();
    }
    expect(icons.some((i) => (i.purpose ?? '').split(/\s+/).includes('maskable'))).toBe(true);
    // Every icon exists and really has the declared size.
    for (const icon of icons) {
      const r = await page.request.get(new URL(icon.src, manifestUrl).toString());
      expect(r.status(), icon.src).toBe(200);
      expect(r.headers()['content-type']).toBe('image/png');
      const { w, h } = pngSize(await r.body());
      expect(`${w}x${h}`, icon.src).toBe(icon.sizes);
    }

    // ---- Service worker -------------------------------------------------------------------------------------
    const reg = await page.evaluate(async () => {
      const r = await navigator.serviceWorker.ready;
      return { scope: r.scope, state: r.active?.state ?? null, script: r.active?.scriptURL ?? null };
    });
    expect(reg.scope).toBe(`${BASE_URL}/`);
    expect(reg.script).toBe(`${BASE_URL}/sw.js`);
    // `ready` resolves once a worker is active, possibly still 'activating' (cache cleanup + claim): wait for it.
    expect(reg.state).toMatch(/^activat(ing|ed)$/);
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).active?.state ?? null))
      .toBe('activated');
    // The worker claims the page on activation (clients.claim()), and controls every later load.
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
    // The app shell (index + the build's JS/CSS) is precached.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const urls: string[] = [];
          for (const name of await caches.keys()) {
            if (!name.startsWith('neontag-shell-')) continue;
            const cache = await caches.open(name);
            for (const req of await cache.keys()) urls.push(new URL(req.url).pathname);
          }
          return {
            shell: urls.includes('/'),
            js: urls.some((u) => /^\/assets\/main-.*\.js$/.test(u)),
            css: urls.some((u) => /^\/assets\/main-.*\.css$/.test(u)),
          };
        }),
      )
      .toEqual({ shell: true, js: true, css: true });

    // Game sprites (#66): fetched only once the page has loaded (Home is not slowed), and all of them are precached.
    await expect.poll(() => page.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.endsWith('.webp')).length)).toBeGreaterThan(40);
    const early = await page.evaluate(() => {
      const loaded = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).loadEventStart;
      return performance.getEntriesByType('resource').filter((e) => e.name.endsWith('.webp') && e.startTime < loaded).map((e) => e.name);
    });
    expect(early).toEqual([]);
    const sprites = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.endsWith('.webp')));

    // ---- Offline reload ---------------------------------------------------------------------------------------
    await context.setOffline(true);
    await page.reload();
    await page.getByTestId('screen-home').waitFor();
    await expect(page.getByTestId('home-create')).toBeVisible();
    await expect(page.getByTestId('home-practice')).toBeVisible();
    // No game server: the connection indicator must not claim to be online.
    await expect(page.locator('[data-testid=conn-status][data-state=open]')).toHaveCount(0);
    const missing = await page.evaluate(async (urls) => {
      const bad: string[] = [];
      for (const u of urls) {
        const ok = await fetch(u).then(async (r) => r.ok && (await createImageBitmap(await r.blob())).width > 0, () => false);
        if (!ok) bad.push(u);
      }
      return bad;
    }, sprites);
    expect(missing).toEqual([]);
    // A deep link (another URL of the single-page app) also opens offline.
    await page.goto('/?room=ABCD');
    await page.getByTestId('screen-home').waitFor();
    await expect(page.getByTestId('home-code')).toHaveValue('ABCD');

    // Back online: the app reconnects to the game server by itself.
    await context.setOffline(false);
    await page.locator('[data-testid=conn-status][data-state=open]').waitFor({ timeout: 30_000 });
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
  }
});
