// Static file serving for the built client (SPEC §4.1): MIME types, precompressed .br/.gz siblings,
// cache policy, SPA fallback, conditional requests, HEAD, and path-traversal safety.

import { createReadStream, type Stats } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, extname, isAbsolute, posix, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

export const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.tflite': 'application/octet-stream',
  '.binarypb': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.data': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.gz': 'application/gzip',
  '.br': 'application/octet-stream',
};

export function contentTypeFor(file: string): string {
  return MIME_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/** Headers added to every HTTP response of the server (static files, health check, errors). */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self)',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

export function applySecurityHeaders(res: ServerResponse): void {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
}

/**
 * Cache policy by URL and served file: HTML, the service worker and the manifest are always
 * revalidated; hashed build assets are immutable; ML models and the WASM runtime are cached a day.
 */
export function cacheControlFor(urlPath: string, file: string): string {
  const name = basename(file);
  const ext = extname(file).toLowerCase();
  if (ext === '.html' || ext === '.htm' || name === 'sw.js' || ext === '.webmanifest') return 'no-cache';
  if (urlPath.startsWith('/assets/')) return 'public, max-age=31536000, immutable';
  if (urlPath.startsWith('/models/') || urlPath.startsWith('/mediapipe/')) return 'public, max-age=86400';
  return 'public, max-age=3600';
}

export type Encoding = 'br' | 'gzip';

/**
 * Picks a content coding from Accept-Encoding among the available precompressed variants.
 * Honours q-values (q=0 = refused) and "*"; prefers brotli on equal preference.
 */
export function negotiateEncoding(
  header: string | string[] | undefined,
  available: { br: boolean; gzip: boolean },
): Encoding | null {
  if (!header || (!available.br && !available.gzip)) return null;
  const text = Array.isArray(header) ? header.join(',') : header;
  const q = new Map<string, number>();
  for (const part of text.split(',')) {
    const [rawName, ...params] = part.trim().split(';');
    const name = (rawName ?? '').trim().toLowerCase();
    if (!name) continue;
    let weight = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(p);
      if (m) weight = Number.parseFloat(m[1] ?? '1');
    }
    if (!Number.isFinite(weight)) weight = 0;
    q.set(name, weight);
  }
  const star = q.get('*') ?? 0;
  const qBr = available.br ? (q.get('br') ?? star) : 0;
  const qGz = available.gzip ? (q.get('gzip') ?? q.get('x-gzip') ?? star) : 0;
  if (qBr <= 0 && qGz <= 0) return null;
  return qBr >= qGz ? 'br' : 'gzip';
}

export interface StaticHandlerOptions {
  /** Directory to serve (resolved to an absolute path). */
  root: string;
  /** File served for extension-less paths that do not exist (SPA routes). Default index.html. */
  fallback?: string;
}

export type StaticHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

async function statFile(path: string): Promise<Stats | null> {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

function isInside(root: string, path: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

function sendText(res: ServerResponse, status: number, text: string, head: boolean): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const body = Buffer.from(text, 'utf8');
  res.setHeader('Content-Length', body.length);
  res.end(head ? undefined : body);
}

/** Weak validator: size + mtime of the served variant (so gzip / br / identity differ). */
function etagFor(st: Stats, encoding: Encoding | null): string {
  return `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}${encoding ? `-${encoding}` : ''}"`;
}

function notModified(req: IncomingMessage, etag: string, mtime: Date): boolean {
  const inm = req.headers['if-none-match'];
  if (inm !== undefined) {
    return inm
      .split(',')
      .map((t) => t.trim())
      .some((t) => t === '*' || t === etag || t.replace(/^W\//, '') === etag.replace(/^W\//, ''));
  }
  const ims = req.headers['if-modified-since'];
  if (ims) {
    const since = Date.parse(ims);
    // HTTP dates have second precision.
    if (Number.isFinite(since) && Math.floor(mtime.getTime() / 1000) <= Math.floor(since / 1000)) return true;
  }
  return false;
}

export function createStaticHandler(opts: StaticHandlerOptions): StaticHandler {
  const root = resolve(opts.root);
  const fallback = opts.fallback ?? 'index.html';
  let realRoot: string | null = null;

  async function getRealRoot(): Promise<string | null> {
    if (realRoot !== null) return realRoot;
    try {
      realRoot = await realpath(root);
    } catch {
      return null; // not built yet; retried on the next request
    }
    return realRoot;
  }

  return async function serveStatic(req, res) {
    const method = req.method ?? 'GET';
    const head = method === 'HEAD';
    if (method !== 'GET' && !head) {
      res.setHeader('Allow', 'GET, HEAD');
      sendText(res, 405, 'Method not allowed', false);
      return;
    }

    let pathname: string;
    try {
      // The URL parser already resolves literal and %2e dot segments; decoding can reveal more
      // (e.g. "..%2f"), which is caught by the segment checks below.
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    } catch {
      sendText(res, 400, 'Bad request', head);
      return;
    }
    if (pathname.includes('\0') || pathname.includes('\\') || !pathname.startsWith('/')) {
      sendText(res, 400, 'Bad request', head);
      return;
    }
    const segments = pathname.split('/');
    // No parent references and no dotfiles (except /.well-known).
    if (segments.some((s) => s === '..' || (s.startsWith('.') && s !== '.well-known'))) {
      sendText(res, 404, 'Not found', head);
      return;
    }

    const rootReal = await getRealRoot();
    if (rootReal === null) {
      sendText(res, 404, 'Not found (client not built: run `npm run build:client`)', head);
      return;
    }

    const normalized = posix.normalize(pathname);
    let file = resolve(rootReal, `.${normalized}`);
    if (!isAbsolute(file) || !isInside(rootReal, file)) {
      sendText(res, 404, 'Not found', head);
      return;
    }

    let st = await statFile(file);
    if (st?.isDirectory()) {
      file = resolve(file, 'index.html');
      st = await statFile(file);
    }
    if (!st?.isFile()) {
      // SPA route (no extension in the last segment) -> index.html; missing files -> 404.
      if (posix.extname(normalized) !== '') {
        sendText(res, 404, 'Not found', head);
        return;
      }
      file = resolve(rootReal, fallback);
      st = await statFile(file);
      if (!st?.isFile()) {
        sendText(res, 404, 'Not found (client not built: run `npm run build:client`)', head);
        return;
      }
    }

    // Symlinks must not lead outside the served directory.
    let real: string;
    try {
      real = await realpath(file);
    } catch {
      sendText(res, 404, 'Not found', head);
      return;
    }
    if (!isInside(rootReal, real)) {
      sendText(res, 404, 'Not found', head);
      return;
    }

    const original: Stats = st;
    const [brStat, gzStat] = await Promise.all([statFile(`${file}.br`), statFile(`${file}.gz`)]);
    // A sibling older than the original is stale (file edited without re-running precompress).
    const fresh = (s: Stats | null): boolean => s !== null && s.isFile() && s.mtimeMs >= original.mtimeMs;
    const hasBr = fresh(brStat);
    const hasGz = fresh(gzStat);
    const encoding = negotiateEncoding(req.headers['accept-encoding'], { br: hasBr, gzip: hasGz });
    const servedPath = encoding === 'br' ? `${file}.br` : encoding === 'gzip' ? `${file}.gz` : file;
    const servedStat = (encoding === 'br' ? brStat : encoding === 'gzip' ? gzStat : original) ?? original;

    const etag = etagFor(servedStat, encoding);
    res.setHeader('Content-Type', contentTypeFor(file));
    res.setHeader('Cache-Control', cacheControlFor(normalized, file));
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', original.mtime.toUTCString());
    if (hasBr || hasGz) res.setHeader('Vary', 'Accept-Encoding');

    if (notModified(req, etag, original.mtime)) {
      res.statusCode = 304;
      res.end();
      return;
    }

    if (encoding) res.setHeader('Content-Encoding', encoding === 'br' ? 'br' : 'gzip');
    res.setHeader('Content-Length', servedStat.size);
    res.statusCode = 200;
    if (head) {
      res.end();
      return;
    }
    try {
      await pipeline(createReadStream(servedPath), res);
    } catch {
      // Client went away or the file vanished mid-stream: nothing sensible left to send.
      if (!res.headersSent) sendText(res, 500, 'Internal server error', false);
      else res.destroy();
    }
  };
}
