// Answers and request reading of the account endpoints (SPEC §4.8).

import type { IncomingMessage, ServerResponse } from 'node:http';
import { ACCOUNT_API_VERSION, ACCOUNT_ERRORS, API_PREFIX, AUTH_PREFIX, OPTIONS_PATH, type AccountErrorCode, type AuthOptions } from '../../shared/account';

const BODY_TIMEOUT_MS = 10_000;

/** Ends the request with this error. */
export class HttpError extends Error {
  constructor(
    readonly error: AccountErrorCode,
    readonly headers: Record<string, string> = {},
  ) {
    super(error);
  }
}

function send(res: ServerResponse, status: number, type: string, body: string, headers: Record<string, string | string[]> = {}): void {
  res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', ...headers });
  res.end(body); // Node leaves the body out for HEAD
}

export function sendJson(res: ServerResponse, body: object, headers: Record<string, string | string[]> = {}): void {
  send(res, 200, 'application/json', JSON.stringify(body), headers);
}

export function sendError(res: ServerResponse, error: AccountErrorCode, headers: Record<string, string | string[]> = {}): void {
  const retry: Record<string, string> = error === 'RATE_LIMITED' ? { 'Retry-After': '10' } : error === 'UNAVAILABLE' ? { 'Retry-After': '15' } : {};
  send(res, ACCOUNT_ERRORS[error], 'application/json', JSON.stringify({ error }), { ...retry, ...headers });
}

/** No body: a redirect, or 204. */
export function sendEmpty(res: ServerResponse, status: number, headers: Record<string, string | string[]> = {}): void {
  res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
  res.end();
}

export function allow(req: IncomingMessage, ...methods: string[]): void {
  if (!methods.includes(req.method ?? '')) throw new HttpError('METHOD_NOT_ALLOWED', { Allow: methods.join(', ') });
}

export const isAccountPath = (path: string): boolean => path.startsWith(API_PREFIX) || path.startsWith(AUTH_PREFIX);

/** All there is when sign-in is switched off, and for other names of this server than AUTH_PUBLIC_ORIGIN. */
export function answerOff(req: IncomingMessage, res: ServerResponse, path: string): void {
  if (path !== OPTIONS_PATH) return sendError(res, 'NOT_FOUND');
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 'METHOD_NOT_ALLOWED', { Allow: 'GET, HEAD' });
  const off: AuthOptions = { v: ACCOUNT_API_VERSION, status: 'off', providers: [] };
  return sendJson(res, off);
}

export function requireJson(req: IncomingMessage): void {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) throw new HttpError('UNSUPPORTED_TYPE');
}

/** A JSON object of at most `max` bytes. */
export async function readObject(req: IncomingMessage, max: number): Promise<Record<string, unknown>> {
  // The rest of a body that is too long is not read.
  const tooLarge = new HttpError('TOO_LARGE', { Connection: 'close' });
  if (Number(req.headers['content-length'] ?? 0) > max) throw tooLarge;
  const body = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => reject(new HttpError('BAD_REQUEST', { Connection: 'close' })), BODY_TIMEOUT_MS);
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= max) chunks.push(c);
      else {
        clearTimeout(timer);
        req.pause();
        reject(tooLarge);
      }
    });
    req.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });
    req.on('error', () => {
      clearTimeout(timer);
      reject(new HttpError('BAD_REQUEST'));
    });
  });
  try {
    const x: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    if (typeof x === 'object' && x !== null && !Array.isArray(x)) return x as Record<string, unknown>;
  } catch {
    // Said below.
  }
  throw new HttpError('BAD_REQUEST');
}

// --- pages -------------------------------------------------------------------------------------------------------

const CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A small page without a script: a sentence and a button. With `jump` the browser goes to the button's address by itself, if it may. */
export function sendPage(
  res: ServerResponse,
  status: number,
  page: { title: string; text: string; button: string; href: string; jump?: boolean },
  headers: Record<string, string | string[]> = {},
): void {
  const href = esc(page.href);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
${page.jump ? `<meta http-equiv="refresh" content="0;url=${href}">\n` : ''}<title>${esc(page.title)} - Light Ops</title>
<style>
html{color-scheme:dark;background:#0a0d12;color:#f2f5f8;font:17px/1.5 system-ui,sans-serif}
body{margin:0;min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center}
main{box-sizing:border-box;width:100%;max-width:26rem;padding:2rem 1.5rem;text-align:center}
h1{margin:0 0 .5rem;font-size:1.5rem;line-height:1.25}
p{margin:0 0 1.75rem;color:#b4bec9}
a{display:block;padding:.9rem 1rem;border-radius:.9rem;background:#f2f5f8;color:#0a0d12;font-weight:600;text-decoration:none}
a:focus-visible{outline:3px solid #7cc4ff;outline-offset:3px}
</style>
</head>
<body><main><h1>${esc(page.title)}</h1><p>${esc(page.text)}</p><a href="${href}">${esc(page.button)}</a></main></body>
</html>
`;
  send(res, status, 'text/html', html, { 'Content-Security-Policy': CSP, ...headers });
}
