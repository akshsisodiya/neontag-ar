import { FilesetResolver } from '@mediapipe/tasks-vision';
import { describe, expect, it } from 'vitest';
import { EXPECTED_BYTES, chooseVisionRuntime, finderModelUrl, prefetchAssets, visionAssetUrls } from './visionAssets';

const BASE = 'https://game.example/';

describe('visionAssetUrls', () => {
  it('matches the files MediaPipe picks for the module-worker and classic loaders', async () => {
    for (const moduleLoader of [true, false]) {
      const urls = visionAssetUrls(BASE, 'lite', moduleLoader);
      const fileset = await FilesetResolver.forVisionTasks(urls.wasmBaseUrl, moduleLoader);
      expect(urls.loaderUrl).toBe(fileset.wasmLoaderPath);
      expect(urls.wasmUrl).toBe(fileset.wasmBinaryPath);
    }
  });

  it('builds absolute model URLs below the base', () => {
    expect(visionAssetUrls(BASE, 'full', true).modelUrl).toBe('https://game.example/models/pose_landmarker_full.task');
    expect(visionAssetUrls('https://game.example/sub/', 'lite', true).wasmBaseUrl).toBe('https://game.example/sub/mediapipe/wasm');
  });
});

describe('prefetchAssets', () => {
  it('lists the worker runtime first, then the model', () => {
    const list = prefetchAssets(BASE, ['lite']);
    expect(list.map((a) => a.url)).toEqual([
      'https://game.example/mediapipe/wasm/vision_wasm_module_internal.js',
      'https://game.example/mediapipe/wasm/vision_wasm_module_internal.wasm',
      'https://game.example/models/pose_landmarker_lite.task',
    ]);
    expect(list.map((a) => a.bytes)).toEqual([EXPECTED_BYTES.loader, EXPECTED_BYTES.wasm, EXPECTED_BYTES.lite]);
  });

  it('shares the runtime between models (no duplicates)', () => {
    const list = prefetchAssets(BASE, ['lite', 'full', 'lite']);
    expect(list).toHaveLength(4);
    expect(list.filter((a) => a.url.endsWith('.wasm'))).toHaveLength(1);
    expect(list.slice(2).map((a) => a.url.split('/').pop())).toEqual(['pose_landmarker_lite.task', 'pose_landmarker_full.task']);
  });

  it('lists the main-thread runtime for the classic runtime', () => {
    expect(prefetchAssets(BASE, ['lite'], 'classic').map((a) => a.url.split('/').pop())).toEqual([
      'vision_wasm_internal.js',
      'vision_wasm_internal.wasm',
      'pose_landmarker_lite.task',
    ]);
  });
});

describe('finderModelUrl', () => {
  it('has a version in the name, and is not among the files the game waits for', () => {
    const url = finderModelUrl('https://x.test/');
    expect(url).toMatch(/^https:\/\/x\.test\/models\/[a-z0-9_]+_v\d+\.tflite$/);
    for (const runtime of ['module', 'classic'] as const) {
      expect(prefetchAssets('https://x.test/', ['lite', 'full'], runtime).map((a) => a.url)).not.toContain(url);
    }
  });
});

describe('chooseVisionRuntime', () => {
  it('prefers the runtime the last AR start used', () => {
    expect(chooseVisionRuntime('classic', null, true)).toBe('classic');
    expect(chooseVisionRuntime('module', 16, true)).toBe('module');
  });

  it('guesses the main-thread runtime on iOS before 17 or without OffscreenCanvas', () => {
    expect(chooseVisionRuntime(null, 16, true)).toBe('classic');
    expect(chooseVisionRuntime(null, null, false)).toBe('classic');
    expect(chooseVisionRuntime(null, 17, true)).toBe('module');
    expect(chooseVisionRuntime('junk', null, true)).toBe('module');
  });
});
