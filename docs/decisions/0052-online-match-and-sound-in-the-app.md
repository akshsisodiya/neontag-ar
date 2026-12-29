# ADR-0052: Online match and sound in the native app
- Status: Accepted
- Date: 2026-12-29
- Decided by: engineering (#79)

## Context
Practice (ADR-0051) showed that the shared engine, the simple drawing and the HUD work together. For a beta the app has to play a whole match with web players, and a match without sound is hard to follow.

## Decision
- **The engine runs for the whole match.** Practice stands still without a picture or behind the menu; a match cannot. The engine works from the countdown on, also while the camera or the detector loads, so clock, hits and
  scores are right. Meanwhile the player's buttons do nothing. Only in the background it rests, as on the web.
- **People have to be recognised again after every new camera stream**, as on the web.
- **Back opens the menu**, it never leaves. Leaving and ending the match for everyone are asked first. An open question goes away when the match ends.
- **The movement question also comes at the start of the match** when it has no answer yet: players who join late or were not ready never saw it in the lobby. Until the answer they can be tagged, but not
  shoot. The menu shows the answer and changes it at once. This changes ADR-0050, which kept the question out of the match because it covers the picture at a bad moment. Without it such players would share nothing
  for a whole match without knowing why, and everybody else would have to confirm them by tap. One question once is the smaller harm.
- **Sounds are files made from the web app's recipes** (`npm run sounds`), in the repository and in both apps. A small native module plays them (`SoundPool`, `AVAudioPlayer`).
- **Sound is a guest on the phone:** it mixes with music of other apps, follows the silent switch of an iPhone, and stops in the background.

## Alternatives considered
- A sound library (expo-audio, react-native-sound, react-native-audio-api): one more native dependency for one function call.
- Writing the recipes again in Kotlin and Swift: three versions that drift apart.
- Making the files during each build: a build would need a browser, and the result could not be listened to before.
- A heartbeat at low health as on the web: an endless sound needs its own handling on both platforms. The red edge shows the same.

## Consequences
- After a change of a sound recipe somebody has to run the script; no test notices an outdated file.
- App and web can be tested against each other without phones: `server.test.ts` plays the app's own session against a second phone through the real server.
- Not proven until phones have it: delay of the sounds, drawing speed with several players, and names by movement between an app and a browser.
