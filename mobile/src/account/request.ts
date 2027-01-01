import type { AccountPorts } from '../logic';

const TIMEOUT_MS = 10_000;

/** AccountPorts.request for the phone apps: the session is a bearer token, never a cookie (SPEC §4.8). Rejects without a whole answer in time. */
export function accountRequest(server: string, token: () => string | null): AccountPorts['request'] {
  return async (method, path, body) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    const bearer = token();
    try {
      const res = await fetch(server + path, {
        method,
        credentials: 'omit',
        signal: abort.signal,
        headers: { ...(body && { 'Content-Type': 'application/json' }), ...(bearer && { Authorization: `Bearer ${bearer}` }) },
        ...(body && { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        // Empty (204), or the start page of a server without accounts.
      }
      return { status: res.status, body: json };
    } finally {
      clearTimeout(timer);
    }
  };
}
