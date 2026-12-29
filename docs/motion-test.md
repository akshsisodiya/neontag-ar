# Movement test ("Test A"): how to run it

This page helps to answer one question from `docs/design/player-identity.md`: **do the hands that the camera sees really follow the phone in
them?** The owner decided on 2026-12-24 not to wait for the answer: the game uses the movement in a beta (ADR-0044). **This page stays during the beta**, to measure
when the limits have to be tuned. It is hidden, not linked, and is removed afterwards (ADR-0043).

Address: `https://<the game's address>/motion-test/index.html`. Type it once on the filming phone; the others scan its QR code.

## Before you start

- **People:** 3 players and at least 4 others who are not players: one walks, one stands, one films with a phone, two wear similar clothes.
- **Phones:** one iPhone, one cheap Android phone, one better Android phone for the players. One more phone films.
- **Only adults who agreed**, also the ones who are not players. Read the text on the page to everybody.
- Choose a place where strangers do not walk through the picture. If somebody does: press *Stop recording*.
- Charge the phones. Switch off "low power mode": it slows down the camera and lets the screen go dark.
- Open the game's address once some minutes before. On the free plan the server sleeps and needs up to a minute to wake up.

## The first ten minutes

1. **Filming phone:** open the address, tap *This phone films*, choose what kind of phone it is, tap the button. Allow camera and motion.
2. **Player phones:** scan the QR code with the camera app. Read, tap *I agree*, allow motion access (iPhone asks). The screen must show a big
   letter, a green frame and *Sending*. Red frame: read what it says; that phone does not take part until it is green.
3. Every player holds the phone **sideways with both hands**, as in the game, and plays: turn, aim, look around, walk.
4. Look at the list of phones: "bad connection" means that the phone's clock is not exact enough. Use a better network. Then look at the table. Each row is a person, each column a phone. 3 or more = fits, -1.5 or less = does not fit,
   "-" = the phone or the hands tell nothing yet. The name on a person is the best fit. After about 8 seconds of movement the right
   letters should be on the right people most of the time. **Strangers show a letter too:** about one in six, just by chance, because each is
   compared with every phone. Look at whether the right letters come back again and again. **If the right ones
   never do, stop here and tell us:** more recordings will not help.

## The recordings

Make at least 4 recordings of about 10 minutes: inside and outside, 3 to 10 metres away, people seen from the front, the side and behind.
**Change the people between recordings** (odd and even ones with different people, as far as you can): the limits are set on one half and
checked on the other.

1. Tap *Record*.
2. **Tap every person** on the filming phone and choose who it really is: A, B, C or *Bystander*. The page tells you when somebody has no mark.
   At least once in every recording, have 3 or more bystanders in the picture together: without that no limit can be set.
   When a person leaves the picture and comes back, the number is new: tap again. If you marked somebody wrongly, mark again.
   A mark counts back to the moment the number appeared. Not sure? Choose *Not sure*: that time is not used.
3. Film the way a player would: walk a little, turn, keep several people in the picture.
4. For the speed check: at least 30 seconds with 4 or more people in the picture, **filmed by the cheap Android phone**. Do this once with
   *Up to 4 people* and once with *Up to 8 people*.
5. Tap *Stop recording*, then *Save file*. On an iPhone use *Share file* and choose *Save to Files* or AirDrop. **Then look whether the file is really there:**
   the page cannot know it. It keeps the recording in its memory and asks before the next recording or *End the test* throws it away. One recording may last 90 minutes at most; the page shows how full the memory is.

## The numbers

On a computer with this project (`npm install` once):

```bash
npm run motion:evaluate -- recording1.json recording2.json recording3.json recording4.json
```

It prints one block for each row of the table "Test A" with GO, BETWEEN, STOP or TOO LITTLE DATA, and one overall answer.

- With several files, every second one (by time) sets the limits and the others check them. With one file the first half sets them and the
  second half checks them, so with the same people: good for a first look, not for the decision.
- **A limit needs bystanders.** With fewer than 200 bystander windows of 4 seconds (100 of 8 seconds), or never 3 bystanders in one picture, in the
  half that sets the limits, the rows that use the limit say TOO LITTLE DATA, whatever the numbers look like. So have bystanders in every recording.
- The limit lets 3 of 1000 bystander windows pass in the first half; GO allows 5 of 1000 in the second. In made-up tests with perfectly following
  hands the bystander row then said GO in 22 of 30. One BETWEEN there is not yet a bad sign.
- **Seen from behind, the hands are hidden.** The first row counts only people seen from the front or the side (within 130° of facing
  the camera), and lists the back and all views together as notes. All other rows count every view.
- **A STOP in the first row alone is not the end.** Leaving out the back helps only a little. In 10 made-up tests of 80 minutes with perfectly following
  hands this row reached 33 to 55 % (30 to 52 % with all views): one STOP, nine BETWEEN, no GO. Hands that do not follow reached 0 to 1 %. So read the
  8 second row too before giving up.
- **Timing** lists for every phone how late the picture is and how wrong its clock may be. The comparison searches -200 to 300 ms. A constant delay outside is
  found, corrected and marked with WARNING. If no delay stands out and the clock was bad, a STOP becomes TOO LITTLE DATA.
- "Body rows left out": times without a reading of the filming phone or without visible shoulders. Much more than 10 % without a reading means that the
  filming phone's motion sensors did not work.
- The compass is judged for each phone alone; the worst one decides the row. A phone that is off by more than 60° is named and its compass is left out.
- Detection speed has one row for "up to 4" and one for "up to 8" people.
- The row about bystanders needs 1000 windows of 4 seconds in the checked half. That is a lot: about 70 minutes of single people in view, for example
  4 bystanders for 20 minutes. Only unbroken pieces count, so plan for more, about 2 hours
  in total with 4 or 5 bystanders if you want this row answered. Until then it says TOO LITTLE DATA, or STOP when it is already clearly bad.
- "95 %" is the range in which the true value most likely lies. Pieces of 30 seconds of one person are treated as one draw, because they are alike.
- If the compass is off by about 90° or 180° for one kind of phone, that is most likely a mistake in our code for that phone, not a bad compass.
- BETWEEN: improve once, repeat once. STOP: the fallback in the proposal, "Anna?" and one tap.

To see what the output looks like without phones: `npm run motion:example -- /tmp/example follow`, then evaluate the files. `independent` instead of
`follow` makes recordings in which the hands have nothing to do with the phones; the answer must be STOP. These made-up recordings check
the script. They say nothing about real phones.

## What is saved, and where it goes

| | |
|---|---|
| **In the file** | 11 body points per person (nose, ears, shoulders, elbows, hands, hips) with times; **date and time** (also in the file name); turn, tilt, roll and compass of the phones; the clock error; your marks (A, B, bystander); system and browser version; the kind of filming phone that you chose; camera size |
| **Not in the file** | pictures, sound, places, the names that people typed |
| **On the player phones** | the code of the last test and a key, so that a phone gets its letter back. Deleted by *Stop and leave* and when the test has ended |
| **On the server** | nothing. It passes the movement on from memory and writes no log about it. The test ends 5 minutes after the filming phone is gone, or after 3 hours |

The file has no names, but how somebody moves can say who it is. So:

- **Never put a recording into the repository, an issue or a pull request.** They are public. `lightops-motion-*.json` (older files: `neontag-motion-*.json`) is in `.gitignore` as a safety net.
- Keep the files on your own computer or in a private folder. Share only the printed numbers.
- Delete them when the decision is made, or at once when somebody who took part asks for it.

## If something does not work

| What you see | What to do |
|---|---|
| "No motion access" (iPhone) | Close the tab, open the link again, tap *Allow*. The phone keeps its letter. If it does not ask: Settings → Apps → Safari → delete website data for this address |
| "The sensors give nothing" | Move the phone. If it stays, this browser gives no motion data: use Chrome or Safari, not a browser inside another app |
| "No connection to the server" | Check the phone's internet connection. It keeps trying |
| "The camera has stopped" | Another app or a call took the camera. Close it; the page tries again every 3 seconds. Nothing is recorded meanwhile, the recording goes on afterwards |
| "No compass on this phone" | Take part anyway. Only the compass row has less data |
| "No test with this code" | The test has ended, or the server restarted. Use the new code on the filming phone |
| The screen goes dark | Touch it now and then; switch off low power mode |
| "The test on the server has ended" while recording | The server restarted. Tap *Stop recording* and save: everything up to then is in the file. Then a new code appears |
| The code changed on the filming phone | The server restarted. Player phones have to scan again. |

## For developers

- Page: `client/motion-test/`, built by `vite.motion-test.config.ts` into `dist/client/motion-test/`. Relay: `server/motionTest.ts`, messages and file format in
  `shared/motionTest.ts`. Shared with the game: `shared/motionMatch.ts` (comparison), `shared/motionWire.ts`, `client/src/ar/{movement,phoneMotion,clockSync}.ts`. Evaluation and made-up recordings: `scripts/motion-test/`.
- Locally: `npm run dev`, then `https://localhost:5173/motion-test/index.html`. In Vite's dev server the address needs the file name.
- Links use `/motion-test/index.html`, not `/motion-test/`: a phone with an older version of the game installed would answer the short address
  with the game.
- `window.__motionTest()` on the filming page returns its state for the E2E test (`e2e/motion-test.spec.ts`).

### Removing the page

After the beta (issue #91), in one pull request: delete `client/motion-test/`, `vite.motion-test.config.ts`, `server/motionTest.ts` and its test,
`shared/motionTest.ts`, `scripts/motion-test/`, `e2e/motion-test.spec.ts`, this file; undo the lines that mention `motion-test` or `motion:` in `package.json`, `tsconfig.json`,
`vitest.config.ts`, `vite.config.ts`, `client/public/sw.js`, `server/app.ts`, `scripts/make-test-video.py`, `e2e/helpers.ts`, `SPEC.md` and `CLAUDE.md`; mark ADR-0043 as
superseded. The game uses `shared/motionMatch.ts`, `shared/motionWire.ts` and `client/src/ar/{movement,phoneMotion,clockSync}.ts`: they stay.
