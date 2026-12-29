import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGitHub } from './fake-github.mjs';
import { GitHub } from './github.mjs';
import { checkStillNext, publish, readPackage } from './publish.mjs';

const commit = 'a'.repeat(40);
const older = 'b'.repeat(40);
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

let fake, github, pkg;
const metadata = { tag: 'v1.0.7', versionName: '1.0.7', versionCode: 7, commit, apk: { name: 'lightops-1.0.7.apk', size: 3, sha256: sha256('apk') } };

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  fake = new FakeGitHub();
  await fake.start();
  github = new GitHub({ repo: 'o/r', token: 't', api: fake.url, wait: async () => {} });
  pkg = {
    metadata,
    body: 'text',
    assets: [
      { name: 'lightops-1.0.7.apk', type: 'application/vnd.android.package-archive', bytes: Buffer.from('apk') },
      { name: 'neontag-release.json', type: 'application/json', bytes: Buffer.from('{}') },
    ],
  };
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fake.stop();
});

const published = () => fake.releases.filter((r) => !r.draft);
const nothingLeft = () => expect([fake.releases, fake.tags]).toEqual([[], []]);

describe('publish', () => {
  it('publishes only after every file is there', async () => {
    fake.releases.push({ id: 1, tag_name: 'v1.0.7', draft: true, assets: [] }, { id: 2, tag_name: 'v9.9.9', draft: true, assets: [] });
    await publish(github, pkg);
    expect(published()).toHaveLength(1);
    expect(published()[0]).toMatchObject({ tag_name: 'v1.0.7', target_commitish: commit, body: 'text', make_latest: 'true' });
    expect(published()[0].assets.map((a) => [a.name, a.type])).toEqual(pkg.assets.map((a) => [a.name, a.type]));
    expect(fake.tags).toEqual([{ name: 'v1.0.7', sha: commit }]);
    expect(fake.releases.map((r) => r.id)).not.toContain(1); // the leftover of a stopped run
    expect(fake.releases.map((r) => r.id)).toContain(2); // not ours
    expect(fake.calls.findIndex((c) => c.startsWith('PATCH'))).toBeGreaterThan(fake.calls.findLastIndex((c) => c.startsWith('POST /upload')));
  });

  it('starts over after a failed upload', async () => {
    let failures = 1;
    fake.fault = (method, path) => (path.startsWith('/upload') && failures-- > 0 ? 502 : undefined);
    await publish(github, pkg);
    expect(fake.releases).toHaveLength(1);
    expect(fake.releases[0].assets).toHaveLength(2);
  });

  it('leaves nothing behind when the upload keeps failing or is refused', async () => {
    for (const status of [502, 422]) {
      fake.fault = (_, path) => (path.startsWith('/upload') ? status : undefined);
      await expect(publish(github, pkg)).rejects.toThrow(String(status));
      nothingLeft();
    }
  });

  it('does not take an incomplete file', async () => {
    const answer = fake.answer.bind(fake);
    fake.answer = (method, path, ...rest) => {
      const [status, json] = answer(method, path, ...rest);
      return path.startsWith('/upload') ? [status, { ...json, size: 1 }] : [status, json];
    };
    await expect(publish(github, pkg)).rejects.toThrow('completely');
    nothingLeft();
  });

  it('removes the draft when GitHub refuses to publish it', async () => {
    fake.fault = (method) => (method === 'PATCH' ? 403 : undefined);
    await expect(publish(github, pkg)).rejects.toThrow('403');
    nothingLeft();
  });

  it('keeps a release whose answer got lost', async () => {
    fake.fault = (method) => (method === 'PATCH' ? 'late' : undefined);
    expect(await publish(github, pkg)).toMatchObject({ draft: false });
    expect(published()).toHaveLength(1);
  });

  it('never deletes a release that somebody published meanwhile', async () => {
    fake.releases.push({ id: 1, tag_name: 'v1.0.7', draft: false, assets: [] });
    vi.spyOn(github, 'releases').mockResolvedValue([{ id: 1, tag_name: 'v1.0.7', draft: true }]);
    await expect(publish(github, pkg)).rejects.toThrow('already published');
    expect(fake.releases.map((r) => r.id)).toEqual([1]);
  });

  it('reports a tag on another commit', async () => {
    fake.tags.push({ name: 'v1.0.7', sha: older });
    await expect(publish(github, pkg)).rejects.toThrow('its tag points to');
  });
});

describe('checkStillNext', () => {
  it('accepts a first release and the next one', async () => {
    expect(await checkStillNext(github, metadata)).toBeNull();
    fake.tags.push({ name: 'v1.0.6', sha: older });
    expect(await checkStillNext(github, metadata)).toMatchObject({ tag: 'v1.0.6', commit: older });
  });

  it('refuses a number that is taken and a commit that is too old', async () => {
    fake.tags.push({ name: 'v1.0.7', sha: older });
    await expect(checkStillNext(github, metadata)).rejects.toThrow('Run all jobs again');
    fake.tags = [{ name: 'v1.0.6', sha: older }];
    fake.order = 'behind';
    await expect(checkStillNext(github, metadata)).rejects.toThrow('does not contain v1.0.6');
    fake.order = 'diverged';
    await expect(checkStillNext(github, metadata)).rejects.toThrow('does not contain v1.0.6');
  });
});

describe('readPackage', () => {
  let dir;
  const write = (data = metadata, apk = 'apk') => {
    writeFileSync(join(dir, 'neontag-release.json'), JSON.stringify(data));
    writeFileSync(join(dir, 'lightops-1.0.7.apk'), apk);
  };
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'release-pkg-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('takes only the APK that was checked, for this commit', () => {
    write();
    expect(readPackage(dir, commit).assets.map((a) => a.name)).toEqual(['lightops-1.0.7.apk', 'neontag-release.json']);
    expect(() => readPackage(dir, older)).toThrow('built from');
    write(metadata, 'changed');
    expect(() => readPackage(dir, commit)).toThrow('SHA-256 differs');
    write({ ...metadata, versionCode: 8 });
    expect(() => readPackage(dir, commit)).toThrow('do not fit');
  });
});

it('repeats a request after a server error, not after a refusal, and knows a missing commit', async () => {
  let failures = 2;
  fake.fault = () => (failures-- > 0 ? 503 : undefined);
  expect(await github.tags()).toEqual([]);
  expect(fake.calls).toHaveLength(3);
  fake.calls = [];
  fake.fault = () => 403;
  await expect(github.tags()).rejects.toThrow('403');
  expect(fake.calls).toHaveLength(1);
  fake.fault = () => 404;
  expect(await github.compare(older, commit)).toBeNull();
});

it('reads every page', async () => {
  const pages = [Array.from({ length: 100 }, (_, i) => i), [100]];
  vi.spyOn(github, 'get').mockImplementation(async () => pages.shift());
  expect(await github.all('/tags')).toHaveLength(101);
});
