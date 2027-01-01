// Command-line / environment configuration of the server process (SPEC §4.1).

import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { REWARD_KINDS, type RewardKind } from '../shared/constants';
import { parseAccountConfig, type AccountConfig } from './account/config';
import { TRUST_NOBODY, parseTrustProxy, type ClientAddressConfig, type TrustProxy } from './clientAddress';
import type { BonusConfig } from './Room';

export interface ServerConfig {
  port: number;
  host: string;
  /** Absolute path of the directory with the built client. */
  staticDir: string;
  https: boolean;
  /** User-provided certificate / key files (both or neither). */
  tlsCert: string | null;
  tlsKey: string | null;
  /** Print a QR code of the LAN URL in the startup banner (TTY only). */
  qr: boolean;
  /** Started by scripts/dev.mjs: the Vite dev server serves the client and proxies /ws here. */
  dev: boolean;
  /**
   * Test hooks (NEONTAG_TEST_HOOKS=1, E2E only; never set in production): bonus timing / reward overrides
   * from BONUS_FIRST_MS, BONUS_INTERVAL_MS, BONUS_FORCE_REWARD. null when the hooks are off.
   */
  bonusConfig: BonusConfig | null;
  /** Git commit this build was made from (Render sets RENDER_GIT_COMMIT); shown by /healthz. null = unknown. */
  commit: string | null;
  /** Where the client's address comes from (TRUST_PROXY, CLIENT_IP_HEADER; ADR-0046). */
  clientAddress: ClientAddressConfig;
  /** Optional sign-in (DATABASE_URL, AUTH_*; ADR-0059); null = off. */
  accounts: AccountConfig | null;
  /** Settings that were ignored, to be logged. */
  warnings: string[];
}

export type ConfigResult = { ok: true; config: ServerConfig } | { ok: false; help: true } | { ok: false; error: string };

export const DEFAULT_PORT = 8787;
/** Clamp range of the BONUS_*_MS test hooks. */
export const TEST_DELAY_MIN_MS = 500;
export const TEST_DELAY_MAX_MS = 60_000;
export const DEFAULT_HOST = '0.0.0.0';

export const USAGE = `Usage: node dist/server/index.mjs [options]

Options:
  --https            Serve over HTTPS (needed for phone cameras on the LAN). Uses TLS_CERT/TLS_KEY
                     if set, otherwise a self-signed certificate cached in certs/.
  --http             Force plain HTTP (overrides HTTPS=1).
  --port <n>         Port (default ${DEFAULT_PORT}, env PORT).
  --host <addr>      Bind address (default ${DEFAULT_HOST}, env HOST).
  --static <dir>     Built client directory (default dist/client, env STATIC_DIR).
  --trust-proxy <v>  Which proxies may say who the client is (env TRUST_PROXY; default off): the number of
                     proxies in front, or their addresses / CIDRs ("private" = private networks).
                     Read from X-Forwarded-For, or from the header named in CLIENT_IP_HEADER.
  --no-qr            Do not print the QR code of the LAN URL.
  --dev              Behind the Vite dev server (npm run dev): banner points to the Vite URLs.
  -h, --help         Show this help.

Environment: PORT, HOST, STATIC_DIR, HTTPS=1, TLS_CERT, TLS_KEY, NO_QR=1, TRUST_PROXY, CLIENT_IP_HEADER,
             RENDER_GIT_COMMIT (set by Render; shown by /healthz)
Optional sign-in: DATABASE_URL, AUTH_PUBLIC_ORIGIN, AUTH_SECRET, AUTH_APPLE_*, AUTH_GOOGLE_* (docs/sign-in.md)
Test only (never in production): NEONTAG_TEST_HOOKS=1 enables BONUS_FIRST_MS, BONUS_INTERVAL_MS
(${TEST_DELAY_MIN_MS}-${TEST_DELAY_MAX_MS}) and BONUS_FORCE_REWARD (weapon | shield | heal, or a comma-separated list cycled per claim).`;

const truthy = (v: string | undefined): boolean => v !== undefined && /^(1|true|yes|on)$/i.test(v.trim());

/** A full git commit id, lower case; null for anything else, so /healthz never repeats an odd environment value. */
export function parseCommit(raw: string | undefined): string | null {
  const v = raw?.trim().toLowerCase() ?? '';
  return /^[0-9a-f]{40}$/.test(v) ? v : null;
}

/** Walks up from `startDir` to the closest directory containing package.json (the project root). */
export function findProjectRoot(startDir: string, fallback: string = process.cwd()): string {
  let dir = resolve(startDir);
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return fallback;
    dir = parent;
  }
}

/** Bonus test hooks from the environment; only honoured with NEONTAG_TEST_HOOKS=1. A string is an error. */
export function parseBonusHooks(env: NodeJS.ProcessEnv): BonusConfig | null | string {
  if (!truthy(env.NEONTAG_TEST_HOOKS)) return null;
  const out: BonusConfig = {};
  const delay = (key: 'BONUS_FIRST_MS' | 'BONUS_INTERVAL_MS'): number | string | undefined => {
    const raw = env[key]?.trim();
    if (raw === undefined || raw === '') return undefined;
    if (!/^\d+$/.test(raw)) return `Invalid ${key}: "${raw}" is not a number of milliseconds`;
    return Math.min(TEST_DELAY_MAX_MS, Math.max(TEST_DELAY_MIN_MS, Number(raw)));
  };
  const first = delay('BONUS_FIRST_MS');
  if (typeof first === 'string') return first;
  if (first !== undefined) out.firstMs = first;
  const interval = delay('BONUS_INTERVAL_MS');
  if (typeof interval === 'string') return interval;
  if (interval !== undefined) out.intervalMs = interval;
  const force = env.BONUS_FORCE_REWARD?.trim();
  if (force !== undefined && force !== '') {
    // One kind, or a comma-separated list cycled per player claim (e.g. "shield,weapon").
    const kinds = force.split(',').map((k) => k.trim());
    for (const k of kinds) {
      if (!(REWARD_KINDS as readonly string[]).includes(k)) {
        return `Invalid BONUS_FORCE_REWARD: "${force}" (weapon, shield or heal, or a comma-separated list of them)`;
      }
    }
    out.forceReward = kinds.length === 1 ? (kinds[0] as RewardKind) : (kinds as RewardKind[]);
  }
  return out;
}

/**
 * A mistake here turns the limits per address off instead of stopping the server: they protect the game, players come first.
 */
export function parseClientAddress(trustProxy: string | undefined, headerName: string | undefined): { config: ClientAddressConfig; warnings: string[] } {
  const off = (warning: string): ReturnType<typeof parseClientAddress> => ({
    config: { trust: TRUST_NOBODY, header: null },
    warnings: [`${warning}. Client addresses behind a proxy stay unknown, limits per address are off for them.`],
  });
  const trust: TrustProxy | { error: string } = parseTrustProxy(trustProxy);
  if ('error' in trust) return off(trust.error);
  const header = headerName?.trim().toLowerCase() || null;
  if (header !== null && !/^[a-z0-9-]+$/.test(header)) return off('Invalid CLIENT_IP_HEADER: not a header name');
  if (header !== null && trust.kind === 'off') return off('CLIENT_IP_HEADER needs TRUST_PROXY');
  return { config: { trust, header }, warnings: [] };
}

function parsePort(raw: string, source: string): number | string {
  if (!/^\d+$/.test(raw.trim())) return `Invalid ${source}: "${raw}" is not a port number`;
  const n = Number(raw);
  return n >= 0 && n <= 65535 ? n : `Invalid ${source}: ${n} is out of range (0-65535)`;
}

/**
 * Flags win over environment variables, which win over defaults. Relative paths are resolved
 * against `cwd`; the default static dir is relative to the project root.
 */
export function parseConfig(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  projectRoot: string,
  cwd: string = process.cwd(),
): ConfigResult {
  let port: number | string = env.PORT !== undefined && env.PORT !== '' ? parsePort(env.PORT, 'PORT') : DEFAULT_PORT;
  let host = env.HOST && env.HOST.trim() ? env.HOST.trim() : DEFAULT_HOST;
  let staticDir = env.STATIC_DIR && env.STATIC_DIR.trim() ? resolve(cwd, env.STATIC_DIR.trim()) : join(projectRoot, 'dist', 'client');
  let https = truthy(env.HTTPS);
  let qr = !truthy(env.NO_QR);
  let dev = false;
  let trustProxy = env.TRUST_PROXY;
  const tlsCert = env.TLS_CERT && env.TLS_CERT.trim() ? resolve(cwd, env.TLS_CERT.trim()) : null;
  const tlsKey = env.TLS_KEY && env.TLS_KEY.trim() ? resolve(cwd, env.TLS_KEY.trim()) : null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    const eq = arg.indexOf('=');
    const flag = arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
    const inline = arg.startsWith('--') && eq > 0 ? arg.slice(eq + 1) : undefined;
    const value = (): string | null => {
      if (inline !== undefined) return inline;
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) return null;
      i++;
      return next;
    };
    switch (flag) {
      case '-h':
      case '--help':
        return { ok: false, help: true };
      case '--https':
        https = true;
        break;
      case '--http':
        https = false;
        break;
      case '--no-qr':
        qr = false;
        break;
      case '--dev':
        dev = true;
        break;
      case '--port': {
        const v = value();
        if (v === null) return { ok: false, error: '--port needs a value' };
        port = parsePort(v, '--port');
        break;
      }
      case '--host': {
        const v = value();
        if (v === null || !v.trim()) return { ok: false, error: '--host needs a value' };
        host = v.trim();
        break;
      }
      case '--trust-proxy': {
        const v = value();
        if (v === null || !v.trim()) return { ok: false, error: '--trust-proxy needs a value' };
        trustProxy = v;
        break;
      }
      case '--static': {
        const v = value();
        if (v === null || !v.trim()) return { ok: false, error: '--static needs a value' };
        staticDir = resolve(cwd, v.trim());
        break;
      }
      default:
        return { ok: false, error: `Unknown option: ${arg}\n\n${USAGE}` };
    }
  }

  if (typeof port === 'string') return { ok: false, error: port };
  const bonusConfig = parseBonusHooks(env);
  if (typeof bonusConfig === 'string') return { ok: false, error: bonusConfig };
  if ((tlsCert === null) !== (tlsKey === null)) {
    return { ok: false, error: 'TLS_CERT and TLS_KEY must be set together' };
  }
  const address = parseClientAddress(trustProxy, env.CLIENT_IP_HEADER);
  const accounts = parseAccountConfig(env);
  return {
    ok: true,
    config: {
      port, host, staticDir, https, tlsCert, tlsKey, qr, dev, bonusConfig,
      commit: parseCommit(env.RENDER_GIT_COMMIT),
      clientAddress: address.config,
      accounts: accounts.config,
      warnings: [...address.warnings, ...accounts.warnings],
    },
  };
}
