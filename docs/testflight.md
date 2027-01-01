# The iPhone app in TestFlight

TestFlight is Apple's app for test versions. A workflow on GitHub builds Light Ops for iPhones, signs it and sends it there. You start it by
hand. Nobody needs a Mac.

**What this version can do.** Everything for a match: lobby, outfit scan, full matches together with other apps and web players, and practice against drones
(#79). It is a beta: **nobody has played with it on a real iPhone yet**. Try it yourself first (#80), then invite others.

Reasons for all of this: [ADR-0047](decisions/0047-testflight-builds-by-hand.md).

---

# For the owner: step by step

You do steps 1 to 4 once, on a computer. Later you only need step 5.

**Never send the key file or its text to anybody.** Not in a chat, an issue or a file in the project. It belongs only in the GitHub form in step 3.

Apple changes its pages from time to time. If a button has another name, look for the closest one.

## 1. Create the key at Apple
1. Open <https://appstoreconnect.apple.com> and sign in.
2. Click **Users and Access**, then **Integrations** at the top.
3. If you see **Request Access**: click it, tick the box, click **Submit**. Apple may need some time. Come back later.
4. Click **Team Keys** (not "Individual Keys"), then **Generate API Key** or the **+**.
5. Name: `GitHub TestFlight`. Access: **Admin**. Click **Generate**.
   *(It has to be Admin. With less, Apple does not let the workflow sign the app.)*
6. Click **Download** next to the new key. You get a file like `AuthKey_AB12CD34EF.p8`. **Apple gives it to you only once.** Keep it in a safe
   place, for example in your password manager.
7. Leave this page open. You need two things from it: the **Issuer ID** (above the list) and the **Key ID** (in the row of the key).

## 2. Find your Team ID
1. Open <https://developer.apple.com/account> and sign in.
2. Look for **Membership details**. The **Team ID** is there: 10 letters and digits.
3. If a yellow or red box asks you to accept an agreement, accept it now.

## 3. Save four secrets on GitHub
1. Open <https://github.com/akshsisodiya/neontag-ar/settings/environments>.
2. Click **release**. You made it for the Android app. Check that **Deployment branches and tags** shows only `main`. If not, set it as in
   [release.md](release.md#2-save-it-on-github).
3. Under **Environment secrets** click **Add environment secret**. Do this four times. Type the names exactly like this:

| Name | Value |
|---|---|
| `APPLE_TEAM_ID` | the Team ID from step 2 |
| `APP_STORE_CONNECT_KEY_ID` | the Key ID from step 1 |
| `APP_STORE_CONNECT_ISSUER_ID` | the Issuer ID from step 1 |
| `APP_STORE_CONNECT_PRIVATE_KEY` | the whole text of the `.p8` file |

For the last one: open the `.p8` file with **TextEdit** (Mac) or **Notepad** (Windows). Select everything, copy, paste. The text starts with
`-----BEGIN PRIVATE KEY-----` and ends with `-----END PRIVATE KEY-----`. Copy these two lines too.

## 4. Add yourself as a tester
1. Open <https://appstoreconnect.apple.com> → **Apps** → **Light Ops: AR Laser Tag** → **TestFlight**.
2. In the list on the left, click the **+** next to **Internal Testing**.
3. Name: `Team`. Leave **Enable automatic distribution** ticked. Click **Create**.
4. Next to **Testers** click the **+**, tick your own name, click **Add**.

Other people can be internal testers only if you add them under **Users and Access** first. They then see your App Store Connect account, so do
this only for people you trust.

## 5. Build and send
1. Open <https://github.com/akshsisodiya/neontag-ar/actions/workflows/testflight.yml>.
2. **The very first time, make a trial run:** click **Run workflow**, branch `main`, **remove** the tick at "Send the build to TestFlight", click the
   green **Run workflow**. This builds, signs and checks the app, but sends nothing. It shows whether signing with your key works; nobody could try that before.
3. Wait until the run has a green tick. If it has a red cross, open it: the reason is at the top. See [When it fails](#when-it-fails).
4. Now the real run: click **Run workflow** again, branch `main`, and this time **leave** the tick. Wait for the green tick.
5. Apple then prepares the build. That often takes some minutes, sometimes an hour. Apple sends you an email.

*Later you do not need the trial run. Start with point 4.*

## 6. Install it on your iPhone
1. On the iPhone, open the **App Store**, search **TestFlight** (by Apple) and install it.
2. Open TestFlight. Sign in with the same Apple Account as in App Store Connect, if it asks.
3. Tap **Light Ops**, then **Install**.
4. What to test: [phone-test.md](phone-test.md), a short list for two phones. Write what you see into issue
   [#80](https://github.com/akshsisodiya/neontag-ar/issues/80), with your iPhone model and iOS version. No photos of people.

A test version stops working after 90 days. Then do step 5 again.

## When it fails

| Message | What to do |
|---|---|
| "Missing secrets: …" | Do step 3 for the names in the message |
| "The secret … does not look right" | Save that secret again. Copy the whole value, without extra words |
| "Apple does not accept the key" | Key ID, Issuer ID and file are not from the same key, or the key was revoked. Repeat steps 1 and 3 |
| "access Admin" | The key has too few rights. Make a new one with **Admin** (step 1) and save it (step 3) |
| "Apple waits for an agreement" | Sign in at both Apple pages (steps 1 and 2) and accept what is shown |
| "no app with the bundle ID" | The key belongs to another Apple account than the app |
| "Do not re-run an old run" | Start a new one with **Run workflow** |
| "made from the branch main only", "not allowed to deploy to release" | Choose `main` when you start it |
| "This build must not go to TestFlight" | Nothing was sent. A mistake in the app, the workflow or the signing, not yours. Write an issue with the message |
| Green, but no build in TestFlight after some hours | Look for an email from Apple. It says what Apple did not like |

**If somebody else saw the key:** App Store Connect → Users and Access → Integrations → Team Keys → **Edit** → select it → **Revoke Key**. Then do
steps 1 and 3 again. Installed apps go on working.

---

# Texts for App Store Connect

Internal testers do not need these. They are needed for **external** testers (anybody by link or email) and for the store.

**First play a match yourself on an iPhone (#80), then invite external testers.** Apple reviews the first build for them, and may refuse an app that
does not work.

TestFlight → **Test Information**:

**Beta App Description**
> Light Ops is laser tag with your phone. Point the camera at the other players and tag them. Create a room, share its code and play
> a match with friends: up to 8 players, alone or in teams. Friends without the app join in their browser: https://neontag-ar.onrender.com
> Alone you can practise against drones. This is an early test version: please tell us what does not work.

**What to Test** (per build)
> 1. Settings → Advanced → AR check: does the skeleton sit on the person, with the back and with the front camera? Try both ways of holding the phone sideways.
>    Turn to the right: does the number after "Turn" go up, in both ways of holding the phone?
> 2. Outfit scan: prop the phone up and turn around once. Can you read the instructions from there and hear the sound after each side? Are the colours right?
> 3. Lobby: create a room and join it from another phone. Are both players shown?
> 4. Match with two or more players: is the right name above the head? Do hits, sound and vibration come without delay? Do WHO? and
>    NOT beside the crosshair put a wrong name right? Hold FIRE and tap RELOAD with the other hand.
> 5. Practice: do the drones stay in their place when you turn?
> 6. During a match: leave the app and come back. Turn the phone. Take a call.
> The first connection can take about a minute, because the test server sleeps when nobody plays.
> Please send only screenshots without people who did not agree.

| Field | Value |
|---|---|
| Feedback Email | an address of yours. Testers see it, so better not your private one |
| Marketing URL | `https://neontag-ar.onrender.com` |
| Privacy Policy URL | `https://neontag-ar.onrender.com/privacy/` |
| Support URL (store page) | `https://neontag-ar.onrender.com/support/` |
| Sign-in required | No |
| Contact for the review | your name, phone and email. Only Apple sees them |

**Review notes**
> No account is needed. Type any name and tap Create room. To try the app alone, tap Practice on the start screen: it
> needs no second device and no connection. A match needs two devices; the second one can use https://neontag-ar.onrender.com in a browser. The camera picture is processed on the device and is not sent. The server may need about a minute
> to wake up for the first connection.

## Privacy answers
App Store Connect → the app → **App Privacy**. Answer **Yes, we collect data**, then choose these three. The app's `PrivacyInfo.xcprivacy` says
the same; change both together.

| Data type | Used for | Linked to the user | Tracking | Why |
|---|---|---|---|---|
| Gameplay Content | App Functionality | No | No | A room with player name, outfit colours (numbers; they can contain the colour of bare arms and legs), scores and, in a public place after a yes, the movement of the phone. Apple asks every app with multiplayer games to name it |
| Performance Data | Analytics | No | No | MediaPipe, Google's library that finds people, tells Google how fast it runs |
| Other Usage Data | Analytics | No | No | MediaPipe tells Google how often it is used, with its version and the app's |

- **Apple's word "collect"** means: data leaves the phone and we *or the makers of libraries in the app* can read it for longer than the request
  needs. Our own server holds a room in memory and forgets it (page `/privacy`, checked in the code). By that rule alone our part would not count,
  but Apple's page also says: "Your app includes game saves, multiplayer matching, or gameplay logic: Declare Gameplay Content". So we do.
- **Not collected:** photos or videos (the picture stays on the phone), location, contacts.
- **Movement of the phone** (turn, tilt, roll; no compass on iPhones): sent only in a match in a public place and only after the player said yes to the app's own question
  (ADR-0050). It goes to the players in the room; the server passes it on and keeps nothing, so by Apple's rule it is not "collected". It is part of the
  multiplayer game, which we declare as Gameplay Content anyway.
- **`NSMotionUsageDescription`:** Apple's page about this text does not name the sensor we use (`CMMotionManager`), so iOS most likely shows no question. The text is in the app
  in case Apple wants one.
- **Player name:** a typed name is a screen name, which Apple lists under *User ID*. We do not declare that type: the server holds the name in memory while the
  room is open and forgets it with the room, so by Apple's rule it is not "collected". If you prefer the careful answer, declare *User ID* (App Functionality) in
  three places together: `PrivacyInfo.xcprivacy`, the table above, and `COLLECTED` in `scripts/testflight/verify.mjs`.
- **MediaPipe:** its iPhone library 1.0.1 contains Google's client for usage statistics, and the class that runs the detection starts it. We read
  this in the library's code; we have not watched the traffic of an iPhone. Google's notice about MediaPipe describes the statistics. That they are
  not linked to a person is our reading of the notice. **Google says that the app's maker must inform the users and, where the law asks for it, get
  their consent.** The privacy page informs. Whether the law asks for consent is an open question for the owner.

## Encryption
The app says `ITSAppUsesNonExemptEncryption = false`, so Apple does not ask for every build. The reason: the app has no encryption of its own. Its
connections are HTTPS and WSS made by iOS, which Apple names as the usual case that needs no documents. One thing to know: Google's MediaPipe library
contains the standard library BoringSSL; the app does not use it to encrypt anything. The declaration is made in the owner's name. Look at it again
when the app gets encryption of its own.

---

# For developers

`.github/workflows/testflight.yml`, scripts in `scripts/testflight/` (no npm packages; tests: `npm test`).

| Job | Runs on | Secrets | Does |
|---|---|---|---|
| `version` | Linux | no | version and build number (`version.mjs`) |
| `check` | Linux | yes | branch, secrets, key, app, build number, by asking Apple's API (`check.mjs`). Not on pull requests |
| `archive` | macOS 26 | no | `xcodebuild archive` for arm64 iPhones, Release, unsigned; `verify.mjs` looks into the app |
| `deliver` | macOS 26 | yes | `deliver.mjs`: `xcodebuild -exportArchive` with cloud signing, checks the signed app, then exports once more with `destination` = `upload`. Not on pull requests |

- **Pull requests** that touch the iPhone app or the pipeline build the archive, without secrets and without upload.
- **The key** is a file only while `deliver.mjs` runs, in a folder of its own that is deleted at the end; a last step deletes it again in any case.
  `xcodebuild` gets the path, not the secrets.
- **Do not rename `testflight.yml`**: GitHub would count the runs from 1 again, and `check` would refuse every build.
- There is no `Podfile.lock` yet (#90), so two builds of one commit can contain different pods.

## Versions

| | iPhone (TestFlight) | Android (GitHub release) |
|---|---|---|
| Version people see | `1.0`: `NEONTAG_VERSION_LINE` in `mobile/android/gradle.properties` | `1.0.7`: the same line + version code |
| Number that always goes up | build number = number of the workflow run, `12` | version code = highest tag + 1 |

So **1.0 (12) on the iPhone and 1.0.12 on Android are not the same build**; only the version line is shared. The commit is on the run's page. The
short version stays the same during the beta because Apple reviews the first build of each version for external testers. Once 1.0 is in the App
Store, Apple takes no more builds for 1.0: raise the line, for both apps.

Build numbers have gaps: pull requests and trial runs use one, too. That is fine for Apple.
