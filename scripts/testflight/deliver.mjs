#!/usr/bin/env node
// Signs the archive with Apple's cloud signing, checks the signed app, and sends it to TestFlight when UPLOAD is "true".
//   node deliver.mjs <x.xcarchive>
// The API key is a file only while xcodebuild runs, readable by this user alone, in a folder of its own that is always deleted.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addSummary, need, runMain } from '../release/cli.mjs';
import { SECRETS, readSecrets } from './appstore.mjs';
import { verifyIpa } from './verify.mjs';

/** Export options (`xcodebuild -help`). `destination`: 'export' writes an .ipa, 'upload' sends it to App Store Connect. */
export function exportOptions(teamId, destination) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key>
	<string>app-store-connect</string>
	<key>destination</key>
	<string>${destination}</string>
	<key>teamID</key>
	<string>${teamId}</string>
	<key>signingStyle</key>
	<string>automatic</string>
	<key>manageAppVersionAndBuildNumber</key>
	<false/>
	<key>uploadSymbols</key>
	<true/>
</dict>
</plist>
`;
}

/** What the owner can do about a failed xcodebuild; '' when its own output has to say it. */
export function hint(log) {
  if (/cloud signing permission|cloud.managed distribution certificate/i.test(log)) {
    return 'The key may not sign for the App Store. Make a new Team Key with the access "Admin" and save its Key ID and .p8 text (docs/testflight.md, steps 1 and 3).';
  }
  if (/agreement/i.test(log) && /accept|expired|missing|updated/i.test(log)) return 'Apple waits for an agreement: sign in at https://developer.apple.com/account and accept it.';
  if (/No profiles for|No Team Found|not registered|No Accounts/i.test(log)) return 'Check that APPLE_TEAM_ID is the team that owns the app ID com.lightops.app.';
  if (/bundle version must be higher|already been (used|uploaded)|redundant binary/i.test(log)) return 'Apple already has this build number: start a new run with "Run workflow".';
  return '';
}

function xcodebuild(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('xcodebuild', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    const take = (from, to) => from.on('data', (d) => {
      to.write(d);
      log = (log + d).slice(-200_000);
    });
    take(child.stdout, process.stdout);
    take(child.stderr, process.stderr);
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`xcodebuild failed (${code}). ${hint(log) || 'The lines with "error:" above say why.'}`))));
  });
}

export async function deliver(archive, env, verify = verifyIpa) {
  const secrets = readSecrets(env);
  const expected = { version: need(env, 'VERSION'), build: need(env, 'BUILD') };
  const upload = env.UPLOAD === 'true';
  // Xcode and what it starts get the key file, not the secrets.
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !(name in SECRETS)));
  // The workflow deletes lightops-key-* once more, in case this process is killed.
  const dir = mkdtempSync(join(env.RUNNER_TEMP ?? tmpdir(), 'lightops-key-'));
  try {
    const key = join(dir, 'key.p8');
    writeFileSync(key, secrets.privateKey, { mode: 0o600 });
    const step = async (destination) => {
      const options = join(dir, `${destination}.plist`);
      const out = join(dir, destination);
      mkdirSync(out);
      writeFileSync(options, exportOptions(secrets.teamId, destination));
      await xcodebuild(
        ['-exportArchive', '-archivePath', archive, '-exportPath', out, '-exportOptionsPlist', options, '-allowProvisioningUpdates',
          '-authenticationKeyPath', key, '-authenticationKeyID', secrets.keyId, '-authenticationKeyIssuerID', secrets.issuerId],
        clean,
      );
      return out;
    };
    const out = await step('export');
    const ipa = readdirSync(out).find((f) => f.endsWith('.ipa'));
    if (!ipa) throw new Error('xcodebuild wrote no .ipa');
    verify(join(out, ipa), expected, secrets.teamId);
    console.log('The signed app is fine.');
    if (upload) await step('upload');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  addSummary(
    upload
      ? `**Sent to Apple: version ${expected.version}, build ${expected.build}.** It shows up in App Store Connect → TestFlight after Apple has processed it.`
      : `**Trial run: version ${expected.version}, build ${expected.build} was signed and checked. Nothing was sent.**`,
  );
}

async function main() {
  if (process.env.GITHUB_REF !== 'refs/heads/main') throw new Error('TestFlight builds are made from the branch main only');
  const archive = process.argv[2];
  if (!archive) throw new Error('Usage: deliver.mjs <x.xcarchive>');
  await deliver(archive, process.env);
}

runMain(import.meta.url, main, 'TestFlight');
