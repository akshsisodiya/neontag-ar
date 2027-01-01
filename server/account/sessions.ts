// Session tokens and the two cookies (ADR-0059). `__Host-` makes the browser insist on Secure, Path=/ and no Domain: no other name can plant them.

import { createHash, randomBytes } from 'node:crypto';

export const SESSION_COOKIE = '__Host-lo_session';
export const FLOW_COOKIE = '__Host-lo_flow';
export const DAY_MS = 86_400_000;
export const SESSION_LIFE_MS = 180 * DAY_MS;
export const MAX_SESSIONS = 10;
export const FLOW_LIFE_MS = 600_000;

/** 32 random bytes as base64url, 43 characters. */
export const randomKey = (): string => randomBytes(32).toString('base64url');
export const sha256 = (text: string): Buffer => createHash('sha256').update(text).digest();

const cookie = (name: string, value: string, maxAgeSec: number): string => `${name}=${value}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Lax`;
export const sessionCookie = (token: string): string => cookie(SESSION_COOKIE, token, SESSION_LIFE_MS / 1000);
export const flowCookie = (sealed: Buffer): string => cookie(FLOW_COOKIE, sealed.toString('base64url'), FLOW_LIFE_MS / 1000);
export const clearCookie = (name: string): string => cookie(name, '', 0);

export function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}
