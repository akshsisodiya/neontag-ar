import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_HOST, DEFAULT_PORT, TEST_DELAY_MAX_MS, TEST_DELAY_MIN_MS, findProjectRoot, parseBonusHooks, parseConfig, type ConfigResult } from './config';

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
      bonusConfig: null,
      commit: null,
      clientAddress: { trust: { kind: 'off' }, header: null },
      warnings: [],
    });
  });

  it('TRUST_PROXY and CLIENT_IP_HEADER; the flag wins', () => {
    const c = (argv: string[], env: NodeJS.ProcessEnv) => cfg(parseConfig(argv, env, root, cwd));
    expect(c([], { TRUST_PROXY: '1', CLIENT_IP_HEADER: 'CF-Connecting-IP' })).toMatchObject({
      clientAddress: { trust: { kind: 'hops', hops: 1 }, header: 'cf-connecting-ip' },
      warnings: [],
    });
    expect(c(['--trust-proxy', '2'], { TRUST_PROXY: '1' }).clientAddress.trust).toEqual({ kind: 'hops', hops: 2 });
    expect(parseConfig(['--trust-proxy'], {}, root, cwd).ok).toBe(false);
  });

  it('a mistake in them trusts nobody and warns, but the server starts', () => {
    for (const env of [{ TRUST_PROXY: 'yes please' }, { CLIENT_IP_HEADER: 'x-real-ip' }, { TRUST_PROXY: '1', CLIENT_IP_HEADER: 'not a header' }]) {
      const c = cfg(parseConfig([], env, root, cwd));
      expect(c.clientAddress).toEqual({ trust: { kind: 'off' }, header: null });
      expect(c.warnings).toHaveLength(1);
    }
  });

  it('environment variables', () => {
    const c = cfg(
      parseConfig([], { PORT: '9000', HOST: '127.0.0.1', STATIC_DIR: 'build/web', HTTPS: '1', TLS_CERT: 'c.pem', TLS_KEY: '/k.pem', NO_QR: 'true' }, root, cwd),
    );
    expect(c).toMatchObject({ port: 9000, host: '127.0.0.1', staticDir: '/work/build/web', https: true, tlsCert: '/work/c.pem', tlsKey: '/k.pem', qr: false });
    expect(cfg(parseConfig([], { HTTPS: '0' }, root, cwd)).https).toBe(false);
    expect(cfg(parseConfig([], { PORT: '' }, root, cwd)).port).toBe(DEFAULT_PORT);
  });

  it('takes the commit from Render, and only a full commit id', () => {
    const commit = (v: string) => cfg(parseConfig([], { RENDER_GIT_COMMIT: v }, root, cwd)).commit;
    const sha = '0517f98b934ccab104525ba683de7cf6b3fbc51e';
    expect(commit(sha)).toBe(sha);
    expect(commit(` ${sha.toUpperCase()}\n`)).toBe(sha);
    for (const bad of ['', 'main', sha.slice(1), `${sha}0`, `"}${sha.slice(2)}`]) expect(commit(bad)).toBeNull();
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

describe('bonus test hooks (NEONTAG_TEST_HOOKS)', () => {
  it('are ignored unless NEONTAG_TEST_HOOKS is set', () => {
    const env = { BONUS_FIRST_MS: '1000', BONUS_INTERVAL_MS: '2000', BONUS_FORCE_REWARD: 'shield' };
    expect(cfg(parseConfig([], env, root, cwd)).bonusConfig).toBeNull();
    expect(cfg(parseConfig([], { ...env, NEONTAG_TEST_HOOKS: '0' }, root, cwd)).bonusConfig).toBeNull();
    expect(parseBonusHooks({ BONUS_FORCE_REWARD: 'nonsense' })).toBeNull();
  });

  it('with NEONTAG_TEST_HOOKS=1: parsed and clamped', () => {
    expect(cfg(parseConfig([], { NEONTAG_TEST_HOOKS: '1' }, root, cwd)).bonusConfig).toEqual({});
    expect(
      cfg(parseConfig([], { NEONTAG_TEST_HOOKS: '1', BONUS_FIRST_MS: '1000', BONUS_INTERVAL_MS: '2000', BONUS_FORCE_REWARD: 'shield' }, root, cwd))
        .bonusConfig,
    ).toEqual({ firstMs: 1000, intervalMs: 2000, forceReward: 'shield' });
    expect(parseBonusHooks({ NEONTAG_TEST_HOOKS: 'true', BONUS_FIRST_MS: '1', BONUS_INTERVAL_MS: '99999999' })).toEqual({
      firstMs: TEST_DELAY_MIN_MS,
      intervalMs: TEST_DELAY_MAX_MS,
    });
    expect(parseBonusHooks({ NEONTAG_TEST_HOOKS: '1', BONUS_FIRST_MS: '' })).toEqual({});
    expect(parseBonusHooks({ NEONTAG_TEST_HOOKS: '1', BONUS_FORCE_REWARD: 'shield, weapon' })).toEqual({ forceReward: ['shield', 'weapon'] });
  });

  it('invalid values are configuration errors', () => {
    const bad = (env: Record<string, string>) => {
      const r = parseConfig([], { NEONTAG_TEST_HOOKS: '1', ...env }, root, cwd);
      expect(r.ok).toBe(false);
      return r.ok ? '' : 'error' in r ? r.error : '';
    };
    expect(bad({ BONUS_FIRST_MS: 'soon' })).toContain('BONUS_FIRST_MS');
    expect(bad({ BONUS_INTERVAL_MS: '-5' })).toContain('BONUS_INTERVAL_MS');
    expect(bad({ BONUS_FORCE_REWARD: 'nova' })).toContain('BONUS_FORCE_REWARD');
    expect(bad({ BONUS_FORCE_REWARD: 'shield,' })).toContain('BONUS_FORCE_REWARD');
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
