import { defaultSocketUrl } from '../logic';

/** The public game server (docs/deployment.md). */
export const DEFAULT_SERVER = 'https://neontag-ar.onrender.com';
/** Pages of the web app (client/public). Always the public ones: a player's own server says nothing about our app. */
export const PRIVACY_URL = `${DEFAULT_SERVER}/privacy/`;
export const SUPPORT_URL = `${DEFAULT_SERVER}/support/`;

const SERVER_RE = /^(https?):\/\/((?:[a-z0-9-]+\.)*[a-z0-9-]+|\[[0-9a-f:]+\])(:\d{1,5})?\/?$/i;

/**
 * Normalizes a typed server address to `http(s)://host[:port]`; null when it is not one. Without a scheme it is https.
 * http is for a server on the developer's own network; release builds refuse it (the system blocks clear text).
 */
export function parseServer(raw: string, allowHttp: boolean): string | null {
  const text = raw.trim();
  const m = SERVER_RE.exec(text.includes('://') ? text : `https://${text}`);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  if (scheme === 'http' && !allowHttp) return null;
  if (m[3] && Number(m[3].slice(1)) > 65535) return null;
  return `${scheme}://${m[2].toLowerCase()}${m[3] ?? ''}`;
}

/** WebSocket URL of a normalized server address. */
export function socketUrl(server: string): string {
  const [scheme, host] = server.split('://');
  return defaultSocketUrl({ protocol: `${scheme}:`, host });
}
