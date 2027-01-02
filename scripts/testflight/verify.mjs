#!/usr/bin/env node
// Is this what TestFlight should get? Looks into a built app, before and after signing. macOS only (plutil, lipo, codesign).
//   node verify.mjs archive <x.xcarchive>      VERSION and BUILD from the environment
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { need, runMain } from '../release/cli.mjs';
import { PACKAGE_ID } from '../release/contract.mjs';

/** Apple accepts uploads built with this iOS SDK or a newer one (since 2026-04-28). */
export const MIN_SDK = 26;
/** Without one of these the app starts white, cannot find people (or misses many, without the person detector), is refused, has no sound, or lacks the licence texts of the drawing library (ADR-0048). */
export const NEEDED_FILES = ['NeonTagNotices.bundle/third-party-notices.txt', 'main.jsbundle', 'PrivacyInfo.xcprivacy', 'Assets.car', 'LaunchScreen.storyboardc', 'NeonTagModels.bundle/pose_landmarker_lite.task', 'NeonTagModels.bundle/pose_landmarker_full.task', 'NeonTagModels.bundle/efficientdet_lite0_int8_v1.tflite', 'NeonTagSounds.bundle/hit.wav', 'LightOpsIcons.ttf', 'Inter-SemiBold.ttf'];
export const COLLECTED = ['GameplayContent', 'OtherUsageData', 'PerformanceData'];

/** What is wrong with an app. `app`: { info, privacy, files, archs }, `expected`: { version, build }. */
export function appProblems({ info, privacy, files, archs }, { version, build }) {
  const problems = [];
  const expect = (what, is, should) => {
    if (JSON.stringify(is) !== JSON.stringify(should)) problems.push(`${what} is ${JSON.stringify(is) ?? 'missing'}, expected ${JSON.stringify(should)}`);
  };
  expect('Bundle ID', info.CFBundleIdentifier, PACKAGE_ID);
  expect('Name', info.CFBundleDisplayName, 'Light Ops');
  expect('Version', info.CFBundleShortVersionString, version);
  expect('Build number', info.CFBundleVersion, String(build));
  expect('Platform', info.DTPlatformName, 'iphoneos');
  expect('ITSAppUsesNonExemptEncryption', info.ITSAppUsesNonExemptEncryption, false);
  expect('Device family', info.UIDeviceFamily, [1]);
  expect('CPU types', archs, ['arm64']);
  if (!info.NSCameraUsageDescription) problems.push('The text of the camera question is missing');
  const sdk = Number.parseInt(/^iphoneos(\d+)/.exec(info.DTSDKName ?? '')?.[1] ?? '0', 10);
  if (sdk < MIN_SDK) problems.push(`Built with ${info.DTSDKName ?? 'an unknown SDK'}, Apple asks for iOS ${MIN_SDK} or newer`);
  for (const f of NEEDED_FILES) if (!files.includes(f)) problems.push(`${f} is not in the app`);
  // `pod install` rewrites the manifest: our answers have to survive it.
  const types = (privacy?.NSPrivacyCollectedDataTypes ?? []).map((t) => t.NSPrivacyCollectedDataType.replace('NSPrivacyCollectedDataType', '')).sort();
  expect('Collected data in PrivacyInfo.xcprivacy', types, COLLECTED);
  expect('Tracking in PrivacyInfo.xcprivacy', privacy?.NSPrivacyTracking, false);
  return problems;
}

/** What is wrong with the signature. `entitlements`: from the signed app. */
export function signatureProblems(entitlements, teamId) {
  const problems = [];
  if (!(entitlements['application-identifier'] ?? '').endsWith(`.${PACKAGE_ID}`)) problems.push('The signature has no application identifier for this app');
  if (entitlements['com.apple.developer.team-identifier'] !== teamId) problems.push('The signature belongs to another team than APPLE_TEAM_ID');
  if (entitlements['get-task-allow'] === true) problems.push('Signed for development, not for distribution');
  if (entitlements['beta-reports-active'] !== true) problems.push('The provisioning profile is not one for TestFlight and the App Store');
  return problems;
}

const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const plist = (file) => JSON.parse(run('plutil', '-convert', 'json', '-o', '-', file));

export function readApp(app) {
  const info = plist(join(app, 'Info.plist'));
  const privacy = join(app, 'PrivacyInfo.xcprivacy');
  return {
    info,
    privacy: existsSync(privacy) ? plist(privacy) : null,
    files: NEEDED_FILES.filter((f) => existsSync(join(app, f))),
    archs: run('lipo', '-archs', join(app, info.CFBundleExecutable)).trim().split(/\s+/),
  };
}

export function stopOn(problems) {
  if (problems.length) throw new Error(`This build must not go to TestFlight: ${problems.join('; ')}.`);
}

const onlyApp = (dir) => {
  const apps = readdirSync(dir).filter((f) => f.endsWith('.app'));
  if (apps.length !== 1) throw new Error(`Expected one app in ${dir}, found ${apps.length}`);
  return join(dir, apps[0]);
};

export function verifyArchive(archive, expected) {
  const app = readApp(onlyApp(join(archive, 'Products', 'Applications')));
  stopOn(appProblems(app, expected));
  return app;
}

/** The signed app as it would be sent. */
export function verifyIpa(ipa, expected, teamId) {
  const dir = mkdtempSync(join(tmpdir(), 'lightops-ipa-'));
  try {
    run('ditto', '-x', '-k', ipa, dir);
    const app = onlyApp(join(dir, 'Payload'));
    run('codesign', '--verify', '--deep', '--strict', app);
    const entitlements = join(dir, 'entitlements.plist');
    run('codesign', '--display', '--entitlements', entitlements, '--xml', app);
    stopOn([...appProblems(readApp(app), expected), ...signatureProblems(plist(entitlements), teamId)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const [kind, path] = process.argv.slice(2);
  if (kind !== 'archive' || !path) throw new Error('Usage: verify.mjs archive <x.xcarchive>');
  const { info } = verifyArchive(path, { version: need(process.env, 'VERSION'), build: need(process.env, 'BUILD') });
  console.log(`${info.CFBundleDisplayName} ${info.CFBundleShortVersionString} (${info.CFBundleVersion}), ${info.DTSDKName}, iOS ${info.MinimumOSVersion} or newer: fine`);
}

runMain(import.meta.url, main, 'TestFlight');
