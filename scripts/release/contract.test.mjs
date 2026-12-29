import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PACKAGE_ID, apkAssetName, lastVersion, nextVersion, parseFingerprint, parseTag, readVersionLine } from './contract.mjs';

const project = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

describe('version contract', () => {
  it('reads version tags and nothing else', () => {
    expect(parseTag('v1.0.7')).toEqual({ tag: 'v1.0.7', versionName: '1.0.7', versionCode: 7, line: [1, 0] });
    for (const bad of ['1.0.7', 'v1.0', 'v1.0.0', 'v1.0.07', 'v01.0.7', 'v1.0.7-beta', 'v1.0.7\n', 'v1.0.1234567890']) expect(parseTag(bad)).toBeNull();
    expect(apkAssetName('1.0.7')).toBe('lightops-1.0.7.apk');
  });

  it('counts up from the highest version code, whatever the order or the line of the tags', () => {
    const tags = ['v1.0.9', 'v1.0.10', 'old', 'v0.9.3'].map((name) => ({ name, commit: `${name}-sha` }));
    const last = lastVersion(tags);
    expect(last).toMatchObject({ tag: 'v1.0.10', commit: 'v1.0.10-sha' });
    expect(nextVersion(last, '1.0').tag).toBe('v1.0.11');
    expect(nextVersion(last, '2.0')).toMatchObject({ tag: 'v2.0.11', versionCode: 11 });
    expect(nextVersion(lastVersion([]), '1.0').tag).toBe('v1.0.1');
    expect(() => nextVersion(last, '0.9')).toThrow('went down');
  });

  it('fits the Android project', () => {
    expect(readVersionLine(project('mobile/android/gradle.properties'))).toMatch(/^\d+\.\d+$/);
    expect(() => readVersionLine('NEONTAG_VERSION_LINE=1\n')).toThrow('must look like 1.0');
    expect(project('mobile/android/app/build.gradle')).toContain(`applicationId "${PACKAGE_ID}"`);
    const ids = project('mobile/ios/NeonTag.xcodeproj/project.pbxproj').match(/PRODUCT_BUNDLE_IDENTIFIER = [^;]+/g);
    expect(new Set(ids)).toEqual(new Set([`PRODUCT_BUNDLE_IDENTIFIER = ${PACKAGE_ID}`]));
    expect(project('.github/workflows/release.yml')).toContain(`release/${apkAssetName('$VERSION_NAME')}`);
  });

  it('reads fingerprints in the forms that openssl, keytool and people write', () => {
    const hex = 'ab'.repeat(32);
    const colons = Array(32).fill('AB').join(':');
    for (const text of [hex, colons, `sha256 Fingerprint=${colons}\n`]) expect(parseFingerprint(text)).toBe(hex);
    for (const bad of [undefined, '', 'ab', `${hex}ab`]) expect(parseFingerprint(bad)).toBeNull();
  });
});
