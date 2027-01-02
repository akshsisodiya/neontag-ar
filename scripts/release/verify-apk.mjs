#!/usr/bin/env node
// Checks a signed APK before it may be published, and writes the release's description (contract.mjs, METADATA_ASSET):
//   verify-apk.mjs --apk f.apk --version-name 1.0.7 --version-code 7 --cert <sha256> --above <last version code>
//                  --commit <sha> [--metadata out.json]
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { buildTool } from './android-sdk.mjs';
import { runMain } from './cli.mjs';
import { ABIS, DEBUG_CERT, PACKAGE_ID, apkAssetName, parseFingerprint, parseTag } from './contract.mjs';

/** What `apksigner verify --verbose --print-certs` says. */
export function parseSigner(output) {
  const certificates = new Set([...output.matchAll(/certificate SHA-256 digest: ([0-9a-f]{64})/g)].map((m) => m[1]));
  const strong = /^Verified using v(2|3|3\.1) scheme .*: true$/m.test(output);
  return { certificates: [...certificates], strong, debugName: /certificate DN: .*CN=Android Debug/i.test(output) };
}

/** What `aapt2 dump badging` says. */
export function parseBadging(output) {
  const pkg = /^package: name='([^']*)' versionCode='(\d+)' versionName='([^']*)'/m.exec(output);
  if (!pkg) throw new Error('The APK has no readable manifest');
  return {
    packageId: pkg[1],
    versionCode: Number(pkg[2]),
    versionName: pkg[3],
    minSdk: Number(/^(?:minSdkVersion|sdkVersion):'(\d+)'/m.exec(output)?.[1]),
    debuggable: /^application-debuggable/m.test(output),
    abis: [...(/^native-code: (.*)$/m.exec(output)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]).sort(),
  };
}

/** Every reason why this APK must not be published. */
export function problems(apk, signer, expected) {
  const out = [];
  if (signer.certificates.length !== 1) out.push(`${signer.certificates.length} signing certificates instead of one`);
  if (signer.debugName || signer.certificates.includes(DEBUG_CERT)) out.push('signed with a debug key');
  if (signer.certificates[0] !== expected.certificate) out.push(`signed with certificate ${signer.certificates[0]}, expected ${expected.certificate}: phones would refuse the update`);
  if (!signer.strong) out.push('no APK signature of scheme 2 or 3');
  if (apk.packageId !== PACKAGE_ID) out.push(`package ${apk.packageId} instead of ${PACKAGE_ID}`);
  if (apk.versionCode !== expected.versionCode || apk.versionName !== expected.versionName) {
    out.push(`version ${apk.versionName} (${apk.versionCode}) instead of ${expected.versionName} (${expected.versionCode})`);
  }
  if (!(apk.versionCode > expected.above)) out.push(`version code ${apk.versionCode} is not above the last release's ${expected.above}`);
  if (apk.debuggable) out.push('a debuggable build');
  const abis = [...expected.abis].sort();
  if (apk.abis.join() !== abis.join()) out.push(`CPU types ${apk.abis.join(', ') || 'none'} instead of ${abis.join(', ')}`);
  return out;
}

export function verifyApk(file, expected) {
  const signed = spawnSync(buildTool('apksigner'), ['verify', '--verbose', '--print-certs', file], { encoding: 'utf8' });
  if (signed.error) throw signed.error;
  if (signed.status !== 0) throw new Error(`The APK is not signed correctly: ${(signed.stderr + signed.stdout).replace(/^Picked up .*\n/gm, '').trim().slice(0, 800)}`);
  const apk = parseBadging(execFileSync(buildTool('aapt2'), ['dump', 'badging', file], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
  const found = problems(apk, parseSigner(signed.stdout), expected);
  // Phones with 16 KB memory pages load libraries straight from the APK only when they are aligned.
  if (spawnSync(buildTool('zipalign'), ['-c', '-P', '16', '4', file]).status !== 0) found.push('not aligned to 16 KB pages');
  // The licences of the drawing library ask for their text in every copy (ADR-0048). A ZIP file has the names of its files as plain text.
  const names = readFileSync(file);
  if (!names.includes('assets/third-party-notices.txt')) found.push('the notices for software by others are missing');
  // The app would work without it, but miss many people (ADR-0062).
  if (!names.includes('assets/models/efficientdet_lite0_int8_v1.tflite')) found.push('the person detector is missing');
  if (!names.includes('assets/sounds/hit.wav')) found.push('the sounds are missing');
  if (!names.includes('assets/fonts/LightOpsIcons.ttf')) found.push('the fonts are missing');
  if (found.length > 0) throw new Error(`This APK must not be published: ${found.join('; ')}`);
  return apk;
}

runMain(import.meta.url, async () => {
  const text = { type: 'string' };
  const { values: o } = parseArgs({
    options: { apk: text, 'version-name': text, 'version-code': text, cert: text, above: text, commit: text, metadata: text, abis: text },
  });
  const version = parseTag(`v${o['version-name']}`);
  const certificate = parseFingerprint(o.cert);
  if (!o.apk || !version || String(version.versionCode) !== o['version-code'] || !certificate || !/^\d+$/.test(o.above ?? '')) {
    throw new Error('Usage: verify-apk.mjs --apk <file> --version-name 1.0.7 --version-code 7 --cert <sha256> --above <last version code> [--commit <sha> --metadata <file>]');
  }
  const { tag, versionName, versionCode } = version;
  const abis = o.abis ? o.abis.split(',') : ABIS;
  const apk = verifyApk(o.apk, { versionName, versionCode, certificate, above: Number(o.above), abis });
  const bytes = readFileSync(o.apk);
  const metadata = {
    schema: 1,
    tag,
    versionName,
    versionCode,
    commit: o.commit ?? null,
    package: PACKAGE_ID,
    minSdk: apk.minSdk,
    abis: apk.abis,
    apk: { name: apkAssetName(versionName), size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
    certificateSha256: certificate,
  };
  if (o.metadata) writeFileSync(o.metadata, `${JSON.stringify(metadata, null, 2)}\n`);
  console.log(`${basename(o.apk)} may be published:\n${JSON.stringify(metadata, null, 2)}`);
});
