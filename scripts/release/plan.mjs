#!/usr/bin/env node
// First step of the release workflow: is there something to release, under which version, and is the signing key set up?
// Writes step outputs. Needs a checkout with the whole history.
import { readFileSync } from 'node:fs';
import { changedFiles, isAppChange, relation } from './changes.mjs';
import { addSummary, need, needCommit, runMain, setOutputs } from './cli.mjs';
import { DEBUG_CERT, METADATA_ASSET, lastVersion, nextVersion, parseFingerprint, parseTag, readVersionLine } from './contract.mjs';
import { GitHub } from './github.mjs';

/**
 * Everything since the last release counts, not only the newest merge: a merge whose run failed, or was replaced by a newer one
 * while it waited, is released by the next run.
 * `order`: relation of the last release's commit to this one; `files`: changed since then.
 */
export function decide({ dryRun, rebuild, last, order, files }) {
  if (dryRun) return { release: true, reason: 'Rehearsal: nothing is published' };
  if (!last) return { release: true, reason: 'First release' };
  if (order === 'diverged') throw new Error(`${last.tag} is not part of this branch's history. Release from main only.`);
  if (order === 'behind') {
    if (rebuild) throw new Error(`${last.tag} is newer than this commit. Start the workflow on the newest main instead of an old run.`);
    return { release: false, reason: `Already part of ${last.tag}, which is newer` };
  }
  const changed = files.filter(isAppChange);
  if (changed.length > 0) return { release: true, reason: `${changed.length} files that reach players changed since ${last.tag}, for example ${changed[0]}` };
  if (rebuild) return { release: true, reason: `Asked for by hand; nothing that reaches players changed since ${last.tag}` };
  return { release: false, reason: `Nothing that reaches players changed since ${last.tag}. To release anyway, start the workflow by hand with "rebuild"` };
}

/** Names of what the owner still has to set up. The workflow passes only whether a secret exists, never the secret. */
export function missingSetup({ hasKeystore, hasPassword, certificate }) {
  const missing = [];
  if (!hasKeystore) missing.push('secret NEONTAG_KEYSTORE_BASE64');
  if (!hasPassword) missing.push('secret NEONTAG_KEYSTORE_PASSWORD');
  if (!certificate?.trim()) missing.push('variable NEONTAG_CERT_SHA256');
  return missing;
}

/**
 * Refuses a key that phones would not accept as an update. `last`: newest version tag; `previous`: from previousMetadata().
 * Called before the build and again directly before publishing: a run started again keeps its old plan, but reads the settings anew.
 */
export function checkCertificate(expected, { last, previous, newKeyAllowed }) {
  if (!expected) throw new Error('The variable NEONTAG_CERT_SHA256 is not a SHA-256 fingerprint (64 hex digits, colons allowed)');
  if (expected === DEBUG_CERT) throw new Error('NEONTAG_CERT_SHA256 is the public debug certificate. Releases need their own key (docs/release.md).');
  if (newKeyAllowed) return;
  if (last && !previous) {
    throw new Error(
      `${last.tag} was released, but no release has its ${METADATA_ASSET} any more, so nobody can tell whether the key is still the same. ` +
        'Compare NEONTAG_CERT_SHA256 with your backup of the key, then start the workflow by hand with "new_key" (docs/release.md).',
    );
  }
  if (previous && previous.certificateSha256 !== expected) {
    throw new Error(
      `The signing certificate differs from the certificate of ${previous.tag}. Phones would refuse the update. Restore the old key. ` +
        'Only when it is lost for good: start the workflow by hand with "new_key" (docs/release.md).',
    );
  }
}

/**
 * Tag, certificate and application ID of the newest published release that has a description; null when there is none.
 * A release that was taken back is a pre-release (docs/release.md). It counts unless `withdrawn` is false.
 */
export async function previousMetadata(github, { withdrawn = true } = {}) {
  const published = (await github.releases())
    .filter((r) => !r.draft && (withdrawn || !r.prerelease))
    .map((r) => ({ version: parseTag(r.tag_name), asset: r.assets.find((a) => a.name === METADATA_ASSET) }))
    .filter((r) => r.version && r.asset)
    .sort((a, b) => b.version.versionCode - a.version.versionCode)[0];
  if (!published) return null;
  const data = await github.get(published.asset.url, { headers: { Accept: 'application/octet-stream' } });
  const certificateSha256 = parseFingerprint(data?.certificateSha256);
  if (!certificateSha256) throw new Error(`${METADATA_ASSET} of ${published.version.tag} has no certificate fingerprint`);
  return { tag: published.version.tag, certificateSha256, packageId: data.package ?? null };
}

async function main() {
  const env = process.env;
  const github = GitHub.fromEnv(env);
  const commit = needCommit(env, 'COMMIT');
  const dryRun = env.DRY_RUN === 'true';
  if (!dryRun && env.GITHUB_REF !== 'refs/heads/main') throw new Error('Releases are made from the branch main only');

  const last = lastVersion(await github.tags());
  const next = nextVersion(last, readVersionLine(readFileSync(new URL('../../mobile/android/gradle.properties', import.meta.url), 'utf8')));
  const order = last && !dryRun ? relation(last.commit, commit) : null;
  const files = order === 'ahead' ? changedFiles(last.commit, commit) : [];
  const newKeyAllowed = env.NEW_KEY === 'true';
  // A new key is useless until something is signed with it, so it always makes a release.
  const { release, reason } = decide({ dryRun, rebuild: env.REBUILD === 'true' || newKeyAllowed, last, order, files });

  if (release && !dryRun) {
    const missing = missingSetup({ hasKeystore: env.HAS_KEYSTORE === 'true', hasPassword: env.HAS_PASSWORD === 'true', certificate: env.CERT_SHA256 });
    if (missing.length > 0) {
      throw new Error(`Version ${next.versionName} is due, but the signing key is not set up. Missing: ${missing.join(', ')}. The owner does this once: docs/release.md, "Create the signing key". Nothing was published.`);
    }
    checkCertificate(parseFingerprint(need(env, 'CERT_SHA256')), { last, previous: await previousMetadata(github), newKeyAllowed });
  }

  setOutputs({ release, dry_run: dryRun, version_name: next.versionName, version_code: next.versionCode, last_version_code: last?.versionCode ?? 0, tag: next.tag });
  console.log(reason);
  addSummary(release ? `**${dryRun ? 'Rehearsal of' : 'Releasing'} ${next.tag}** (last: ${last?.tag ?? 'none'}). ${reason}.` : `**No release.** ${reason}.`);
}

runMain(import.meta.url, main);
