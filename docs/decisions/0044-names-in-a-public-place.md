# ADR-0044: In a public place a name needs the phone's movement or a tap
- Status: Accepted (beta; to be reviewed with what beta players report); ADR-0060 replaces the default place, the question "Anna?" and FIRE as YES
- Date: 2026-12-24
- Decided by: product owner (do not wait for Test A, let beta players try it); details by engineering, `docs/design/player-identity.md` (#91)

## Context
Outfit colours say "dark top, blue trousers", not who somebody is. Among strangers that puts names on people who do not play. The proposal wanted proof first
(Test A, ADR-0043). The owner tried the test page with an iPhone and an Android phone. It looked good by eye; **nothing was measured**. The owner decided on
2026-12-24 to skip Test A, build it into the game and learn from beta players. So it has to stay playable where the movement says little or nothing.

## Decision
- **Room setting `place`**, set by the host, seen by everybody: **"Public place" (default)** or "Only players here". Private = exactly the rules of ADR-0036.
- **Public: colours only make a candidate.** A name, with everything that comes with it (health bar, hits, effects), needs one of two confirmations:
  1. the person moves like that player's phone (`client/src/ar/movement.ts`), or
  2. a tap: on a candidate the HUD asks "Anna?" and FIRE says YES. A **new** press confirms and does not shoot; holding never confirms and never goes on
     to shoot. A press within 0.4 s of the question appearing, or within 0.5 s of the last use of FIRE, is an ordinary shot. ✕ (key X) says "not Anna" for that person.
- **A yes can be wrong, so it can be undone.** ✕ stays beside the name for 5 s after a YES, and comes back when the player aims at a named person without shooting
  for 3 s. Somebody else who fits the scan of a player named by tap at least as well, or moves clearly more like that phone, can be suggested too: a new tap moves the name.
- **Outfits are learned carefully:** only from a name that lasted 5 s (and that movement, where it gave the name, still supports). They are forgotten when the name is
  taken back, and 2 s after its person is gone.
- **Several players without a scan** are suggested one after the other: ✕ goes on to the next name; the movement, where it says something, picks the first.
- Nobody is named for being alone in view. A tap holds until the person is lost or crosses somebody. One missed picture is not a crossing.
  After a crossing of two people whose outfits do not tell them apart, movement has to prove the name anew.
- **Nothing is drawn on people without a name**: no "?", frame, bar, skeleton or hit effect. The crosshair becomes a hollow ring; shots at them are misses.
- **Movement data** (turn, tilt, roll, compass; about 16 readings per second): sent only in a public place during countdown and match, passed on by the
  server to the players of the room, never stored or logged there. Protocol 3, SPEC §4.7. Older apps keep working and are confirmed by tap.
- **Permission:** iPhones ask at Join, Ready, Start or "Allow", with the reason beside it. A refusal is remembered on the phone and not asked again, except by
  "Allow"; nothing is sent then, even if the browser still delivers the sensors. The lobby marks players without movement "Confirm by tap". Nobody is blocked.
- The number of people the detector looks for is unchanged.

## Alternatives considered
- **Test A first:** the safer way, and still possible. The owner prefers real matches; the tap makes a wrong guess about movement cheap.
- **Movement only, no tap:** unplayable if the sensors of some phones say little.
- **Tap only:** simpler, but one press per person each time somebody is lost or crossed.
- **Private as the default:** today's behaviour, and names on strangers for everybody who does not know the setting.
- **Asking with a separate button instead of FIRE:** a second target for the thumb while aiming.

## Consequences
- Not proven on phones: every limit was chosen with simulated people. In those simulations few names come from movement alone, so **expect many questions**.
- Strangers can still be suggested as "Anna?", and a careless YES names them until ✕, or until they are lost or cross somebody.
- Without outfit scans everybody in view is suggested as every player without a scan. The match can be played that way, but it is guessing: scanning matters more than before.
- A scanned player whose clothes look too different from the scan (other light, jacket off) is never suggested. They have to scan again.
- The server does not check how a name was confirmed; it trusts the shooter's phone for hits as before (ADR-0005).
- Android phones do not ask before a page reads the sensors. Who does not want to share movement there needs a room for "Only players here".
- The native app has no match screen yet. Its players send no movement and are confirmed by tap. Its lobby shows the place but cannot change it, so a room that is hosted from it
  is always a public place.
- A client with protocol 3 is refused by an older server: deploy server and web app together (one build, so this happens by itself); rolling back needs both.
- The test page (ADR-0043) stays during the beta, for measuring when limits have to be tuned.

Follow-ups: #97 (beta reports and the decision), #98 (native app).

## Switching back
Default to private: `DEFAULT_SETTINGS.place` in `shared/constants.ts`. That one line brings back the old behaviour for new rooms; hosts can do the same per room in the
lobby. No other change is needed, and the protocol can stay.
