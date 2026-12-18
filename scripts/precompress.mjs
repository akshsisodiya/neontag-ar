#!/usr/bin/env node
// Precompresses the client build (dist/client) so the game server can send .br / .gz siblings
// without compressing on the fly. Runs after `vite build` (npm run build:client).
//
// For every text-like file (.js .mjs .css .html .svg .json .webmanifest .wasm .txt; never .map)
// larger than 1 KB: gzip level 9 and brotli quality 11 (9 for files > 2 MB, where 11 is very slow).
// A variant is kept only if it is smaller than 90 % of the original.
//
// Usage: node scripts/precompress.mjs [dir]   (default: dist/client next to this script's project)

import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const gzip = promisify(zlib.gzip);
const brotli = promisify(zlib.brotliCompress);

const EXTENSIONS = new Set(['.js', '.mjs', '.css', '.html', '.svg', '.json', '.webmanifest', '.wasm', '.txt']);
const MIN_SIZE = 1024;
const BIG_FILE = 2 * 1024 * 1024;
const MAX_RATIO = 0.9;

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const dir = resolve(process.argv[2] ?? join(projectRoot, 'dist', 'client'));

async function exists(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function* walk(root) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile()) yield path;
  }
}

function formatBytes(n) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

/** Writes `path` if the compressed data is worth it, otherwise removes a stale variant. */
async function keepIfSmaller(path, data, originalSize) {
  if (data.length < originalSize * MAX_RATIO) {
    await writeFile(path, data);
    return data.length;
  }
  await rm(path, { force: true });
  return null;
}

async function compressFile(file) {
  const original = await readFile(file);
  const size = original.length;
  const textMode = extname(file).toLowerCase() !== '.wasm';
  const [gz, br] = await Promise.all([
    gzip(original, { level: 9 }),
    brotli(original, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: size > BIG_FILE ? 9 : 11,
        [zlib.constants.BROTLI_PARAM_MODE]: textMode ? zlib.constants.BROTLI_MODE_TEXT : zlib.constants.BROTLI_MODE_GENERIC,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: size,
      },
    }),
  ]);
  const gzSize = await keepIfSmaller(`${file}.gz`, gz, size);
  const brSize = await keepIfSmaller(`${file}.br`, br, size);
  return { file, size, gzSize, brSize };
}

async function main() {
  if (!(await exists(dir))) {
    const rel = relative(process.cwd(), dir);
    const shown = rel && !rel.startsWith('..') ? rel : dir;
    console.log(`[precompress] ${shown} does not exist: nothing to do (run vite build first).`);
    return;
  }
  const started = performance.now();
  const files = [];
  for await (const file of walk(dir)) {
    const ext = extname(file).toLowerCase();
    if (!EXTENSIONS.has(ext)) continue; // also skips .map, .gz, .br
    const { size } = await stat(file);
    if (size > MIN_SIZE) files.push(file);
  }

  // Compression runs on the libuv thread pool; keep a few files in flight.
  const results = [];
  const queue = files.slice();
  const workers = Array.from({ length: Math.max(1, Math.min(4, availableParallelism())) }, async () => {
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) results.push(await compressFile(file));
  });
  await Promise.all(workers);
  results.sort((a, b) => b.size - a.size);

  let total = 0;
  let totalGz = 0;
  let totalBr = 0;
  let gzCount = 0;
  let brCount = 0;
  for (const r of results) {
    total += r.size;
    totalGz += r.gzSize ?? r.size;
    totalBr += r.brSize ?? r.size;
    if (r.gzSize !== null) gzCount++;
    if (r.brSize !== null) brCount++;
    const pct = (n) => (n === null ? '   -  ' : `${((n / r.size) * 100).toFixed(0).padStart(4)}% `);
    console.log(
      `[precompress] ${relative(dir, r.file).padEnd(48)} ${formatBytes(r.size).padStart(10)}  gz${pct(r.gzSize)} br${pct(r.brSize)}`,
    );
  }
  const secs = ((performance.now() - started) / 1000).toFixed(1);
  console.log(
    `[precompress] ${results.length} files, ${formatBytes(total)} -> gzip ${formatBytes(totalGz)} (${gzCount} written), ` +
      `brotli ${formatBytes(totalBr)} (${brCount} written) in ${secs}s`,
  );
}

main().catch((err) => {
  console.error('[precompress] failed:', err);
  process.exit(1);
});
