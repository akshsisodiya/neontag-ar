# Finding and naming players reliably (issue #110)

Status: **proposal, 2027-01-01, checked and corrected by a second run the same day** (see "Second check"). **Step 1 is built** (2027-01-01, ADR-0060, without the waiting shots of 1c; it has not been on a phone). **Step 2 is built** (2027-01-02, ADR-0062, with numbers of the committed web code), web and native; nothing of it has been on a phone. Of step 3, 3a to 3c are built (ADR-0061): description, guided scan, look-alike note; 3d and 3e are not.
With the committed code the pictures give what the table in 3a says (87, 87, 83, 47 and 91 %), and the simulated owner's case is named 69 / 47 % of the time in good / bad light, 57 / 39 % with crowd rates (prototype: 68 / 47 and 55 / 39 %). Four players: 64 / 34 %, where the
prototype had 67 / 38 %: it moved a lost person along with the turn of the phone, which was not built. So for four players the sentence "worked equally well" under "Files and contracts" is not true. Two players alone: 77 / 64 %, with a lower limit for the only opponent while nobody else is in view (without it 59 % in bad light).
The built rules give what the prototype gave: numbers in ADR-0060. Different from the text below: a name goes at a fit of -1.5, not -2, which these outfit distances never reach. The margin of 2 for 60 s is gone: it left a player who came back without a name for a minute.
Teammates need a fit of .8. Players without a connection come last.

**Step 2, second check with the committed web code (2027-01-02; all numbers and causes in ADR-0062):** found in the shaky video 80 % of the time (plan 81), photos not used for training 84 % (87), more than 4 people 55 % (60), from behind at 5 m 99 % (99).
After the review two faults were fixed (ADR-0062, "Third check"): a near person in an upright picture became two, and people stayed behind at their old place while the phone turned. What the player sees of the pictures is as good as before the fix.
Simulated with the code of steps 1, 2 and 3a-3c: owner's case with crowd rates named 84 / 54 % in good / bad light (plan 79 / 50), two players alone 98 / 80 % (92 / 83), four players 78 / 43 % (80 / 52), with three strangers 64 / 34 % (74 / 45).
**The target of 90 % is reached only by two players alone in good light.**

## Goal

The owner played version 1.0.3 with an iPhone 13 and an iPhone 18 Pro: 2 players, 4 or so strangers. One stranger held a phone, wore other clothes and
got a player's name. The owner's order of importance:

1. A player in view who has no name and cannot be hit is **not acceptable**.
2. A stranger who gets a name now and then can be tolerated.

Target: a scanned opponent, 2 to 8 m away, is named at least 90 % of the time in view and within 1 second, and there is always a way to shoot at them.

How to read the numbers: **[real]** measured on real photos or camera pictures. **[render]** computer-made people. **[sim]** the match simulation below.
No number comes from a real match or from a phone in play.

## In short

- Today the opponent in the owner's case is named only **10 to 20 %** of the time in view [sim, good light]. The lower number uses the measured rates for pictures
  with more than 3 people, which fits that evening better; the higher one treats a crowd like a single person.
- Two causes. The detector does not find the person. Or the person is found, but the strict rules for a "Public place" wait for a tap or for matching
  phone movement. That is the default.
- **Possible today, without a new version:** the host sets Place to "Only players here" in the lobby settings (web, and native since 1.0.3), and both scan again in the
  clothes of the day. That lifts 10-20 % to 32-44 % [sim, good light].
- Three steps raise it to about **49-63 %, 71-75 % and 79-85 %** in good light. People who stand upright and free reach 90 % [sim, rates for one person in the picture].
- **The target of 90 % is not reached in the owner's case,** and in very different light it is far away: 3 % today, 50-60 % after all steps [sim].
- The price: in the owner's case some stranger carries the name during about 35 % of the match after steps 1 and 2 and 16-20 % after step 3 in good light, in bad light about 50 %
  and 30-34 %. Mostly the real opponent is out of the picture then. Today it is about 1 % [sim]. The owner has to accept this (decision 1).
- Not recommended now: a learned fingerprint of clothes, a larger pose model, movement as a condition for a name, and shots that wait for a name.

## What goes wrong today

| Cause | Evidence |
|---|---|
| The person is not found. The whole picture is shrunk before the search. | At 2-3 / 3-4.5 / 4.5-6.5 / 6.5-9 m the app finds 62 / 51 / 27 / 13 % of people [real, n = 269 / 300 / 271 / 244, photos with at most 4 people] |
| A larger pose model does not help. | Lite, full, heavy: 43 / 44 / 45 % at 2-8 m [real, n = 508] |
| In a public place even a perfect fit gets no name by itself. | With a better detector but today's public rules: still only 23 % named [sim]. Somebody who reads and answers every "Anna?" gets 25 instead of 19 % [sim] |
| Somebody who keeps shooting never answers "Anna?". | 92 % of their shots at the opponent are lost [sim, n = 168] |
| A confirmed name is gone after about 1.5 s without the person. | Test fails on `main` |
| Two colour histograms say too little, above all from behind. | The right person fits better than 5 random strangers in 63 % of pictures from behind; multicolour 62 %, open jacket 52 % [real, n = 763 / 417 / 257] |
| The fixed colour limit .5 is too strict in other light. | Keeps 54 % of the right people seen from behind [real] |

### How the stranger with a phone could get the name

Each way was shown in a simulated run or a test. Which one happened is not known.

1. **Most likely:** their outfit could not be read for a moment (side view, few pixels). With one scanned opponent, anybody without a reading is offered as
   "Anna?". One press of FIRE after a short pause gives them the name. It then stays up to a colour distance of .7, and the real Anna cannot get it without another tap.
2. The opponent had not scanned, or the phone silently uploaded an **old scan** of other clothes. The lobby says "scanned" in both cases.
3. "Only players here" was chosen: with one opponent and one person found, a distance of .6 is enough.
4. Movement matched by chance. Possible because they held a phone, but rare: 3 of 31 stranger-seconds [sim].

Questions for the owner: public or private place? Did both scan that day, in those clothes? Was FIRE pressed while aiming at that person?

## The plan

Each step can be released alone. Every step needs its own issue, tests, SPEC update and a look on real phones.

### Step 1: names without questions (small, no new model, no native code)

**1a. Change the default place to private.** One constant on the server. It also helps every app already installed, because the server makes the room
settings. Expected: 10-20 to 32-45 % named [sim, good light]. The host can already choose this today, on web and native.
The name "Only players here" would be wrong as the default with strangers around: rename it in the same change ("Normal", with a new `placeRule` text in
`client/src/ui/format.ts`, used by both apps). Installed native apps keep the old words until their update.

**1b. New naming rules, "best fit".**

- Every opponent goes to the best fitting person in view, if the fit is above a low floor. Nobody waits for a tap or for movement.
- Fit = `a * (m - distance)`, limited to -6 .. 9. For today's colours `m = .66, a = 5`. This is how much more likely the distance is for the same person than for somebody else.
- Floor -1. Two readings in a row give a name. Another person takes it with a fit better by .5, in two readings in a row.
- One opponent, and no outfit reading yet or no scan at all: fit -.9. So somebody in view has the name until a better fit, or WHO?, corrects it.
- Several opponents: a player without a scan is named only with WHO? (1d).
- After 4 pictures below the floor minus 1 the name goes.
- A new track at the place where the name was lost up to 2.5 s ago gets +1.5.
- Somebody else gets the name of a player who is out of sight only if they fit about as well as that player did (margin 2, for 60 s).
- Several opponents: the best pairs first; one name per person, one person per name.

**1c. Names and hits survive short gaps.**

- A lost track stays for 1 s instead of .45 s.
- A named person within the aim assist wins over an unnamed person who is nearer to the crosshair.
- *Not in the first release:* a shot at a person without a name waits up to 400 ms, and counts if the name comes. It brings only 2 to 3 points more hits [sim], touches
  the order of shots, and the server limits the rate: if all waiting shots are sent at once, 8 % of the rifle's shots are refused (43 of 522, real server rule,
  a 400 ms wait every 2 s). Blaster and rail lose none. If it is built, it needs a change on the server or at most 3 waiting shots.

**1d. Fix a wrong name fast.**

- FIRE always shoots. It never answers a question again.
- A small button beside the crosshair, **WHO?**, appears for a person without a name, **NOT ANNA** for a named one. It opens the list of players; with one opponent one tap is enough.
- The chosen name stays with the tracked person. Their outfit as seen now, in this light, is kept on this phone for this match as a second reference.
  In very different light this alone lifts step 1 from 34 to 53 % [sim; the player taps after 2 s without a name].

**1e. Certain faults.** A saved scan gets its age; after 12 hours the lobby asks "Still wearing this?". A new scan saved without a connection is sent after the reconnect: today **both** apps send it only if the server has no scan at all, so
an old one stays (test fails for native; same condition in `client/src/main.ts`, read, not tested).
The nameplate shows "Anna?" in a lighter style while the fit is low. Both styles can be hit.

**1f. Report for testers**, see below.

### Step 2: find people who are missed today

A small person detector, EfficientDet-Lite0 int8 (4.6 MB), runs beside today's lite pose model in the MediaPipe library the apps already ship.

- Every second picture (every picture on strong phones) it looks at one of two overlapping square halves, in turn. At the start it looks at both.
- A person with a box but no skeleton gets the pose model on a crop: 1.3 x box size, confidence .2, one crop per picture.
- Still no skeleton: the box counts as a person, shoulders at 20 % and hips at 48 % of its height. They can be named and hit.
- A person is kept for 3 pictures without a new find.

| | Today | With the detector |
|---|---|---|
| Found at 2-8 m, single photos, at most 4 people [real, n = 508; 97 % of the photos belong to the detector's own training set] | 43 % | 78 % |
| **Same, only photos the detector was not trained on** [real, n = 127] | 48 % | 78 % |
| Present in a shaky video, free-standing person [real photos, simulated hand, 153 scenes] | 63 % | 81 % |
| Same, photos not used for training [44 scenes] | 70 % | 87 % |
| Same, more than 4 people in the picture [27 scenes, 24 of them training photos] | 22 % | 60 % |
| Never found within 15 pictures, the 153 scenes | 26 % | 5 % |
| Standing person from behind at 5 m: skeleton today, box found with the detector [real, n = 110] | 56 % | 99 % |
| Work per picture on a desktop processor; with more than 4 people | 33 ms | 64 ms; 81 ms |

These times say nothing about a phone. With more than 4 people a body is also drawn where no labelled person stands about once per picture (today 0.01); some of them are real people the photo
labels leave out. Keep at least 6 people: today's limit of 4 would drop the opponent behind 4 nearer strangers.

Fallback without a new file: today's pose model on the whole picture and both halves finds 63 % instead of 43 %, for 2.7 times the work.

### Step 3: a better outfit description and scan

**3a. New description.** Six body areas (chest, belly, waist, arms, thighs, shins) with up to three colours each, compared under 25 kinds of light. 72 bytes. No new model.
The table was measured with the person mask of the pose model switched on, which all three apps have switched off. **Without the mask the result is the same** (87 % from behind,
 47 instead of 48 for fixed cameras, 91 instead of 93 for renders), and so is the match simulation. So leave the mask off and do not build it.

| Right person fits better than 5 strangers | Today | New |
|---|---|---|
| Phone photo from behind [real, n = 763] | 63 % | 87 % |
| Multicolour clothes, from behind [real, n = 417, 59 people] | 62 % | 88 % |
| Open jacket, from behind [real, n = 257, 41 people] | 52 % | 84 % |
| Phone scan, then fixed cameras in other places [real, harsh, n = 2,025] | 33 % | 48 % |
| All sides [render, n = 329] | 71 % | 93 % |

**3b. Scan flow.** A guided turn: front, side, back, side; about 12 good pictures, merged into one description. The quality check says what to do: more light,
step back until the knees are visible, hold still, one person only. The lobby shows the swatch and the age of the scan.

**3c. Two players look alike.** Each phone compares the scans in the room. Below the limit that lets 10 % of strangers in (.38 on the new scale) the lobby
says: "Anna and Bo look alike. One of you could put on a jacket." Uniforms cannot be told apart by any outfit description.

**3d. "Point at each other"** in the lobby: aim at Anna, tap her name, 2 seconds. It can be skipped. This phone stores how Anna looks through **this** camera in
**this** light; nothing is sent. In very different light: 60 to 67 % in the owner's case, 52 to 69 % with 4 players [sim].

**3e. The strict setting gets better rules.** "Public place" becomes **"Crowded place"**: names only for a clear fit (floor +1), no questions. In good light 79 % named
and strangers 5 % of their time. In very different light it fails (21 %), so it needs "point at each other" there (63 %, strangers 13 %) [sim].

### Not now

| Idea | Why not |
|---|---|
| Learned fingerprint of clothes (own small network, 1.8 MB) | Tells pictures apart better, but brings nothing more in the match after step 3: 83 against 82 % good light, 58 against 60 % bad light [sim]. It also carries body shape: a privacy question. Look again after real matches |
| Full or heavy pose model on strong phones | See above. Strong phones should analyse more pictures instead: 15 instead of 8 a second gives 82 instead of 77 % [sim] |
| Movement as an extra vote for best fit | 74 instead of 82 % in good light, 57 instead of 60 % in bad light [sim] |
| Face recognition, things to wear | Ruled out by the owner (ADR-0004) |

## Order, and what the owner would notice

| Order | What | Noticed at home with two phones? | What still fails |
|---|---|---|---|
| 0 | Now: "Only players here", new scan | Yes: 25 to 48 % named with nobody else in view [sim] | Far away, from behind, other light |
| 1 | 1f report and 1a first, then 1b, the first two points of 1c, 1d, 1e | Yes: 69 %; a name without a question, and WHO? as a way out | People who are not found; strangers named often |
| 2 | Person detector, **only after** the time per picture on an iPhone 13 and a mid-range Android phone is known | Yes, most at 4 to 8 m: 90 % | Strangers still named as often as after step 1 |
| 3 | New outfit description without mask, scan with four sides | Hardly with two people alone (92 %). Clearly with others in view: strangers are named half as often | Very different light, look-alikes |
| Later | "Point at each other", "Crowded place", waiting shots | Only in other light / with many strangers | |

The detector comes before the outfit because misses matter most to the owner. In the owner's case with crowd rates it adds 22 points (11 in bad light), the outfit alone 6 to 9.
The outfit has no speed or licence risk and answers the complaint about multicolour clothes, so build both at the same time. If the detector is too slow on the phones, the outfit goes first.

## Expected result

Real game engine, tracker and movement code; real resolver for "today", a prototype of the rules above for the steps. Made-up people and phone movement, error rates and
outfits from real pictures. 30 matches of 1 minute per cell, 68 real people who were not used for choosing settings. "Good light" = phone photos, scan and match
similar. "Bad light" = phone scan against fixed cameras elsewhere, harsher than a real match. The truth should lie between.

**Owner's case, 2 players and 4 strangers** (good light / bad light)

| | Named, time in view | Name within 1 s | Typical gap | Shots that count | Time a stranger in view has the name |
|---|---|---|---|---|---|
| Today, public place (default) | 20 / 3 % | 0 / 0 % | 3.6 / 21 s | 19 / 3 % | 0.4 / 0.4 % |
| Today, private place (= step 1a) | 45 / 7 % | 50 / 23 % | .9 / 5 s | 34 / 6 % | 4 / 6 % |
| Step 1 | 63 / 34 % | 67 / 57 % | .8 / 1.9 s | 60 / 38 % | 17 / 24 % |
| Step 2 | 73 / 35 % | 80 / 43 % | .5 / 1.3 s | 69 / 35 % | 16 / 25 % |
| Step 3 | **82 / 60 %** | 83 / 67 % | .3 / .7 s | 74 / 56 % | 10 / 17 % |
| Step 3 + "point at each other" | not measurable / 67 % | - / 80 % | - / .5 s | - / 67 % | - / 17 % |

Uncertainty of "named": about ± 3 to 7 points in good light, ± 3 to 10 in bad light.

This table uses the same detection rate for one person and for five. Step 3 is without waiting shots 72 to 74 % of shots that count.

### Second check (new random matches, seeds 1001-1040, 40 matches per cell, same people)

"From behind": only pictures from behind are compared, so never the photo the scan was made from. "Crowd rates": with more than 3 people in view the measured rates of the 27 crowd
scenes. The outfit is the one without mask. Named, time in view [sim]:

| Owner's case | Today public | Today private | Step 1 | Step 1 + outfit | Step 1 + detector | All |
|---|---|---|---|---|---|---|
| Good light, one rate for all | 19 % | 44 % | 62 % | 68 % | 75 % | 84 % |
| Good light, from behind | 14 % | 34 % | 56 % | 67 % | 66 % | 82 % |
| Bad light | 5 % | 12 % | 37 % | 47 % | 36 % | 54 % |
| **Good light, crowd rates** | 10 % | 32 % | 49 % | 55 % | 71 % | 79 % |
| From behind, crowd rates | 8 % | 25 % | 44 % | 53 % | 66 % | 78 % |
| Bad light, crowd rates | 3 % | 10 % | 32 % | 39 % | 43 % | 50 % |
| Some stranger has the name, share of the match, good light, crowd rates | 1 % | 10 % | 36 % | 21 % | 31 % | 17 % |
| Same, bad light | 1 % | 11 % | 46 % | 30 % | 46 % | 31 % |

Two standard errors: 2 to 6 points for the good-light rows with crowd rates, up to 10 in bad light. The first results hold; the row with crowd rates is the more honest forecast.

**How much depends on finding people** (owner's case, named, good / bad light)

| Detection rates from | Today | Step 1 | Step 2 | Step 3 | + pointing (bad light) |
|---|---|---|---|---|---|
| People standing upright and free | 22 / 5 % | 63 / 39 % | 80 / 45 % | **90 / 63 %** | 70 % |
| Shaky video, free-standing (main table) | 20 / 3 % | 63 / 34 % | 73 / 35 % | 82 / 60 % | 67 % |
| All kinds of photos: sports, sitting, half hidden | 8 / 1 % | 46 / 30 % | 66 / 30 % | 73 / 50 % | 60 % |
| Everybody always found | - | - | - | 91 / 65 % | - |

**Other groups** (named, good / bad light)

| | Today | Step 1 | Step 2 | Step 3 | + pointing (bad light) |
|---|---|---|---|---|---|
| 2 players alone | 25 / 5 % | 69 / 57 % | 90 / 79 % | 92 / 83 % | 88 % |
| 2 players, 2 family members in view | 19 / 4 % | 68 / 44 % | 79 / 49 % | 85 / 59 % | 73 % |
| 4 players | 7 / 2 % | 58 / 33 % | 73 / 36 % | 80 / 52 % | 69 % |
| 4 players, 3 strangers | 7 / 2 % | 55 / 27 % | 64 / 32 % | 74 / 45 % | 62 % |

Weak points, stated openly:
- **Names in empty places:** a wrongly found body carries a name during 3 % of the match in the owner's case after step 3 (5 % in bad light), with 4 players 8 % (15 %), and 14 % (20 %) after step 2 [sim].
  A shot there hits that player. Step 2 therefore needs two finds before a body without skeleton gets a name.
- **4 players:** the name of *another* player is shown 5 % (good) or 17 % (bad light) of the time after step 3, after step 1 it is 9 and 26 %.
- **4 players, 3 strangers:** a stranger in view carries some name 33 to 42 % of their time after step 3. That is more than "now and then": use "Crowded place" there.
- A shot at a stranger with Anna's name hits Anna, even if she is elsewhere. The server trusts the shooter's phone (ADR-0005).
- Nobody scanned: with WHO? about 59 % are named [sim]. A scan of other clothes: 21 / 17 %, with WHO? about 60 %. So the age question of step 1e matters.
- "Point at each other" has no number for good light: the test photos of both moments come from the same session, which would flatter the result.

## What the player sees when somebody is not recognised

| Situation | On screen |
|---|---|
| Found, outfit not readable | "Anna?" in the light style; can be hit |
| Found, looks too different from every scan | Hollow crosshair and WHO?; first time: "Looks different from the scan. Tap WHO?" |
| Two players fit equally | The better one in the light style, WHO? beside it |
| Nobody found under the crosshair | Nothing on the person. After several shots at nothing: "Step closer or find more light" |

**Report for testers** (Settings, off by default, web and native). A panel lists for each person in view: found by skeleton or box, height in the picture, outfit read or not,
distance to each player, the limit, and one reason in words: *not read, too far from every scan, somebody fits better, waiting for 2nd reading, NOT ANNA pressed*.
A button **MISSED** marks "Anna is in front of me and has no name". The last 5 minutes are kept in memory as numbers, with phone model, app version, pictures per second and milliseconds
per picture. **Share** makes a text file. No pictures, no names of players (P1, P2, ...), no outfit descriptions. Nothing is sent by itself.

## Files and contracts for builders

**Step 1**

| What | Where |
|---|---|
| `DEFAULT_SETTINGS.place = 'private'`, and the tests that expect 'public' | `shared/constants.ts`, `client/src/ui/lobby/lobbyView.test.ts`, e2e |
| Best fit for `private`; `public` keeps today's rules until step 3e. Constants as in 1b | `client/src/ar/IdentityResolver.ts` |
| `IdentityResolverApi`: add `pick(trackId, playerId): boolean`, `fit(trackId): { playerId, fit, sure, reason } \| null`; `dismiss` works in both places; `candidate` and `confirmByTap` go with step 3e | `client/src/types.ts` |
| `coastMs` 1000; remove `assume` for a scanned opponent | `client/src/ar/Tracker.ts`, resolver |
| `pickAimedTarget`: first among bodies with a shootable label, then all | `client/src/game/targeting.ts` |
| *Later, not in the first release.* Waiting shots: `fireShot` plays the shot at once and sends it within 400 ms, with the claim if the name came; sent at once when the shooter dies, pauses or the match ends; order of `seq` kept | `client/src/game/MatchEngine.ts` |
| WHO? / NOT ANNA, light nameplate (`TargetLabel.sure`) | `Hud.ts`, `client/src/fx`, `mobile/src/screens/match/MatchHudView.tsx` |
| `SavedSignature.savedAt`, lobby question, scan sent after reconnect | `signatureStore.ts`, `client/src/main.ts`, `LobbyScreen.ts`, `mobile/src/app/controller.ts`, `mobile/src/screens/LobbyScreen.tsx` |
| Report: pure ring buffer and text in `client/src/game/recognitionReport.ts`, exported by `mobile/src/logic/index.ts` | both settings screens |

`pick` takes the name from whoever had it, clears a NOT for that player, stores the current outfit as second reference (the better of scan and reference counts) and holds until the
track is lost. Everything is forgotten at the end of the match, on a new scan and when the room changes. Holding a lost track worked equally well with and without correcting for the turn of the phone [sim].

**Step 2**

| What | Where |
|---|---|
| `DetectedPose` gets `box?: { x, y, w, h }` (0..1 of the camera picture), `cropped?: boolean` (skeleton from the crop) and `guessed?: boolean`. Guessed bodies have visibility .6 at shoulders and hips, 0 elsewhere. They are not used for the movement comparison or the outfit scan | `client/src/types.ts` |
| Pure logic: tiles, joining boxes and skeletons, choice of crop, body from a box, keeping people | `client/src/ar/personFinder.ts` (built) and twin `cpp/neontag_finder.cpp`, both checked with `personFinder.cases.json` (played by `finder-cases.ts`) |
| `ObjectDetector` beside `PoseLandmarker`, switch-off when a picture takes too long, CPU fallback | `poseEngine.ts`, `PoseEngine.kt`, `PoseDetector.swift` |
| Model file with checksum and licence note; download size in texts | `scripts/fetch-assets.mjs`, `visionAssets.ts`, service worker, native asset steps, `mobile/modules/neontag-native/notices` |

To measure before release: milliseconds per picture on an iPhone 13, a mid-range Android phone and in Safari. Below 8 pictures a second the detector runs every third picture. The iOS app uses MediaPipe 1.0.1, web and Android
1.4.0; the iOS part has not been compiled.

**Step 3**

| What | Where |
|---|---|
| New description `outfit` beside the old one: text `1:` + 96 base64 characters (72 bytes: per area 3 x red, green, blue, share) | new `client/src/ar/outfit.ts`, twin in `cpp/`, `frameBuffer.ts`, `FrameWriter.kt`, Swift |
| `signature` message and `PlayerState`: optional `outfit: string \| null`; server checks the format, stores and passes it on | `shared/protocol.ts`, `shared/rules.ts`, `server/validate.ts`, `server/Room.ts` |
| Constants of the fit on the new scale: `m = .47, a = 7.6` (floor etc. unchanged) | resolver |
| Scan with four sides, quality check, look-alike note, "point at each other" (calls the storing part of `pick`) | `scanGuide.ts`, `Calibration.ts`, `CalibrateScreen.ts`, `ScanScreen.tsx`, both lobbies |
| Privacy page, `PrivacyInfo.xcprivacy`, `docs/testflight.md`: the numbers can contain the colour of bare arms and legs | as named |

## Old and new versions together

- **No new protocol number.** A server refuses clients with a higher number than its own. New fields are optional instead, as with `look`. An old server ignores them.
- Step 1 changes no message. Old apps in a room with the new default use today's private rules (32-45 instead of 10-20 %). `place` keeps its two values on the wire.
- Step 2 is only on the phone. Web and native may be updated at different times.
- Step 3: new apps send the old 56 numbers **and** the new description. Two players compare the new one if both have it, else the old one. So each phone also keeps reading the old description while
  a player without `outfit` is in the room. The old fields can go one release after everybody has updated.
- Deploy the server and web app first, then the native apps (the Android release already waits for that). Rolling back the server only loses the new field.

## Decisions for the owner

| # | Question | Options | Recommended |
|---|---|---|---|
| 1 | Which rules are the default? | A: best fit, strangers are sometimes named. B: ask first, players are often missed | **A**, with "Crowded place" as a choice for the host |
| 2 | Can "Anna?" (unsure) be hit? | Yes / no | **Yes**, otherwise misses come back |
| 3 | Person detector of 4.6 MB from Google? | Yes / only today's model on halves | **Yes**, after checking the terms of the model file (below) |
| 4 | "Point at each other" before a match | Offered and can be skipped / required / not at all | **Offered** |
| 5 | Saved scan on a later day | Ask after 12 hours / always scan again / use silently | **Ask** |
| 6 | Learned fingerprint of clothes | Now / later / never | **Later**, only if real matches still fail after step 3; then the version trained only on cleared pictures, and with a lawyer's view on privacy |

## Licences

| Item | Source and terms | State |
|---|---|---|
| EfficientDet-Lite0 int8 | Google, MediaPipe model store (`storage.googleapis.com/mediapipe-models`). Code repository: Apache 2.0 | The terms of the **file itself** were not found; the official page could not be opened from here. Google's TF Hub text (`tensorflow/tfhub.dev`, `efficientdet/lite0/detection`) names `google/automl` (Apache 2.0) as its source and COCO 2017 as training data, without a licence line. A package on pub.dev calls the file Apache 2.0 and says Google has no model card for it: not an official source. Check before shipping. COCO photos have mixed Flickr terms; that is so for most public person detectors. Checked 2027-01-02: Apache 2.0 according to MediaPipe collaborators, who speak of MediaPipe's models in general (issues 4906 and 6355). The file has no licence text and no model card by Google was found. The notice ships with the native apps and with the web app (`/notices/person-detector.txt`) |
| Pose model (lite) | as today | unchanged |
| New outfit description | own code, no training | free |
| Test pictures | COCO photos with open licences; MEVA / MEVID actors, CC BY 4.0 (Kitware / IARPA); Rocketbox avatars, MIT | for measuring only, not in the repository |

## Limits of this study

- No real phone film of a match. Hand movement, walking and aim are made up; a player is simulated at 15 analysed pictures a second. At 8 a second step 3 gives 77 % instead of 82 %.
- Good light is too kind (front views and scan come from the same photo). Bad light is too harsh (surveillance cameras, some wrongly cut pictures).
- The detection rates with more than 4 people rest on 27 crowd scenes, 24 of them from the detector's training photos.
- No server takes part in the simulation: shots refused for their rate are not counted. The simulated app keeps at most 4 people.
- Reading the outfit from a guessed body (box only) was not measured; the simulation assumes that 20 % of readings fail instead of 13 %.
- Settings were chosen on other people than those reported, but in the same simulation.

**What would replace these guesses:** the owner's next match with the report of step 1f switched on: 2 players, 3 or 4 strangers, 5 minutes, once indoors and once outdoors.
Accept a step when a scanned opponent at 2 to 8 m has few MISSED marks and a name within 1 second, and compare the report with the tables above.
