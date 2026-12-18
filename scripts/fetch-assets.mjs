#!/usr/bin/env node
// Downloads the MediaPipe pose models and copies the MediaPipe WASM runtime into
// client/public so the game is fully self-hosted (no CDN needed at runtime).
// Runs automatically after `npm install`. Safe to re-run; skips files already present.
import { createWriteStream, existsSync, mkdirSync, statSync, copyFileSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const modelsDir = join(root, 'client/public/models');
const wasmSrc = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const wasmDst = join(root, 'client/public/mediapipe/wasm');

const MODELS = [
  {
    file: 'pose_landmarker_lite.task',
    url: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
    minBytes: 4_000_000,
  },
  {
    file: 'pose_landmarker_full.task',
    url: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
    minBytes: 7_000_000,
  },
];

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  const tmp = dest + '.part';
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  renameSync(tmp, dest);
}

async function main() {
  mkdirSync(modelsDir, { recursive: true });
  for (const m of MODELS) {
    const dest = join(modelsDir, m.file);
    if (existsSync(dest) && statSync(dest).size >= m.minBytes) continue;
    process.stdout.write(`[assets] downloading ${m.file} ... `);
    try {
      await download(m.url, dest);
      const size = statSync(dest).size;
      if (size < m.minBytes) { unlinkSync(dest); throw new Error(`file too small (${size} bytes)`); }
      console.log(`${(size / 1e6).toFixed(1)} MB`);
    } catch (err) {
      console.log('FAILED');
      console.warn(`[assets] Could not download ${m.file}: ${err.message}\n` +
        `[assets] Download it manually from ${m.url}\n[assets] and save it as ${dest}`);
      if (m.file.includes('lite')) process.exitCode = 1;
    }
  }
  if (!existsSync(wasmSrc)) {
    console.warn('[assets] @mediapipe/tasks-vision is not installed yet; run `npm install` first.');
    process.exitCode = 1;
    return;
  }
  mkdirSync(wasmDst, { recursive: true });
  for (const f of readdirSync(wasmSrc)) copyFileSync(join(wasmSrc, f), join(wasmDst, f));
  console.log('[assets] MediaPipe WASM runtime copied to client/public/mediapipe/wasm');
}

main().catch((e) => { console.error(e); process.exit(1); });
