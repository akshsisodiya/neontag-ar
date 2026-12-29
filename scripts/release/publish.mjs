#!/usr/bin/env node
// Publishes the tag and the GitHub release:  node scripts/release/publish.mjs <folder with the APK and neontag-release.json>
// Everything is prepared as a draft, which nobody else sees and which creates no tag. DRY_RUN=true does all the reading and
// checking and prints the text, but changes nothing. Needs a checkout with the whole history.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mainCommits } from './changes.mjs';
import { addSummary, needCommit, runMain } from './cli.mjs';
import { METADATA_ASSET, apkAssetName, lastVersion, parseTag } from './contract.mjs';
import { GitHub } from './github.mjs';
import { collectChanges, releaseNotes } from './notes.mjs';
import { checkCertificate, previousMetadata } from './plan.mjs';

/** Reads the files and checks that they belong together and to `commit`. */
export function readPackage(dir, commit) {
  const text = readFileSync(join(dir, METADATA_ASSET));
  const metadata = JSON.parse(text.toString('utf8'));
  const version = parseTag(metadata.tag);
  if (!version || version.versionName !== metadata.versionName || version.versionCode !== metadata.versionCode) throw new Error(`Version numbers in ${METADATA_ASSET} do not fit together`);
  if (metadata.commit !== commit) throw new Error(`The APK was built from ${metadata.commit}, not from ${commit}`);
  if (metadata.apk.name !== apkAssetName(version.versionName)) throw new Error(`Unexpected APK name ${metadata.apk.name}`);
  const file = join(dir, metadata.apk.name);
  if (!existsSync(file)) throw new Error(`${metadata.apk.name} is missing`);
  const apk = readFileSync(file);
  if (createHash('sha256').update(apk).digest('hex') !== metadata.apk.sha256) throw new Error('The APK is not the one that was checked: its SHA-256 differs');
  return {
    metadata,
    assets: [
      { name: metadata.apk.name, type: 'application/vnd.android.package-archive', bytes: apk },
      { name: METADATA_ASSET, type: 'application/json', bytes: text },
    ],
  };
}

/** Another run may have published since this one was planned ("Re-run failed jobs" keeps the old plan). */
export async function checkStillNext(github, metadata) {
  const last = lastVersion(await github.tags());
  if (!last) return null;
  if (last.versionCode >= metadata.versionCode) throw new Error(`${last.tag} exists already. Run all jobs again, so that a new version number is chosen.`);
  const relation = await github.compare(last.commit, metadata.commit);
  if (relation !== 'ahead' && relation !== 'identical') throw new Error(`This commit does not contain ${last.tag} (${relation}). Nothing older than the last release is published.`);
  return last;
}

const isTemporary = (e) => e.status === 0 || e.status === 429 || e.status >= 500;

/** Deletes a release only while it is a draft. */
async function deleteDraft(github, id) {
  const release = await github.get(`/releases/${id}`);
  if (!release.draft) throw new Error(`Release ${release.tag_name} is already published`);
  await github.send('DELETE', `/releases/${id}`);
}

async function createDraft(github, { metadata, assets, body }) {
  // Left behind by a run that was stopped half-way.
  for (const old of await github.releases()) {
    if (old.draft && old.tag_name === metadata.tag) await deleteDraft(github, old.id);
  }
  const draft = await github.once('POST', '/releases', {
    json: { tag_name: metadata.tag, target_commitish: metadata.commit, name: `Light Ops ${metadata.versionName}`, body, draft: true, prerelease: false },
  });
  try {
    const url = draft.upload_url.replace(/\{.*$/, '');
    for (const a of assets) {
      const done = await github.once('POST', `${url}?name=${encodeURIComponent(a.name)}`, { body: a.bytes, headers: { 'Content-Type': a.type }, timeoutMs: 10 * 60_000 });
      const digest = `sha256:${createHash('sha256').update(a.bytes).digest('hex')}`;
      if (done.name !== a.name || done.state !== 'uploaded' || done.size !== a.bytes.length || (done.digest && done.digest !== digest)) {
        throw new Error(`GitHub did not store ${a.name} completely`);
      }
    }
    return draft;
  } catch (e) {
    await deleteDraft(github, draft.id).catch((again) => console.log(`The draft could not be deleted, the next run does it: ${again.message}`));
    throw e;
  }
}

export async function publish(github, { metadata, assets, body }) {
  let draft;
  for (let attempt = 1; !draft; attempt++) {
    try {
      draft = await createDraft(github, { metadata, assets, body });
    } catch (e) {
      if (!isTemporary(e) || attempt === 3) throw e;
      console.log(`${e.message}. Trying again.`);
      await github.wait(5000 * attempt);
    }
  }
  let release;
  try {
    // May arrive twice: publishing a published release changes nothing. GitHub creates the tag in the same step.
    release = await github.send('PATCH', `/releases/${draft.id}`, { json: { draft: false, make_latest: 'true' } });
  } catch (e) {
    // The answer may have been lost after GitHub had published it: look before cleaning up.
    release = await github.get(`/releases/${draft.id}`);
    if (release.draft) {
      await deleteDraft(github, draft.id);
      throw e;
    }
  }
  const tag = await github.get(`/git/ref/tags/${metadata.tag}`);
  if (tag.object.sha !== metadata.commit) throw new Error(`${release.html_url} is published, but its tag points to ${tag.object.sha} instead of ${metadata.commit}. Take the release back (docs/release.md) and run the workflow again.`);
  return release;
}

runMain(import.meta.url, async () => {
  const dir = process.argv[2];
  if (!dir) throw new Error('Usage: publish.mjs <folder>');
  const commit = needCommit(process.env, 'COMMIT');
  const dryRun = process.env.DRY_RUN === 'true';
  if (!dryRun && process.env.GITHUB_REF !== 'refs/heads/main') throw new Error('Releases are made from the branch main only');
  const github = GitHub.fromEnv();
  const { metadata, assets } = readPackage(dir, commit);
  let last;
  try {
    last = await checkStillNext(github, metadata);
  } catch (e) {
    if (!dryRun) throw e;
    // The pull request may be older than the last release.
    console.log(`Rehearsal goes on: ${e.message}`);
    last = lastVersion(await github.tags());
  }
  const previous = await previousMetadata(github);
  if (!dryRun) checkCertificate(metadata.certificateSha256, { last, previous, newKeyAllowed: process.env.NEW_KEY === 'true' });
  // Android sees a new application ID as another app: it is installed beside the old one, whatever key signed that.
  // A release that was taken back does not count here: people may still have the one before it.
  const installed = (await previousMetadata(github, { withdrawn: false })) ?? previous;
  const newApp = Boolean(installed?.packageId) && installed.packageId !== metadata.package;
  // The rehearsal's key is always a new one.
  const keyChanged = !dryRun && previous !== null && previous.certificateSha256 !== metadata.certificateSha256;
  const changes = await collectChanges(mainCommits(last?.commit ?? null, commit), github);
  const body = releaseNotes({ metadata, changes, previousTag: last?.tag ?? null, keyChanged, replacesTag: newApp ? installed.tag : null, repo: github.repo });
  if (dryRun) {
    const list = assets.map((a) => `${a.name} (${a.bytes.length} bytes)`).join(', ');
    console.log(`Rehearsal: would create ${metadata.tag} on ${commit} with ${list} and this text:\n\n${body}`);
    addSummary(`Rehearsal: nothing was published. The release would be **${metadata.tag}** with ${list}.\n\n---\n\n${body}`);
    return;
  }
  const release = await publish(github, { metadata, assets, body });
  console.log(`Published ${release.html_url}`);
  addSummary(`Published [${metadata.tag}](${release.html_url})`);
});
