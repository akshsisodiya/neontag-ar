# ADR-0061: Outfits are described by body area with up to three colours
- Status: Accepted; step 3a to 3c of `docs/design/recognition.md`. Not tested on phones
- Date: 2027-01-01
- Decided by: owner (the goal), engineering (the rest), #112
- Adds to ADR-0060: same rules, better evidence

## Context
The outfit was two colour histograms, shirt and trousers. Clothes with several colours were taken for others: two jackets of different colours over white shirts are nearly equal (0.18), and the same jacket from behind is far away (0.81).

## Decision
- **72 bytes**: chest, belly, waist, arms, thighs, shins, each with up to three colours and their shares, compared under 25 kinds of light. No new model and no person mask. `client/src/ar/outfit.ts` and `cpp/neontag_outfit.cpp` give identical bytes.
- **The old 56 numbers stay.** Every phone reads both. Two outfits are compared by the new description when both have one, else by the old numbers. `outfit` is an optional field of the `signature` message and of `PlayerState`; no new protocol number.
- **One scale.** A new distance is converted into the old distance that is equally good evidence (`toOldScale`), so a player with an old scan and one with a new scan are ranked fairly and no limit had to be doubled.
- **Two people in the same picture** (tracker, people who meet) are compared in one light only: cheaper, and other light is no excuse there.
- **The guided scan never blocks.** Poor light and hidden legs are accepted after 4 s, a mistaken side after 2.5 s: the detector takes about a quarter of the backs for fronts.
- An old saved scan stays usable. The lobby can suggest a new one (`wantsBetterScan`).

## Numbers
**Pictures**, with the committed code. "Right" = the person fits their own scan better than five random strangers. People who were not used for choosing settings; in brackets the 95 % interval. The results are those of the prototype
(97 % of 16,447 descriptions have the same bytes).

The scan is the front; in the last two rows also the back, and the nearer one counts.

| Right person fits best of six | Old | New |
|---|---|---|
| Phone photo from behind, real (n = 763) | 63 % [58-68] | **87 %** [84-90] |
| Multicolour clothes from behind, real (n = 417, 59 people) | 62 % [56-69] | **87 %** [83-91] |
| Open jacket from behind, real (n = 257, 41 people) | 52 % [44-60] | **83 %** [77-88] |
| From behind at 8 m, real (n = 167) | 64 % [58-70] | 84 % [79-89] |
| Phone scan, then fixed cameras in other places, real, harsh (n = 2,025) | 33 % [30-35] | 47 % [44-51] |
| All sides, computer-made people (n = 329) | 71 % [67-76] | 91 % [88-94] |

- At the look-alike limit of 0.38: 89 % of the right people from behind and 10 % of strangers are inside. Of two different people's front scans 12 % are below it (70,060 ordered pairs).
- A scan of front and back joined into one, as the guided scan does it: all sides 92 instead of 88 % with the front alone (computer-made), fixed cameras 47 % both.
- Uniforms seen by fixed cameras got worse (n = 17 and 22, too few to say more).

**Match simulation** with the committed engine, tracker and naming code; same made-up matches as in ADR-0060 (40 of one minute per cell), scan from the front only. Good / bad light. Step 1 = the code of ADR-0060, run again.

| | Step 1 | **Step 1 + this description** |
|---|---|---|
| Opponent named, share of the time in view, 2 players and 4 strangers | 62 / 37 % | **69 / 47 %** |
| Same, other random matches | 62 / 42 % | 68 / 42 % |
| Same, with the lower detection rates measured in crowds | 50 / 35 % | **57 / 39 %** |
| Same, pictures from behind only; crowd rates | 57 %; 46 % | 68 %; 54 % |
| 2 players alone (mean of 3 x 40 matches) | 76 / 63 % | 77 / **59 %** |
| 4 players | 58 / 32 % | **64 / 34 %** |
| 4 players, 3 strangers | 50 / 28 % | **59 / 32 %** |
| Shots at the opponent that count, 4 strangers | 54 / 37 % | 59 / 42 % |
| Some stranger has the name, share of the match, 4 strangers | 39 / 49 % | **26 / 29 %** |
| The name of another player is shown, 4 players | 8 / 27 % | 4 / 18 % |

- Two standard errors of "named": 2 to 6 points in good light, 4 to 9 in bad light.
- An opponent with an older app (old numbers only) is named as often as in step 1: 62 / 36 %. Four players, half of them with older apps: 63 / 36 %.
- The player taps WHO? after 2 s without a name: 69 / 61 % (step 1: 64 / 53 %).
- **Worse: two players alone in very different light** (59 instead of 63 %). The new description is more certain, so the same person in other light more often falls below the limit for a name (0.60 on the new scale). With a limit of fit -2 instead
  of -1 for everybody: 68 instead of 60 % alone (one set of 40 matches), 49 instead of 47 % with four strangers, but a stranger then has the name 40 instead of 29 % of the match. Not changed here; see "Open".
- **Worse: a scan of other clothes:** 20 / 24 % named instead of 28 / 26 %. So the question "Still wearing this?" and a new scan matter more than before.
- The first prototype was 3.5 points better with four players (67 / 38 %). Found cause: it moved a person who is lost for a moment along with the turn of the phone, and step 1 was built without that. With the same correction the committed code gives
  68 / 37 %, and the prototype without it 62 / 34 %. With one opponent the correction changes nothing (68 / 47 %).

**Time** per call on the development computer, in µs. "No JIT" is Node with `--jitless`, a rough stand-in for the engine of the native app.

| | Old | New |
|---|---|---|
| Describe, TypeScript (web) | 15 | 102 |
| Describe, C++ (native) | 7 | 42 |
| Distance scan to person, TypeScript | 0.4 | 23 to 30 |
| Distance scan to person, no JIT | 5.5 | 262 to 298 |
| Distance in the same light, TypeScript / no JIT | | 1.2 / 12 |

## Open
- A lower limit for the only opponent when nobody else is in view should give back the names lost in very different light; in that case no stranger is there to get the name. This rule itself was not simulated. A lone opponent is the owner's first concern.
- Moving a lost person along with the turn of the phone: 4 points more names with four players in good light, 2 in bad light, in the simulation.

## Consequences
- Three people and three opponents cost about 9 comparisons per analysed picture, 2.5 ms without JIT on this computer. To measure on a phone; the C++ version of the distance (13 µs) exists as a prototype if it is too slow.
- The web reads a larger part of the picture back (arms and shins).
- The numbers can contain the colour of bare arms and legs: privacy page, `PrivacyInfo.xcprivacy`, `docs/testflight.md`.
- The old numbers can go one release after everybody has updated.
- A scan with the web or native app from before this version clears the new description, so both never describe different clothes.
