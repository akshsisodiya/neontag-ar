import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_HOST, DEFAULT_PORT, findProjectRoot, parseConfig, type ConfigResult } from './config';

const root = '/proj';
const cwd = '/work';

function cfg(r: ConfigResult) {
  if (!r.ok) throw new Error('help' in r ? 'help' : r.error);
  return r.config;
}

describe('parseConfig', () => {
  it('defaults', () => {
    expect(cfg(parseConfig([], {}, root, cwd))).toEqual({
      port: DEFAULT_PORT,
      host: DEFAULT_HOST,
      staticDir: '/proj/dist/client',
      https: false,
      tlsCert: null,
      tlsKey: null,
      qr: true,
      dev: false,
    });
  });

  it('environment variables', () => {
    const c = cfg(
      parseConfig([], { PORT: '9000', HOST: '127.0.0.1', STATIC_DIR: 'build/web', HTTPS: '1', TLS_CERT: 'c.pem', TLS_KEY: '/k.pem', NO_QR: 'true' }, root, cwd),
    );
    expect(c).toMatchObject({ port: 9000, host: '127.0.0.1', staticDir: '/work/build/web', https: true, tlsCert: '/work/c.pem', tlsKey: '/k.pem', qr: false });
    expect(cfg(parseConfig([], { HTTPS: '0' }, root, cwd)).https).toBe(false);
    expect(cfg(parseConfig([], { PORT: '' }, root, cwd)).port).toBe(DEFAULT_PORT);
  });

  it('flags win over the environment', () => {
    const c = cfg(parseConfig(['--https', '--port', '8789', '--host=::', '--static', '/srv/www', '--no-qr', '--dev'], { PORT: '1' }, root, cwd));
    expect(c).toMatchObject({ port: 8789, host: '::', staticDir: '/srv/www', https: true, qr: false, dev: true });
    expect(cfg(parseConfig(['--http'], { HTTPS: '1' }, root, cwd)).https).toBe(false);
    expect(cfg(parseConfig(['--port=0'], {}, root, cwd)).port).toBe(0);
  });

  it('errors and help', () => {
    expect(parseConfig(['--help'], {}, root, cwd)).toEqual({ ok: false, help: true });
    expect(parseConfig(['-h'], {}, root, cwd)).toEqual({ ok: false, help: true });
    const bad = (argv: string[], env: NodeJS.ProcessEnv = {}) => {
      const r = parseConfig(argv, env, root, cwd);
      return !r.ok && 'error' in r ? r.error : null;
    };
    expect(bad(['--port', 'abc'])).toMatch(/not a port/);
    expect(bad(['--port', '70000'])).toMatch(/out of range/);
    expect(bad(['--port'])).toMatch(/needs a value/);
    expect(bad(['--static', '--https'])).toMatch(/needs a value/);
    expect(bad(['--frobnicate'])).toMatch(/Unknown option/);
    expect(bad([], { PORT: '-1' })).toMatch(/PORT/);
    expect(bad([], { TLS_CERT: 'only-cert.pem' })).toMatch(/together/);
  });
});

describe('findProjectRoot', () => {
  it('walks up to the nearest package.json', async () => {
    const base = await mkdtemp(join(tmpdir(), 'neontag-root-'));
    try {
      await writeFile(join(base, 'package.json'), '{}');
      await mkdir(join(base, 'dist', 'server'), { recursive: true });
      expect(findProjectRoot(join(base, 'dist', 'server'))).toBe(base);
      expect(findProjectRoot(base)).toBe(base);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('finds this repository from the server directory', () => {
    expect(findProjectRoot(__dirname)).toBe(join(__dirname, '..'));
  });
});
