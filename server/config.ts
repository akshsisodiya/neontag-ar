// Command-line / environment configuration of the server process (SPEC §4.1).

import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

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
}

export type ConfigResult = { ok: true; config: ServerConfig } | { ok: false; help: true } | { ok: false; error: string };

export const DEFAULT_PORT = 8787;
export const DEFAULT_HOST = '0.0.0.0';

export const USAGE = `Usage: node dist/server/index.mjs [options]

Options:
  --https            Serve over HTTPS (needed for phone cameras on the LAN). Uses TLS_CERT/TLS_KEY
                     if set, otherwise a self-signed certificate cached in certs/.
  --http             Force plain HTTP (overrides HTTPS=1).
  --port <n>         Port (default ${DEFAULT_PORT}, env PORT).
  --host <addr>      Bind address (default ${DEFAULT_HOST}, env HOST).
  --static <dir>     Built client directory (default dist/client, env STATIC_DIR).
  --no-qr            Do not print the QR code of the LAN URL.
  --dev              Behind the Vite dev server (npm run dev): banner points to the Vite URLs.
  -h, --help         Show this help.

Environment: PORT, HOST, STATIC_DIR, HTTPS=1, TLS_CERT, TLS_KEY, NO_QR=1`;

const truthy = (v: string | undefined): boolean => v !== undefined && /^(1|true|yes|on)$/i.test(v.trim());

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
  if ((tlsCert === null) !== (tlsKey === null)) {
    return { ok: false, error: 'TLS_CERT and TLS_KEY must be set together' };
  }
  return { ok: true, config: { port, host, staticDir, https, tlsCert, tlsKey, qr, dev } };
}
