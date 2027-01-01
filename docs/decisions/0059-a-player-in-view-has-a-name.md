# ADR-0059: A player in view has a name and can be hit
- Status: Accepted; step 1 of `docs/design/recognition.md`. Tested in simulated matches, not on phones
- Date: 2027-01-01
- Decided by: owner (the order of the goals), engineering (the rules), #110
- Changes: ADR-0036 (naming rules, now for a public place only), ADR-0044 (default place, FIRE as YES)

## Context
Players in front of the camera often had no name and could not be hit. The owner: that is not acceptable; a stranger who gets a name now and then is tolerable.

## Decision
- **New rooms are for "only players here"** (`place: 'private'`). The host can choose a public place.
- **In a private place the best fitting person gets the name**, with low limits and after two pictures (`BestFit.ts`). A weak one is marked as a guess (`sure: false`) and can be hit like any other.
- **A lost person stays for 1 s** (was 0.45 s), and gets the name back at once where it was lost.
- **Within the aim assist, somebody at whom a shot counts comes first.**
- **FIRE always shoots, in both places, and answers no question.** WHO? and NOT ANNA correct names. What the user picks beats every rule, and teaches the outfit in this light until the match ends.
- **In a public place a shot at a person without a name counts when the outfit clearly points to one player.** Nothing is drawn on that person and no name is given. Otherwise somebody who keeps shooting and never looks at the
  button would hit nobody. The price: a passer-by dressed like Anna can be shot as Anna.
- **An outfit scan is used for 12 hours**; then the player is asked whether they still wear it.

## Alternatives considered
- FIRE confirms "Anna?" as before: a press without a shot, and whoever keeps shooting is never asked.
- A name goes at a fit of −2, as designed: these outfit distances end at a fit of −1.7, so a name would never go. It is −1.5.

## Consequences
- Strangers in a private place can have a player's name until the player appears or the user says NOT.
- Rooms of installed older apps follow the server's default too: they play in a private place by their own, older rules.
- **Not proven:** all of this on real phones, in real light.
