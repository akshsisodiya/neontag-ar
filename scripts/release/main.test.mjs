// The scripts as the workflow starts them, not as a rehearsal: a real git history, a fake GitHub, a fake web server.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { relation } from './changes.mjs';
import { PACKAGE_ID } from './contract.mjs';
import { FakeGitHub } from './fake-github.mjs';

const K1 = '11'.repeat(32);
const K2 = '22'.repeat(32);
let dir, fake;
/** main: start - app (changes the server) - docs (changes a document); side: another history after start. */
let start, app, docs, side;

const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
const commit = (file, message) => {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), message);
  git('add', '.');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'release-main-'));
  git('init', '-q', '-b', 'main');
  start = commit('server/a.ts', 'Start');
  app = commit('server/b.ts', 'A feature');
  docs = commit('docs/x.md', 'Write');
  git('checkout', '-qb', 'side', start);
  side = commit('server/c.ts', 'Elsewhere');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(async () => {
  fake = new FakeGitHub();
  fake.order = (base, head) => {
    const r = relation(base, head, dir);
    return r === 'same' ? 'identical' : r;
  };
  await fake.start();
});
afterEach(() => fake.stop());

async function run(script, env, args = []) {
  const output = join(dir, '..', `${dir.split(/[\\/]/).at(-1)}-output`);
  writeFileSync(output, '');
  const child = spawn(process.execPath, [new URL(script, import.meta.url).pathname, ...args], {
    cwd: dir,
    env: { PATH: process.env.PATH, GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: fake.url, GITHUB_TOKEN: 't', GITHUB_REF: 'refs/heads/main', DRY_RUN: 'false', GITHUB_OUTPUT: output, ...env },
  });
  let text = '';
  child.stdout.on('data', (d) => (text += d));
  child.stderr.on('data', (d) => (text += d));
  const status = await new Promise((r) => child.on('close', r));
  const outputs = Object.fromEntries(readFileSync(output, 'utf8').split('\n').filter(Boolean).map((l) => l.split(/=(.*)/s)));
  rmSync(output);
  return { status, text, outputs };
}

describe('plan.mjs', () => {
  const plan = (env) => run('./plan.mjs', { HAS_KEYSTORE: 'true', HAS_PASSWORD: 'true', CERT_SHA256: K1, ...env });

  it('releases a feature with the next number, but not a document', async () => {
    fake.addRelease('v0.0.4', start, { certificateSha256: K1 });
    expect(await plan({ COMMIT: app })).toMatchObject({ status: 0, outputs: { release: 'true', dry_run: 'false', version_code: '5', last_version_code: '4' } });
    fake.tags[0].sha = app;
    expect(await plan({ COMMIT: docs })).toMatchObject({ status: 0, outputs: { release: 'false' } });
    expect(await plan({ COMMIT: docs, REBUILD: 'true' })).toMatchObject({ status: 0, outputs: { release: 'true' } });
  });

  it('makes no release of an older commit or from another branch', async () => {
    fake.addRelease('v0.0.4', docs, { certificateSha256: K1 });
    expect(await plan({ COMMIT: app })).toMatchObject({ status: 0, outputs: { release: 'false' } });
    expect(await plan({ COMMIT: side })).toMatchObject({ status: 1, text: expect.stringContaining('main only'), outputs: {} });
    expect(await plan({ COMMIT: docs, REBUILD: 'true', GITHUB_REF: 'refs/heads/x' })).toMatchObject({ status: 1, outputs: {} });
  });

  it('stops without the key', async () => {
    const { status, text, outputs } = await plan({ COMMIT: app, HAS_KEYSTORE: 'false', CERT_SHA256: '' });
    expect(status).toBe(1);
    expect(text).toContain('Missing: secret NEONTAG_KEYSTORE_BASE64, variable NEONTAG_CERT_SHA256');
    expect(outputs).toEqual({});
  });

  it('refuses a changed key; new_key alone makes a release with it, also when nothing else changed', async () => {
    fake.addRelease('v0.0.4', start, { certificateSha256: K1 });
    expect(await plan({ COMMIT: app, CERT_SHA256: K2 })).toMatchObject({ status: 1, text: expect.stringContaining('differs from the certificate of v0.0.4') });
    fake.tags[0].sha = docs;
    expect(await plan({ COMMIT: docs, CERT_SHA256: K2, NEW_KEY: 'true' })).toMatchObject({ status: 0, outputs: { release: 'true', version_code: '5' } });
  });

  it('releases after a release with the old application ID, but still only with the same key', async () => {
    fake.addRelease('v0.0.4', start, { certificateSha256: K1, package: 'com.neontag.ar' });
    expect(await plan({ COMMIT: app })).toMatchObject({ status: 0, outputs: { release: 'true', version_code: '5' } });
    expect(await plan({ COMMIT: app, CERT_SHA256: K2 })).toMatchObject({ status: 1, text: expect.stringContaining('differs from the certificate') });
  });

  it('refuses to go on when no release tells its certificate', async () => {
    fake.tags.push({ name: 'v0.0.4', sha: start });
    expect(await plan({ COMMIT: app })).toMatchObject({ status: 1, text: expect.stringContaining('nobody can tell') });
  });
});

describe('publish.mjs', () => {
  let release;
  beforeEach(() => void (release = mkdtempSync(join(tmpdir(), 'release-files-'))));
  afterEach(() => rmSync(release, { recursive: true, force: true }));

  const publish = (sha, env = {}, certificateSha256 = K1) => {
    const apk = { name: 'lightops-1.0.5.apk', size: 3, sha256: createHash('sha256').update('apk').digest('hex') };
    writeFileSync(join(release, apk.name), 'apk');
    writeFileSync(join(release, 'neontag-release.json'), JSON.stringify({ tag: 'v1.0.5', versionName: '1.0.5', versionCode: 5, commit: sha, package: PACKAGE_ID, minSdk: 28, apk, certificateSha256 }));
    return run('./publish.mjs', { COMMIT: sha, ...env }, [release]);
  };
  const made = () => fake.releases.find((r) => r.tag_name === 'v1.0.5');
  const wrote = () => fake.calls.filter((c) => !c.startsWith('GET'));

  it('publishes the next release', async () => {
    fake.addRelease('v1.0.4', start, { certificateSha256: K1 });
    expect(await publish(app)).toMatchObject({ status: 0 });
    expect(made()).toMatchObject({ draft: false, target_commitish: app, body: expect.stringContaining('- A feature') });
    expect(made().body).toContain('updated in place');
  });

  it('explains the new application ID in the first release that has it, and in no later one', async () => {
    fake.addRelease('v1.0.3', start, { certificateSha256: K1, package: 'com.neontag.ar' });
    expect(await publish(app, { DRY_RUN: 'true' }, K2)).toMatchObject({ status: 0, text: expect.stringContaining('this is a separate app') });
    expect(await publish(app, {}, K2)).toMatchObject({ status: 1, text: expect.stringContaining('differs from the certificate') });
    expect(wrote()).toEqual([]);
    expect(await publish(app)).toMatchObject({ status: 0 });
    expect(made()).toMatchObject({ name: 'Light Ops 1.0.5', body: expect.stringContaining('remove the old app NeonTag AR') });

    fake.releases = [];
    fake.tags = [];
    fake.addRelease('v1.0.4', start, { certificateSha256: K1, package: PACKAGE_ID });
    expect(await publish(app)).toMatchObject({ status: 0 });
    expect(made().body).toContain('updated in place');
    expect(made().body).not.toContain('NeonTag');
  });

  it('repeats that explanation when the first release with the new ID was taken back, and still checks its key', async () => {
    fake.addRelease('v1.0.3', start, { certificateSha256: K1, package: 'com.neontag.ar' });
    fake.addRelease('v1.0.4', start, { certificateSha256: K1, package: PACKAGE_ID });
    fake.releases[1].prerelease = true;
    expect(await publish(app, {}, K2)).toMatchObject({ status: 1, text: expect.stringContaining('differs from the certificate of v1.0.4') });
    expect(await publish(app)).toMatchObject({ status: 0 });
    expect(made().body).toContain('this is a separate app');
    expect(made().body).toContain('NeonTag AR (version 1.0.3)');
    expect(made().body).not.toContain('updated in place');
  });

  it('explains the new ID also when the old app itself was taken back', async () => {
    fake.addRelease('v1.0.4', start, { certificateSha256: K1, package: 'com.neontag.ar' });
    fake.releases[0].prerelease = true;
    expect(await publish(app)).toMatchObject({ status: 0 });
    expect(made().body).toContain('this is a separate app');
  });

  it('checks the key again, because "Re-run failed jobs" does not plan again', async () => {
    fake.addRelease('v1.0.4', start, { certificateSha256: K1 });
    expect(await publish(app, {}, K2)).toMatchObject({ status: 1, text: expect.stringContaining('differs from the certificate of v1.0.4') });
    expect(wrote()).toEqual([]);
    expect(await publish(app, { NEW_KEY: 'true' }, K2)).toMatchObject({ status: 0 });
    expect(made().body).toContain('Uninstall it first');
  });

  it('writes nothing when the number is taken, the history is another one, the branch is wrong, or for a rehearsal', async () => {
    fake.addRelease('v1.0.5', start, { certificateSha256: K1 });
    expect(await publish(app)).toMatchObject({ status: 1, text: expect.stringContaining('Run all jobs again') });
    Object.assign(fake.tags[0], { name: 'v1.0.4', sha: side });
    expect(await publish(app)).toMatchObject({ status: 1, text: expect.stringContaining('diverged') });
    fake.tags[0].sha = start;
    expect(await publish(app, { GITHUB_REF: 'refs/heads/x' })).toMatchObject({ status: 1 });
    expect(await publish(app, { DRY_RUN: 'true' }, K2)).toMatchObject({ status: 0, text: expect.stringContaining('would create v1.0.5') });
    expect(wrote()).toEqual([]);
  });
});

describe('wait-for-web.mjs', () => {
  let web, running;
  beforeEach(async () => {
    web = createServer((_, res) => res.end(JSON.stringify({ ok: true, commit: running })));
    await new Promise((r) => web.listen(0, '127.0.0.1', r));
  });
  afterEach(() => new Promise((r) => web.close(r)));
  const wait = (env) => run('./wait-for-web.mjs', { COMMIT: app, SERVER_URL: `http://127.0.0.1:${web.address().port}`, TIMEOUT_MINUTES: '0.005', ...env });

  it('goes on with this commit or a newer one', async () => {
    for (running of [app, docs]) expect(await wait()).toMatchObject({ status: 0 });
  });

  it('does not go on with an older one, and stops early after a failed deploy', async () => {
    running = start;
    expect(await wait()).toMatchObject({ status: 1, text: expect.stringContaining(`last seen: it runs ${start}`) });
    fake.deployments = [{ id: 1, sha: app }];
    const answer = fake.answer.bind(fake);
    fake.answer = (method, path, ...rest) => (path === '/deployments/1/statuses' ? [200, [{ state: 'failure' }]] : answer(method, path, ...rest));
    expect(await wait({ TIMEOUT_MINUTES: '25' })).toMatchObject({ status: 1, text: expect.stringContaining('Render says') });
  });
});
