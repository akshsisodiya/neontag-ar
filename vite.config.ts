import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// Dev: `npm run dev` runs this Vite server (HTTPS, so phones on the LAN may use the camera)
// and proxies the game WebSocket (/ws) to the Node game server (port 8787, or GAME_SERVER_PORT).
const gameServer = `127.0.0.1:${process.env.GAME_SERVER_PORT || '8787'}`;

/**
 * Stamps a hash of the build output into dist/client/sw.js (`const VERSION = '…'`). Every release therefore
 * ships a byte-different service worker: browsers install it, it precaches the new shell into a fresh cache and
 * deletes the previous release's shell cache on activation (old hashed assets do not pile up).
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
      const version = hash.digest('hex').slice(0, 12);
      const stamped = source.replace(/const VERSION = '[^']*';/, `const VERSION = '${version}';`);
      if (stamped === source) throw new Error(`${file}: "const VERSION = '…';" not found, cannot stamp the build version`);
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
      '/healthz': { target: `http://${gameServer}` },
    },
  },
  preview: { host: true, port: 4173 },
}));
