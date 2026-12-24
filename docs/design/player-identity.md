# Who is a player: a second signal besides clothing colours

Status: **accepted and built for the beta on 2026-12-24 (ADR-0044)**, without Test A by the owner's decision: a two-phone try looked good by eye, nothing was measured.
The text below is the proposal as it was written. Refines ADR-0004 and ADR-0036.
Fixed by the owner: it must work with **nothing worn**. Printed tags, bands and stickers are ruled out and not compared.

Every number is marked: **[S]** measured in a simulation, **[R]** measured on rendered people, **[Q]** from a source (link),
**[E]** estimate. **No phone and no real person has been tested yet.** Use the numbers to compare options, not to predict a match.

## In short

- Clothing colours can suggest a name. In a public place they must not decide it alone.
- **Recommended:** a name appears only when the person in the picture also **moves like that player's phone**. Each phone reports
  how it turns and tilts; the camera sees how each person turns and moves their hands. A stranger has no phone in the match that fits.
- In a simulated crowd (4 players, 20 strangers) this cuts the time strangers carry a name from 14 % to about 0.5 %. The price:
  players carry their name 29 % of the time in view instead of 58 % [S].
- It is not "never a stranger", and it stands or falls with one unproven point: do the hands seen by the camera really follow
  the phone? **First step: a recording page that answers this with three phones, before the game is changed.**
- Fallback if it fails: the game suggests "Anna?" and the player confirms with one tap.

## The problem

Two errors: (1) a stranger gets a name and is shot at (the worse one), (2) a player gets no name.

The outfit scan stores 56 colour values. That says "dark top, blue trousers", not who it is. ADR-0036 already uses this as strictly
as is useful: its simulation still labels 12 % of strangers and names players in 67 % of the body views [S]. A stricter limit only
trades one error for the other. On rendered people in changed light, a colour limit that lets 5 % of strangers through finds only
8 % of the players [R]. The information is not there, so better rules cannot find it.

One more gap: with one opponent, a person who is alone in view can get the name with no comparison at all (the "assume" rule,
SPEC §5.5). In a public place that person may be anybody.

## Options

Unless noted: 4 players and 20 strangers on 14 × 14 m, 2-minute matches, share of the time in view. The standard error of "player
named" is about 2 to 4 points.

| Option | Stranger named | Player named | Range | Players must | Web | Native | Cost | Privacy |
|---|---|---|---|---|---|---|---|---|
| Colours, today's rules | 14 % [S] | 58 % [S] | about 10 m [E] | scan | yes | yes | none | clothing colours |
| **Colours + phone movement and compass, limit 1.5** | **0.5 % [S]** | **29 % [S]** | about 10 m; weak at 15 m and from behind [S] | allow motion access, move the phone 2 s at the start | yes | yes, new sensor code | medium | movement of players' phones, relayed, not stored |
| The same, limit 1.0 | 1.1 % [S] | 38 % [S] | same | same | yes | yes | medium | same |
| Colours + tap to confirm (fallback) | 0.1 % [S], if 5 % of wrong suggestions are accepted [E] | 12 % of the time; 33 % of the shots at players count (today 70 %) [S] | same as colours | tap once per person, again after losing them | yes | yes | small | nothing new |
| All signals + learned appearance, strict limit | 0.2 % [S] | 39 % [S] | under 10 m with a licence-clean model [R] | full-turn scan | yes, 25 MB more, speed unknown | yes | large | appearance template, treat as biometric-like |
| The same, if the model separates real people 25 % / 50 % worse | 0.1 / 0.3 % [S] | 17 / 8 % [S] | | | | | | |
| Torch flash with each shot | under 1 % [E] | after 2-5 flashes [E] | about 10 m, front only [E] | accept a flashing light | partly | yes | medium | none; epilepsy and glare |
| Raise the phone to reload, on its own | under 0.1 % [S] | 3-7 % [S] | 10 m [S] | a gesture | yes | yes | medium | none |
| Shared AR map (every phone knows its place) | 1.5-10 % with a good map, 9-20 % with a drifted one [S, other scenes] | 77-94 % / 38-69 % [S] | 15 m | film the place first | **no** on iPhone | needs its own camera module | large | live position; pictures to a third party |
| Ultra-wideband, Bluetooth, Wi-Fi, GPS | UWB with direction 5-14 %; Bluetooth and GPS exclude almost nobody [S] | UWB 67-83 % [S] | about 9 m for UWB [Q1] | phones that have it | **no** | few pairs | large | position |
| Face recognition | not measured in play | 76 % at 3 m, 38 % at 6 m, clear front view, 1 % limit [R] | about 3 m | show the face | heavy | heavy | large | biometric data, also of bystanders |

Why the others are not first:
- **Learned appearance** has the best potential, but three things are open. The strong public research model was trained on photo
  sets whose terms do not allow, or do not clearly allow, commercial use. The licence-clean replacement was trained and tested on the
  same renderer: at the strict 1 % limit with 4 views it finds 17 % of players, the research model 62 % (background removed) [R]. And
  if it separates real people only 25 % worse, fewer players are named than with phone movement and plain colours. New tuning would
  recover part of this.
- **Radio and position** cannot include web players on iPhone.
- **Face recognition** needs the face, which the phone covers, and would process the faces of uninvolved people.
- **A server check of every hit** halves the shots at strangers on today's rules (32 % → 13 % of named shots) [S]. But it rests on
  the same unproven movement data: if that data does not fit, valid hits fall from 65 % to 17 % [S]. Once names already need the
  movement, it changes nothing. So it is left out.

## Recommended direction

**Colours suggest, the phone's movement confirms.**

1. Colours pick a candidate, with today's `IdentityResolver` rules.
2. The observer's phone compares the last seconds of the person's hands and shoulders with the turn and tilt reported by that
   player's phone, and the direction the body faces with that phone's compass.
3. Both give points for or against, added up as one evidence score. The name appears only from a limit upwards. No evidence means no
   name. A score of 1.0 / 1.5 means roughly: this fits the player's phone 3 / 4.5 times better than somebody else's movement.

If the movement data turns out useless, names disappear but strangers stay without a name (stranger 1.1 %, player 12 %, limit 1.0,
steps included) [S]. The method fails on the safe side.

What this gives and does not give, limits 1.0 / 1.5 [S]:

| Scene | Stranger named, today | Stranger named, new | Player named, new |
|---|---|---|---|
| 4 players, 20 strangers | 14 % | 1.1 / 0.5 % | 38 / 29 % |
| 8 players, 20 strangers | 23-27 % | 1.5 / 0.6 % | 28 / 22 % |
| 4 players, strangers in similar colours | 18-19 % | 1.6 / 0.7 % | 31 / 25 % |
| all strangers film with their phones | 14 % | 0.9 / 0.5 % | 38 / 30 % |
| half of the people often partly hidden | 15 % | 1.5 / 0.6 % | 29 / 22 % |
| players stand still | 14 % | 1.4 / 0.6 % | 42 / 26 % |

- Half of the players get their first name after 1.5 s in view, 80 % after 5.4 s (limit 1.5) [S]. Today: 0.4 s and 1.6 s.
- Named shots at strangers per phone and minute: today 6.2; 0.6 at limit 1.0, 0.3 at limit 1.5 [S]. The simulation fires whenever the
  crosshair is on somebody, which is more than people do.
- **Still not zero.** In 2 minutes, 4 of 10 phones named at least one stranger for a second or longer at limit 1.5 (today: all) [S].
- With cheap phones everywhere: stranger 1.4 %, player 28 % (limit 1.0, comparison that also used the steps; without them a few
  points fewer) [S].

### First small step: a recording page

A hidden page next to the existing vision test page (`client/dev/vision.html`), web only, no change to the game:

- One phone films. It saves body points with times, **no pictures**. Two or three other phones save their turn, tilt and compass.
- All use the server clock that the ping already estimates. A button saves a file; a script compares every person with every phone.
- The page also shows live, for each person, how well each phone fits. That lets us see on the first day whether the idea holds.

It decides whether anything else is built. The same recording also tests the compass and the speed on a cheap phone.

### Then

1. Movement data in web and native, names still by today's rules, fit only logged.
2. Confirmation switched on, as a room setting first.
3. Learned appearance only if test C passes. It would replace the colours as the source of candidates; the confirmation stays.

## Game rules

**When a person is a player.** All must hold:
- The colours give this player as candidate (3 readings in a row, clearly better than everybody else, as today).
- The movement and compass evidence for this player reaches the limit (start value 1.5, reset from the recordings).
- That player's phone sent movement data in the last 3 s.
- No name comes from being alone in view, or from the face alone, before the first confirmation.

**What is shown on everybody else.** Nothing on the person: no name, no health bar, no frame, no "?" and no hit effects. Shots at them are misses. The crosshair turns into a hollow ring when it is on a person without a name, so the player knows why the shot does not count.

**When a name is lost.**
- The person is out of view: after 1.5 s, as today. Coming back, both signals are needed again.
- Two people cross and overlap: half of the evidence is dropped, and the name goes if it falls under the limit.
- The movement clearly contradicts, or fits somebody else in view better.
- The outfit clearly contradicts on 4 full views, as today.
- No movement data for 3 s: no new name. An existing name stays only while that person is followed without a break.
- Standing still alone never removes a name. It is not a contradiction.

**Start of the match.** During the countdown everybody holds the phone up and tilts it for 2 s. In the simulation of this movement
over 80 % are recognised after 2 s when 1 % of views may be wrong [S]. It also measures the offset between the compasses.

**Players without movement data** (permission refused, sensor missing). They get no automatic name; the shooter confirms them by tap
(see Fallback). They must not get an exception: the variant that skipped the check for them named strangers 5.4 % of the time [S].

**Private place.** The host can choose "Only players here". Then today's colour rules apply and names come faster. Default: public.

**Late names.** A shot at a person who gets a name within 3 s could count afterwards. In the simulation this doubles the shots at
strangers (2.8 % → 5.7 % of named shots, combination with appearance) [S]. Off at first.

## What changes

**Protocol** (version 3, optional fields, older clients keep working)
- Client → server, while playing: `motion`, 4 messages per second, each with a server start time and about 3 samples of turn, tilt
  and compass as whole numbers. That is far below the limit of 40 messages per second.
- Server → opponents: one combined `motions` message, 4 per second. About 0.5-1 kB per second and player, so 28-56 kB per second
  for a room of 8 [E]. Relayed only, never stored or logged.
- `PlayerState.motion`: `ok` or `none`, shown in the lobby. New setting: public or private place.
- A phone with an older version cannot confirm. The lobby marks it and asks for the update.

**Scan.** Unchanged at first. Later, with learned appearance, one slow full turn, and a consent text.

**Tracker.** Keeps about 10 s of wrist and shoulder positions per person, relative to the body, so that movement of the observer's
own phone cancels out. Steps (up and down movement) are left out: they are weak, and a camera tilt of 0.1° already looks like 9 mm at 5 m.
The main tables were calculated without them. With them, players are named 2 to 5 points more often.

**Resolver.** `IdentityResolver` keeps its colour rules and adds a gate: `candidate` → `confirmed`. A new pure module compares the
movement curves and searches a time offset of ±100 ms (±200 ms on the web). One shared TypeScript file for both apps, with tests.
In the simulation this gate is as good as a completely new evidence model with colours (both name 40 % of players and about 1 % of strangers,
steps included), so no rewrite is needed [S].

**Web app.** `MotionSensor` already asks for permission and reads the orientation for the practice drones. It must also run in
matches and give the compass direction. On iPhone the question must come from a tap: put it on "Ready".

**Native app.** New sensor code in `neontag-native` for both platforms, with the same units and axes as the web. Native players cannot
shoot yet, but they are targets, so sending comes first and comparing later.

**People per picture.** The detector finds at most 4 people today. In a crowd the 4 nearest can all be strangers, and the simulation
assumes 8. Raising it costs speed; measure first.

## Real-world tests

Only adults who agreed, also as bystanders. No pictures or video are saved. Limits are fixed on one half of the recordings and
checked on the other half, with other people.

**Test A: recording page.** 3 players and at least 4 bystanders (walking, standing, filming, two in similar clothes). One iPhone on the
web, one cheap Android phone, one better one. Indoors and outdoors, 3-10 m, all sides, at least 40 minutes in total (about 2 hours to answer the bystander row, see `docs/motion-test.md`).

| Check | Go | Stop |
|---|---|---|
| Moving player, unbroken view: right phone found | ≥ 60 % after 4 s (seen from the front or the side) and ≥ 80 % after 8 s (all views) | < 40 % after 4 s |
| Bystander fits some phone, 4 s windows | ≤ 5 of 1000 | > 20 of 1000 |
| True player wrongly contradicted | ≤ 5 % of windows | > 10 % |
| Compass against body direction | typical error ≤ 30° | > 60°: leave the compass out and check the first two rows again |
| Detections with 4 people in view, cheap phone | ≥ 10 per second | < 6 per second |

5 of 1000 independent windows is needed to say "about 1 % or less" with 95 % confidence. Between Go and Stop: improve once, repeat once.

**Test B: in the game**, 4 players, at least 10 bystanders, 6 matches of 5 minutes, today's rules and the new rules in turn.
- Strangers named: at most 1 % of their time in view, and at most a tenth of today's value.
- Named shots at strangers: at most 2 per phone and match.
- Players named: at least 25 % of their time in view; half within 2 s and 80 % within 8 s.
- Another player's name: at most 1 %. Repeat with 8 players before 8-player public games are recommended.
- Players say it is fun. More "?" is a real cost that no number here covers.

**Test C: learned appearance**, only after B. At least 20 people, scan and play in different light. Go only with cleared rights, at
least 2 readings per second and person on the cheap phone, and at least 10 points more players named than in B at the same stranger rate.

## Fallback: "Anna?" and one tap

If test A says stop: colours suggest, the **player** confirms, because players know their friends by sight.
- The crosshair on a candidate shows "Anna?" quietly. The first press confirms and does not fire. Then the name and the bar appear.
- The confirmation stays with this person until they are lost or cross somebody. A wrong suggestion can be dismissed.
- No sensor, no new model, no protocol change, the same in web and native. It does not depend on movement or compass data.
- Simulated: strangers named 0.1 % of the time; 1-5 % of the named shots hit strangers (today 28-39 %); 23-33 % of the shots at players
  count (today 55-70 %) [S]. That 5 % of wrong suggestions are accepted is an estimate; at 15 %, 3-11 % of the named shots hit strangers.
- Cost: an extra press, often, because a person's view breaks every few seconds in a crowd. It is slower and less fun, but safe.
- Raising the phone to reload was tested as another fallback. It names only 3-7 % on its own and adds at most 2 points to the
  recommended direction, so it is dropped [S].

## Open questions for the owner

1. Is it acceptable that a player in a crowd has no name about 70 % of the time, if strangers are then almost never named?
2. Should every match start as "public place", with "Only players here" as the host's choice?
3. May people without a name show nothing at all, instead of today's "?"?
4. Is motion access a condition for public matches, or are players without it confirmed by tap?
5. Who can take part in test A (3 players, at least 4 adults as bystanders, one iPhone, one cheap Android phone)?
6. Is a stored description of a person's appearance acceptable later at all (consent, deleted after the match)? If not, learned appearance ends here.

## Where the numbers come from

- **Simulation [S].** Whole matches with walking, aiming, hidden and crossing people. "Today" is the real `IdentityResolver`,
  fed with outfit distances measured on rendered people. Movement comes from a model of hands, body and phone. Its noise, the compass
  error (8° after the start movement, 20° without), player behaviour and tracking errors are estimates. The matcher knows the same
  model that made the data, which is kind to it. Runs: 8 to 16 matches of 2 minutes per row, 3 with 8 players; those rows are the least certain.
- **Review runs.** The main result was repeated with other random seeds: today 14.2 % / 57.9 %, all signals with appearance at the
  normal limit 1.0 % / 55 % (first run 13.1 / 56 and 1.5 / 59).
- **Rendered people [R].** 111 openly licensed adult avatars, 2,886 pictures. Skin tones, headscarves, saris, wheelchairs and
  children were not tested.
- **Real walking data** (24 people, phone in the pocket, [open licence](https://github.com/mmalekzadeh/motion-sense))
  checked only the steps, which this proposal leaves out.
- **Published systems** with fixed cameras link people and phones correctly in [88 % of 1-3 s windows](https://github.com/bryanbocao/vitag)
  [Q], with Wi-Fi ranging included. Ours has a moving camera and no ranging, so expect less.
- **[Q1]** Apple: ultra-wideband works best
  [within 9 m, in portrait](https://developer.apple.com/documentation/nearbyinteraction/initiating-and-maintaining-a-session). We play in landscape.
- Flashing light: [no more than 3 flashes per second](https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html) [Q].

## After the decision

An ADR with the owner's choice, SPEC §5.4, §5.5, §7.3 and the protocol, and separate issues: recording page, movement messages, comparison
module, web, native, game rules, tests.
