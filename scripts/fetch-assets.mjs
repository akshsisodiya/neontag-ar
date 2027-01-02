#!/usr/bin/env node
// Downloads the MediaPipe pose models and the person detector, and copies the MediaPipe WASM runtime into
// client/public so the game is fully self-hosted (no CDN needed at runtime).
// Runs automatically after `npm install`. Safe to re-run; skips files already present.
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, statSync, copyFileSync, readFileSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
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
  {
    // Person detector EfficientDet-Lite0 int8 (docs/design/recognition.md, step 2). The game runs without it. The version is in the address and
    // in the name: another file needs another name, because phones keep what they have (modelVersion in client/src/ui/swBuild.ts).
    file: 'efficientdet_lite0_int8_v1.tflite',
    url: 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite',
    minBytes: 4_000_000,
    sha256: '0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb',
  },
];

/** Why the file cannot be used, or null. */
function problem(m, file) {
  const { size } = statSync(file);
  if (size < m.minBytes) return `file too small (${size} bytes)`;
  if (!m.sha256) return null;
  const sum = createHash('sha256').update(readFileSync(file)).digest('hex');
  return sum === m.sha256 ? null : `wrong checksum (${sum})`;
}

async function download(m, dest) {
  const res = await fetch(m.url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${m.url}`);
  const tmp = dest + '.part';
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  const wrong = problem(m, tmp);
  if (wrong) {
    unlinkSync(tmp);
    throw new Error(wrong);
  }
  renameSync(tmp, dest);
}

async function main() {
  mkdirSync(modelsDir, { recursive: true });
  for (const m of MODELS) {
    const dest = join(modelsDir, m.file);
    if (existsSync(dest) && !problem(m, dest)) continue;
    process.stdout.write(`[assets] downloading ${m.file} ... `);
    try {
      await download(m, dest);
      console.log(`${(statSync(dest).size / 1e6).toFixed(1)} MB`);
    } catch (err) {
      console.log('FAILED');
      console.warn(`[assets] Could not download ${m.file}: ${err.message}\n` +
        `[assets] Download it manually from ${m.url}\n[assets] and save it as ${dest}`);
      // Only the lite pose model is a must.
      if (m.file === 'pose_landmarker_lite.task') process.exitCode = 1;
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
