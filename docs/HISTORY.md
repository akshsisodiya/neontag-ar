# Development history

Newest first. One entry per working session: what was done, why, and what is next. Keep it short and link
to ADRs / designs for details.

## 2027-01-02 (#114: faults found in the review of the person detector)
- **Two bodies on one person:** with the phone held upright a near person was cut in two by the two halves that are searched, in 36 of 60 real photos. Now 5 of 60. The earlier pictures were all wide, so they could not show it; an upright set belongs to the test from now on.
- **Names at empty places:** only people found in this picture are handed on. Simulated, four players are named 78 instead of 67 % of the time in good light, the owner's case 84 instead of 82 %.
- **Never worse than before:** a detector that hangs or crashes the web worker was loaded again after every restart until recognition stopped for good. Now it stays away until the page is reloaded.
- Native: the closer look goes to the CPU when the GPU has no room for a second pose model; before, the whole detector was lost. The C++ twin has the same rules, new cases and films with cut people.
- Rules, numbers and what was left as it is: ADR-0062, "Third check". Not tested: any phone, Gradle, Xcode.
- Next: CI, then the phones (`docs/phone-test.md`, part 3, points 11 and 12).

## 2027-01-02 (#114: the person detector checked on all pictures and in simulated matches)
- The committed web engine ran on the real photo sets, and the real finder, tracker and naming rules in the match simulation, against the state before (581258f). All numbers: ADR-0062, "Second check".
- Pictures: as in the plan for single people (80 against 81 % found), 3 points under it on photos not used for training and 5 with more than 4 people. Causes are written down.
- Matches: the owner's case gains 16 points in good light (66 to 82 %) and 4 in bad light, which is within the error. Four players gain next to nothing (65 to 67 %).
- Why four players: whoever is not found in a picture is handed on at the old place, while the phone turns. Handing on only who was found gives 78 %. Tried in a copy, no code changed.
- Licence: notice for the model file in the web app too. Phone test: how to read time per picture, heat and missed players.
- Next: that fix in `personFinder.ts` and the C++ twin, then the phones.

## 2027-01-02 (#114: the person detector in the native apps)
- The rules as a C++ twin (`neontag_finder.cpp`) for both platforms; Kotlin and Swift only run the two models. Result layout 3 carries box and way of finding, and the tester report gets the times. Details and what happens on failures: `docs/design/native-app.md`.
- The model file goes into both apps, with a notice; the release checks of Android and TestFlight refuse an app without it.
- Checked: C++ against TypeScript (cases, 300 random films), Jest, `swift test`, Kotlin with the cached compiler against the real MediaPipe classes. Not checked: Gradle, Xcode, the detector itself through the native libraries, any phone.
- Next: CI, then a match on real phones with the report on (`docs/phone-test.md`).

## 2027-01-02 (#114: the person detector, rules and web)
- Why: in a quarter of the time the opponent could not be named or hit because the pose model did not find them.
- EfficientDet-Lite0 beside the pose model, a closer look at whoever has no skeleton, and a body made from the box for the rest. Rules in `personFinder.ts` with JSON cases for a C++ twin. ADR-0062.
- With the committed code on moving real photos: found 76 instead of 58 % of the time at 2-8 m, never found 6 instead of 30 %.
- The game does not depend on it: loaded after the first pictures, runs less often or not at all when it costs too much, and everything is as before without the file (unit tests and an E2E test).
- The tester report says what it costs and how people were found.
- Price on a cloud computer: 11 instead of 15 pictures a second with one person, 8 with three to six. Memory of MediaPipe 211 instead of 82 MB. Not measured on any phone.
- Next: the native apps; a match on real phones with the report on.

## 2027-01-01 (#112: faults found in the review of step 3)
- **Names:** two players alone in very different light lost names compared with step 1. The only opponent now has a lower limit while nobody else is around: 77 / 64 % named (59 % before, step 1 63 %). The price with strangers: none to one point.
- **Speed:** a full room (4 in view, 7 opponents) took 7.7 ms for naming in one render step without JIT; now at most 3.8 ms, over three steps. A room snapshot without a new scan compares nothing.
- **Scan:** a bystander behind the player blocked every side view; two people could end up in one scan; dark scans were called good; points that jump in the dark, a hidden far shoulder or company could hold it up for ever. All fixed in `ScanGuide`, each shown by a test.
- A scan is not lost any more when the host starts the match. The web page keeps the screen of the phone on during the scan. The smallest screens say how far away to put the phone.
- Removed: the old `Calibration` class and its texts, which no screen used.

## 2027-01-01 (#112: the guided scan and the lobby in the web app)
- The scan asks for front, side, back and the other side, with large words and a sound after each side, because nobody can read the phone with their back to it. "Finish now" works after the front.
- Lobby: colours and age of the scan, "Scan again" for scans of older apps, and who looks alike. The note says "put on a jacket **and scan again**": a jacket over an old scan makes it worse.
- Whoever still has to turn is no longer told to hold still (`scanInstruction`, both apps).
- Tried with rendered people from four sides as the camera picture (8 outfits, the real detector): all eight scans finished. Not tried with real people or on a phone.

## 2027-01-01 (#112: outfits by body area, the part under the screens)
- Why: clothes with several colours and open jackets were mixed up. Two histograms call a blue and a red jacket over white shirts almost the same, and a jacket from behind something else.
- New description of 72 bytes (`outfit.ts`, C++ twin), sent beside the old numbers as an optional field; old and new apps, servers and saved scans work in every mix (tests with the real engine and the real server). ADR-0061.
- For the screens, not used yet: `ScanGuide` (four sides, what is wrong with the picture), `LookAlikeFinder`, `wantsBetterScan`.
- Measured with this code on real photos: from behind 87 % (before 63 %) of people fit their own front scan better than five strangers, multicolour clothes 87 % (62 %), open jackets 83 % (52 %). The same as the prototype.
- Match simulation with this code: with four strangers the opponent is named 69 / 47 % of the time in view in good / bad light (step 1: 62 / 37 %), and a stranger has the name 26 / 29 % of the match (39 / 49 %). Four players 64 / 34 % (58 / 32 %).
- Found on the way, not changed: two players alone in very different light are named less often (59 instead of 63 %), because the limit for a name is stricter in effect; and the prototype was better with four players because it moved a lost person along
  with the turn of the phone, which step 1 never did. Both with numbers in ADR-0061, "Open".
- Times: ADR-0061.
- Not done: Swift, Kotlin and Gradle were not compiled, nothing was on a phone, E2E was not run.

## 2027-01-01 (#110: every player in view gets a name)
- Why: in the owner's match with two phones and about four strangers the opponent often had no name and could not be hit, and a stranger had the name. The owner: the first is not acceptable, the second now and then is.
- Study and plan in three steps, with real pictures and simulated matches: `docs/design/recognition.md`. Step 1 is built, for web and native (ADR-0060): private place ("Normal") as the default, best fit instead of questions,
  FIRE always shoots, WHO? / NOT, hints, lost people stay 1 s, old scans are asked about, a scan made offline is sent after the reconnect. No protocol change.
- **Report for testers** (Settings, off by default): 5 minutes of numbers about why people have a name or none, a MISSED button, Share. No names, pictures or outfit numbers.
- The match simulation was run again with the committed code: the same as the prototype within one or two points (62 / 37 % named with four strangers, 75 / 66 % alone, 58 / 32 % with four players; table in ADR-0060).
- **Review of step 1**, each fault shown by a test first: WHO? could stay hidden for a person without a name; the 60 s rule left the only opponent nameless after coming back (removed); a wrong pick that was corrected came back; an enemy was
  shown as a teammate; an opponent who had closed the app still counted; on the web nobody was asked about an old scan in a running match; the report was empty five minutes after a match; the hint "Step closer" came too often.
  The iPhone app tells version and model to the report (Swift change only read, not compiled here).
- Checks: typecheck (web and app), 1506 root tests, 243 Jest tests, all 39 E2E tests, web build, both app bundles. Not run: Gradle, Xcode, `swift test`.
- The release text no longer says that the app's graphics are simpler than the web's (true until ADR-0055).
- Not proven: real phones, real light. Next: the owner's match with the report (`docs/phone-test.md`, part 3), then step 2 (person detector) and step 3 (outfit description).

## 2026-12-30 (#79, #74: faults seen on the emulator and in the last look)
- **Typing a room code after leaving a room gave a wrong code**: the letters went to an invisible cursor inside the old code. A tap on a complete code now starts a new one; typing always goes on at the end.
- **The camera is opened a second time by itself** when the first start takes longer than 20 s, on Android and iOS; Android prepares CameraX when the app starts. On the emulator a match said "Camera problem" for that reason.
- "LOCKED · NAME" is not hidden by the own gun any more, web too: it moves aside. Drone names stand beside the rotors, damage numbers stop below the name, arrows and names stay clear of EXIT and "RECONNECTING…".
- FIRE stays readable while held in front of a bright wall. The menu works during "Getting ready…", and no gun is drawn beside it. Lists scroll out at the edge of the screen. Full lobbies on the smallest screens: one wording, less overlap.
- Left as it is: in the native lobby scan mark and figure are drawn by two different parts; on the emulator they were apart for single frames when somebody joined. It is in `docs/phone-test.md`.
- Emulator, before these changes (Android 9, no patch): Home, lobby, Practice with gun, drones, two hits and a kill. With the effects' clock slowed: flash, bolt, impact. With a fixed pose instead of the detector: a whole online match.
- The build with these changes ran there too (no patch): the second room code typed as meant after leaving a room, EXIT and menu are there during "Getting ready…" (not tapped), gun and caption apart, a hit on a drone. The second opening of the camera did not happen in it.
- Checks: typecheck (web and app), all root tests, Jest, the Kotlin tests, all 33 E2E tests, both bundles. The Swift change has only been read: no Swift compiler here.

## 2026-12-30 (#79, #74: faults found by a review of every picture)
- **Shots can be seen.** Bolts of the pistol and rifle start more than half way out, are thicker and live longer; four frames in a row show one (before: one or two). Web too.
- **Names and health are not behind the match clock any more**, web too: the HUD tells the effects where its panels are, and a plate moves beside the head.
- The HUD waits for the pictures of the gun ("Getting ready…", 4 s at most). The lobby is painted while Home is open and fades in as one piece. Pictures are decoded with pauses, sources of figures are freed at once,
  nothing on the stage is freed, drawing that fails is tried again. ADR-0058.
- "Anna?" stands clear of the gun (above the crosshair on low screens); buttons over the gun are darker, the gun is smaller there. Damage numbers start beside the crosshair. Names are not cut when their label has room.
  "Scan needed" stays on the head. Removing a player takes a second tap again. The licence of the QR code library is in the notices.
- Preview: a third size (780×360), five and six players, long names, slow storage in lobby and match, names in other scripts.
- `docs/screenshots/native-*.png` are now pictures of the preview (home, lobby, match, fire, practice, results), not of a phone.
- Not changed: the clipboard of React Native (ADR-0057). It works in the version we use; the type check fails when it goes, and only `platform/clipboard.ts` has to change.
- Checks: typecheck of both, 106 files / 1435 unit tests, build, 228 Jest tests, both bundles, all preview pictures at three sizes looked at, and 6 E2E tests (lobby, multiplayer, public place) with their pictures. The rest of the E2E suite,
  the Gradle build and the emulator were not run on this change.
- Not proven: phones and iPhones. On Android no picture of a shot exists yet. Longest pause of the JavaScript thread and memory were not measured. Next: E2E suite, emulator, then the owner's phone with a screen recording.

## 2026-12-30 (#79 and #74 together: the lobby stage in the native app, faults from the emulator)
- The branches with the look, the effects and the web's lobby are merged. The native lobby is new: the same stage, characters, words, QR code, sheets and host settings as on the web (ADR-0057). The last results can be opened again.
- Faults seen on the emulator and fixed: the system's bars came back and left an empty strip; the HUD showed 0 HP and a lit FIRE button while the camera started; 10 s were too short for the first camera start; the keyboard
  covered the whole screen in landscape.
- The preview now also shows drawings that are made only once; before, they were missing in its pictures.
- The HUD also waits for its first values ("Getting ready…"): the first drawing took up to a minute on the emulator, with 0 HP on the screen.
- Checks: typecheck of both, unit tests, Jest, 7 E2E tests (lobby, multiplayer, practice, graphics), Kotlin unit tests, Android debug build, both bundles with the lobby pictures. On the emulator: Home, lobby, results,
  Practice with gun, drones and one hit. Never caught there: muzzle flash and bolts (too slow; seen only in the preview's pictures). An online match there stops at person detection, whose first picture takes over a minute.
- Not proven: real phones; anything on an iPhone, the new camera time in Swift included (not compiled here). Next: test build, `docs/phone-test.md`.

## 2026-12-30 (#79 look of the native app, part 2: guns and shooting)
- The web app's `FxEngine` draws the match in the native app, on a Canvas 2D made of Skia calls (ADR-0055; replaces the line drawing of ADR-0051). Guns with recoil, moving parts, reload and switch, muzzle flash, bolts,
  impacts, damage numbers, kills, shields, drones, crystal, shake, vignette, scope: the same code and pictures as on the web. The weapon panel shows the weapon.
- Missing pictures are said in Settings and the AR check, with the reason; a plain gun is drawn meanwhile, on the web too. The AR check's drawing test plays a crowded match with the real graphics.
- Found on the way: iPhones before iOS 17 would, by the library's source, have shown no picture at all (brackets in the bundler's folder name); the Android library never answers for a missing file; the scope had thin bright seams, on the web too.
- Checks: typecheck, unit tests, Jest (also on the real Skia as WebAssembly: pixels, and at most so many calls per frame), 12 E2E tests of graphics, practice and multiplayer, both bundles with all 52 pictures under the
  names the app looks for, `preview:shots` beside the web.
- Not proven: anything on a phone, above all speed and reading the files. Next: HUD like the web, lobby stage (#74), then the drawing test on the owner's phone.

## 2026-12-30 (#79 look of the native app, part 2: all screens except the lobby and the match drawing)
- Match HUD after the web's `game.css`: ammunition in cells, health with emphasised numbers and the bonus score, clock, ping with bars, FIRE with rings and icons, kill feed in capitals and colours, large countdown over
  a dark picture, killer and respawn bar, a small "Anna?" box. The weapon panel keeps a corner free for the weapon's picture (`WeaponPicture`).
- Home with *How to play*, Settings and match menu with switches, outfit scan with a dashed body, a ring and the sample frame, results with outcome card and highlighted own row. Practice has EXIT.
- Things for testers (AR check, server address) are under Settings → *Advanced*. Players see no version code or technical text.
- Short movements with React Native's `Animated` (`ui/motion.tsx`); none when the phone asks for less motion, except the knob of a switch.
- New preview scenes: camera refused, results of a team match, question before leaving.
- Not proven: everything on a real phone, above all text size, touch and the speed of the movements.

## 2026-12-30 (#74 the lobby is a stage, web app)
- The owner picked the squad stage and asked for it now. Built from the mockups: all players stand together as bobblehead characters on the arena floor, code and settings at the top, own steps and Start at the
  bottom, QR code beside up to four players, sheets for the rest. ADR-0056.
- Ten characters, a grey one and the arena, painted with Blender (`assets/blender/lobby/`) at 800 px, sharp on 3x phones. The top takes the scanned colour. New optional protocol number `look`, sent with `name`,
  so that older servers and apps go on working.
- Places, labels, words and characters are pure modules, exported for the native app. A test with random rooms at eight screen sizes finds labels that meet: the first version had hundreds, now none.
- Found by looking: Start was cut off with teams on small phones; "Scan needed" was half hidden by a neighbour; the settings line was cut in the middle of a word; the arrow of the scan button stood left.
- `npm run fonts` was run again (new icons), so the native app has them.
- The motion question now comes before the first Start in every browser that has the permission function (also desktop Chromium), once per start of the app. The end-to-end tests answer it (`startMatch`).
- Checks: typecheck, 106 files / 1426 unit and server tests, build, 33 E2E tests, mobile typecheck, 200 Jest tests; pictures looked at from 568×320 to 1280×720.
- Not proven: real phones. Next: the same stage in the native app (it still has the old layout of cards).

## 2026-12-30 (#79 look of the native app, part 1: fonts, icons, pictures of every screen)
- The owner's test: the app looks awful, guns and shot effects are missing, there is no lobby stage. Nobody had looked at the native screens before. `npm run preview:shots` in `mobile/` now renders the real ones in
  Chromium, beside the web app's pictures (ADR-0054).
- The web app's fonts and icons are in the native app; buttons, cards, tags, chips, messages and the page background follow the web's CSS. Home has the logo and four cells for the code.
- Found by looking: "ELIMINATED" was cut to "ELIMINAT…"; the lobby shows no player without scrolling.
- Not proven: fonts and icons on real phones and in an Xcode or Gradle build. Next: match drawing and HUD like the web, lobby stage (#74).

## 2026-12-29 (#79 fixes after the review of the match in the native app)
- **The first press after X was lost**, usually FIRE. React Native never reports the end of a touch whose view was removed. The HUD's root now takes every touch itself (`box-only`), and a finger that comes with a
  known number counts as new. The tests did not see it, because their fingers always ended; now they check both.
- The results table takes the whole width: on small phones there was no room for names. "Anna?" has room for 16 letters and the "?" is never cut. The practice numbers use two lines.
- Faded nameplates use a layer of their own size instead of one as large as the screen. The fake drawing library now fails when something is drawn outside a layer.
- New native module `NeonTagEdges`: no back gesture under the thumbs on Android, a second swipe for leaving on iPhones (ADR-0053).
- iPhone sounds: 50 players instead of 90 at the start, and they are made again when iOS restarts its sound system.
- ADR-0050 and ADR-0052 name each other; the movement question says where the answer can be changed, also during a match. New: `docs/phone-test.md`, a short list for the owner.
- Checks: typecheck, 103 files / 1387 unit tests, build, 32 E2E tests, mobile typecheck, 195 Jest tests, both JavaScript bundles, the code generator for both platforms. The new Kotlin file compiles against the
  real React Native classes; the Swift changes were only type-checked against stand-ins, the Objective-C++ file was not compiled.
- Not proven: the Android and iOS builds (GitHub) and everything on real phones, above all the edge gestures, the touch fix on the real touch system, and screen readers. Next: pull request, builds, `docs/phone-test.md`.

## 2026-12-29 (#79 steps 8 and 9: online match and sound in the native app)
- The motion sensor and the match screen are on one branch now. The placeholder for the match is gone: countdown, "Anna?" with YES on FIRE and X, scores, ping, kill feed, death and respawn, reconnecting,
  camera taken away, app in the background, host leaves or ends the match, results. The rules are the shared engine's; the app adds only the screen (ADR-0052).
- Players who joined late or were not ready are asked about sharing movement when the match begins. Without a yes nothing is sent.
- One change in the shared engine: the hint to tilt the phone is not shown to players who do not share movement. The same on the web.
- Sounds: `npm run sounds` turns the web app's recipes into 30 small files; a small native module plays them. No new library. The checks before a release and a TestFlight upload look for the sounds.
- All texts that said the app cannot play are changed (lobby, support page, release text, TestFlight texts, documents).
- Checks: typecheck, 103 files / 1387 unit tests, build, 32 E2E tests, mobile typecheck, 160 Jest tests (one plays the app's own session against a second phone through the real server in a public place:
  name by tap, hit, kill, respawn, results, movement only after a yes), both JavaScript bundles, React Native's code generator for the new module. Its Kotlin and Swift files were only compiled alone against
  stand-ins.
- Not proven: the Android and iOS builds (GitHub) and everything on real phones. Next: pull request, the builds, then a match with two phones (#80).

## 2026-12-29 (#79 steps 5 and 6: match graphics, HUD and practice in the native app)
- Home has *Practice*: drones and bonus targets over the camera picture, without a room or a connection. It never marks people. ADR-0051.
- `NativeMatchFx` draws nameplates, crosshair, lock, tracer, hits, damage and scope as plain lines and panels; the HUD has FIRE, reload, switch, scope, vitals or practice numbers, clock, notices and a menu
  with vibration and left-handed layout. Both are made for the online match too.
- Found in React Native's source: on Android all fingers report to the view under the first one, so ordinary buttons would not hear RELOAD while FIRE is held. One view takes all fingers instead.
- On the web only files were split (`fx/plate.ts`, `fx/aimState.ts`, `game/hudRows.ts`), nothing changes for players.
- New native module for vibration on both platforms; Android gets the `VIBRATE` permission.
- Checks: typecheck, 102 files / 1382 unit tests, build, 32 E2E tests, mobile typecheck, 121 Jest tests, both JavaScript bundles, React Native's code generator for both platforms, the Kotlin file
  alone against Android's own classes.
- Not proven: the Android and iOS builds (GitHub) and anything on a phone. Next: motion sensor, then the online match.

## 2026-12-29 (#79 steps 4 and 7: motion sensor of the native app, place and question in its lobby)
- `NeonTagMotion` in Kotlin and Swift with one contract (`docs/design/native-app.md`, "Motion contract"), `NativeMotionSensor` behind the web app's `MotionSensorApi`. Android with compass, iPhone without.
- Neither system asks for these sensors, so the app asks by itself and shares nothing without a yes (ADR-0050). The shared rule `motionRefused()` knows this case: "not asked yet" is a no there.
- Lobby: the host sets the place, a card shows and changes the answer, "Confirm by tap" marks players without movement. The same switch in Settings. AR check shows turn, tilt, roll and compass.
- Shared with the web page now: `net/serverClock.ts` (was in `main.ts`). `PhoneMotion` takes a second rotation as compass. The clock between native side and JS notices within a second when one of the two stood still.
- Privacy page, `docs/testflight.md` and the texts say what the app shares; tests tie the page to the code. The categories in `PrivacyInfo.xcprivacy` stay the same.
- Checks: typecheck (web and app), 1382 root tests, 87 Jest tests (one against the real server: yes, no, change of mind), 37 Swift logic tests on Linux, the Kotlin tests of the
  sensor and the pose maths (8, run without Gradle), both JS bundles, web build, 11 browser tests (multiplayer, practice drones, public place, relaunch). The Kotlin module compiles against the
  real React Native classes; the iOS files were only type-checked against hand-written stand-ins for Apple's frameworks.
- Not proven: directions, clocks and speed on real phones; the complete Android and iOS builds (GitHub).
- Next: the match screen passes `motionRefused(services)` to the engine; then movement really leaves the phone.

## 2026-12-29 (#79 drawing, match engine, server limits and TestFlight on one branch)
- `claude/issue-79-match` holds the four branches of the entries below, because the match in the native app builds on all of them.
- What only the combination needed: the privacy page now says that the server holds IP addresses in memory for its limits, with a test; the TestFlight check
  refuses an app without the licence texts of the drawing library, as the Android check does.
- Checks: typecheck, 101 files / 1378 unit tests, build, 32 E2E tests, mobile typecheck, 65 Jest tests, both JavaScript bundles.
- Not run: the Android and iOS builds of the combination (GitHub), anything on a phone. Next: motion sensor and match drawing of the app.

## 2026-12-29 (#79 one match engine for the web page and the native app)
- Steps 2 and 3 of the match screen. The match moved out of `GameController` into `game/MatchEngine.ts` with `game/matchPorts.ts` (ADR-0049, SPEC §7.3); before that the HUD data, drones and
  bonus target got their own files. `GameController` is the browser shell. The code was moved, not rewritten.
- First came recordings of three scripted runs on the old code (`GameController.test.ts`); they are byte for byte the same after each step. They do not see a swap of
  drones and bonus target within a frame; a direct test in `MatchEngine.test.ts` does.
- New: `MatchEngine.test.ts` with pretended ports, option `practicePeople`, and a match of two engines through the real server in `mobile/__tests__/server.test.ts`.
- After review: leaving the game releases the whole match even when the camera or one clean-up step fails (`game/cleanup.ts`).
- Checks: typecheck, 95 files / 1302 unit tests, build, 32 E2E tests without a change to them, mobile typecheck and 45 Jest tests.
- Found, was there before: on a busy computer `practice-bonus.spec.ts` can fail with "the first press did not claim it". Practice counts as ready while "Starting AR" still covers FIRE.
- Not proven: anything on a real phone. Next: drawing, HUD and sound of the native app behind the ports.

## 2026-12-29 (#79 step 1: drawing library of the native app)
- react-native-skia 2.15.7, name and origin checked on npm (the project left the `@shopify` name). `mobile/src/draw/`: transparent `GameCanvas` without React per frame.
  AR check has a *Drawing test*. ADR-0048 with sizes and what is not proven.
- Only four parts of the package are loaded: the whole one brings an own React renderer and six times the bytecode.
- Checks: mobile typecheck, Jest, both JavaScript bundles, `pod install`, Android release and debug APK, Kotlin tests and lint, against React Native built from source.
- Not proven: the iOS build, any run on a phone, frame rate.
- Review: the drawing would have failed on every phone, because a native `ParagraphBuilder` has no `dispose()`; the tests did not see it, now they do. Licence notices of
  Skia and the libraries inside it are in the app, linked in the release text and checked before a release.
  Checks after the review: 1270 unit tests, 62 Jest tests, 32 E2E tests, both bundles. The APK was not built again and `pod install` was not run again.
- Next: the GitHub builds decide; then step 2 and 3 (one match engine for web and app) and the native motion sensor.

## 2026-12-29 (#3, #5, #22 limits per address, restart notice)
- The beta stays on Render's free plan, so every deploy ends matches and all players come through a proxy. ADR-0046.
- `TRUST_PROXY` / `CLIENT_IP_HEADER`, set in `render.yaml` and `deploy/oci/compose.yaml`. Render's documentation does not give the number of hops, so its Cloudflare header is used.
  Tried on the live server: Cloudflare refuses a request with a forged one. An address that is not clearly a player's is never limited.
- Per address: 400 players in rooms, 400 sockets outside, 30 movement test sockets, 30 new rooms, 120 wrong codes (values and reasons in the ADR). `/healthz?client` and `npm run check:client-address` test a live server without
  showing addresses.
- Review: one cap for all sockets let 400 idle ones keep players out of running matches. Now a new game socket is never refused; the oldest one outside a room makes place.
  The check script no longer takes a 5xx or 429 for a refused forgery.
- Close code 1012 at shutdown; web and native app say that the server is updating, then that the room has ended.
- Checks: typecheck, 95 files / 1310 unit tests (one restarts a real server during a match with the real client connection), server bundle started and stopped with
  SIGTERM, mobile typecheck and 45 Jest tests. E2E 32 of 32. Not run: Docker, the Oracle compose stack, a real phone.
- Not proven: that Render passes the header to the server, and that its proxy passes close code 1012 on to phones. Both show after the deploy.
- Next: after the merge run the check; #6 kick ban across reloads.

## 2026-12-29 (#89 iPhone app to TestFlight, first half of the issue)
- The owner has an Apple Developer account and wants to release. The server stays on Render's free plan during the beta and moves to Oracle Cloud later.
- Workflow *TestFlight* and `scripts/testflight/`: checks the secrets and the key at Apple first, builds an unsigned Release archive, signs it in a job without
  packages with Apple's cloud signing, checks the signed app, uploads it. Trial run without upload. Pull requests only build the archive. ADR-0047, `docs/testflight.md`.
- The app: iPhone only (was also iPad, untested), answer to Apple's encryption question, `PrivacyInfo.xcprivacy` with what is collected and listed in the project's resources.
- Pages `/privacy/` and `/support/`, linked on Home and in the native settings; not in the service worker.
- Found: MediaPipe sends usage statistics to Google, on web, Android and iOS. Seen in the code of the libraries, not measured. Now in the privacy page.
- A review found one false sentence on the privacy page: phones whose browser has no permission question send movement in a public place without asking. The page and
  a test now say so; the game is unchanged (open question in STATUS). The owner's first run is a trial run, because it is also the first proof of the signing.
- Checks: typecheck, unit tests, build, mobile typecheck and Jest tests; Home, `/privacy/` and `/support/` looked at in 568x320 and 844x390 with an active
  service worker. The scripts ran against stand-ins for Apple's API and `xcodebuild`.
- Not proven: anything that needs a Mac or Apple. The Release archive (the pull request builds it), cloud signing of an unsigned archive, the upload, an iPhone.
- Next: merge, the owner follows `docs/testflight.md`, then #80 on an iPhone; #79 before external testers.

## 2026-12-29 (#100 the game is called Light Ops)
- The owner chose the name and created the App Store entry "Light Ops: AR Laser Tag" with the ID `com.lightops.app`. ADR-0045.
- Changed: every text a player can read (web app, installed app name, offline page, native app, share texts, movement test page, server banner), the word
  mark on Home (one text, the "AR" badge is gone), the ID on iOS and Android, `lightops-<version>.apk`, release titles and notes, current docs.
- Kept on purpose: storage keys, caches, `NEONTAG_*`, module and project names, `neontag-release.json`, server address, repository. The table is in ADR-0045.
- Release scripts: nothing compared the application ID of two releases, so the next one is not blocked; the certificate check is unchanged. New: when the newest
  release that was not taken back had another ID, the text says that this is a separate app and to remove the old one. Only the first good release says it.
- `client/src/ui/appName.test.ts` fails when the old name comes back into a player's text, or when a stored name changes.
- Checks: typecheck, 91 files / 1269 unit tests (release scripts included), build, 32 E2E tests, mobile typecheck and 44 Jest tests; Home looked at in 568x320 and
  844x390; a rehearsal of `publish.mjs` against the real releases on GitHub shows the text for people with v1.0.1.
- Not proven: the Android build with the new ID (this sandbox lacks React Native's libraries; the rehearsal of the pull request builds it), both Android apps side by side on a phone, the iOS build with the new ID, the name under the icon of an installed web app.
  No legal check of the name.
- Next: the owner approves; after the merge look at the text of the next release; #89 store release.

## 2026-12-24 (#91 names in a public place, beta)
- The owner tried the test page with an iPhone and an Android phone (good by eye, nothing measured) and decided to skip Test A: build it into the game, deploy, learn from beta
  players. ADR-0044.
- Room setting *Place*, public by default. There, colours only suggest a name; the movement of the player's phone or a press on FIRE at "Anna?" confirms it. Nothing is drawn on people
  without a name. Private = as before.
- Protocol 3: `motion`, `motions`, `ready.motion`, `PlayerState.motion`, `GameSettings.place` (SPEC §4.7). The server passes movement on and keeps nothing.
- New: `client/src/ar/movement.ts` (evidence), `game/movementLink.ts`, `game/confirmPrompt.ts`, `ui/motionConsent.ts`; `phoneMotion.ts` and `clockSync.ts` moved from the test page to
  `client/src/ar/`, now shared.
- Home said that nothing leaves the phone "but the game"; it now says that the camera picture never leaves it, which stays true.
- `e2e/public-place.spec.ts`; specs that need names at once choose "Only players here".
- A last review before the deploy: moving a name by tap now drops the clothes learned from the wrong person, ✕ survives forgotten clothes, FIRE says YES only when a press confirms.
- Reviews of the change found and fixed: a wrong YES locked the real player out (now ✕ takes a name back, a tap on somebody who fits better moves it, learned clothes are forgotten);
  no candidate with several players without a scan (now one name after the other); fast tapping said YES; one missed picture beside somebody cost the name; a person seen from
  behind counted as a contradiction; names always survived a mix-up at a crossing; clock pings defeated the reconnect backoff; movement was sent after a refusal if the browser
  still delivered it.
- Simulated: tracks swapped at a crossing in equal clothes put the name on the wrong person in 12.2 % of the pictures before and 0.8 % now. Everybody in equal clothes, 1 player and
  3 strangers: player named in 48 to 51 % of the pictures, a stranger in 1.0 to 2.9 %; with movement that has nothing to do with the hands 6 % and 3.9 %.
- Checks: typecheck, 90 files / 1257 unit tests, build, 32 E2E tests, mobile typecheck and 44 Jest tests.
- Not proven: any real phone. In simulations few names come from movement alone, so many questions are expected.
- Next: reports of beta players, then tune the limits (the test page can measure); movement in the native app.

## 2026-12-24 (#94 movement test page, first step of #91)
- #75 was merged (pull request #92); its releases wait for the owner's key (#93). The proposal for #91 (`docs/design/player-identity.md`) recommends to
  confirm players by the movement of their phones and asks for proof first. This session built that proof's tool.
- Hidden page `/motion-test/index.html`: one phone films, up to 6 others send turn, tilt and compass. Live table person x phone, marks for the truth, recording
  without pictures, file saved on the phone. Own build, own relay, nothing stored. ADR-0043, SPEC §4.6, guide `docs/motion-test.md`.
- `shared/motionMatch.ts` compares a person with a phone; `npm run motion:evaluate` prints the Test A table with ranges and go / between / stop.
- Checked with made-up recordings from a separate 3D generator: hands that have nothing to do with the phones, and phones turned only in the wrists, both come
  out as STOP. With following hands, 15 tests of 2 x 75 minutes found the right phone in 39 % of the windows after 4 s and 75 % after 8 s on average. One setting (one free angle per 8 s instead of per
  4 s) was chosen with that generator. These numbers do not predict real phones.
- A review with a second, independent generator changed the evaluation: no verdict on a limit that was set on too few bystanders, a margin for that limit, compass
  per phone, delay and clock per phone, speed per setting, views judged apart. The page now survives a lost camera, a phone at rest, new tabs and a failed download.
- Changed before any real recording: the 4 s row counts only people seen from the front or the side. In 10 made-up tests this added about 4 points, so hidden hands
  are not the main reason for the low numbers in that row.
- The game's files are byte for byte the same as before, except `sw.js` (two lines and its version).
- Next: the owner runs Test A; then the decision on #91 and removal of the page.

## 2026-12-23 (#75 Android releases)
- Every merge into `main` that reaches players now publishes a signed APK as a GitHub release: `.github/workflows/release.yml`, tested scripts in
  `scripts/release/`, runbook and version contract in `docs/release.md`, ADR-0042.
- Versions come from the tags alone (`v1.0.7` = version code 7). Everything since the last release counts, so failed or cancelled runs are made
  up for. The key is seen only by a job that signs; a changed or debug key is refused; the release appears only when the web server runs the commit.
- `/healthz` tells the commit (`RENDER_GIT_COMMIT`). Settings in the Android app shows the version. SPEC §4.1, §9.
- The key's secrets are in the GitHub environment `release`, which only `main` may use. The key is compared with the last release's again directly
  before publishing.
- `scripts/release/create-key.sh` makes the signing key, on a computer or in a GitHub codespace.
- Checked in the sandbox: all unit tests and builds; the release scripts as the workflow starts them; a real release APK (88.7 MB, both CPU types) signed with a throwaway key and accepted, and
  refused with a debug key, another certificate, an old version code or no signature; publishing against a fake GitHub API. On an emulator version 8
  installed over version 7; another key and a lower version were refused. Not proven yet: the workflow on GitHub, the wait for Render, a real phone.
- Docs: #67 is merged (#78) and CI is green, the first Xcode build included; the notes that said otherwise are corrected.
- Next: the owner creates the key and starts the first release; then update an installed app from one release to the next on a phone; #76, #79.

## 2026-12-23 (#67 base of the native app)
- The owner chose React Native (#58). New app in `mobile/`: bare React Native 0.89.1, imports the game logic from `shared/` and `client/src/`
  instead of copying it. ADR-0040, ADR-0041, SPEC §9, `docs/design/native-app.md`, `mobile/README.md`.
- Own native module: CameraX / AVFoundation + MediaPipe behind the web app's `DetectionFrame`; the outfit descriptor is one C++ file for both
  platforms, tested to equal `descriptor.ts`. Results cross to JS in one reused buffer; pictures stay native.
- App shell: Home, Settings, Lobby, outfit scan, AR check, placeholder for the match, rejoin after a relaunch. The only web change is one line in
  `net/Connection.ts` (close code and reason are optional in React Native's types).
- Built by a contract author, three parallel agents (Android vision, iOS vision, app shell) and an integration pass: minSdk 28 for MediaPipe,
  release builds no longer signed with the debug key, screen-on handled in one place, no backup of the session to other phones, CI (`.github/workflows/mobile.yml`).
- Checks: root typecheck and 68 files / 991 unit tests; mobile typecheck, 43 Jest tests, both bundles; 29 Kotlin and 32 Swift tests; Android lint
  without errors; debug and release APK for arm64 (React Native built from source, its Maven host is blocked in cloud sessions). Home and Lobby
  ran on a software emulator against a local server. Not proven: any real phone, a detected pose, an Xcode build.
- Next: first CI run (iOS!), try it on real phones, then the match HUD; #75 and #76 can start once this is on `main`.

## 2026-12-23 (#4 rejoin after a relaunch)
- The resume session is also kept in `localStorage` with the time the server was last heard, so an installed app that was closed or
  killed takes its slot back within the 60 s grace period. A Web Lock per slot keeps a second window or duplicated tab from
  taking over one that is playing. ADR-0039 (supersedes part of ADR-0006), SPEC §7.1.
- New `state/roomSession.ts`, unit tests for relaunch, expiry, leaving, second window, no locks and blocked storage;
  `e2e/relaunch.spec.ts` closes and reopens the app in a real browser.
- Review: no blocker; fixed before the merge: after an app update a second window on Home could take the slot of the playing one, a
  hard-killed browser could leave a stored time that was too old, a stalled page could report a free slot as busy.
- Owner requests filed: #73 logo, #74 lobby redesign, #75 APK in GitHub releases, #76 update notice in the native app. #68 was merged.
- Next: owner tries a relaunch on real phones; then #17 CI and #3 TRUST_PROXY.

## 2026-12-23 (#68 asset polish)
- Polish of the rendered assets from #66; gameplay, hit shapes, balance and protocol unchanged. Note in ADR-0037, SPEC §6 / §7.3.
- Guns: the Rail Lance has one solid stock (also in its HUD picture); the Nova Cannon's turbine is smaller, darker and deeper;
  rifle and rail show the magazine whole beside the gun while reloading; a gun whose images fail after a rotation asks again.
- Effects: new muzzle bursts for all four weapons, different from shot to shot; the Rail Lance beam starts in the weapon's
  violet and ends in the player's colour.
- Scene: reward notices moved onto the weapon panel; the "BONUS" tag stands beside the ring instead of on the crystal, off the reticle while scoped; the own
  shield is quieter and keeps clear of the panels; drone arms and rotors stay closer to the hit shapes.
- Built by three artists with a critic between rounds, then an integration pass.
- Checks: typecheck clean, 67 files / 964 unit tests, build OK, E2E 25/25; also looked at left-handed, weapon switch, scope,
  death, rotation, reduced motion and blocked images. Frame cost and memory as before (ADR-0037).
- Next: owner looks at it on a phone; then #58 / #59.

## 2026-12-23 (#70 upright outfit scan)
- Owner feedback from a phone: likes the new UI (#57), but the outfit scan refused an upright phone. It now works upright and
  sideways; the rest of the app stays landscape-only. ADR-0038; SPEC §7.4 and §7.7.
- Tests: new `solo_portrait` fake camera (run `npm run e2e:fixtures` again), two new tests in `rotate.spec.ts` replacing the
  one that expected the scan to pause.
- Next: owner tries the scan on the phone; polish of the assets (#68).

## 2026-12-23 (#66 rendered game assets)
- The guns, practice drones, bonus crystal, shields and shot / impact / kill effects are now sprites rendered from scripted
  Blender models (`assets/blender/`), drawn by the same Canvas 2D engine. ADR-0037; SPEC §6 and §7.5. The weapon panel got a
  picture of each weapon. No gameplay, hit-box or protocol change.
- Built by several artists in parallel (one asset each), then an integration pass: procedural guns removed, reload cues
  moved into the manifests, "blocked" crosshair teal instead of team blue, no mark after a miss (it slid with the phone),
  no aim brackets on drones, colours tinted ahead of the first shot.
- Found on the way: the first version of the kill effect cost about 12 ms of JS per frame (it copied the canvas); it now clips
  on the main canvas, 0.6 ms.
- Tests: `e2e/graphics.spec.ts` plays with every image blocked; `pwa.spec.ts` checks that sprites load after the page and
  offline. Typecheck clean, 67 files / 950 unit tests, build OK, E2E 24/24; screenshots regenerated.
- Repair pass after an engineering and a play review: sprite memory is now bounded per match (36 MB for images and canvases,
  was up to 60 MB over a session); rifle and rail drop out of the view while reloading, with the magazine changed beside the
  gun; the rail sits slightly lower; the drone has smaller rotor guards and no belly pod, so what is drawn matches what can be
  hit; drone pictures are made before the first drone appears; a gun that loads late is raised instead of popping in.
- Size: 731 KB more to download. Drawing costs more than before (numbers in the ADR).
- Next: owner looks at it on a real phone (frame rate, memory), then #58 / #59.

## 2026-12-22 (#57 Graphite UI refresh)
- The owner chose direction **A · Graphite** for #57 and approved building it. Built by a workflow: four area
  agents in parallel (app shell + screens, in-match HUD + outfit scan, canvas effects, brand / icons), then an
  integration pass. ADR-0035; SPEC §6 and §7.3–§7.7 updated.
- Look: graphite surfaces, 1 px hairlines, one ice-teal accent, no glow; Inter / Inter Tight bundled from
  `@fontsource-variable` and precached (`ui/fonts.ts`, `fontsReady()`); muted player / team / weapon colours in
  `shared/constants.ts`; canvas effects matte with `source-over` only (visor cracks, death glitch, rail spiral and
  gun glow removed); new icons from `npm run icons` (`scripts/make-icons.mjs`) plus a 1024 px master.
- Review: three lenses (visual fidelity, mobile / accessibility rules, tests / PWA / contracts) → adversarial
  verifiers → repair → independent final check. 12 findings, all confirmed and fixed (touch targets back to
  44 px, a player palette that was too hard to tell apart, install-sheet and Results layout gaps at 568 px,
  dead code).
- Checks: typecheck clean, 63 test files / 905 unit tests, build OK, E2E 22/22; E2E screenshots regenerated;
  every screen looked at at 568×320, 844×390 and 932×430, and at DPR 2 and 3 for asset quality.
- Next: owner review on a real phone; then #58 / #59. Mockup details that need new data are listed in STATUS.

## 2026-12-22
- Owner report: bystanders in a full room are labelled as players, and a scanned player is recognised only while the
  camera points at the outfit, not at the face. Tracked and fixed as #61, ADR-0036.
- A first version (tighter thresholds, shoulder strips) passed all tests, but the owner asked for a redo. Two blind
  redesigns, three fault-finders and a judge followed: 15 faults confirmed, 2 of them blockers (name lost when panning to the
  face with an open jacket or tank top; badly framed scans saved as good). It was replaced, not patched.
- Final version: `IdentityResolver` rewritten as locks (acquire / hold / release / carry over / assume), RMS outfit
  distance, partial outfit views, implausible bodies ignored, tracker separates people by outfit, face-only bodies. The
  lobby asks for a scan from 2 players on. `Hungarian.ts` removed.
- A last review of the final version found 3 more faults, fixed with tests: a face-only stranger could keep a player's name
  from them, two players lost side by side could swap names, and people standing sideways had no outfit.
- Lesson: the crowd limit was dead code with 3 opponents (the view rarely shows more people than opponents); only the
  simulation showed it.
- Next: owner tries it in a crowd (#8), limits tuned from that (#9). Open question for the owner: naming an unscanned
  opponent by shooting them (ADR-0036, alternatives). #7 (show uncertain identities) is still open.

## 2026-12-20
- New owner tasks filed under the "Native launch — iOS & Android" milestone: #56 bonus targets, #57 UI
  refresh (subtle, higher asset quality; mockups first), #58 decision on the native framework (owner chose a
  full native rewrite), #59 native apps.
- #55 (WebRTC phone-hosted rooms) closed as not planned after a measured server load test: 100 concurrent
  4-player matches at nonstop fire used ~13 % of one core and ~65 MB.
- #56 bonus targets, built by a workflow: design → critic (fixed 13+ issues before coding) → server/protocol
  v2 → client → three reviewers (rules, client, tests; 16 findings incl. a blocker: unclaimable targets
  without motion sensors) → repair (with mutation checks on the server rules) → final two-browser check.
  ADR-0034. Result: 60 test files / 890 tests, E2E 22/22.
- Pull request #60 (bonus targets) merged by the owner's request. #57 started: three directions (Graphite,
  Glass, Arena), each as Home and in-match HUD at 844×390, drawn by three designers in parallel and checked
  by a QA reviewer; rendered and looked at. Sources and previews: `docs/design/ui-refresh/`.
- The owner stopped new work here and handed over to another developer: STATUS has a handoff section. Next:
  the owner picks a UI direction on #57, then #58 / #59 (native apps).

## 2026-12-19 (landscape, match length)
- Pull request #51 merged by the owner's request (#45–#47, #49, #50).
- #52 landscape-only app (owner): iPhone gets a rotate prompt (owner chose it over software rotation),
  Android locks. Every screen re-laid out for 568×320 and up; E2E moved to landscape viewports and fixtures.
  Three-lens review (layout, orientation, AR/tests): 11 findings, all fixed. ADR-0033.
- #53 match length (owner): the existing 2/3/5/10-min setting was hidden behind Edit; the owner chose
  "show it up front". It is now a one-tap picker on the host's lobby (first on narrow screens), and guests see
  it. Deviation for the owner to confirm: it was removed from the Edit panel and the settings chips, so it
  is not shown twice.
- Result: 55 test files / 746 tests, E2E 20/20.

## 2026-12-19 (continued)
- Hosting: the Render service was first created in Oregon, because `main`'s `render.yaml` had no region, then
  recreated in Singapore after pull request #48. Live. Account issue #18 closed; #20 waits for a phone check.
- Owner requests, built by a workflow (implementer → three reviewers: iOS, service worker, prefetch → repair →
  final check):
  - #45: iPhone Add-to-Home-Screen sheet (ADR-0029).
  - #46: AR data downloaded on first load (ADR-0027). The owner confirmed that iPhone tabs wait for a tap.
  - #47: update prompt (ADR-0028; supersedes the no-skipWaiting part of ADR-0015). Pages now load from the
    worker's own saved copy, so "Later" really keeps the old version.
- Owner reports from an iPhone:
  - #49: the camera view sometimes small with black borders. Diagnosed read-only from two angles plus a
    judge: a WebKit paint defect when one `<video>` gets a second stream. Fixed with a fresh element per
    stream (ADR-0030).
  - #50: practice in an empty room shows no targets. Added three drones that stay put in the room using the
    motion sensors, with an on-screen fallback (ADR-0031).
  - Both were reviewed, all 8 findings were repaired, and an independent final check passed.
- Result: typecheck clean, 54 test files / 730 tests, E2E 14/14.
- Next: owner merges the pull request and checks on an iPhone (black borders, drones, install sheet, update
  prompt); tune the drone field of view if they slide.

## 2026-12-19
- Owner asked to merge pull request #1: merged into `main` (closes #2, #14, #15, #16, #19). Issues blocked
  only by those moved to `ready` (#3, #4, #7, #8, #10–#13, #17, #18, #21–#23, #27). `main` now has
  `deploy/oci/`, so the OCI runbook can deploy `main` directly (no branch needed).
- Oracle: the owner's first `terraform apply` failed with "Out of capacity" (no free Arm VMs in Mumbai).
  The owner chose Render's free plan instead: region Singapore, `onrender.com` address (ADR-0026, supersedes
  ADR-0025). `render.yaml` gained `region: singapore`; `docs/deployment.md` has a Render runbook first and
  keeps the Oracle runbook as an alternative; README and STATUS updated. render.com is blocked from the
  sandbox, so Render facts were checked in Render's GitHub repositories (render-oss/skills, render-oss/sdk).
- Next: owner connects the repository on Render (#18, #20) after this change is on `main`; sessions take #3
  TRUST_PROXY, #4 relaunch resume, #17 CI.

## 2026-12-18 (later session)
- Picked up from branch `claude/record-github-repo` (GitHub repository recorded, issue process ADR-0016);
  found that the issue backlog had not been created yet (labels and milestones existed, 0 issues).
- Baseline in a fresh sandbox: typecheck clean, 562 tests, build OK; E2E fixtures regenerated.
- Review + fix pass resumed and completed (`docs/process/briefs/review.workflow.js`, now taking its paths from
  `args`): 4 reviewers → 4 adversarial verifiers → server-side and client-side fixers. 22 findings, all
  confirmed; all fixed with regression tests, two only partly (per-IP halves need TRUST_PROXY). Decisions:
  ADR-0017 (room abuse limits without client IPs), 0018 (snapshot throttle), 0021 (back-button history
  guard), 0022 (content-hashed model cache + full precache; supersedes part of 0015), 0023 (vision pipeline
  failure recovery), 0024 (camera-frame wire anchors).
- GAME-3 (Pulse Rifle shots dropped by the server's arrival-gap check) fixed separately with a per-shooter
  token bucket shared by server and practice mode (ADR-0019), then reviewed adversarially (no abuse path
  found). Small follow-ups: no join-code prefill after a kick, BodyAnchor comment, ADR index.
- Result: typecheck clean, 43 test files / 613 tests, build OK, E2E 4/4; screenshots refreshed.
- GitHub backlog created with the owner's approval: issues #2–#44 (12 phase-1, 14 deployment, 17 phase-2),
  drafted from the docs and checked by a completeness critic. Tasks are `blocked` until #2 (merge pull
  request #1 into `main`); the decision issues D2–D8 are open for the owner.
- Hosting decided by the owner: Oracle Cloud Always Free, Mumbai, free sslip.io hostname (D2–D4, ADR-0025;
  ADR-0012 superseded). Built `deploy/oci/`: Terraform stack (VCN, security list, reserved IP, A1.Flex VM;
  also a Resource Manager schema), cloud-init bootstrap (security updates, Docker, Oracle iptables, build on
  the VM, no registry), compose with Caddy (automatic HTTPS, Let's Encrypt then ZeroSSL), `deploy.sh`
  (health-checked deploy, automatic and manual rollback, weekly Caddy refresh), owner runbook. Reviewed from
  three lenses (OCI, security, runtime), repaired, then a final check found 7 more issues (incl. a branch
  deploy failing at first boot), all fixed and verified. Validated here: terraform fmt/validate with the
  real oracle/oci provider, cloud-init schema, shellcheck, arm64 image build, local compose through Caddy
  (WebSocket create → welcome, /healthz, br assets, rollback). Not possible here: a real `terraform apply`.
- Next: owner applies the stack (#18, #20) and merges #1 and answers the decision issues; then #3 TRUST_PROXY, #4 relaunch resume, #5 per-IP
  limits; deployment (D2–D4); phase 2 (D5–D8); real-device playtest (#8).

## 2026-12-18
- Usage limit lifted; resumed the build (attempt 3). The server engineer had been stopped with only manual
  checks left: the lead ran them (production bundle, HTTP + HTTPS smoke tests, precompression) instead of
  starting a new agent. Gameplay and app-shell engineers then ran in parallel and both finished with browser
  verification (whole project: 560 tests, typecheck clean, build OK). Integration started (E2E, screenshots,
  Docker / Render, README).
- Deployment planning: compared Render, Fly.io, Railway and Oracle Cloud (OCI); listed the OCI services the
  game needs; confirmed the development sandbox cannot reach OCI (network policy, and OCI's per-request key
  signing would need the private key inside the sandbox). Plan: infrastructure-as-code that the owner applies
  from OCI Cloud Shell / Resource Manager; updates deploy from GitHub Actions. → `docs/deployment.md`,
  ADR-0012 (proposed).
- New product requirement: persistent players, friends ("connections") and direct invites — needs a
  database. Design proposed → `docs/design/accounts-friends-invites.md`, ADR-0013; waiting for decisions
  D5–D8.
- New process requirement: document every development decision so any session or account can pick the
  project up → `CLAUDE.md`, `docs/STATUS.md`, this file, `docs/REQUIREMENTS.md`, ADRs 0001–0013, process
  records (ADR-0011).
- Next: integration → review/fix pass → GitHub repository → deployment → phase 2.
- Integration (stopped by a container restart before its final repeat runs): typecheck clean, 560 unit tests
  and a clean build at the start; wrote `playwright.config.ts` and four E2E specs (multiplayer, identity with
  three players, practice, PWA) — all passed on the first full run; screenshots in `docs/screenshots/`.
  Fixes: lobby "scan needed" warning only for 3+ players; smaller gun in landscape and mirrored gun in
  left-handed mode (ADR-0014); service-worker version stamped per build (ADR-0015); dev proxy port via
  `GAME_SERVER_PORT`, `scripts/dev.mjs` forwards arguments to Vite; absolute Vite input path (fixes the
  dependency-scan error). Dockerfile + `.dockerignore` verified with a real Docker build (image 444 MB,
  9.8 MB production dependencies, non-root, health check OK); `render.yaml`; README; SPEC brought in line
  with ADR-0010/0014/0015.
- Repository chosen: `sisodiyaaksh/neontag-ar`. Linking GitHub to Claude failed for now, and attaching the
  owner's computer is not available for this account, so the local repository was committed and handed over
  as a git bundle for a manual push. After the restart: typecheck clean, 562 unit tests passing.
- GitHub: the repository is `akshsisodiya/neontag-ar` (public); `sisodiyaaksh/neontag-ar` above was a typo.
  The owner pushed the bundle from their computer (`main` = `02b311a`), then linked GitHub to Claude; the
  cloud session attached the repository and connected its existing checkout to it as `origin` (same commits,
  so no re-clone).
- Review + fix pass: restarted after the usage limit reset, then stopped before it returned anything; paused
  until the owner resumes it. Its script is now kept in `docs/process/briefs/review.workflow.js`.
- Next: review/fix pass (when resumed) → deployment (D2–D4) → phase 2 (D5–D8).

## 2026-12-17
- Requirements received (`docs/REQUIREMENTS.md`); clarified that the first proof of concept is a PWA
  (ADR-0001). The reference site lightwarsar.com could not be fetched from the sandbox (network policy); the
  design follows the written request (phone-only AR laser tag).
- Technical spike: MediaPipe PoseLandmarker in a module Web Worker on a fake camera feed in headless Chromium
  works with the ES-module WASM loader (the classic loader fails in module workers); CPU ≈ 90 ms/frame for
  two people; the GPU delegate is slower on software GL (ADR-0003).
- Wrote the contracts: `SPEC.md`, `shared/constants.ts`, `shared/protocol.ts`, `client/src/types.ts`; test
  fixtures (fake-camera videos + reference landmarks) generated from MediaPipe's sample photo (ADR-0008).
- Build attempt 1 (six parallel module engineers, ADR-0009) was stopped by a usage limit; partial vision and
  effects code survived. Attempt 2 finished vision and effects and nearly finished the server, then hit the
  usage limit again. Since then every agent keeps a resumable status log.
