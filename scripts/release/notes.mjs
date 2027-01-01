// Text of a GitHub release. Titles come from pull requests: untrusted, so they are cut and escaped.

const SITE = 'https://neontag-ar.onrender.com';

/** What testers have to know. */
const LIMITS = [
  'This is a beta: matches in the app are new and have not been tried on many phones. Tell us what you see.',
  'Names come from clothes: scan your outfit in the lobby. Sometimes a stranger gets a name, or a player has none. Tap WHO? or NOT beside the crosshair to put it right.',
  'In a public place the app asks before it shares how your phone moves. You can say no and still play.',
  'Guns, shots and effects are the same as in the web app. On a slow phone the app draws them more simply.',
];

/** One line of plain text for Markdown: no formatting, HTML, links or mentions. */
export function plain(text) {
  const line = text
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const short = [...line].length > 160 ? `${[...line].slice(0, 159).join('')}…` : line;
  return short
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_{}[\]|~]/g, '\\$&')
    .replace(/@/g, '@<!-- -->')
    .replace(/:\/\//g, ':<!-- -->//')
    .replace(/\bwww\./gi, 'www<!-- -->.');
}

/** Title and number of the pull request, read from the message GitHub writes for a merge or squash commit. */
export function changeFromCommit({ sha, subject, body }) {
  const merge = /^Merge pull request #(\d+) /.exec(subject);
  if (merge) return { number: Number(merge[1]), title: body.split('\n')[0].trim() || subject };
  const squash = /^(.*) \(#(\d+)\)$/.exec(subject);
  if (squash) return { number: Number(squash[2]), title: squash[1] };
  return { number: null, title: subject, sha };
}

/** One entry per pull request that reached players. The message of the commit is used when GitHub does not know one. */
export async function collectChanges(commits, github, log = console.log) {
  const changes = new Map();
  for (const commit of commits) {
    if (!commit.app) continue;
    let change = changeFromCommit(commit);
    try {
      const pulls = await github.get(`/commits/${commit.sha}/pulls`);
      const pull = pulls.find((p) => p.merge_commit_sha === commit.sha) ?? pulls.find((p) => p.merged_at);
      if (pull) change = { number: pull.number, title: pull.title };
    } catch (e) {
      log(`Pull request of ${commit.sha}: ${e.message}`);
    }
    changes.set(change.number ?? commit.sha, change);
  }
  return [...changes.values()];
}

const MAX_CHANGES = 30;
/** The APK contains this file too (ADR-0048). */
export const NOTICES = 'mobile/modules/neontag-native/notices/third-party-notices.txt';

/** `keyChanged`: signed with another key than the release before, so Android refuses it as an update.
 * `replacesTag`: the release people have, when it has another application ID (ADR-0045); its app, NeonTag AR, stays on the phone beside this one. */
export function releaseNotes({ metadata, changes, previousTag, keyChanged = false, replacesTag = null, repo }) {
  const github = `https://github.com/${repo}`;
  const list = changes.slice(0, MAX_CHANGES).map((c) => `- ${plain(c.title)}${c.number ? ` (#${c.number})` : ''}`);
  if (changes.length > MAX_CHANGES) list.push(`- and ${changes.length - MAX_CHANGES} more`);
  if (list.length === 0) list.push('- The same app, built again');
  const compare = previousTag ? `\n\n[Every change since ${previousTag}](${github}/compare/${previousTag}...${metadata.tag})` : '';
  let warning = '';
  let update = 'An older Light Ops release is updated in place; your name and settings stay.';
  if (replacesTag) {
    const old = replacesTag.slice(1);
    warning = `\n\n**You have the app NeonTag AR (version ${old})? The game is now called Light Ops, and this is a separate app.** It does not update the old one. Install Light Ops first, then remove the old app NeonTag AR. Your name, settings and saved outfit scan do not move over: set them again in Light Ops.`;
    update = `Open **Light Ops**. If you still have the old app **NeonTag AR** (version ${old}), uninstall that one now.`;
  } else if (keyChanged) {
    warning =
      '\n\n**You have an older version? Uninstall it first.** This version has a new signing key, so Android cannot update the old app. Your name, settings and saved outfit scan on the phone are lost.';
    update = 'An older version has to be uninstalled before step 2, see above.';
  }
  return `Light Ops for Android, version ${metadata.versionName}. Needs Android ${metadata.minSdk === 28 ? '9' : `API ${metadata.minSdk}`} or newer. On an iPhone, use the web app: ${SITE}${warning}

## What is new
${previousTag ? '' : 'First release of the Android app.\n\n'}${list.join('\n')}${compare}

## Install
1. On the phone, tap **${metadata.apk.name}** under *Assets* below.
2. Open the downloaded file. The first time, Android asks you to allow installs from your browser: allow it, go back, tap **Install**. Google Play Protect may offer to scan the app first.
3. ${update}

If Android says the app was not installed, the version on the phone was signed with another key (for example a test build): uninstall that one first. Its name, settings and saved outfit scan are lost.

## Good to know
${LIMITS.map((l) => `- ${l}`).join('\n')}

## Check the download
| | |
|---|---|
| Version | ${metadata.versionName} (version code ${metadata.versionCode}) |
| Size | ${(metadata.apk.size / 1e6).toFixed(1)} MB |
| SHA-256 of the APK | \`${metadata.apk.sha256}\` |
| SHA-256 of the signing certificate | \`${metadata.certificateSha256}\` |
| Built from | ${metadata.commit} |

[Notices for the drawing software by others in this app](${github}/blob/${metadata.commit}/${NOTICES})
`;
}
