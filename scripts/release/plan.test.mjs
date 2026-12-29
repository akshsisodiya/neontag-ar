import { describe, expect, it } from 'vitest';
import { DEBUG_CERT, parseTag } from './contract.mjs';
import { checkCertificate, decide, missingSetup, previousMetadata } from './plan.mjs';

const last = parseTag('v1.0.7');
const base = { dryRun: false, rebuild: false, last, order: 'ahead', files: [] };

describe('decide', () => {
  it('releases what reaches players', () => {
    expect(decide({ ...base, files: ['docs/STATUS.md', 'server/Room.ts'] }).release).toBe(true);
    expect(decide({ ...base, files: ['docs/STATUS.md', 'e2e/a.spec.ts'] }).release).toBe(false);
    expect(decide({ ...base, last: null, order: null }).release).toBe(true);
  });

  it('releases the same commit again only when asked to', () => {
    expect(decide({ ...base, order: 'same' }).release).toBe(false);
    expect(decide({ ...base, order: 'same', rebuild: true }).release).toBe(true);
  });

  it('never releases something older than the last release', () => {
    expect(decide({ ...base, order: 'behind' })).toEqual({ release: false, reason: expect.stringContaining('v1.0.7') });
    expect(() => decide({ ...base, order: 'behind', rebuild: true })).toThrow('newer than this commit');
    expect(() => decide({ ...base, order: 'diverged' })).toThrow('main only');
  });

  it('always rehearses on a pull request', () => {
    expect(decide({ ...base, dryRun: true, order: null }).release).toBe(true);
  });
});

describe('signing setup', () => {
  const good = 'ab'.repeat(32);

  it('names everything that is missing', () => {
    expect(missingSetup({ hasKeystore: false, hasPassword: false, certificate: ' ' })).toHaveLength(3);
    expect(missingSetup({ hasKeystore: true, hasPassword: false, certificate: good })).toEqual(['secret NEONTAG_KEYSTORE_PASSWORD']);
    expect(missingSetup({ hasKeystore: true, hasPassword: true, certificate: good })).toEqual([]);
  });

  it('refuses the debug key and a changed key', () => {
    const check = (certificate, previous, newKeyAllowed = false, lastTag = last) => () => checkCertificate(certificate, { last: lastTag, previous, newKeyAllowed });
    const same = { tag: 'v1.0.7', certificateSha256: good };
    const other = { tag: 'v1.0.7', certificateSha256: 'cd'.repeat(32) };
    expect(check(good, null, false, null)).not.toThrow(); // first release
    expect(check(good, same)).not.toThrow();
    expect(check(null, null, false, null)).toThrow('not a SHA-256');
    expect(check(DEBUG_CERT, other, true)).toThrow('debug');
    expect(check(good, other)).toThrow('differs from the certificate of v1.0.7');
    expect(check(good, other, true)).not.toThrow();
  });

  it('does not guess when the description of every release was deleted', () => {
    expect(() => checkCertificate(good, { last, previous: null, newKeyAllowed: false })).toThrow('v1.0.7 was released, but');
    expect(() => checkCertificate(good, { last, previous: null, newKeyAllowed: true })).not.toThrow();
  });

  it('takes the certificate from the newest published release', async () => {
    const release = (tag, draft = false, name = 'neontag-release.json') => ({ tag_name: tag, draft, assets: [{ name, url: `asset:${tag}` }] });
    const github = (releases, data = { certificateSha256: good }) => ({ releases: async () => releases, get: async (url) => ({ ...data, url }) });
    expect(await previousMetadata(github([]))).toBeNull();
    const list = [release('v1.0.9', true), release('v1.0.2'), release('v1.0.10'), release('v1.0.11', false, 'x.apk'), release('nightly')];
    expect(await previousMetadata(github(list))).toEqual({ tag: 'v1.0.10', certificateSha256: good, packageId: null });
    expect(await previousMetadata(github(list, { certificateSha256: good, package: 'com.neontag.ar' }))).toMatchObject({ packageId: 'com.neontag.ar' });
    await expect(previousMetadata(github(list, {}))).rejects.toThrow('v1.0.10 has no certificate');
  });
});
