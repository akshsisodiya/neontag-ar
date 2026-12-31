# Releasing the Android app

_The iPhone app goes to TestFlight by another way: [testflight.md](testflight.md). It shares the version line and the GitHub environment `release`._

Every merge into `main` that reaches players publishes a signed APK as a
[GitHub release](https://github.com/akshsisodiya/neontag-ar/releases), without manual steps. Why it works this way:
[ADR-0042](decisions/0042-apk-releases-from-main.md). Workflow: `.github/workflows/release.yml`; its logic: `scripts/release/`.

**The owner has to do one thing once: [create the signing key](#create-the-signing-key-once).** Until then every due release stops in its
first job with the names of the missing values, and publishes nothing.

## What happens after a merge
1. **Decide.** Compares `main` with the last release. A release is due when something changed in `mobile/`, `shared/`, `server/`, `client/src/`,
   `client/public/`, `client/index.html`, `package.json`, `package-lock.json` or `scripts/fetch-assets.mjs`. Tests, Markdown and iOS-only files
   do not count (exact rule: `scripts/release/changes.mjs`). Chooses the version and checks that the key is set up and is still the same one.
2. **Check and build**, in parallel: web app and server (types, tests, build), the app's JavaScript (types, tests), Android (Kotlin tests, lint,
   unsigned release APK).
3. **Sign and verify.** Certificate, package, version, CPU types, alignment, licence notices; a debug or changed key is refused.
4. **Wait for the web deploy**: until `/healthz` of the public server tells this commit or a newer one, 25 minutes at most.
5. **Publish.** A draft release gets the files; only when they are complete it becomes public, and that also creates the tag.

A failure in any step publishes nothing. What it contained is part of the next release, because step 1 looks at everything since the last one.
For the same reason it is no loss when GitHub cancels a waiting run because a newer merge came in.

Pull requests that touch the pipeline or the Android project run the same jobs as a **rehearsal**: throwaway key, local server, nothing published.
The release text is shown on the run's summary page.

## Create the signing key (once)
Android accepts an update only when it is signed with the same key as the installed app. So there is **one key for the whole life of the app**.

- Create it once. Never create a second one "to be safe".
- Never paste the key or its password into a chat, an issue, a pull request or a file in the repository. Nobody needs to see them, helpers
  and coding assistants included.
- GitHub cannot show a secret again after it is saved: the backup in step 3 is the only copy you can read.

### 1. Create it
**With only a browser, also on a phone:** open <https://github.com/akshsisodiya/neontag-ar> → **Code** → **Codespaces** → **Create codespace on
main**. (On a phone, switch the browser to the desktop site if the button is missing.) Wait for the terminal at the bottom, then:

```bash
bash scripts/release/create-key.sh
```

**On a computer:** the same command in a clone of the repository, in the Terminal (macOS, Linux) or in *Git Bash* (Windows; it comes with
[Git for Windows](https://git-scm.com/download/win)). It needs nothing but `openssl`, which is there already.

```bash
git clone https://github.com/akshsisodiya/neontag-ar.git
cd neontag-ar
bash scripts/release/create-key.sh
```

It makes the folder `neontag-release-key` in your home folder, outside the repository, and refuses to run when that folder exists. When it
fails it says so and leaves nothing behind: run it again.

### 2. Save it on GitHub
The two secrets go into an *environment* named `release` that only the branch `main` may use. A secret saved for the whole repository could be
read by a workflow on any branch that somebody, or a coding tool, pushes.

**With the GitHub command line** (it is in every codespace; no copying of long texts). `gh auth login` shows a code and an address: open the
address, type the code, allow.

```bash
unset GITHUB_TOKEN GH_TOKEN
gh auth login --hostname github.com --git-protocol https --web
repo=akshsisodiya/neontag-ar
gh api -X PUT repos/$repo/environments/release --silent \
  -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
gh api repos/$repo/environments/release/deployment-branch-policies -f name=main --silent
cd ~/neontag-release-key
gh secret set NEONTAG_KEYSTORE_BASE64 --repo $repo --env release < NEONTAG_KEYSTORE_BASE64.txt
gh secret set NEONTAG_KEYSTORE_PASSWORD --repo $repo --env release < NEONTAG_KEYSTORE_PASSWORD.txt
gh variable set NEONTAG_CERT_SHA256 --repo $repo --body "$(cat NEONTAG_CERT_SHA256.txt)"
```

Check it. The first command has to print `main` and nothing else, the second the two secrets, the third the variable:

```bash
gh api repos/$repo/environments/release/deployment-branch-policies --jq '.branch_policies[].name'
gh secret list --repo $repo --env release
gh variable list --repo $repo
```

**Or by hand** on the repository's page → **Settings**:
1. **Environments** → open `release`, or **New environment** with that name.
2. **Deployment branches and tags** → **Selected branches and tags** → **Add deployment branch or tag rule** → `main`.
3. On the same page **Add environment secret**, twice. Then **Secrets and variables** → **Actions** → **Variables** for the fingerprint.

The name of each text file is the name to type, its content is the value (`cat` shows it:
`cat ~/neontag-release-key/NEONTAG_KEYSTORE_BASE64.txt; echo`):

| Where | Name | What it is |
|---|---|---|
| Environment `release` → secret | `NEONTAG_KEYSTORE_BASE64` | the key as one long line; copy all of it |
| Environment `release` → secret | `NEONTAG_KEYSTORE_PASSWORD` | the password |
| Actions → Variables → New repository variable | `NEONTAG_CERT_SHA256` | the fingerprint of the certificate; public |

### 3. Back it up, then delete the folder
Save all three values in a password manager (the key cannot be used without its password), as one entry named for
example "NeonTag Android signing key". Show them with:

```bash
cd ~/neontag-release-key
for f in NEONTAG_*.txt; do echo "== $f"; cat "$f"; echo; done
```

Check that the saved long text starts and ends like the original. Then delete the folder, sign out, and delete the codespace
(<https://github.com/codespaces> → **…** → **Delete**):

```bash
rm -rf ~/neontag-release-key
gh auth logout
```

### 4. Make the first release
Repository → **Actions** → **Release** → **Run workflow** → branch `main` → **Run workflow**. After about 15 minutes the APK is under
**Releases**. From then on it happens by itself.

### If the key is lost
The backup can be saved on GitHub again at any time. If the backup is lost as well, nobody can make updates for the installed app any more:
1. Create a new key (steps 1 to 3); this replaces all three values on GitHub.
2. **Run workflow** on `main` with **new_key** ticked. It makes a release with the new key, also when nothing else changed. Without it the
   workflow refuses the changed certificate. Do not merge anything until it is through: a newer run can cancel it while it waits.
3. Wait until the new release is under **Releases**. Its text tells testers what to do.
4. Tell every tester: uninstall the app, then install the new one. Name, settings and the saved outfit scan on the phone are gone.

If somebody else may have got the key, do the same: they could make updates that phones accept.

## When a release fails
The run's page (**Actions** → **Release**) shows the reason at the top.

| Message | What to do |
|---|---|
| "the signing key is not set up. Missing: …" | [Create the signing key](#create-the-signing-key-once), then **Run workflow** |
| "NEONTAG_KEYSTORE_PASSWORD does not open the key" / "Copy the whole text again" | Save that secret again from the backup, then **Run workflow** |
| "differs from the certificate of …" | A second key was saved: put the values of the first one back from the backup. If the key was replaced on purpose, the run with **new_key** did not get through: start it again |
| "signed with certificate …, expected …" | The secrets and the variable belong to different keys: save all three again from the backup, then **Run workflow** |
| "no release has its neontag-release.json any more" | Compare the variable with the backup, then **Run workflow** with **new_key** |
| "Branch … is not allowed to deploy to release" | The run was started on another branch: choose `main` |
| "The web server did not get to …" / "the web deploy … failed" | Look at the service's Events on Render, deploy again, then **Re-run failed jobs** |
| A failed test, lint or build | Fix it on `main`; that merge releases everything |
| "exists already. Run all jobs again" | **Re-run all jobs**: another release took the number |
| A network error or a runner that disappeared | **Re-run failed jobs** |

- **Run workflow** (Actions → Release) releases the newest `main`. With **rebuild** ticked it does so even when nothing changed. A rebuild is
  always a new release with a new number: a published APK is never replaced.
- An old run never publishes something older than the last release. But first look whether another *Release* run is waiting: only one can wait,
  and GitHub cancels it when another one is started. That holds for a merge, too, which cancels a waiting run with **rebuild** or **new_key**.
- Was a run cancelled that you still need? **Run workflow** on `main` again, with the same boxes ticked.
- A draft release that a stopped run left behind is only visible to you. The next attempt at the same number deletes it.

## Taking a release back
Android never installs a lower version over a higher one, so the way back is a new release:
1. Revert the pull request on GitHub (its page → **Revert**) and merge. This also puts the web app back, and it is released with the next number.
2. Until then, hide the bad release: Releases → the release → **Edit** (pencil) → delete the `.apk` from the files, tick **Set as a
   pre-release** → **Update release**. Do not delete the release, its tag or `neontag-release.json`: the next run reads from them which version
   numbers are used and which key the phones expect.

Do not only roll back the deploy on Render: app and server would no longer fit, and the next release would wait in vain for its commit.

## Versions
`1.0.7` = version line `1.0` + version code `7`.

- **Version code**: 1 more than the highest version tag. It goes up with every release, never starts again, and is what Android compares.
- **Version line**: `NEONTAG_VERSION_LINE` in `mobile/android/gradle.properties`. Raise it by hand in a pull request for a big step: `1.0.7` is
  followed by `1.1.8`.
- The tags are the only memory. **Never delete or create a tag `v<number>.<number>.<number>` by hand.**
- Local builds are version code 1, `1.0.0-dev`. The app shows its version in Settings (Android).

### The old app NeonTag AR
v1.0.1 had the application ID `com.neontag.ar`; every later release has `com.lightops.app` (ADR-0045). For Android these are two apps, so the
new one does not update the old one. The first release after v1.0.1 says so by itself: `publish.mjs` compares `package` with the newest
release that was not taken back. So the text comes again if that first release was taken back; other later releases do not repeat it. The signing key and the version numbers go on as before, and a changed key is still refused.

### Contract
The update notice in the app (#76) relies on this. Constants: `scripts/release/contract.mjs`.

| What | Form | Example |
|---|---|---|
| Tag | `v<line>.<version code>` | `v1.0.7` |
| APK | `lightops-<version name>.apk`, one for all phones | `lightops-1.0.7.apk` |
| Description | `neontag-release.json`, attached to every release | |

The description of the newest release that was not taken back is at
`https://github.com/akshsisodiya/neontag-ar/releases/latest/download/neontag-release.json`:

```json
{
  "schema": 1,
  "tag": "v1.0.7",
  "versionName": "1.0.7",
  "versionCode": 7,
  "commit": "<40 digits>",
  "package": "com.lightops.app",
  "minSdk": 28,
  "abis": ["arm64-v8a", "armeabi-v7a"],
  "apk": { "name": "lightops-1.0.7.apk", "size": 0, "sha256": "<64 digits>" },
  "certificateSha256": "<64 digits>"
}
```

An app can only update itself to a release with its own `package`. Among those, compare `versionCode` only. Fields may be added; a change that breaks readers raises `schema`. The APK is at
`https://github.com/akshsisodiya/neontag-ar/releases/download/<tag>/<apk.name>`. In the app, `services.version` is the installed version.

## For developers
| Script in `scripts/release/` | What it does |
|---|---|
| `plan.mjs` | Decide, version, signing setup. `changes.mjs`: which paths count; `contract.mjs`: names and versions |
| `create-key.sh` | Makes the key; the rehearsal uses it for its throwaway key |
| `sign-apk.mjs`, `verify-apk.mjs` | Sign with `apksigner`; check the result and write `neontag-release.json` |
| `wait-for-web.mjs` | Waits for `/healthz`; stops early when Render reports a failed deploy to GitHub |
| `publish.mjs`, `notes.mjs`, `github.mjs` | Draft, upload, publish; the release text; GitHub's REST API |

They use no npm packages. Tests: `npm test` (`scripts/**/*.test.mjs`); `main.test.mjs` starts them as the workflow does, against
`fake-github.mjs`. When native players can shoot (#79), delete the first entry of `LIMITS` in
`notes.mjs`. Try the text of the next release without publishing: `DRY_RUN=true COMMIT=$(git rev-parse HEAD)
GITHUB_REPOSITORY=akshsisodiya/neontag-ar node scripts/release/publish.mjs <folder with a verified APK>`.
