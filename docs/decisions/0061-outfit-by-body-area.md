# ADR-0061: Outfits are described by body area with up to three colours
- Status: Accepted; step 3a to 3c of `docs/design/recognition.md`, without the screens. Not tested on phones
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
- Real phone photos, front scan against the same person from behind, best of six: 84 % (n = 142). Of two different people, 12 % are below the look-alike limit of 0.38 (n = 71,112).
- Time per call on the development computer, in µs. "No JIT" is Node with `--jitless`, a rough stand-in for the engine of the native app.

| | Old | New |
|---|---|---|
| Describe, TypeScript (web) | 15 | 102 |
| Describe, C++ (native) | 7 | 42 |
| Distance scan to person, TypeScript | 0.4 | 23 to 30 |
| Distance scan to person, no JIT | 5.5 | 262 to 298 |
| Distance in the same light, TypeScript / no JIT | | 1.2 / 12 |

## Consequences
- Three people and three opponents cost about 9 comparisons per analysed picture, 2.5 ms without JIT on this computer. To measure on a phone; the C++ version of the distance (13 µs) exists as a prototype if it is too slow.
- The web reads a larger part of the picture back (arms and shins).
- The numbers can contain the colour of bare arms and legs: privacy page, `PrivacyInfo.xcprivacy`, `docs/testflight.md`.
- The old numbers can go one release after everybody has updated.
- A scan with the web or native app from before this version clears the new description, so both never describe different clothes.
