# ADR-0062: A person detector finds people whom the pose model misses
- Status: Accepted; step 2 of `docs/design/recognition.md`. Built for the web and the native apps. Not yet on any phone
- Date: 2027-01-02
- Decided by: owner (the goal and the model file), engineering (the rest), #114

## Context
In a quarter of the time the opponent had no name because the pose model did not find them at all: small people, backs, more than four people. A player in view who cannot be hit is the one thing the owner does not accept.

## Decision
- **EfficientDet-Lite0 int8** (4.6 MB, MediaPipe `ObjectDetector`) runs beside the pose model. It looks at one of two overlapping square halves in turn, at both at the start. Somebody with a box but no skeleton gets the pose model on a crop
  (one crop per picture, whoever has waited longest first, the middle of the picture preferred). Who still has none gets a body made from the box. The rules are in `client/src/ar/personFinder.ts`, without any browser API; the C++ twin has to pass `personFinder.cases.json`.
- **Never worse than before.** Skeletons of the pose model pass through unchanged. The detector is loaded after the fifth analysed picture, never shown as progress and never waited for. If the file is missing, blocked or broken, or a run fails, the game goes on as before.
- **How often** (`FinderPace`), from the measured milliseconds of all work per picture:

  | Work with the detector | Detector runs | Why |
  |---|---|---|
  | up to 50 ms | every picture | 20 pictures a second are left; more is not seen |
  | up to 125 ms | every 2nd | 8 a second are left. At 8 instead of 15 names are right 77 instead of 82 % of the time (simulated) |
  | up to 167 ms | every 3rd | 6 a second are left |
  | more | off, no crops | the picture would be too old for a shot |

  It slows down after three runs and speeds up again when the work fits 15 % better for 3 s. Off means 20 s, then a new try; after each failed one twice as long, at most 160 s. So a phone that gets warm loses the detector and gets it back when it has cooled down.
- **Two boxes before a name.** Somebody never seen with a skeleton counts from the second box on, and the same half is searched again at once. A single box is too often a coat.
- **Guessed bodies** (`DetectedPose.guessed`) are tracked, named and can be hit at head and torso. Their clothes are read when the box was found in this picture, is whole, and nobody stands in front. They are not used for comparing movement or for the outfit scan;
  skeletons from a crop (`cropped`) are not used for the scan either.
- **The detector runs on the CPU.** The model is made of whole numbers, and the GPU is busy with the pose model and the game. The crop uses whatever works for the pose model.
- **The file has its version in its name and is not part of `MODEL_VERSION`**, so this release does not make phones load the other 21 MB again. Another model needs another name. `scripts/fetch-assets.mjs` checks its SHA-256.

## Numbers
With the committed code in Chromium, the detector in every second picture, real photos moved like a hand-held phone (15 pictures each, n = scenes):

| | Without | With |
|---|---|---|
| Person in the picture found, 2-8 m (n = 99) | 58 % | 76 % |
| Same, 6.5-8 m (n = 21) | 32 % | 66 % |
| Never found in 15 pictures | 30 % | 6 % |
| Bodies where no labelled person stands, per picture | 0.05 | 0.10 |
| More than 4 people in the picture (n = 27) | 22 % (study) | 55 % |

Clothes read from a guessed body fit the same person's skeleton better than five other people in all of 37 cases. Same film, same light: this only shows that the right area is read.

Time on a cloud computer with 4 cores and no graphics chip, the real build in practice mode, made-up pictures. **This says nothing about a phone.**

| People | Without: ms per picture, pictures/s, found | With |
|---|---|---|
| 1 | 48, 15, 1 | 84, 10.8, 1 |
| 3 | 50, 15, 1 | 123, 7.6, 3 |
| 6 | 22, 15, 0 | 119, 8, 6 |

Detector 65-70 ms, crop 50-78 ms, pose model 50 ms. On the emulated graphics of that computer the detector takes 385 ms, so GPU against CPU on a phone is not known. The first picture comes as early as before (0.7 s).
Memory of the three MediaPipe instances: 82 MB before, 211 MB with the detector.

## Second check, all picture sets (2027-01-02)
The committed web engine in Chromium on a computer, the detector in every 2nd picture (in brackets: every 3rd). "Found" = shoulders and hips within .35 torso lengths of the label. The plan's numbers come from a prototype in Python.

| Real photos | Without | With | Plan |
|---|---|---|---|
| Shaky video, free-standing person, 2-8 m (153 scenes) | 62 % | 80 % (80 %) | 63 → 81 % |
| Same, photos not used for training the detector (44 scenes) | 70 % | 84 % (84 %) | 70 → 87 % |
| Same, more than 4 people (27 scenes, 24 of them training photos) | 21 % | 55 % (43 %) | 22 → 60 % |
| Never found in 15 pictures: 153 / 44 / 27 scenes | 26 / 14 / 74 % | 5 / 2 / 19 % | 26 → 5 %, others not given |
| Still photo, at most 4 people (508 people), after 12 pictures | 41 % | 73 % | 43 → 78 % |
| Same, photos not used for training (127 people) | 46 % | 73 % | 48 → 78 % |
| From behind at 5 m (110 photos, distance simulated), first / fifth picture | 56 / 56 % | 73 / 99 % | 56 → 99 % |
| Bodies on nobody per picture: 153 / 44 / 27 scenes | .04 / .06 / .00 | .11 / .13 / .33 | about 1 with more than 4 people |
| Bodies per picture in 300 photos without people | .14 | .16 | - |

Where it is more than 2 points under the plan, and why:
- **Free-standing, untrained photos (84 instead of 87):** the prototype was run again and gave 87. Most of the difference is three scenes (two riders, one umbrella) where the pose model puts a skeleton at the wrong place on the person. The committed rules never
  replace a skeleton of the pose model, so nobody looks closer. The person is there and can be hit: a body lies on them in 97 % of the pictures, in the prototype in 98 %.
- **Still photos (73 instead of 78):** 39 people were found only by the study, 9 only by the committed rules. In 25 of the 39 a body lies on the person, but at the wrong place. The study also looked at every box closely; the game has one closer look per picture.
- **More than 4 people (55 instead of 60):** mostly the rule "two boxes before a name" at the start of a scene. With one box it is 59 %, and 64 % with more than 8 people handed on. With more than 8 people, those seen in the newest half push out the others.
- **More than 4 people, every 3rd picture (43 %):** a half is searched again only after 6 pictures, but a person is kept for 3. Kept for 6 pictures: 48 %.

**Simulated matches** (real engine, tracker, naming rules, `PersonFinder` and `FinderPace`; what is found per picture is replayed from the scenes above, the crowd scenes with more than 3 people in view; made-up people and phone movement; 40 matches of a minute).
"Before" is commit 581258f. Good / bad light:

| | Named, time in view: before | With | Shots that count: before | With | A stranger holds the name: before | With |
|---|---|---|---|---|---|---|
| Owner's case (2 players, 4 strangers), 15 pictures/s | 66 / 47 % | **82 / 51 %** | 57 / 43 % | 73 / 48 % | 28 / 32 % | 22 / 32 % |
| Same, 8 pictures/s | 56 / 40 % | 78 / 50 % | 49 / 37 % | 71 / 45 % | 28 / 28 % | 23 / 31 % |
| Same, 6.5 pictures/s, every 3rd | 54 / 36 % | 76 / 51 % | 48 / 34 % | 71 / 50 % | 31 / 31 % | 24 / 30 % |
| 2 players alone, 15 | 79 / 71 % | 94 / 75 % | 69 / 62 % | 88 / 71 % | - | - |
| Same, 8 | 76 / 67 % | 93 / 74 % | 70 / 62 % | 88 / 70 % | - | - |
| 4 players, 15 | 65 / 36 % | 67 / 37 % | 56 / 31 % | 57 / 35 % | - | - |
| Same, 8 | 59 / 33 % | 62 / 37 % | 57 / 33 % | 59 / 36 % | - | - |
| 4 players, 3 strangers, 15 | 49 / 27 % | 57 / 31 % | 45 / 27 % | 51 / 30 % | 46 / 45 % | 45 / 51 % |
| Same, 8 | 42 / 23 % | 52 / 27 % | 43 / 25 % | 52 / 30 % | 43 / 44 % | 47 / 52 % |

Two standard errors of "named": 1 to 4 points in good light, 3 to 10 in bad. A second set of random matches at 15 pictures a second gave the same picture (owner 61 / 39 → 81 / 48, 4 players 64 / 34 → 66 / 35).
A phone that falls from 15 to 8 pictures a second because of the detector is still better off than before in every row, except that with four players it is 65 → 62 % in good light.

The owner's case reaches the plan (79 / 50 %). **Four players do not (plan 80 / 52 %, with three strangers 74 / 45 %), and there is one cause in step 2:** `PersonFinder.finish()` also hands on people who were not found in this picture, at their old place. When the phone
turns, that is where nobody stands any more, but the tracker takes it for a fresh find: the name sticks to an empty place and the person beside it counts as somebody new. In these matches a name stood on such a body 43 % of the time. The shaky video has no turns, so it does not show this.
Tried in a copy, not built: remember those people but hand on only who was found in this picture (the tracker keeps a lost person for a second anyway). Then 4 players 78 / 44 %, with three strangers 64 / 34 %, owner's case 85 / 56 %, 2 alone 98 / 78 %; at 8 pictures a second
4 players 73 / 40 %. The second set of matches agrees (4 players 78 / 41 %). The rest of the gap in bad light is not from step 2: with the prototype's detection rates the same code gives 41 % with four players and 75 % with two alone (plan 52 and 83 %); see ADR-0061, "Open".

## Consequences
- Fewer pictures a second in exchange for more people. The tester report says what it costs: time of pose model, detector and crop, how often the detector runs, and how many people were found by skeleton, crop and box.
- 4.6 MB more to download, in the background after "AR ready".
- The outfit scan uses the same pipeline, so the detector also runs there without any use.

## Open
- **People not found in this picture are handed on at their old place** (see "Second check"): change `personFinder.ts` and the C++ twin together, with new cases.
- Three smaller ones from the same check: keep a person for 6 pictures when the detector runs in every 3rd; with more than 8 people prefer the larger ones over those seen last; a closer look when a skeleton does not fit its box.
- Milliseconds, heat and memory on real phones, above all in Safari: an iPhone 13 and a mid-range Android phone.
- Terms of the model file: it contains none, and no model card by Google was found. MediaPipe collaborators state in general that its models are under Apache 2.0 (issues 4906 and 6355). The notice with the licence text is in the native apps and at
  `/notices/person-detector.txt` of the web app. The owner agreed to use it; whether that is enough for a store release is their decision.
- Native apps: built on 2027-01-02 (see `docs/design/native-app.md`, "Person detector"), but neither with Gradle nor with Xcode, and never run on a phone. Times, heat and memory there are unknown.
- A crash inside MediaPipe's native code cannot be caught: it would end the app. Nothing remembers it for the next start.
