# ADR-0040: React Native for the Android and iOS apps
- Status: Accepted
- Date: 2026-12-23
- Decided by: product owner (#58, 2026-12-22); project setup by engineering (#67)

## Context
The owner wants NeonTag in the App Store and Play Store as native apps, not as a web page in a wrapper (#59). Camera, pose
detection and drawing need native speed. The rules, tracking, identity and connection code of the web app are TypeScript with
many tests, and web and native players must share a match.

## Decision
- **React Native**, one project for both platforms in `mobile/`: bare (no Expo), 0.89.1, new architecture, Hermes, TypeScript strict.
- The game logic is **imported** from `shared/` and `client/src/`, not copied (ADR-0041). Screens are React components; camera,
  preview and pose detection are native code.
- `mobile/` has its own `package.json` and lock file. The web app keeps its dependencies and stays as it is.
- Application id `com.neontag.ar` on both platforms. Android 9 (API 28) or newer, because MediaPipe 1.4.0 requires it; iOS 15.1 or newer.
- Landscape only, like the web app (ADR-0033).
- Release builds are never signed with the debug key. Without the four signing properties the release APK stays unsigned; with
  only some of them the build fails. Publishing is #75.

## Alternatives considered
- **Flutter:** one code base too, but in Dart, so all game logic would be written and tested again. No official MediaPipe pose plugin.
- **Swift and Kotlin apps:** best platform feel, but the logic twice more, to be kept equal with the web app.
- **Web wrapper** (Capacitor, Trusted Web Activity): ruled out by the owner.
- **Expo:** less to set up, but it adds a layer around the native code that is the main part of this app.

## Consequences
- A change in `shared/` or a reused file of `client/src/` changes the native app too: `.github/workflows/mobile.yml` checks both.
- React Native upgrades touch the Gradle and Xcode projects; use the upgrade helper.
- iOS needs macOS to build. CI does that on a macOS runner; signing and TestFlight need the owner's Apple account.
- React Native's prebuilt Android libraries come from `repo.reactnative.dev`. Where that host is blocked, React Native has to be
  built from source (`mobile/README.md`).
