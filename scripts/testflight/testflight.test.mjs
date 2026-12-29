import { execFileSync, spawn } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, verify as verifySignature } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiToken, parsePrivateKey, readSecrets } from './appstore.mjs';
import { deliver, hint } from './deliver.mjs';
import { NEEDED_FILES, appProblems, signatureProblems } from './verify.mjs';
import { iosVersion } from './version.mjs';

const pem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const good = {
  APPLE_TEAM_ID: 'ABCDE12345',
  APP_STORE_CONNECT_KEY_ID: 'K3Y1234567',
  APP_STORE_CONNECT_ISSUER_ID: '69a6de70-0000-47e3-e053-5b8c7c11a4d1',
  APP_STORE_CONNECT_PRIVATE_KEY: pem,
};
const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

describe('secrets', () => {
  it('names every missing one, and the wrong ones without their value', () => {
    expect(() => readSecrets({})).toThrow(/Missing secrets: APPLE_TEAM_ID, APP_STORE_CONNECT_KEY_ID, APP_STORE_CONNECT_ISSUER_ID, APP_STORE_CONNECT_PRIVATE_KEY\./);
    let message = '';
    try {
      readSecrets({ ...good, APPLE_TEAM_ID: 'My Name', APP_STORE_CONNECT_PRIVATE_KEY: 'AuthKey_X.p8', APP_STORE_CONNECT_KEY_ID: ' ' });
    } catch (e) {
      message = e.message;
    }
    expect(message).toContain('Missing secrets: APP_STORE_CONNECT_KEY_ID.');
    expect(message).toContain('The secret APPLE_TEAM_ID does not look right');
    expect(message).toContain('The secret APP_STORE_CONNECT_PRIVATE_KEY does not look right');
    expect(message).not.toMatch(/My Name|AuthKey_X/);
  });

  it('accepts a key whose line breaks were lost, and only a P-256 key', () => {
    expect(readSecrets({ ...good, APP_STORE_CONNECT_PRIVATE_KEY: `  ${pem.replaceAll('\n', ' ')} ` }).privateKey).toBe(pem);
    expect(parsePrivateKey(pem.slice(0, -40))).toBeNull();
    expect(parsePrivateKey(generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }))).toBeNull();
  });

  it('makes a token as Apple describes it', () => {
    const token = apiToken(readSecrets(good), 1_800_000_000_000);
    const [head, body, signature] = token.split('.');
    expect(JSON.parse(Buffer.from(head, 'base64url'))).toEqual({ alg: 'ES256', kid: 'K3Y1234567', typ: 'JWT' });
    expect(JSON.parse(Buffer.from(body, 'base64url'))).toEqual({ iss: good.APP_STORE_CONNECT_ISSUER_ID, iat: 1_800_000_000, exp: 1_800_000_600, aud: 'appstoreconnect-v1' });
    expect(verifySignature('sha256', Buffer.from(`${head}.${body}`), { key: createPublicKey(pem), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true);
  });
});

describe('version', () => {
  it('takes the version line of the Android app and the number of the run', () => {
    expect(iosVersion('A=1\nNEONTAG_VERSION_LINE=1.2\n', '37')).toEqual({ version: '1.2', build: 37 });
    expect(() => iosVersion('NEONTAG_VERSION_LINE=1.2\n', '')).toThrow();
    expect(iosVersion(read('mobile/android/gradle.properties'), '1').version).toMatch(/^\d+\.\d+$/);
  });
});

describe('check.mjs', () => {
  let server, answer, asked;
  beforeEach(async () => {
    asked = [];
    answer = (url) => (url.pathname === '/v1/apps' ? { data: [{ id: '1', attributes: { bundleId: 'com.lightops.app.other' } }, { id: '7', attributes: { bundleId: 'com.lightops.app' } }] } : { data: [{ attributes: { version: '4' } }, { attributes: { version: '11' } }] });
    server = createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      asked.push([url, req.headers.authorization]);
      const a = answer(url);
      res.writeHead(a.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(a));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
  });
  afterEach(() => server.close());

  async function check(env) {
    const child = spawn(process.execPath, [new URL('check.mjs', import.meta.url).pathname], {
      env: { PATH: process.env.PATH, ...good, GITHUB_REF: 'refs/heads/main', BUILD: '12', VERSION: '1.0', APP_STORE_CONNECT_API: `http://127.0.0.1:${server.address().port}`, ...env },
    });
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.stderr.on('data', (d) => (text += d));
    const status = await new Promise((r) => child.on('close', r));
    expect(text).not.toContain(good.APP_STORE_CONNECT_KEY_ID);
    expect(text).not.toContain('PRIVATE KEY-----');
    return { status, text };
  }

  it('passes with a working key, the app and a new build number', async () => {
    const { status, text } = await check({});
    expect(text).toContain('Highest build at Apple: 11; this one: 12');
    expect(status).toBe(0);
    expect(asked.map(([u]) => u.pathname)).toEqual(['/v1/apps', '/v1/builds']);
    expect(asked[1][0].searchParams.get('filter[app]')).toBe('7');
    expect(asked[0][1]).toMatch(/^Bearer \S+\.\S+\.\S+$/);
  });

  it.each([
    ['another branch', { GITHUB_REF: 'refs/heads/x' }, null, 'branch main only'],
    ['a used build number', { BUILD: '11' }, null, 'start a new one'],
    ['a missing secret', { APPLE_TEAM_ID: '' }, null, 'Missing secrets: APPLE_TEAM_ID.'],
    ['a revoked key', {}, { status: 401, errors: [{ code: 'NOT_AUTHORIZED' }] }, 'does not accept the key'],
    ['a weak key', {}, { status: 403, errors: [{ code: 'FORBIDDEN_ERROR' }] }, 'access "Admin"'],
    ['an open agreement', {}, { status: 403, errors: [{ code: 'FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED' }] }, 'waits for an agreement'],
    ['no app', {}, { data: [] }, 'no app with the bundle ID com.lightops.app'],
  ])('stops at %s', async (_name, env, reply, message) => {
    if (reply) answer = () => reply;
    const { status, text } = await check(env);
    expect(text).toContain(message);
    expect(status).toBe(1);
  });
});

describe('verify.mjs', () => {
  const app = () => ({
    info: {
      CFBundleIdentifier: 'com.lightops.app', CFBundleDisplayName: 'Light Ops', CFBundleShortVersionString: '1.0', CFBundleVersion: '12', DTPlatformName: 'iphoneos',
      DTSDKName: 'iphoneos26.6', ITSAppUsesNonExemptEncryption: false, UIDeviceFamily: [1], NSCameraUsageDescription: 'x',
    },
    privacy: { NSPrivacyTracking: false, NSPrivacyCollectedDataTypes: ['PerformanceData', 'GameplayContent', 'OtherUsageData'].map((t) => ({ NSPrivacyCollectedDataType: `NSPrivacyCollectedDataType${t}` })) },
    files: [...NEEDED_FILES],
    archs: ['arm64'],
  });
  const expected = { version: '1.0', build: '12' };

  it('accepts a good app and names everything that is wrong with a bad one', () => {
    expect(appProblems(app(), expected)).toEqual([]);
    const bad = app();
    bad.info.CFBundleVersion = '1';
    bad.info.DTSDKName = 'iphoneos18.5';
    bad.files = bad.files.filter((f) => f !== 'main.jsbundle');
    bad.privacy = null;
    expect(appProblems(bad, expected).join('\n')).toMatch(/Build number is "1".*\n.*iphoneos18\.5.*\n.*main\.jsbundle.*\n.*Collected data.*\n.*Tracking/);
  });

  it('refuses an app without the licence texts of the drawing library', () => {
    const bad = app();
    bad.files = bad.files.filter((f) => !f.startsWith('NeonTagNotices'));
    expect(appProblems(bad, expected)).toEqual(['NeonTagNotices.bundle/third-party-notices.txt is not in the app']);
  });

  it('accepts only a signature for the store by the right team', () => {
    const signed = { 'application-identifier': 'ABCDE12345.com.lightops.app', 'com.apple.developer.team-identifier': 'ABCDE12345', 'beta-reports-active': true, 'get-task-allow': false };
    expect(signatureProblems(signed, 'ABCDE12345')).toEqual([]);
    expect(signatureProblems(signed, 'ZZZZZ12345')).toHaveLength(1);
    expect(signatureProblems({ ...signed, 'get-task-allow': true, 'beta-reports-active': undefined }, 'ABCDE12345')).toHaveLength(2);
    expect(signatureProblems({}, 'ABCDE12345')).toHaveLength(3);
  });
});

// A stand-in for xcodebuild: writes down what it was given and "exports" an empty .ipa.
describe('deliver.mjs', () => {
  let dir, env;
  const calls = () => readdirSync(join(dir, 'calls')).sort().map((f) => JSON.parse(readFileSync(join(dir, 'calls', f), 'utf8')));
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'testflight-test-'));
    mkdirSync(join(dir, 'calls'));
    mkdirSync(join(dir, 'bin'));
    const fake = join(dir, 'bin', 'xcodebuild');
    writeFileSync(fake, `#!${process.execPath}
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2), arg = (n) => a[a.indexOf(n) + 1];
const options = fs.readFileSync(arg('-exportOptionsPlist'), 'utf8');
const n = fs.readdirSync(${JSON.stringify(join(dir, 'calls'))}).length;
fs.writeFileSync(path.join(${JSON.stringify(join(dir, 'calls'))}, String(n)), JSON.stringify({ a, options, key: fs.readFileSync(arg('-authenticationKeyPath'), 'utf8'),
  mode: fs.statSync(arg('-authenticationKeyPath')).mode & 0o777, secrets: Object.keys(process.env).filter((k) => /APP_STORE|TEAM_ID/.test(k)) }));
if (process.env.FAIL) { console.error('error: exportArchive Cloud signing permission error'); process.exit(70); }
if (options.includes('<string>export</string>')) fs.writeFileSync(path.join(arg('-exportPath'), 'NeonTag.ipa'), '');
`);
    chmodSync(fake, 0o755);
    env = { ...good, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, RUNNER_TEMP: dir, VERSION: '1.0', BUILD: '12', UPLOAD: 'true' };
    vi.stubEnv('PATH', env.PATH);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });
  const keyFolders = () => readdirSync(dir).filter((f) => f.startsWith('lightops-key-'));

  it('signs, checks, then sends, and leaves no key behind', async () => {
    const checked = [];
    await deliver('/x.xcarchive', env, (ipa, expected, team) => checked.push([existsSync(ipa), expected, team, calls().length]));
    expect(checked).toEqual([[true, { version: '1.0', build: '12' }, 'ABCDE12345', 1]]);
    const [first, second] = calls();
    expect(calls()).toHaveLength(2);
    expect(first).toMatchObject({ key: pem, mode: 0o600, secrets: [] });
    expect(first.a).toEqual(expect.arrayContaining(['-exportArchive', '/x.xcarchive', '-allowProvisioningUpdates', 'K3Y1234567', good.APP_STORE_CONNECT_ISSUER_ID]));
    expect(first.a.join(' ')).not.toContain('PRIVATE KEY');
    expect(second.options).toContain('<string>upload</string>');
    expect(second.options).toContain('<string>app-store-connect</string>');
    expect(keyFolders()).toEqual([]);
  });

  it('sends nothing in a trial run', async () => {
    await deliver('/x.xcarchive', { ...env, UPLOAD: 'false' }, () => undefined);
    expect(calls()).toHaveLength(1);
    expect(calls()[0].options).not.toContain('<string>upload</string>');
  });

  it('sends nothing when the signed app is wrong, and still deletes the key', async () => {
    await expect(deliver('/x.xcarchive', env, () => { throw new Error('wrong app'); })).rejects.toThrow('wrong app');
    expect(calls()).toHaveLength(1);
    expect(keyFolders()).toEqual([]);
  });

  it('says what to do when the key may not sign', async () => {
    await expect(deliver('/x.xcarchive', { ...env, FAIL: '1' })).rejects.toThrow(/xcodebuild failed \(70\).*access "Admin"/);
    expect(keyFolders()).toEqual([]);
    expect(hint('ld: something else')).toBe('');
  });
});

describe('the iPhone project', () => {
  const project = read('mobile/ios/NeonTag.xcodeproj/project.pbxproj');
  const info = read('mobile/ios/NeonTag/Info.plist');

  it('is for iPhones, held sideways, and says that it has no own encryption', () => {
    expect(project.match(/TARGETED_DEVICE_FAMILY = [^;]+;/g)).toEqual(['TARGETED_DEVICE_FAMILY = 1;', 'TARGETED_DEVICE_FAMILY = 1;']);
    expect(info).toMatch(/ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/);
    expect(info).not.toMatch(/~ipad|UIInterfaceOrientationPortrait/);
    expect(info).toMatch(/NSAllowsArbitraryLoads<\/key>\s*<false\/>/);
  });

  it('ships the privacy manifest', () => {
    const resources = /Begin PBXResourcesBuildPhase section([\s\S]*?)End PBXResourcesBuildPhase/.exec(project)?.[1];
    expect(resources).toContain('PrivacyInfo.xcprivacy in Resources');
  });

  it('has an icon of 1024 x 1024 without transparency', () => {
    const png = readFileSync(new URL('mobile/ios/NeonTag/Images.xcassets/AppIcon.appiconset/AppIcon-1024.png', root));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1024, 1024]);
    expect(png[25]).toBe(2); // RGB; 4 and 6 have an alpha channel
    expect(png.includes('tRNS')).toBe(false);
  });
});

describe('the workflow', () => {
  const workflow = read('.github/workflows/testflight.yml');

  it('gives the secrets only to the two jobs without packages', () => {
    const job = (name) => new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-z]+:\\n|$)`).exec(workflow)?.[1] ?? '';
    for (const name of ['version', 'archive']) expect(job(name), name).not.toMatch(/secrets|environment/);
    for (const name of ['check', 'deliver']) {
      expect(job(name), name).toMatch(/environment: [&*]key-environment/);
      expect(job(name), name).toContain("if: github.event_name == 'workflow_dispatch'");
      expect(job(name), name).not.toMatch(/npm ci|npm install|bundle|pod install/);
    }
  });

  it('builds a pull request that changes a file of others that the pipeline needs', () => {
    const paths = /pull_request:\n([\s\S]*?)\npermissions:/.exec(workflow)?.[1];
    for (const f of ['scripts/release/cli.mjs', 'scripts/release/contract.mjs', 'scripts/fetch-assets.mjs', 'mobile/android/gradle.properties']) {
      expect(paths).toContain(`- '${f}'`);
      expect(existsSync(new URL(f, root)), f).toBe(true);
    }
  });

  it("uses only GitHub's own actions, each at a fixed commit", () => {
    const uses = [...workflow.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(5);
    for (const u of uses) expect(u).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
  });
});

it('has scripts that Node.js can read', () => {
  for (const f of ['appstore', 'check', 'deliver', 'verify', 'version']) execFileSync(process.execPath, ['--check', new URL(`${f}.mjs`, import.meta.url).pathname]);
});
