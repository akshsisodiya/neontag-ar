# ADR-0047: TestFlight builds by hand, signed in Apple's cloud
- Status: Accepted; the signing and the upload have not run yet, because they need the owner's key
- Date: 2026-12-29
- Decided by: product owner (TestFlight now, the server stays on Render's free plan during the beta); the how by engineering (#89)

## Context
The iPhone app has only ever been built for the simulator. To test it on a phone (#80) it has to come through TestFlight. The owner has an Apple
Developer account and the App Store Connect entry for `com.lightops.app`, but maybe no Mac, and is not a developer. The repository is public. The app cannot
play a match yet (#79).

## Decision
- **One workflow, started by hand, on `main` only** (`testflight.yml`). Not after every merge as on Android: a build is only worth a tester's time
  when there is something to try on an iPhone. Can be changed when #79 is done.
- **Apple's tools only:** `xcodebuild -exportArchive` with an App Store Connect API key, automatic signing and `-allowProvisioningUpdates`. Apple keeps the
  distribution certificate ("cloud signing"), so there is no certificate, profile or keychain to look after. No action of a third party.
- **The key needs the role Admin.** Reports on Apple's developer forum agree that weaker keys end in "Cloud signing permission error", and that a
  key cannot get the single permission for it. It has to be a team key, because `xcodebuild` asks for the issuer ID.
- **Build unsigned, sign in another job.** An Admin key can do almost anything in the account, and the build runs the code of hundreds of packages.
  As on Android (ADR-0042) the building job never sees the key. It also avoids the development profile that a signed archive asks for, which Apple
  refuses to an account without a registered iPhone, and a new development certificate on every fresh runner.
- **The secrets are in the environment `release`**, which the owner already set up for `main` only.
- **Check early.** The first job asks Apple's API whether key, app and build number are good, and names each missing secret. That takes seconds; the
  build takes many minutes.
- **Check late.** The signed app is exported and looked at before it is sent: ID, version, SDK, JavaScript, models, privacy manifest, team, distribution
  profile. Then the same archive is exported with `destination` = `upload`.
- **Version:** short version = the Android version line, build number = number of the workflow run. Always rising, no memory of our own, and easy to
  find on GitHub. `check` compares it with the highest build at Apple.
- **iPhone only** (`TARGETED_DEVICE_FAMILY = 1`). The game is made for phones, and nobody tested an iPad. iPad support can be added later, but Apple does
  not allow an app to drop it again. An iPad can still run the iPhone app.
- **`ITSAppUsesNonExemptEncryption = false`** and the **privacy answers** (Gameplay Content; Performance Data and Other Usage Data of MediaPipe):
  reasons in `docs/testflight.md`.
- **`/privacy` and `/support`** are plain HTML files in `client/public`, without scripts. The service worker leaves them to the network and does not precache them. Linked from
  the web app's Home and the native settings, because Apple wants the policy to be easy to reach in the app. Support is GitHub issues for now.

## Found on the way
**MediaPipe sends usage statistics to Google**, on all three platforms: web 1.4.0 (`odml.pa.googleapis.com`), Android 1.4.0 (DataTransport) and iOS
1.0.1 (Clearcut client, `play.googleapis.com`). No pictures, by Google's notice. Nobody had written this down. The home screen only promises
that the *camera picture* never leaves the phone, which stays true. The privacy page and the privacy manifest now name it. Not decided here: asking for
consent, or blocking the requests.

**Not every phone asks before the web app sends movement** (public place, ADR-0044). Where the browser has no permission question for the motion sensors,
the app has none either, and no way to refuse except the room's setting *Place*. The privacy page says so. A question or a switch of our own would be a
change of the game and needs its own issue.

## Alternatives considered
- **fastlane or an upload action:** more code of others beside an Admin key, for what two `xcodebuild` calls do.
- **Own certificate and profile as secrets:** works with a weaker key, but the owner would have to make, renew and store them, without a Mac.
- **Archive signed in the build job:** the usual way, and the way back if Apple's export refuses the unsigned archive. Costs what is described above.
- **Xcode Cloud:** has to be set up in Xcode on a Mac.
- **Build number from tags or from App Store Connect:** a second memory, or two runs that pick the same number.
- **`1.0.<build>` as short version:** every build would be a new version, and Apple reviews the first build of each for external testers.
- **Declaring no data at all:** our server keeps nothing, but Apple names multiplayer games explicitly, and MediaPipe's statistics count as ours.

## Consequences
- The owner makes one key and saves four values. Whoever can push to `main` can use the key; it can be revoked at any time without harm to installed apps.
- **Not proven until the owner's first run:** that Apple's export signs the unsigned archive with everything a TestFlight build needs. The check of the
  signed app stops the run before the upload if not.
- The privacy pages have to follow the code. A test fails when a new line appears in the server's log; other changes need attention, for example the
  move from Render to Oracle Cloud.
- The Play Store half of #89, screenshots and the size of the app stay open.
