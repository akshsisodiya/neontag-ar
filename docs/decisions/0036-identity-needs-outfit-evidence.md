# ADR-0036: A player labels one person at most, on outfit evidence, and keeps the name while only the face shows
- Status: Accepted
- Date: 2026-12-22
- Decided by: engineering, after an owner report from play (#61). Refines ADR-0004.

## Context
In a room full of people the game labelled non-players as players, and a scanned player was recognised only while
the camera pointed at the outfit, not at the face. In the code:
- With one opponent, everybody within outfit distance 0.6 got the name, several people at once. Matching trousers
  alone contribute a third of the score. People whose outfit was not visible were named without any evidence.
- With several opponents, the only unscanned player's name went to any stranger ("elimination").
- With the shoulders in the lowest 10 % of the picture no outfit was read. With the shoulders outside it the person
  had no body at all: no nameplate and no hits. A track lost for a moment came back without a name.

## Decision
- **One person per player**, also with a single opponent: the best match wins, and the person already identified
  wins ties.
- **Stricter to get a name than to keep it.** One opponent: distance < 0.5 (0.6 to keep). Several: evidence ≥ 0.5
  (0.45 to keep). In both cases the shirt alone must be within 0.6 (0.75 to keep).
- **No scan, no guessing in a crowd.** An unscanned single opponent is assumed only for a person who is alone in
  view. Elimination needs exactly one unmatched person in view. The lobby asks for scans from 2 players on.
- **Framing the face:** when less than half of the torso is in the picture, the shirt is read from two strips just
  below the shoulder joints. A clearly visible face makes a body even without visible shoulders.
- **Seeing no outfit is not evidence against an identity**: it is kept, and handed to a new track without visible
  outfit that appears within 1.5 s and 1.5 body widths of where the person was lost (never if two tracks qualify).
  Outfit evidence always overrides it.
- The tracker also ranks matches by outfit, so people who cross paths keep their own track.

## Alternatives considered
- Face recognition would identify somebody from the face alone. It is biometric data; ADR-0004 rejected it for
  consent and privacy reasons. Changing that is the owner's decision.
- Hair / skin colour as an extra cue: weak, and unfair to rely on.
- Naming anyone whose outfit is not visible (the old rule for one opponent): that is how bystanders got names.
- Blurring the colour histograms so that light changes matter less: in a simulation it found more true matches but
  also roughly doubled the false ones.

## Consequences
- In a synthetic test (19 shirts × 4 trousers × 7 lightings) bystanders in the same trousers matched in 2.5 % of the
  cases instead of 8.8 %. The real player's first match in very different light fell from 81 % to 72 %; most of the
  misses are strong light changes, so scan in the playing light. These numbers compare rules; they do not predict
  accuracy on real cameras (#9).
- A person seen first in a pure face close-up stays "?" until the shirt has been visible once.
- Someone dressed like a player can still be mistaken for them while that player is not in view.
- Two players who did not scan, in a crowd, see "?" until the opponent has been alone in view.
