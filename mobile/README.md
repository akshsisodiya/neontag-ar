# Light Ops for Android and iOS

The native app: React Native 0.89.1, Hermes, new architecture, TypeScript strict. It imports the game logic of the web app
(`../shared`, `../client/src`) and has its own native camera and pose detection in `modules/neontag-native`.

- How it is built and why: [`docs/design/native-app.md`](../docs/design/native-app.md),
  [ADR-0040](../docs/decisions/0040-react-native-for-the-native-apps.md),
  [ADR-0041](../docs/decisions/0041-own-vision-module-and-logic-reuse.md).
- What it can do today: name, create or join a room, the lobby stage with characters, outfit scan, AR check, settings, practice against drones, and full matches together
  with web players. No match has been played on a real phone yet: the list for that is `docs/phone-test.md`.

The app ID is `com.lightops.app`. The Xcode project, modules and Kotlin packages are still called `NeonTag` / `com.neontag.*`
([ADR-0045](../docs/decisions/0045-light-ops-name.md)). A development build made before the rename (`com.neontag.ar`) stays on the phone as a
second app: remove it by hand.

## What you need

| For | Tools |
|---|---|
| Everything | Node.js 22.11 or newer, a C++ compiler (`c++`, for one test) |
| Android | JDK 21 to run Gradle and JDK 17 beside it (React Native compiles with a Java 17 toolchain); Android SDK with `ANDROID_HOME` set; a phone with Android 9 or newer |
| iOS | a Mac with Xcode, Ruby 3; an iPhone with iOS 15.1 or newer |

```bash
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "platforms;android-37.0" "build-tools;37.0.0" "ndk;28.2.13676358" "cmake;3.22.1"
```

## Set up and check

```bash
npm ci              # in the repository root: also downloads the pose models, which both apps copy
cd mobile
npm ci
npm run typecheck
npm test            # one test starts the real game server, so it needs the packages of the root too
```

**Sounds.** `modules/neontag-native/media/sounds/*.wav` are made from the web app's recipes (`client/src/audio/Sfx.ts`). After a change of a recipe run
`npm run sounds` in the repository root (needs Playwright's Chromium), listen to the files and commit them.

## Look at the screens without a phone
```bash
npm run preview:shots                        # all scenes at 844x390, 780x360 and 568x320, about 5 minutes
npm run preview:shots -- --only fire,home    # scenes whose names start like this
```
It renders the app's real screens in Chromium (React Native Web, real Skia as WebAssembly, the real game server in the page, a still photo as the camera) and writes the pictures to `build/preview/`:
`sheet-web.png` has the web app beside them, `sheet-fire-*.png` the moments after a shot. A new scene is one entry in `preview/scenes.ts`; what the pretended phone can do is in `preview/phone.tsx`. Time stands
still between the steps, so the same code gives the same pictures. **Look at them after every change of a screen.** They do not show how a phone lays out text, native views or speed. Names in
other scripts use fonts of the computer in the scenes with `scripts` (elsewhere little boxes); a phone has its own.

Fonts and icons: `npm run fonts` makes them from the web app's (`scripts/fonts/make-fonts.mjs` says what it needs). Use `font` of `src/theme/tokens.ts` without `fontWeight`, and `<Icon name="…">` of
`src/ui/Icon.tsx`.

## Run on an Android phone

Switch on USB debugging, connect the phone, then in `mobile/`:

```bash
npm start           # Metro serves the JavaScript; leave it running
# second terminal
adb reverse tcp:8081 tcp:8081
cd android && ./gradlew :app:installDebug -PreactNativeArchitectures=arm64-v8a
```

An APK that runs without a computer: `./gradlew :app:assembleDebug -PreactNativeArchitectures=arm64-v8a -PstandaloneDebug=true`.
The *Mobile* workflow on GitHub attaches the same APK to every run (`neontag-debug-apk`). It is signed with the public debug key: for
testing only.

## Run on an iPhone or in the simulator (Mac)

```bash
cd mobile
bundle install
cd ios && bundle exec pod install
open NeonTag.xcworkspace      # not the .xcodeproj
```

Start Metro with `npm start` in `mobile/`, then run the *NeonTag* scheme. For an iPhone, choose your own team under
*Signing & Capabilities*, and do not commit that change. The simulator has no camera: use it for the screens only.

After the first `pod install` on a Mac, commit `ios/Podfile.lock`, so that everybody builds with the same pods.

## Play against your own server

Settings → Game server. The default is the public server. Debug builds with Metro also accept `http://`, for example
`http://192.168.1.20:8787` after `npm run build && npm start` in the repository root. Other builds need `https://`.

## More checks

| Command (in `mobile/`) | What it does |
|---|---|
| `npm run bundle:android`, `npm run bundle:ios` | Production JavaScript bundles in `build/` |
| `cd android && ./gradlew :neontag-native:testDebugUnitTest` | Kotlin unit tests |
| `cd android && ./gradlew :neontag-native:lintDebug :app:lintDebug` | Android lint |
| `cd modules/neontag-native && swift test` | Swift logic tests (macOS or Linux, no Xcode project or pods) |

## Release build

Testers get the app from the [GitHub releases](https://github.com/akshsisodiya/neontag-ar/releases). They are built, signed and published by a
workflow after each merge into `main`: [`docs/release.md`](../docs/release.md). By hand, for example to try a release build on your own phone:

`./gradlew :app:assembleRelease` makes an **unsigned** APK, which phones refuse to install. To sign it, give all four Gradle
properties, for example through the environment. The key file and passwords never belong in the repository.

```bash
export ORG_GRADLE_PROJECT_NEONTAG_STORE_FILE=/path/outside/the/repository/release.keystore
export ORG_GRADLE_PROJECT_NEONTAG_STORE_PASSWORD=...
export ORG_GRADLE_PROJECT_NEONTAG_KEY_ALIAS=...
export ORG_GRADLE_PROJECT_NEONTAG_KEY_PASSWORD=...
```

Version: local builds are version code 1, `1.0.0-dev`. The release workflow passes `-PNEONTAG_VERSION_CODE=7 -PNEONTAG_VERSION_NAME=1.0.7`;
the first two numbers have to be `NEONTAG_VERSION_LINE` in `android/gradle.properties`. A phone that has the released app refuses a build with
another key or a lower version code: uninstall the app first.

### iPhone

TestFlight builds are made on GitHub, by hand: [`docs/testflight.md`](../docs/testflight.md). The same archive on a Mac, unsigned, after `pod install`, in `ios/`:

```bash
xcodebuild archive -workspace NeonTag.xcworkspace -scheme NeonTag -configuration Release -destination 'generic/platform=iOS' \
  -archivePath /tmp/LightOps.xcarchive MARKETING_VERSION=1.0 CURRENT_PROJECT_VERSION=1 CODE_SIGNING_ALLOWED=NO -quiet
VERSION=1.0 BUILD=1 node ../../scripts/testflight/verify.mjs archive /tmp/LightOps.xcarchive
```

## When something fails

- **`Could not resolve com.facebook.react:react-android`, `repo.reactnative.dev` refused:** the network blocks React Native's
  repository of prebuilt libraries. Allow the host. If that is not possible, build React Native from the source in the npm package:
  <https://reactnative.dev/contributing/how-to-build-from-source>. That takes much longer.
- **`Received status code 429` from Maven Central:** too many requests. Wait a minute and run the command again; finished downloads are kept.
- **`No space left on device`:** `node_modules` needs about 1 GB, most of it the prebuilt drawing library for all platforms; `pod install` copies 0.5 GB of it again.
- **`Pose model missing`:** run `npm ci` or `npm run assets` in the repository root.
- **`Android Gradle plugin` or toolchain errors about Java 17:** install JDK 17 beside JDK 21.
- **`pod install` stops with `NeonTagNative depends upon React-FabricImage, which does not define modules`:** CocoaPods is building React
  Native from source, because its prebuilt files were not reachable. Fix the network first.
