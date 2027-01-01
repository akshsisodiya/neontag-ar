// AccountPorts.request for the web app: the session is a cookie that only the browser and the server see (SPEC §4.8).

import type { AccountPorts } from '../state/AccountStore';

export const ACCOUNT_TIMEOUT_MS = 10_000;

/** Rejects when there is no whole answer in time. */
export function accountRequest(fetcher: typeof fetch, timeoutMs = ACCOUNT_TIMEOUT_MS): AccountPorts['request'] {
  return async (method, path, body) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      // No `mode`: with 'same-origin' and our referrer policy the browser would send `Origin: null`, which the server refuses.
      const res = await fetcher(path, {
        method,
        cache: 'no-store',
        signal: abort.signal,
        ...(body && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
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
