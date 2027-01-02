import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { modelVersion, precacheUrls, stampServiceWorker, type ShippedFile } from './swBuild';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const runtime: ShippedFile[] = [
  { path: 'mediapipe/wasm/vision_wasm_internal.js', data: enc('loader v1') },
  { path: 'mediapipe/wasm/vision_wasm_internal.wasm', data: enc('wasm v1') },
  { path: 'models/pose_landmarker_lite.task', data: enc('model') },
];

describe('modelVersion', () => {
  it('is stable for the same files in any order and ignores precompressed copies', () => {
    const a = modelVersion(runtime, '1.4.0');
    const b = modelVersion([...runtime].reverse().concat({ path: 'mediapipe/wasm/vision_wasm_internal.js.br', data: enc('x') }), '1.4.0');
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(b).toBe(a);
  });

  it('changes when the WASM runtime, a model or the tasks-vision version changes', () => {
    const base = modelVersion(runtime, '1.4.0');
    const newWasm = runtime.map((f) => (f.path.endsWith('.wasm') ? { ...f, data: enc('wasm v2') } : f));
    const newModel = runtime.map((f) => (f.path.endsWith('.task') ? { ...f, data: enc('model 2') } : f));
    expect(modelVersion(newWasm, '1.4.0')).not.toBe(base);
    expect(modelVersion(newModel, '1.4.0')).not.toBe(base);
    expect(modelVersion(runtime, '1.5.0')).not.toBe(base);
  });

  it('stays for files with their version in the name, so phones keep the other 21 MB', () => {
    const detector = { path: 'models/efficientdet_lite0_int8_v1.tflite', data: enc('detector') };
    expect(modelVersion([...runtime, detector], '1.4.0')).toBe(modelVersion(runtime, '1.4.0'));
  });
});

describe('precacheUrls', () => {
  it('lists every built JS / CSS file, including the lazily loaded vision chunks, and the bundled fonts and game sprites, and nothing else', () => {
    const urls = precacheUrls([
      'index.html',
      'assets/main-abc.js',
      'assets/main-abc.js.map',
      'assets/main-def.css',
      'assets/vision.worker-123.js',
      'assets/mainThreadBackend-456.js',
      'assets/main-abc.js.br',
      'assets/main-abc.js.gz',
      'assets/font-1.woff2',
      'assets/font-1.woff2.br',
      'assets/old-font.woff',
      'assets/logo.png',
      'assets/blaster.frame-9.webp',
      'assets/lobby-0-idle-Ab1.webp',
    ]);
    expect(urls).toEqual(['/assets/blaster.frame-9.webp', '/assets/font-1.woff2', '/assets/main-abc.js', '/assets/main-def.css', '/assets/mainThreadBackend-456.js', '/assets/vision.worker-123.js']);
  });
});

describe('stampServiceWorker', () => {
  const source = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');

  it('stamps the real sw.js: shell version, model cache version and precache list', () => {
    const out = stampServiceWorker(source, { version: 'aaaaaaaaaaaa', modelVersion: 'bbbbbbbbbbbb', precache: ['/assets/vision.worker-1.js'] });
    expect(out).toContain("const VERSION = 'aaaaaaaaaaaa';");
    expect(out).toContain("const MODEL_VERSION = 'bbbbbbbbbbbb';");
    expect(out).toContain('const PRECACHE = ["/assets/vision.worker-1.js"];');
    // The model cache name is derived from MODEL_VERSION (a runtime upgrade gets a fresh cache).
    expect(out).toMatch(/const MODEL_CACHE = `neontag-models-\$\{MODEL_VERSION\}`;/);
    expect(out).not.toContain("'neontag-models-v1'");
  });

  it('refuses to ship a worker without the placeholders', () => {
    expect(() => stampServiceWorker("const VERSION = 'dev';", { version: 'a', modelVersion: 'b', precache: [] })).toThrow(/MODEL_VERSION/);
  });

  it('does not interpret $ patterns in the stamped values', () => {
    const out = stampServiceWorker(source, { version: 'v', modelVersion: 'm', precache: ["/assets/a$&b.js"] });
    expect(out).toContain('const PRECACHE = ["/assets/a$&b.js"];');
  });
});
