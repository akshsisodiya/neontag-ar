import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { modelVersion, precacheUrls, stampServiceWorker, type ShippedFile } from './client/src/ui/swBuild';

// Dev: `npm run dev` runs this Vite server (HTTPS, so phones on the LAN may use the camera)
// and proxies the game WebSocket (/ws) to the Node game server (port 8787, or GAME_SERVER_PORT).
const gameServer = `127.0.0.1:${process.env.GAME_SERVER_PORT || '8787'}`;

/** Every file below `dir` (recursively), with its path relative to `root`. */
function shippedFiles(root: string, dir: string): ShippedFile[] {
  if (!existsSync(dir)) return [];
  const out: ShippedFile[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) out.push(...shippedFiles(root, full));
    else if (entry.isFile()) out.push({ path: relative(root, full).split(sep).join('/'), data: readFileSync(full) });
  }
  return out;
}

/** The installed @mediapipe/tasks-vision version (its JS is bundled; its WASM is copied to /mediapipe/). */
function tasksVisionVersion(): string {
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('./node_modules/@mediapipe/tasks-vision/package.json', import.meta.url)), 'utf8')) as { version?: string };
  return pkg.version ?? 'unknown';
}

/**
 * Stamps dist/client/sw.js (SPEC §7.5, ADR-0015, ADR-0022):
 * - VERSION: hash of the build output. Every release ships a byte-different service worker: browsers install it,
 *   it precaches the new shell into a fresh cache and deletes the previous release's shell cache on activation.
 * - MODEL_VERSION: hash of the shipped MediaPipe runtime + pose models (+ tasks-vision version): the model cache
 *   is replaced exactly when those change, so an upgrade never pairs new tasks-vision JS with an old cached WASM.
 * - PRECACHE: every built JS / CSS file, so the lazily loaded vision chunks are cached at install time.
 */
function serviceWorkerVersion(): Plugin {
  let outDir = '';
  let fileNames: string[] = [];
  return {
    name: 'neontag-sw-version',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    buildStart() {
      fileNames = [];
    },
    generateBundle(_options, bundle) {
      // Chunk / asset file names carry content hashes, so they identify the build.
      fileNames.push(...Object.keys(bundle));
    },
    closeBundle() {
      const file = resolve(outDir, 'sw.js');
      if (!existsSync(file)) return;
      const hash = createHash('sha256');
      for (const name of [...fileNames].sort()) hash.update(`${name}\n`);
      const html = resolve(outDir, 'index.html');
      if (existsSync(html)) hash.update(readFileSync(html));
      const source = readFileSync(file, 'utf8');
      // A changed worker with an unchanged build must not share a cache with the running one: a failed install deletes it.
      hash.update(source);
      const version = hash.digest('hex').slice(0, 12);
      const runtime = [...shippedFiles(outDir, resolve(outDir, 'mediapipe')), ...shippedFiles(outDir, resolve(outDir, 'models'))];
      const stamped = stampServiceWorker(source, {
        version,
        modelVersion: modelVersion(runtime, tasksVisionVersion()),
        precache: precacheUrls(fileNames),
      });
      writeFileSync(file, stamped);
    },
  };
}

export default defineConfig(({ command }) => ({
  root: 'client',
  publicDir: 'public',
  plugins: [...(command === 'serve' && process.env.NO_HTTPS !== '1' ? [basicSsl()] : []), serviceWorkerVersion()],
  build: {
    outDir: '../dist/client',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: true,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        // Absolute, so both the build and the dev server's dependency scan (which resolves against `root`) find it.
        main: fileURLToPath(new URL('./client/index.html', import.meta.url)),
      },
    },
  },
  worker: { format: 'es' },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/ws': { target: `ws://${gameServer}`, ws: true },
      // Relay of the hidden movement test page (ADR-0043); the page itself is served by this server too.
      '/motion-test/ws': { target: `ws://${gameServer}`, ws: true },
      // Optional sign-in (ADR-0059).
      '/api/': { target: `http://${gameServer}` },
      '/auth/': { target: `http://${gameServer}` },
      '/healthz': { target: `http://${gameServer}` },
    },
  },
  preview: { host: true, port: 4173 },
}));
