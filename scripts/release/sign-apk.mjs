#!/usr/bin/env node
// Signs an APK with the release key:  node scripts/release/sign-apk.mjs <unsigned.apk> <signed.apk>
// NEONTAG_KEYSTORE_BASE64 (a PKCS12 file with one key) and NEONTAG_KEYSTORE_PASSWORD come from the environment.
// The key exists as a file only while this script runs: readable by this user alone, outside the checkout.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { need, runMain } from './cli.mjs';
import { buildTool } from './android-sdk.mjs';

export function decodeKeystore(base64) {
  const text = base64.replace(/\s+/g, '');
  const bytes = Buffer.from(text, 'base64');
  // A PKCS12 file is one DER sequence, which starts with its own length: a text that was not copied completely is noticed.
  const whole = bytes.length > 500 && bytes[0] === 0x30 && (bytes[1] !== 0x82 || bytes.readUInt16BE(2) + 4 === bytes.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text) || !whole) {
    throw new Error('NEONTAG_KEYSTORE_BASE64 is not the base64 text of a PKCS12 key file. Copy the whole text again (docs/release.md).');
  }
  return bytes;
}

export function signApk({ input, output, keystore, password, tempRoot = process.env.RUNNER_TEMP || tmpdir() }) {
  const dir = mkdtempSync(join(tempRoot, 'neontag-key-')); // mode 700
  try {
    const file = join(dir, 'release.p12');
    writeFileSync(file, keystore, { mode: 0o600 });
    const { NEONTAG_KEYSTORE_BASE64: _, ...env } = process.env;
    const run = spawnSync(
      buildTool('apksigner'),
      ['sign', '--ks', file, '--ks-type', 'PKCS12', '--ks-pass', 'env:NEONTAG_KEYSTORE_PASSWORD', '--v4-signing-enabled', 'false', '--in', input, '--out', output],
      { encoding: 'utf8', env: { ...env, NEONTAG_KEYSTORE_PASSWORD: password } },
    );
    if (run.error) throw run.error;
    if (run.status !== 0) {
      const wrong = /password was incorrect|mac invalid/i.test(run.stderr);
      throw new Error(wrong ? 'NEONTAG_KEYSTORE_PASSWORD does not open the key in NEONTAG_KEYSTORE_BASE64' : `apksigner failed: ${run.stderr.replace(/^Picked up .*\n/gm, '').trim().slice(0, 1500)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

runMain(import.meta.url, async () => {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) throw new Error('Usage: sign-apk.mjs <unsigned.apk> <signed.apk>');
  signApk({ input, output, keystore: decodeKeystore(need(process.env, 'NEONTAG_KEYSTORE_BASE64')), password: need(process.env, 'NEONTAG_KEYSTORE_PASSWORD') });
  console.log(`Signed ${output}`);
});
