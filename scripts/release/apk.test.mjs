import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTool } from './android-sdk.mjs';
import { ABIS, DEBUG_CERT, parseFingerprint } from './contract.mjs';
import { decodeKeystore } from './sign-apk.mjs';
import { parseBadging, parseSigner, problems } from './verify-apk.mjs';

const cert = '5c1c34c0b46216052980717f6fe12639fe08bf169ec36d9efce9e91594a84cc5';
const signerText = (sha, name = 'Light Ops', scheme = 'v3') => `Verifies
Verified using v1 scheme (JAR signing): true
Verified using v2 scheme (APK Signature Scheme v2): ${scheme === 'v2'}
Verified using v3 scheme (APK Signature Scheme v3): ${scheme === 'v3'}
Number of signers: 1
V3.0 Signer: certificate DN: CN=${name}
V3.0 Signer: certificate SHA-256 digest: ${sha}
V3.0 Signer: public key SHA-256 digest: ${'0'.repeat(64)}
`;
const badgingText = `package: name='com.lightops.app' versionCode='7' versionName='1.0.7' platformBuildVersionName='17' compileSdkVersion='37'
minSdkVersion:'28'
targetSdkVersion:'37'
native-code: 'arm64-v8a' 'armeabi-v7a'
`;
const expected = { certificate: cert, versionName: '1.0.7', versionCode: 7, above: 6, abis: ABIS };
const check = (apk = {}, signer = signerText(cert), want = {}) => problems({ ...parseBadging(badgingText), ...apk }, parseSigner(signer), { ...expected, ...want });

describe('checks before an APK is published', () => {
  it('accepts the right APK', () => {
    expect(parseBadging(badgingText)).toEqual({ packageId: 'com.lightops.app', versionCode: 7, versionName: '1.0.7', minSdk: 28, debuggable: false, abis: ABIS });
    expect(check()).toEqual([]);
    expect(check({}, signerText(cert, 'Light Ops', 'v2'))).toEqual([]);
  });

  it('refuses everything else', () => {
    expect(check({}, signerText(DEBUG_CERT, 'Android Debug')).join()).toContain('debug key');
    expect(check({}, signerText('ab'.repeat(32)))).toEqual([expect.stringContaining('phones would refuse the update')]);
    expect(check({}, signerText(cert) + signerText('ab'.repeat(32)))).toEqual(['2 signing certificates instead of one']);
    expect(check({}, signerText(cert, 'Light Ops', 'v1'))).toEqual([expect.stringContaining('scheme 2 or 3')]);
    expect(check({ packageId: 'com.other' })).toHaveLength(1);
    expect(check({ versionName: '1.0-dev' })).toHaveLength(1);
    expect(check({}, undefined, { above: 7 })).toEqual([expect.stringContaining('not above')]);
    expect(check({ debuggable: true })).toEqual(['a debuggable build']);
    expect(check({ abis: ['arm64-v8a'] })).toHaveLength(1);
    expect(() => parseBadging('')).toThrow('manifest');
  });
});

describe('create-key.sh', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-key-'));
  const dir = join(root, 'my key');
  const create = (path) => spawnSync('bash', [new URL('./create-key.sh', import.meta.url).pathname, path], { encoding: 'utf8' });
  const text = (name) => readFileSync(join(dir, name), 'utf8').trim();
  let run;
  beforeAll(() => {
    run = create(dir);
  }, 60_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('writes a key that can be used, for this user only, and does not print it', () => {
    expect(run.status, run.stderr).toBe(0);
    expect(decodeKeystore(text('NEONTAG_KEYSTORE_BASE64.txt')).equals(readFileSync(join(dir, 'neontag-release.p12')))).toBe(true);
    expect(parseFingerprint(text('NEONTAG_CERT_SHA256.txt'))).toBe(text('NEONTAG_CERT_SHA256.txt'));
    expect(run.stdout).not.toContain(text('NEONTAG_KEYSTORE_PASSWORD.txt'));
    expect(existsSync(join(dir, 'key.pem'))).toBe(false);
    if (process.platform !== 'win32') expect(statSync(join(dir, 'neontag-release.p12')).mode & 0o077).toBe(0);
  });

  it('notices a text that was not copied completely', () => {
    const all = text('NEONTAG_KEYSTORE_BASE64.txt');
    expect(decodeKeystore(`${all.slice(0, 60)}\r\n${all.slice(60)}\n`).length).toBeGreaterThan(500);
    for (const bad of [all.slice(0, 3000), `${all}AAAA`, all.slice(4), 'hello']) expect(() => decodeKeystore(bad)).toThrow('Copy the whole text');
  });

  it('never replaces a key and never writes one into a repository', () => {
    expect(create(dir)).toMatchObject({ status: 1, stderr: expect.stringContaining('nothing was changed') });
    const repo = join(root, 'repo');
    mkdirSync(repo);
    spawnSync('git', ['init', '-q', repo]);
    expect(create(join(repo, 'key'))).toMatchObject({ status: 1, stderr: expect.stringContaining('inside a git repository') });
    expect(existsSync(join(repo, 'key'))).toBe(false);
  });
});

describe('create-key.sh when openssl fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-key-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  // Each case is the openssl command that fails; `x509` is the first step after the unencrypted key exists.
  it.each(['rand', 'req', 'pkcs12', 'x509'])('leaves nothing behind after "%s"', (step) => {
    const real = spawnSync('bash', ['-c', 'command -v openssl'], { encoding: 'utf8' }).stdout.trim();
    const bin = join(root, `bin-${step}`);
    mkdirSync(bin);
    // Small keys: this is about the failure.
    writeFileSync(join(bin, 'openssl'), `#!/usr/bin/env bash\n[ "$1" = ${step} ] && exit 1\nexec '${real}' "\${@/rsa:4096/rsa:2048}"\n`);
    chmodSync(join(bin, 'openssl'), 0o755);
    const home = join(root, `home-${step}`);
    const run = spawnSync('bash', [new URL('./create-key.sh', import.meta.url).pathname, join(home, 'key')], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    expect(run).toMatchObject({ status: 1, stderr: expect.stringContaining('No key was created') });
    expect(readdirSync(home)).toEqual([]);
  });
});

describe('verify-apk.mjs', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-verify-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  /** Runs the script with build tools that only print what the real ones would say. */
  const verify = ({ signer = signerText(cert), signed = true, aligned = true, content = 'assets/third-party-notices.txt assets/models/efficientdet_lite0_int8_v1.tflite assets/sounds/hit.wav assets/fonts/LightOpsIcons.ttf' } = {}) => {
    const tools = join(root, 'build-tools', '37.0.0');
    mkdirSync(tools, { recursive: true });
    const tool = (name, output, ok) => {
      writeFileSync(join(tools, name), `#!/bin/sh\ncat <<'END'\n${output}\nEND\nexit ${ok ? 0 : 1}\n`);
      chmodSync(join(tools, name), 0o755);
    };
    tool('apksigner', signer, signed);
    tool('aapt2', badgingText, true);
    tool('zipalign', '', aligned);
    writeFileSync(join(root, 'a.apk'), content);
    rmSync(join(root, 'out.json'), { force: true });
    const args = ['--apk', join(root, 'a.apk'), '--version-name', '1.0.7', '--version-code', '7', '--above', '6', '--cert', cert, '--commit', 'a'.repeat(40), '--metadata', join(root, 'out.json')];
    const run = spawnSync(process.execPath, [new URL('./verify-apk.mjs', import.meta.url).pathname, ...args], { encoding: 'utf8', env: { ...process.env, ANDROID_HOME: root } });
    return { ...run, written: existsSync(join(root, 'out.json')) };
  };

  it('describes a good APK', () => {
    expect(verify()).toMatchObject({ status: 0, written: true });
    expect(JSON.parse(readFileSync(join(root, 'out.json'), 'utf8'))).toMatchObject({ tag: 'v1.0.7', certificateSha256: cert, apk: { name: 'lightops-1.0.7.apk', size: 131 } });
  });

  it.each([
    ['another certificate', { signer: signerText('ab'.repeat(32)) }, 'phones would refuse'],
    ['no signature', { signed: false }, 'not signed correctly'],
    ['no alignment', { aligned: false }, '16 KB'],
    ['no notices', { content: 'apk' }, 'notices for software by others are missing'],
    ['no person detector', { content: 'apk' }, 'the person detector is missing'],
    ['no sounds', { content: 'apk' }, 'the sounds are missing'],
    ['no fonts', { content: 'apk' }, 'the fonts are missing'],
  ])('stops and writes nothing: %s', (_, how, message) => {
    expect(verify(how)).toMatchObject({ status: 1, written: false, stderr: expect.stringContaining(message) });
  });
});

it('uses the newest build tools', () => {
  const home = mkdtempSync(join(tmpdir(), 'release-sdk-'));
  for (const v of ['9.0.0', '37.0.0', '36.1.0', '38.0.0-rc1']) {
    mkdirSync(join(home, 'build-tools', v), { recursive: true });
    writeFileSync(join(home, 'build-tools', v, 'aapt2'), '');
  }
  expect(buildTool('aapt2', home)).toBe(join(home, 'build-tools', '37.0.0', 'aapt2'));
  expect(() => buildTool('apksigner', home)).toThrow('apksigner');
  rmSync(home, { recursive: true, force: true });
});
