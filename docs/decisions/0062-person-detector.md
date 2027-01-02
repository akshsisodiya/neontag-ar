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

## Consequences
- Fewer pictures a second in exchange for more people. The tester report says what it costs: time of pose model, detector and crop, how often the detector runs, and how many people were found by skeleton, crop and box.
- 4.6 MB more to download, in the background after "AR ready".
- The outfit scan uses the same pipeline, so the detector also runs there without any use.

## Open
- Milliseconds, heat and memory on real phones, above all in Safari: an iPhone 13 and a mid-range Android phone.
- The terms of the model **file** were not found in an official source (see "Licences" in the plan). The owner agreed to use it; the check is still worth doing before a store release.
- Native apps: built on 2027-01-02 (see `docs/design/native-app.md`, "Person detector"), but neither with Gradle nor with Xcode, and never run on a phone. Times, heat and memory there are unknown.
- A crash inside MediaPipe's native code cannot be caught: it would end the app. Nothing remembers it for the next start.
