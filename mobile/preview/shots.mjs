// Pictures of the native app's real screens, made in a browser (preview/README.md):
//   npm run preview:shots -- [--only home,lobby] [--size 844x390] [--out build/preview] [--jobs 4]
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

const HERE = dirname(fileURLToPath(import.meta.url));
const MOBILE = resolve(HERE, '..');
const ROOT = resolve(MOBILE, '..');
const MODULES = join(MOBILE, 'node_modules');
const FONTS = join(MOBILE, 'modules/neontag-native/media/fonts');
const SIZES = ['844x390', '780x360', '568x320'];
const SCALE = 2;
// Playwright belongs to the web app's end-to-end tests.
const { chromium } = createRequire(join(ROOT, 'package.json'))('playwright');

const { values: args } = parseArgs({ options: { only: { type: 'string' }, size: { type: 'string' }, out: { type: 'string', default: join(MOBILE, 'build/preview') }, jobs: { type: 'string' } } });

/** What the app imports → what the preview gives it. */
const FAKES = [
  [/^react-native$/, 'fakes/reactNative.ts'],
  [/^react-native-safe-area-context$/, 'fakes/safeArea.tsx'],
  [/\/modules\/neontag-native\/src$/, 'fakes/native.tsx'],
  [/^react-native-skia\/src\/views\/SkiaPictureView$/, 'fakes/SkiaPictureView.tsx'],
  [/^node:crypto$/, 'fakes/nodeCrypto.ts'],
  [/^react-native-skia\/src\/skia\/NativeSetup$/, 'fakes/nothing.ts'],
];

function pictureSize(file) {
  const b = readFileSync(file);
  if (b.toString('latin1', 1, 4) === 'PNG') return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    if (kind === 'VP8L') {
      const v = b.readUInt32LE(21);
      return [1 + (v & 0x3fff), 1 + ((v >> 14) & 0x3fff)];
    }
    return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  }
  return [0, 0];
}

/** require('./x.png') as Metro does it: x@3x.png and x@2x.png count too, and the result knows the size in dp. */
function picture(path) {
  const ext = extname(path);
  const found = [3, 2, 1].map((n) => ({ n, file: n === 1 ? path : `${path.slice(0, -ext.length)}@${n}x${ext}` })).find((c) => existsSync(c.file));
  if (!found) return null;
  const [w, h] = pictureSize(found.file);
  return { file: found.file, width: w / found.n, height: h / found.n };
}

const preview = {
  name: 'preview',
  setup(b) {
    for (const [filter, file] of FAKES) b.onResolve({ filter }, () => ({ path: join(HERE, file) }));
    b.onResolve({ filter: /\/ids$/ }, (a) => (a.importer.startsWith(join(ROOT, 'server')) ? { path: join(HERE, 'fakes/serverIds.ts') } : null));
    b.onResolve({ filter: /\.(png|jpe?g|webp)$/ }, (a) => ({ path: resolve(a.resolveDir, a.path), namespace: 'picture' }));
    b.onLoad({ filter: /.*/, namespace: 'picture' }, (a) => {
      const p = picture(a.path);
      if (!p) return { errors: [{ text: `no picture ${a.path}` }] };
      const { file, width, height } = p;
      return { contents: `module.exports = ${JSON.stringify({ uri: `/file${file}`, width, height })}` };
    });
  },
};

const { outputFiles } = await build({
  entryPoints: [join(HERE, 'main.tsx')],
  bundle: true,
  write: false,
  format: 'iife',
  jsx: 'automatic',
  target: 'es2022',
  sourcemap: 'inline',
  define: { __DEV__: 'false', 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
  resolveExtensions: ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.js', '.json'],
  // As in metro.config.js: every package comes from mobile/node_modules, also for the files of the web app.
  nodePaths: [MODULES],
  mainFields: ['browser', 'module', 'main'],
  loader: { '.js': 'jsx' },
  tsconfigRaw: '{}',
  logLevel: 'error',
  plugins: [preview],
});
const bundle = outputFiles[0].text;

const fontFiles = existsSync(FONTS) ? readdirSync(FONTS).filter((f) => f.endsWith('.ttf')) : [];
// On a phone the family of an app font is its file name (src/theme/tokens.ts).
/** For scenes with `scripts`. Only what this computer has: the names are empty boxes without them. */
const FALLBACK = ['freefont/FreeSansBold.ttf', 'dejavu/DejaVuSans-Bold.ttf', 'wqy/wqy-zenhei.ttc', 'noto/NotoColorEmoji.ttf'].map((f) => `/usr/share/fonts/truetype/${f}`).filter((f) => existsSync(f));
const html = `<!doctype html><meta charset="utf-8"><style>
${fontFiles.map((f) => `@font-face{font-family:'${basename(f, '.ttf')}';src:url('/font/${f}')}`).join('\n')}
html,body,#root{height:100%;margin:0;background:#000;overflow:hidden}#root{display:flex;flex-direction:column}
*{caret-color:transparent!important}
body{font-family:Roboto,sans-serif}</style><div id="root"></div><script>window.fallbackFonts=${JSON.stringify(FALLBACK)}</script>
<script src="/canvaskit/canvaskit.js"></script><script src="/app.js"></script>`;
const TYPES = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.png': 'image/png', '.webp': 'image/webp', '.ttf': 'font/ttf', '.html': 'text/html' };
const kit = join(MODULES, 'canvaskit-wasm/bin/full');
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const send = (body, type) => res.writeHead(200, { 'content-type': type }).end(body);
  if (path === '/') return send(html, 'text/html');
  if (path === '/app.js') return send(bundle, 'text/javascript');
  const [, kind, ...rest] = path.split('/');
  if (kind === 'fallback' && FALLBACK[Number(rest[0])]) return send(readFileSync(FALLBACK[Number(rest[0])]), 'font/ttf');
  const base = { canvaskit: kit, photo: join(ROOT, 'e2e/fixtures'), font: FONTS, file: '/' }[kind];
  const file = base && resolve(base, rest.join('/'));
  if (!file || !existsSync(file) || (kind === 'file' && !file.startsWith(ROOT))) return res.writeHead(404).end();
  return send(readFileSync(file), TYPES[extname(file)] ?? 'application/octet-stream');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ args: ['--font-render-hinting=none', '--disable-lcd-text'] });
const failures = [];
const pictures = [];

async function open(size) {
  const [width, height] = size.split('x').map(Number);
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: SCALE, hasTouch: true, isMobile: false });
  const page = await context.newPage();
  await page.goto(url);
  return { context, page };
}

async function run(scene, size) {
  const { context, page } = await open(size);
  const messages = [];
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !/^BackHandler|useNativeDriver/.test(m.text()) && messages.push(m.text()));
  page.on('pageerror', (e) => messages.push(e.message));
  await page.exposeFunction('takePicture', async (name) => {
    const file = join(args.out, `${scene.name}${name ? `-${name}` : ''}-${size}.png`);
    await page.screenshot({ path: file, animations: 'disabled' });
    pictures.push({ scene: scene.name, shot: name, size, file, web: scene.web[name] ?? null });
  });
  const { error } = await page.evaluate((n) => window.runScene(n), scene.name).catch((e) => ({ error: String(e) }));
  if (error) failures.push(`${scene.name} ${size}: ${error}`);
  for (const m of new Set(messages)) console.log(`  ${scene.name} ${size}: ${m.slice(0, 300)}`);
  await context.close();
}

const start = Date.now();
mkdirSync(args.out, { recursive: true });
const first = await open(SIZES[0]);
const only = args.only?.split(',');
const scenes = (await first.page.evaluate(() => window.sceneList)).filter((s) => !only || only.some((o) => s.name.startsWith(o)));
await first.context.close();
if (!only) rmSync(args.out, { recursive: true, force: true });
mkdirSync(args.out, { recursive: true });
const jobs = scenes.flatMap((s) => (args.size ? [args.size] : (s.sizes ?? SIZES)).map((size) => [s, size]));
await Promise.all(
  Array.from({ length: Number(args.jobs) || Math.max(2, Math.min(8, availableParallelism())) }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await run(...job);
  }),
);
const { writeSheets } = await import('./sheet.mjs');
await writeSheets({ browser, pictures, out: args.out, reference: join(ROOT, 'docs/screenshots') });
await browser.close();
server.close();
console.log(`${pictures.length} pictures in ${args.out} (${Math.round((Date.now() - start) / 1000)} s)`);
if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
}
