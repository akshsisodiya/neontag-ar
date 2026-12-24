import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Second, separate build: the hidden movement test page (issue #94, ADR-0043). Runs after the game's build and only adds files
// below dist/client/motion-test/. Its own build keeps the game's bundle, first load and service worker precache unchanged:
// a second input of the game's build would split shared code into other chunks for every player.
export default defineConfig({
  root: 'client',
  // The camera, detection and icon files come from the game's build at the same addresses.
  publicDir: false,
  build: {
    outDir: '../dist/client',
    emptyOutDir: false,
    assetsDir: 'motion-test/assets',
    target: 'es2022',
    sourcemap: true,
    assetsInlineLimit: 0,
    rollupOptions: { input: { 'motion-test': fileURLToPath(new URL('./client/motion-test/index.html', import.meta.url)) } },
  },
  worker: { format: 'es' },
});
