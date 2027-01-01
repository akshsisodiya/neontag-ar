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
- **The guided scan waits, but does not block.** Accepted after a while: poor light and hidden legs (4 s), a shaking picture (6 s), other people in view (8 s), a mistaken side (2.5 s: the detector takes about a quarter of the backs for fronts; a back taken
  for a side 8 s). A side that is shown but cannot be read is left out after 8 s. Only distance and being in the picture are not waived. A scan made mostly from poor pictures is called so, never "Good scan".
- **One scan is of one person.** They are followed from picture to picture. After 0.4 s out of sight, or a jump, the clothes are compared with the sides taken so far. If they do not fit, the screen asks for the face again: the same front goes on, another
  front for 2.5 s begins a new scan. Somebody in the background is measured by shoulders to hips, which does not change with a turn.
- **The only opponent, alone in view** (nobody else for 10 s), has a lower limit for a name: fit -3 instead of -1. No stranger is there who could take the name from them.
- **A full room is compared in steps**: at most 12 scans per render step (`spread.ts`). Who has no distance yet and who has the name come first. Equal scans in a room snapshot are not compared again.
- **The match starts during a scan:** a complete scan, or any scan of a player without one, is kept and sent.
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
| 2 players alone (mean of 3 x 40 matches) | 76 / 63 % | **77 / 64 %** (with the usual limit 77 / 59 %) |
| 2 players and 1 stranger | 67 / 50 % | **72 / 56 %** |
| 4 players | 58 / 32 % | **64 / 34 %** |
| 4 players, 3 strangers | 50 / 28 % | **59 / 32 %** |
| Shots at the opponent that count, 4 strangers | 54 / 37 % | 59 / 42 % |
| Some stranger has the name, share of the match, 4 strangers | 39 / 49 % | **26 / 30 %** |
| The name of another player is shown, 4 players | 8 / 27 % | 4 / 18 % |

- Two standard errors of "named": 2 to 6 points in good light, 4 to 9 in bad light.
- An opponent with an older app (old numbers only) is named as often as in step 1: 62 / 36 %. Four players, half of them with older apps: 63 / 36 %.
- The player taps WHO? after 2 s without a name: 69 / 61 % (step 1: 64 / 53 %).
- **The lower limit for a lone opponent.** Without it two players alone in very different light were named less often than in step 1 (59 instead of 63 %): the new description is more certain, so the same person in other light more often falls below
  the usual limit (0.60 on the new scale; the lower one is 0.86). Same 40 matches, good / bad light:

  | Limit when alone | Alone, named | One stranger, named | One stranger has the name | Four strangers, named | Some stranger has the name |
  |---|---|---|---|---|---|
  | -1 (none) | 76 / 60 % | 72 / 56 % | 10 / 13 % | 69 / 47 % | 26 / 29 % |
  | -2 | 76 / 64 % | 72 / 56 % | 11 / 14 % | 69 / 47 % | 26 / 29 % |
  | **-3** | 76 / 65 % | 72 / 56 % | 11 / 14 % | 69 / 47 % | 27 / 30 % |
  | -4 | 76 / 66 % | 72 / 56 % | 12 / 15 % | 69 / 47 % | 27 / 30 % |

  With an old scan (old numbers only) 75 / 69 instead of 75 / 66 % alone. Old distances end at 1, above the lower limit: there a lone person in any clothes gets the name. When somebody else comes, the usual limits hold again.
  The same limit for everybody would be worse: with -2 a stranger has the name 40 instead of 29 % of the match.
- **Worse: a scan of other clothes:** 20 / 24 % named (with the lower limit too) instead of 28 / 26 %. So the question "Still wearing this?" and a new scan matter more than before.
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

**Naming and tracker together in a room**, ms per render step, median, no JIT, same computer. 60 steps a second are 16.7 ms each. Not measured on a phone or with Hermes.

| In view, opponents | Tracker | Naming, all at once | Naming, in steps |
|---|---|---|---|
| 2, 1 | 0.6 | 0.3 | 0.3 |
| 3, 3 | 0.9 | 2.0 | 2.1 |
| 4, 7 (the largest room) | 1.3 | 7.7 | 2.8, then 3.8 and 1.2 in the next steps |
| The same, a room snapshot without a new scan | | 7.1 | 0.1 |

With JIT (web) the largest step is 0.4 ms. Names in simulated matches of 8 players are the same with and without the steps (54 / 23 %).

**The same person in a scan** (537 real outfits, back photo after the front, out of sight for a second): 6 % are asked for their face again although they are the same person. Of other people 88 % are noticed from behind and 87 % from the front (2,684 pairs). So one swap in
eight is not noticed; the result screen shows the colours, and nothing is saved without a tap or the start of the match.

## Open
- Moving a lost person along with the turn of the phone: 4 points more names with four players in good light, 2 in bad light, in the simulation.

## Consequences
- The comparisons are the largest new cost on the JavaScript thread of the phone app (table above). To measure on a phone; the C++ version of the distance (13 µs) exists as a prototype if it is too slow.
- The web reads a larger part of the picture back (arms and shins).
- The numbers can contain the colour of bare arms and legs: privacy page, `PrivacyInfo.xcprivacy`, `docs/testflight.md`.
- The old numbers can go one release after everybody has updated.
- A scan with the web or native app from before this version clears the new description, so both never describe different clothes.
