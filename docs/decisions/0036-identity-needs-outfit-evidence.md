# ADR-0036: A name is a lock between one player and one person, made on outfit evidence and kept on the face
- Status: Accepted; in a private place replaced by ADR-0059
- Date: 2026-12-22
- Decided by: engineering, after an owner report from play (#61). Refines ADR-0004.

## Context
In a room full of people the game labelled non-players as players, and a scanned player was recognised only while
the camera pointed at the outfit, not at the face. Causes, checked with the real pose model and simulated crowds:
- Shirt and trousers distances were averaged, so matching trousers excused a different shirt. With one opponent
  everybody under 0.6 got the name, several people at once, on the first frame, and also without any visible outfit.
- With several opponents, the only unscanned player's name went to any stranger ("elimination").
- With the shoulders low in the picture no outfit was read. A new track on a face had no name, and with the shoulders
  outside the picture the person had no body (no nameplate, no hits).
- The pose model sometimes squeezes a whole body into a face; the "outfit" read there is noise.

A first version of the fix (tighter thresholds on the old evidence average + Hungarian assignment, shirt read from two
shoulder strips) passed its tests, but an adversarial review broke it: one missed frame gave the name to a look-alike
for good, an open jacket or tank top lost the name when panning to the face, and a badly framed scan was saved as good.
It was replaced by the rules below before the merge.

## Decision
One rule set for any number of opponents (`IdentityResolver`, SPEC §5.5):
- **A name is a lock** between one player and one track. Getting it takes 3 consecutive outfit readings under the
  limit that beat every other player and every other person in view by 0.05. In doubt nobody is named. Taking it from
  somebody identified by outfit takes 6, and never while that person is only briefly undetected.
- **Limit** 0.5; 0.6 with one opponent and no bystanders seen in the last 10 s.
- **Seeing no outfit, or only part of it, never speaks against a lock.** Four full views of a clearly different outfit
  (> 0.7) end it.
- **Carry-over:** a new track without a full outfit view takes the name of the person lost at the same place and size
  within 1.5 s, if both are by far the nearest fit for each other.
- **Assumption** (confidence 0.4): only a person who is alone in view can be the opponent without any comparison. For a
  scanned opponent it ends as soon as somebody else shows up. The outfit of an unscanned opponent is learned on the
  phone (never sent), so they are found again among others.
- **Outfit distance** is a root mean square of shirt and trousers: a different shirt alone gives 0.8, not 0.65.
- **Partial views:** with the torso cut off, the visible band below the shoulders is sampled and flagged as partial. It
  can identify a player, but it never alters a full view and is not accepted by the outfit scan.
- An outfit not seen for 10 detections no longer keeps the name from somebody else who matches (nearly) as well.
- Implausible bodies (shoulders at nose height) give no outfit. Shoulder width is not used: it shrinks when a real person
  stands sideways.
- The tracker keeps people who cross paths apart by outfit. A clearly visible face makes a body without shoulders.
- The lobby asks for scans from 2 players on.

## Alternatives considered
- Face recognition would identify somebody from the face alone. It is biometric data; ADR-0004 rejected it for
  consent and privacy reasons. Changing that is the owner's decision.
- Hair / skin colour as an extra cue: weak, and unfair to rely on.
- Letting the player pick an unscanned opponent (three shots at the same "?" person name them): it would solve the case
  "an unscanned opponent with a spectator always in view", but it is a new game mechanic and can be abused. Left to the owner.
- Naming whoever is under the crosshair: labelled 15-22 % of strangers in the simulation.
- A stricter limit (0.45) with several opponents: strangers 8.7 % instead of 10.5 %, but the real player's body is
  recognised in 59 % instead of 66 % of the views.
- Smoothed colour histograms: no gain at the same rate of false matches.

## Consequences
Simulated rooms with 6 strangers and strong lighting differences between the scan and the game (compare columns; they
do not predict accuracy in a real room):

| Opponents | Measure | Before | Now |
|---|---|---|---|
| 1, scanned | strangers labelled | 22 % | 5 % |
| | player named on body / face views | 84 / 93 % (*) | 68 / 61 % |
| 1, not scanned | strangers labelled | 100 % | 9 % |
| 3, scanned | strangers labelled | 14 % | 12 % |
| | player named on body / face views | 77 / 13 % | 67 / 48 % |

(*) Before, anyone without a visible outfit was named, so the face figure includes every stranger's face too.

- In a crowd, a face seen before any of the shirt stays "?". One look at the shirt is enough.
- Someone dressed like a player can still be labelled, above all in black, white or grey.
- If another person's face replaces the player's in the same spot at once, the name stays until a shirt is seen (theirs, or the
  player's elsewhere in view).
- Two players without scans: a stranger who is alone in view is taken for the opponent and keeps the name while they
  stay in view; with a spectator always in view nobody is named. Scanning solves both.
- The real player is missed somewhat more often in very different light: scan in the room where you play.
- Names appear after 3 detections instead of at once. `Hungarian.ts` is gone.
