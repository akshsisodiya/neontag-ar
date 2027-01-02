// Static hosting tests: the real server on a random port serving a temporary directory.

import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGameServer, type GameServer } from './app';
import { cacheControlFor, contentTypeFor, negotiateEncoding } from './static';
import { quietLogger, rawRequest } from './test/helpers';

let base: string;
let root: string;
let server: GameServer;
let port: number;

const APP_JS = `export const answer = 42;\n${'console.log("neontag");\n'.repeat(200)}`;
const INDEX_HTML = '<!doctype html><html><head><title>Light Ops</title></head><body><div id="app"></div></body></html>';
const SECRET = 'top secret outside the static dir';
const WASM = Buffer.concat([Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), Buffer.alloc(4096, 7)]);
const BIG = Buffer.alloc(3 * 1024 * 1024 + 17, 'neon');

async function put(rel: string, data: string | Buffer): Promise<string> {
  const path = join(root, rel);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, data);
  return path;
}

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'neontag-static-'));
  root = join(base, 'client');
  await writeFile(join(base, 'secret.txt'), SECRET);
  await put('index.html', INDEX_HTML);
  await put('assets/app-3f2a1b.js', APP_JS);
  await put('assets/app-3f2a1b.js.gz', gzipSync(APP_JS, { level: 9 }));
  await put('assets/app-3f2a1b.js.br', brotliCompressSync(APP_JS));
  await put('assets/style-99.css', 'body{color:#E8F6FF}');
  await put('models/pose_landmarker_lite.task', Buffer.alloc(2048, 1));
  await put('mediapipe/wasm/vision_wasm_internal.wasm', WASM);
  await put('mediapipe/wasm/vision_wasm_internal.wasm.br', brotliCompressSync(WASM));
  await put('manifest.webmanifest', JSON.stringify({ name: 'Light Ops' }));
  await put('sw.js', 'self.addEventListener("fetch", () => {});');
  await put('icons/icon-192.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await put('robots.txt', 'User-agent: *');
  await put('sub/index.html', '<!doctype html><p>sub</p>');
  await put('.env', 'SECRET=1');
  await put('big.json', BIG);
  // A stale precompressed sibling (older than its source) must be ignored.
  const stale = await put('assets/stale.js', 'export const fresh = true;');
  const staleGz = await put('assets/stale.js.gz', gzipSync('export const fresh = false;'));
  await utimes(staleGz, new Date('2020-01-01'), new Date('2020-01-01'));
  await utimes(stale, new Date(), new Date());
  await symlink(join(base, 'secret.txt'), join(root, 'leak.txt'));

  server = createGameServer({ staticDir: root, tickMs: 0, keepaliveMs: 0, logger: quietLogger });
  port = (await server.listen(0, '127.0.0.1')).port;
});

afterAll(async () => {
  await server?.close();
  await rm(base, { recursive: true, force: true });
});

const get = (path: string, headers: Record<string, string> = {}, method = 'GET') => rawRequest(port, path, { headers, method });

describe('static files: types and bodies', () => {
  it.each([
    ['/index.html', 'text/html; charset=utf-8'],
    ['/assets/app-3f2a1b.js', 'text/javascript; charset=utf-8'],
    ['/assets/style-99.css', 'text/css; charset=utf-8'],
    ['/models/pose_landmarker_lite.task', 'application/octet-stream'],
    ['/mediapipe/wasm/vision_wasm_internal.wasm', 'application/wasm'],
    ['/manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
    ['/sw.js', 'text/javascript; charset=utf-8'],
    ['/icons/icon-192.png', 'image/png'],
    ['/robots.txt', 'text/plain; charset=utf-8'],
    ['/big.json', 'application/json; charset=utf-8'],
  ])('%s -> %s', async (path, type) => {
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe(type);
    expect(Number(res.headers['content-length'])).toBe(res.body.length);
  });

  it('streams large files intact', async () => {
    const res = await get('/big.json');
    expect(res.body.equals(BIG)).toBe(true);
  });

  it('serves / and directory indexes', async () => {
    expect((await get('/')).body.toString()).toBe(INDEX_HTML);
    expect((await get('/sub/')).body.toString()).toContain('<p>sub</p>');
    expect((await get('/sub')).body.toString()).toContain('<p>sub</p>');
  });

  it('adds the security headers', async () => {
    for (const res of [await get('/assets/app-3f2a1b.js'), await get('/nope.js')]) {
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['permissions-policy']).toBe('camera=(self)');
      expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
    }
  });

  it('unit helpers: content types', () => {
    expect(contentTypeFor('a/b/C.WASM')).toBe('application/wasm');
    expect(contentTypeFor('x.mjs')).toBe('text/javascript; charset=utf-8');
    expect(contentTypeFor('models/detector_v1.tflite')).toBe('application/octet-stream');
    expect(contentTypeFor('noext')).toBe('application/octet-stream');
  });
});

describe('static files: precompressed variants', () => {
  it('brotli when accepted (preferred over gzip)', async () => {
    const res = await get('/assets/app-3f2a1b.js', { 'Accept-Encoding': 'gzip, deflate, br' });
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers['vary']).toBe('Accept-Encoding');
    expect(res.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(res.body.equals(brotliCompressSync(APP_JS))).toBe(true);
    expect(Number(res.headers['content-length'])).toBe(res.body.length);
  });

  it('gzip when brotli is not accepted', async () => {
    const res = await get('/assets/app-3f2a1b.js', { 'Accept-Encoding': 'gzip' });
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.body.equals(gzipSync(APP_JS, { level: 9 }))).toBe(true);
    const q = await get('/assets/app-3f2a1b.js', { 'Accept-Encoding': 'br;q=0, gzip;q=0.5' });
    expect(q.headers['content-encoding']).toBe('gzip');
  });

  it('identity when nothing suitable is accepted (Vary still set)', async () => {
    for (const ae of [undefined, 'identity', 'deflate', 'br;q=0, gzip;q=0']) {
      const res = await get('/assets/app-3f2a1b.js', ae ? { 'Accept-Encoding': ae } : {});
      expect(res.headers['content-encoding']).toBeUndefined();
      expect(res.headers['vary']).toBe('Accept-Encoding');
      expect(res.body.toString()).toBe(APP_JS);
    }
  });

  it('only existing variants are used; no Vary without variants', async () => {
    const wasm = await get('/mediapipe/wasm/vision_wasm_internal.wasm', { 'Accept-Encoding': 'gzip' });
    expect(wasm.headers['content-encoding']).toBeUndefined();
    expect(wasm.body.equals(WASM)).toBe(true);
    const wasmBr = await get('/mediapipe/wasm/vision_wasm_internal.wasm', { 'Accept-Encoding': '*' });
    expect(wasmBr.headers['content-encoding']).toBe('br');
    expect(wasmBr.headers['content-type']).toBe('application/wasm');
    const css = await get('/assets/style-99.css', { 'Accept-Encoding': 'br, gzip' });
    expect(css.headers['content-encoding']).toBeUndefined();
    expect(css.headers['vary']).toBeUndefined();
  });

  it('ignores stale variants older than the original file', async () => {
    const res = await get('/assets/stale.js', { 'Accept-Encoding': 'gzip' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toBe('export const fresh = true;');
  });

  it('negotiateEncoding unit cases', () => {
    const both = { br: true, gzip: true };
    expect(negotiateEncoding('gzip, br', both)).toBe('br');
    expect(negotiateEncoding('gzip;q=1.0, br;q=0.8', both)).toBe('gzip');
    expect(negotiateEncoding('*;q=0.5, br;q=0', both)).toBe('gzip');
    expect(negotiateEncoding('x-gzip', both)).toBe('gzip');
    expect(negotiateEncoding('BR', both)).toBe('br');
    expect(negotiateEncoding('', both)).toBeNull();
    expect(negotiateEncoding(undefined, both)).toBeNull();
    expect(negotiateEncoding('br', { br: false, gzip: true })).toBeNull();
    expect(negotiateEncoding(['gzip', 'br;q=0.1'], both)).toBe('gzip');
  });
});

describe('static files: caching', () => {
  it.each([
    ['/assets/app-3f2a1b.js', 'public, max-age=31536000, immutable'],
    ['/models/pose_landmarker_lite.task', 'public, max-age=86400'],
    ['/mediapipe/wasm/vision_wasm_internal.wasm', 'public, max-age=86400'],
    ['/index.html', 'no-cache'],
    ['/', 'no-cache'],
    ['/sw.js', 'no-cache'],
    ['/manifest.webmanifest', 'no-cache'],
    ['/lobby', 'no-cache'],
    ['/assets/not-a-file', 'no-cache'], // SPA fallback is HTML, never immutable
    ['/icons/icon-192.png', 'public, max-age=3600'],
  ])('%s -> %s', async (path, cc) => {
    expect((await get(path)).headers['cache-control']).toBe(cc);
  });

  it('unit helper', () => {
    expect(cacheControlFor('/assets/x.js', '/r/assets/x.js')).toContain('immutable');
    expect(cacheControlFor('/models/detector_v1.tflite', '/r/models/detector_v1.tflite')).toBe('public, max-age=86400');
    expect(cacheControlFor('/foo', '/r/index.html')).toBe('no-cache');
  });

  it('ETag / Last-Modified revalidation -> 304, per encoding', async () => {
    const first = await get('/assets/app-3f2a1b.js', { 'Accept-Encoding': 'br' });
    const etag = String(first.headers['etag']);
    expect(etag).toMatch(/^W\/".+-br"$/);
    const again = await get('/assets/app-3f2a1b.js', { 'Accept-Encoding': 'br', 'If-None-Match': etag });
    expect(again.status).toBe(304);
    expect(again.body.length).toBe(0);
    expect(again.headers['vary']).toBe('Accept-Encoding');
    const otherEncoding = await get('/assets/app-3f2a1b.js', { 'Accept-Encoding': 'gzip', 'If-None-Match': etag });
    expect(otherEncoding.status).toBe(200);
    const lm = String(first.headers['last-modified']);
    expect((await get('/index.html', { 'If-Modified-Since': lm })).status).toBe(304);
    expect((await get('/index.html', { 'If-Modified-Since': 'Thu, 01 Jan 1970 00:00:00 GMT' })).status).toBe(200);
  });
});

describe('static files: routing and safety', () => {
  it('SPA fallback: extension-less paths get index.html', async () => {
    for (const path of ['/lobby', '/game/online', '/join?room=ABCD', '/results/']) {
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(res.body.toString()).toBe(INDEX_HTML);
    }
  });

  it('404 for missing files with an extension', async () => {
    for (const path of ['/missing.js', '/assets/app-000.js', '/models/none.task', '/favicon.ico']) {
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
    }
  });

  it('HEAD: headers without a body', async () => {
    const res = await get('/assets/app-3f2a1b.js', { 'Accept-Encoding': 'br' }, 'HEAD');
    expect(res.status).toBe(200);
    expect(res.body.length).toBe(0);
    expect(Number(res.headers['content-length'])).toBe(brotliCompressSync(APP_JS).length);
    expect(res.headers['content-encoding']).toBe('br');
    const missing = await get('/nothing.css', {}, 'HEAD');
    expect(missing.status).toBe(404);
    expect(missing.body.length).toBe(0);
  });

  it('only GET and HEAD are allowed', async () => {
    const res = await get('/index.html', {}, 'POST');
    expect(res.status).toBe(405);
    expect(res.headers['allow']).toBe('GET, HEAD');
    expect((await get('/index.html', {}, 'DELETE')).status).toBe(405);
  });

  it('blocks path traversal, encoded traversal, NUL bytes and backslashes', async () => {
    const attempts = [
      '/../secret.txt',
      '/..%2fsecret.txt',
      '/%2e%2e/secret.txt',
      '/%2e%2e%2fsecret.txt',
      '/assets/..%2f..%2fsecret.txt',
      '/assets/%2e%2e/%2e%2e/secret.txt',
      '/..%5csecret.txt',
      '/%5c..%5csecret.txt',
      '/secret.txt%00.js',
      '//../secret.txt',
      '/%252e%252e/secret.txt',
    ];
    for (const path of attempts) {
      const res = await get(path);
      expect(res.status, path).not.toBe(200);
      expect(res.body.toString(), path).not.toContain(SECRET);
    }
  });

  it('does not serve dotfiles or follow symlinks out of the root', async () => {
    expect((await get('/.env')).status).toBe(404);
    expect((await get('/%2eenv')).status).toBe(404);
    const leak = await get('/leak.txt');
    expect(leak.status).toBe(404);
    expect(leak.body.toString()).not.toContain(SECRET);
  });

  it('malformed percent-encoding -> 400', async () => {
    expect((await get('/%E0%A4%A')).status).toBe(400);
  });
});

describe('static files: missing build', () => {
  it('reports a missing client build with 404', async () => {
    const s = createGameServer({ staticDir: join(base, 'does-not-exist'), tickMs: 0, keepaliveMs: 0 });
    const p = (await s.listen(0, '127.0.0.1')).port;
    try {
      const res = await rawRequest(p, '/');
      expect(res.status).toBe(404);
      expect(res.body.toString()).toContain('npm run build:client');
      expect((await rawRequest(p, '/healthz')).status).toBe(200);
    } finally {
      await s.close();
    }
  });
});
