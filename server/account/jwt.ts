// JSON Web Tokens with node:crypto: checking the ones of Apple and Google (RS256), signing Apple's client secret (ES256).

import { createPublicKey, sign, verify, type JsonWebKey, type KeyObject } from 'node:crypto';

export type Claims = Record<string, unknown>;

interface Parts {
  header: Claims;
  claims: Claims;
  signed: Buffer;
  signature: Buffer;
}

function json(part: string): Claims | null {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) return null;
  try {
    const x: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Claims) : null;
  } catch {
    return null;
  }
}

function split(token: string): Parts | null {
  const [h = '', c = '', s = '', ...rest] = token.split('.');
  const header = json(h);
  const claims = json(c);
  if (!header || !claims || rest.length > 0 || !/^[A-Za-z0-9_-]+$/.test(s)) return null;
  return { header, claims, signed: Buffer.from(`${h}.${c}`), signature: Buffer.from(s, 'base64url') };
}

const KEYS_MAX_AGE_MS = 3_600_000;
const UNKNOWN_KEY_PAUSE_MS = 60_000;

/** The public keys of a provider, asked for when needed. */
export class KeySet {
  private keys = new Map<string, KeyObject>();
  private loadedAt = Number.NEGATIVE_INFINITY;
  private loading: Promise<void> | null = null;

  /** `load` rejects when the provider does not answer. */
  constructor(
    private readonly load: () => Promise<unknown>,
    private readonly clock: () => number,
  ) {}

  async find(kid: string): Promise<KeyObject | null> {
    const age = this.clock() - this.loadedAt;
    if (age >= KEYS_MAX_AGE_MS || (!this.keys.has(kid) && age >= UNKNOWN_KEY_PAUSE_MS)) {
      this.loading ??= this.reload().finally(() => {
        this.loading = null;
      });
      await this.loading;
    }
    return this.keys.get(kid) ?? null;
  }

  private async reload(): Promise<void> {
    const body = (await this.load()) as { keys?: unknown } | null;
    const list = Array.isArray(body?.keys) ? (body.keys as Claims[]) : [];
    const next = new Map<string, KeyObject>();
    for (const k of list) {
      if (k?.kty !== 'RSA' || typeof k.kid !== 'string' || (k.alg !== undefined && k.alg !== 'RS256') || (k.use !== undefined && k.use !== 'sig')) continue;
      try {
        next.set(k.kid, createPublicKey({ key: k as JsonWebKey, format: 'jwk' }));
      } catch {
        // Not a usable key.
      }
    }
    this.keys = next;
    this.loadedAt = this.clock();
  }
}

/** The claims when the signature is right, else what is wrong. Rejects when the keys cannot be had. */
export async function verifyRs256(token: string, keys: KeySet): Promise<{ claims: Claims } | { error: string }> {
  const parts = split(token);
  if (!parts) return { error: 'not a token' };
  if (parts.header.alg !== 'RS256' || typeof parts.header.kid !== 'string') return { error: 'wrong algorithm' };
  const key = await keys.find(parts.header.kid);
  if (!key) return { error: 'unknown key' };
  if (!verify('RSA-SHA256', parts.signed, key, parts.signature)) return { error: 'wrong signature' };
  return { claims: parts.claims };
}

const part = (x: object): string => Buffer.from(JSON.stringify(x)).toString('base64url');

export function signJwt(alg: 'ES256' | 'RS256', kid: string, claims: object, key: KeyObject): string {
  const text = `${part({ alg, kid, typ: 'JWT' })}.${part(claims)}`;
  // JWT wants the two numbers of an ES256 signature side by side, not in Node's default form.
  const signature = sign('sha256', Buffer.from(text), alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key);
  return `${text}.${signature.toString('base64url')}`;
}
