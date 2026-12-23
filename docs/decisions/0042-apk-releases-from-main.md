# ADR-0042: Every feature on main becomes a signed APK in a GitHub release
- Status: Accepted
- Date: 2026-12-23
- Decided by: product owner (APK in a GitHub release with every feature deploy, #75); the how by engineering

## Context
Testers need the Android app without a store. The web app and the game server deploy from `main` by themselves (Render, ADR-0026), so the
app has to follow each time, or old apps meet a new server. Android installs an update only when it has the same signing key and a higher
version code. The repository is public. Merges can come quickly one after another, and any step can fail.

## Decision
- **One workflow**, `.github/workflows/release.yml`: decide → checks and unsigned build → sign and verify → wait for the web deploy → publish.
  The logic is in tested scripts without packages (`scripts/release/`). How to use it: `docs/release.md`.
- **What counts:** a change since the last release in the code of the app, the game logic, the web client or the server, their packages or the
  pose models. Not: tests, documents, iOS-only files, tools. The comparison is with the last *release*, not with the push, so a failed,
  cancelled or skipped run is made up for by the next one.
- **Versions:** the tag `v<line>.<code>` is the only source. The code is 1 more than the highest tag; the line comes from
  `gradle.properties`. Checked again directly before publishing. Rebuilding always takes a new number.
- **One run at a time** on `main` (concurrency group); runs on other branches cannot push out a waiting one. A commit that is older
  than the last release is never published.
- **One APK** for `arm64-v8a` and `armeabi-v7a`: installs on every phone with Android 9 or newer. Measured: 88.7 MB, of which
  21 MB are for `armeabi-v7a`. MediaPipe 1.4.0 has both (and x86, which only emulators need).
- **Signing apart from building.** The build job runs hundreds of npm and Gradle packages and never sees the key; the signing job runs only
  our script and `apksigner`. Only the publishing job may write to the repository, and it does not see the key either.
- **The key cannot change unnoticed.** The expected certificate is the public repository variable `NEONTAG_CERT_SHA256`. The APK has to match it,
  and it has to match the last release's description, unless the owner ticks `new_key`. Checked before the build and again directly before
  publishing, because "Re-run failed jobs" keeps the old plan but reads the settings anew. The public debug key is always refused.
- **The key is in a GitHub environment** (`release`) that only runs on `main` may use. Coding sessions push `claude/*` branches, and a workflow on
  any branch can read a secret of the repository. A leaked key cannot be replaced without every tester reinstalling. Whoever can push to `main`
  can still reach it.
- **`/healthz` tells the commit** (Render's `RENDER_GIT_COMMIT`). The release waits until the public server runs that commit or a descendant. Render's
  deploy status on GitHub is used only to stop early after a failure.
- **Draft first.** The tag appears together with the complete release, or not at all.
- **Rehearsal** on pull requests that change the pipeline or the Android project: the same jobs and scripts with a throwaway key.

## Alternatives considered
- **Signing inside Gradle** (the four `NEONTAG_*` properties, ADR-0040): stays for local builds. In CI every build plugin could read the key.
- **One APK per CPU type:** about 21 MB less to download on a 64-bit phone, but testers would have to know their phone's processor.
- **`arm64-v8a` only:** smaller, but leaves out cheap phones that run 32-bit Android.
- **Version code from the run number or the commit count:** a second source beside the tags; run numbers stay the same on a re-run, commit
  counts can collide after a history change.
- **`paths:` filter of the workflow:** looks at one push only, so a failed release would be forgotten.
- **Trusting the certificate of the previous release alone:** nothing to compare the very first release with.
- **Secrets of the repository:** two commands less to set up, but open to a workflow on every pushed branch (above).

## Consequences
- The owner creates the key once and keeps a backup. Losing it means that every tester reinstalls the app.
- Until the key exists, every run on `main` that is due fails in its first job. That is intended: it must not look like a release.
- Web-only changes also release the app, although little in it changed.
- Only one run can wait. A merge can therefore cancel a waiting manual run, and its `rebuild` or `new_key` is lost: start it again.
- A published release cannot be replaced or lowered. The way back is a revert, which gets a new number.
- If a newer merge changes workflow files while a release is being published, GitHub may refuse to tag the older commit. Nothing is published
  then, and the newer merge's run releases both.
- The update notice (#76) can read `neontag-release.json` of the newest release.
