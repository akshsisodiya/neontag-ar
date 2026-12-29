// Names and versions of an Android release. The native app's update notice (#76) relies on them: docs/release.md, "Contract".

export const PACKAGE_ID = 'com.lightops.app';
/** Machine-readable description of a release, attached to it beside the APK. */
export const METADATA_ASSET = 'neontag-release.json';
/** CPU types in the one APK: every phone with Android 9 or newer has one of them. */
export const ABIS = ['arm64-v8a', 'armeabi-v7a'];
/** SHA-256 of the React Native template's debug certificate, whose private key everybody has. */
export const DEBUG_CERT = 'fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c';

const TAG = /^v(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.([1-9]\d{0,8})$/;

/** `v1.0.7` -> { tag, versionName: '1.0.7', versionCode: 7, line: [1, 0] }; null for every other tag. */
export function parseTag(tag) {
  const m = TAG.exec(tag);
  if (!m) return null;
  return { tag, versionName: tag.slice(1), versionCode: Number(m[3]), line: [Number(m[1]), Number(m[2])] };
}

export const apkAssetName = (versionName) => `lightops-${versionName}.apk`;

/** The `NEONTAG_VERSION_LINE` of mobile/android/gradle.properties, for example '1.0'. */
export function readVersionLine(gradleProperties) {
  const line = /^NEONTAG_VERSION_LINE=(.*)$/m.exec(gradleProperties)?.[1]?.trim() ?? '';
  if (!parseTag(`v${line}.1`)) throw new Error(`NEONTAG_VERSION_LINE in mobile/android/gradle.properties must look like 1.0, not "${line}"`);
  return line;
}

/** The version with the highest version code among `tags` ([{ name, commit }]), with its commit; null when there is none. */
export function lastVersion(tags) {
  let last = null;
  for (const t of tags) {
    const v = parseTag(t.name);
    if (v && (!last || v.versionCode > last.versionCode)) last = { ...v, commit: t.commit };
  }
  return last;
}

/** The third number is the version code. It goes up with every release, also when the version line changes. */
export function nextVersion(last, line) {
  const next = parseTag(`v${line}.${(last?.versionCode ?? 0) + 1}`);
  if (!next) throw new Error(`No valid version after ${last?.tag} on the line ${line}`);
  if (last && (next.line[0] - last.line[0] || next.line[1] - last.line[1]) < 0) {
    throw new Error(`NEONTAG_VERSION_LINE went down: ${line} after ${last.tag}`);
  }
  return next;
}

/** 'AA:BB:..' or 'aabb..' -> 64 lower-case hex digits; null when it is not a SHA-256. */
export function parseFingerprint(text) {
  const hex = (text ?? '').trim().replace(/^.*=/, '').replaceAll(':', '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}
