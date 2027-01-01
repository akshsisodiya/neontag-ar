# ADR-0060: Best fit: a player in view has a name and can be hit
- Status: Accepted; step 1 of `docs/design/recognition.md`. Tested in simulated matches, not on phones
- Date: 2027-01-01
- Decided by: owner (the order of the goals), engineering (the rules), #110
- Replaces: in a private place the naming rules of ADR-0036; of ADR-0044 the default place, the question "Anna?" and FIRE as YES

(0059 is left free: another branch uses that number.)

## Context
The owner played version 1.0.3 with two phones and about four strangers. The opponent often had no name and could not be hit, and a stranger in other clothes had the name. The owner's order:
a player in view without a name who cannot be hit is **not acceptable**; a stranger who gets a name now and then is tolerable. The rules of ADR-0036 and ADR-0044 had it the other way round: better no name than a wrong one.

## Decision
- **New rooms are for a private place** (`place: 'private'`, shown as "Normal"). The host can choose "Public place".
- **In a private place the best fitting person gets the name** (`client/src/ar/BestFit.ts`, SPEC §5.5), with low limits and after two pictures. No question, no movement needed. A weak fit is shown as a guess
  ("Anna?", `sure: false`) and can be hit like any other.
- **A lost person stays for 1 s** (was 0.45 s), and gets the name back at once where it was lost.
- **Within the aim assist, somebody at whom a shot counts comes first.**
- **FIRE always shoots, in both places, and answers no question.** WHO? and NOT beside the crosshair correct names. What the user picks beats every rule and teaches the outfit in this light until the match ends. It stays on the phone.
- **In a public place a shot at a person without a name counts when the outfit clearly points to one player.** Nothing is drawn on that person and no name is given. Otherwise somebody who keeps shooting and never looks at the
  button would hit nobody.
- **Whoever has no name has WHO?**: the button waits at most 0.4 s for the name of somebody who has just appeared, whatever the reason.
- **A teammate's name needs a clear fit**, because it swallows shots: otherwise an enemy without a scan was shown as the nearest teammate. Somebody who
  looks clearly more like a free teammate than like any enemy, but not enough for the teammate's name, gets no name: WHO? decides. **A player without a connection** comes last for new names and does not count when the game asks
  whether there is only one opponent.
- **An outfit scan is used for 12 hours**; then the player is asked whether they still wear it, in the lobby or in a running match.
- **A report for testers** (off by default) keeps 5 minutes of numbers in memory: who was found, outfit distances, the reason. Players are P1, P2, …; no pictures, names or outfit numbers. Only the tester can share it.

## What it costs
- **Strangers are named.** In the owner's case (one opponent, four strangers) some stranger has the opponent's name during a third to a half of the match, mostly while the opponent is out of the picture. A shot at them hits the opponent: the
  server trusts the shooter's phone (ADR-0005). NOT takes the name away, and it does not come back to that person while they stay in view.
- Something the detector takes for a person by mistake can get a name too (3 to 6 % of the match, with four players 8 to 11 %).
- Public place: a passer-by dressed like Anna can be shot as Anna.

## Numbers
All **simulated**: the real engine, tracker and naming code; made-up people, walking and aim; error rates and outfits taken from real pictures. 40 matches of one minute per cell, one detection rate for one person and for five.
"Before" is the code of version 1.0.3. "Good light" = phone photos, kinder than a match. "Bad light" = phone scan against fixed cameras elsewhere, harsher than a match. The truth should lie between.

| | Before, public (default) | Before, private | **This decision, committed code** | Prototype, same matches |
|---|---|---|---|---|
| Opponent named, share of the time in view, 4 strangers (good / bad light) | 19 / 5 % | 44 / 12 % | **62 / 37 %** | 62 / 37 % |
| Same, with the lower detection rates measured in crowds | 10 / 3 % | 32 / 10 % | **50 / 35 %** | 50 / 34 % |
| 2 players alone | not run | not run | **75 / 66 %** | 74 / 65 % |
| 4 players | not run | not run | **58 / 32 %** | 56 / 30 % |
| 4 players, 3 strangers | not run | not run | **50 / 28 %** | 48 / 26 % |
| Shots at the opponent that count, 4 strangers | 19 / 6 % | 34 / 11 % | **54 / 37 %** | 54 / 37 % |
| Some stranger has the name, share of the match, 4 strangers | 1 / 0.4 % | 11 / 13 % | **39 / 49 %** | 34 / 49 % |
| The name of another player is shown, 4 players | not run | not run | 8 / 27 % | 8 / 26 % |

- Two standard errors of "named": 3 to 7 points. The columns "before" and the others come from the same seeds. (The design has other matches for the rows "not run": today 25 / 5 % for two alone, 7 / 2 % for four.)
- Name within one second: 63 / 58 % of the opponents; typical gap 0.7 / 1.7 s.
- The player taps WHO? after 2 s without a name: 64 / 53 %. Nobody scanned: 31 / 32 %, with WHO? 55 / 52 %. A scan of other clothes: 28 / 26 %, with WHO? 50 / 51 %.
- Public place under the new rules: 13 / 3 % named, but 40 / 13 % of the shots count; with WHO? 43 / 42 % named.
- **The target of 90 % is not reached.** In a quarter of the time the detector does not find the person at all; no naming rule can help there. Steps 2 and 3 of the design are for that.

## Alternatives considered
- **For 60 s after a player went out of sight, somebody else has to fit about as well as they did** (in the design, built first, then removed): tests showed the only opponent without a name for 55 s when they came back with another side to
  the camera, most of all after WHO?. Without the rule the simulation names the opponent as often (62 / 37 %, crowds 50 / 35 %); some stranger has the name 1 to 3 points more of the match (39 instead of 36 % in good light).
- FIRE confirms "Anna?" as before: a press without a shot, and whoever keeps shooting is never asked (92 % of their shots at the opponent were lost in the simulation).
- Movement as a condition or as a vote: fewer names, see the design, "Not now".
- Shots that wait up to 400 ms for a name: 2 to 3 points more hits, but it touches the order of shots and the server's rate limit. Later, if at all.
- A name goes at a fit of −2, as designed: these outfit distances end at a fit of −1.7, so a name would never go. It is −1.5.

## Consequences
- Installed older apps follow the server's default too: they play in a private place by their own, older rules. No message and no protocol version changes.
- **Not proven:** all of this on real phones, in real light. The next match with the report switched on (`docs/phone-test.md`, part 3) replaces the guesses.
- To go back to a public place as the default: `DEFAULT_SETTINGS.place` in `shared/constants.ts`.
