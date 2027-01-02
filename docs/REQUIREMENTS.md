# Requirements

## Requests from the product owner (verbatim, in order)
> create a multiplayer mobile shooting game with AR functionality where
> * players can see each other through camera
> * life of other players are on their head
> * gun shots should be animated on screen, on other players body
>
> game should be connected via common game room code; for reference https://lightwarsar.com/

> this game is a progressive web app for the first poc purpose

> how do I test it on my phone once done?

> db is required how would be store player info and connections — connections is a player can add other
> player as friend so next time they make a room they can directly invite them instead of sharing code or url

> every development logic and decisions must be documented so that when this project is picked up in another
> session or account it knows exactly where to begin

> now, every task should be created as the issue in github, pickedup from there as i use different claude
> account on the same project it should pick up from there

> new tasks to pick one by one
>
> we will be launching for ios and android so let's start building for the platforms as well now
>
> mobile apps should have focus on ui make it more subtle instead of flashy so much like current focus more on
> improving graphics and asset quality
>
> new features to make
>
> game will have bonus points target which will get them exclusive weapons for some duration or ability like shield
> or health

> (2027-01-01, #110, in short, not verbatim) a player in view who has no name and cannot be hit is not acceptable; a stranger who gets a name now and then can be tolerated

## Phase 1 — proof of concept (in progress)
| ID | Requirement | Implemented in |
|---|---|---|
| R1 | Players see each other through the phone camera (AR view) | `client/src/ar` (camera, pose detection, tracking), Game screen |
| R2 | Each opponent's health ("life") is shown above their head, with their name | `client/src/fx` nameplates; identity: `client/src/ar/IdentityResolver.ts`, `BestFit.ts` |
| R3 | Gunshots are animated on screen, on the opponent's body: tracers, impacts, scorch marks that stick to the body, damage numbers, kill burst | `client/src/fx` |
| R4 | Players join a match with a common room code (also link and QR code) | `server/RoomManager.ts`, Home / Lobby screens |
| R5 | Multiplayer with server-authoritative health, kills and match rules | `server/Room.ts` |
| R6 | Delivered as an installable PWA for Android Chrome and iOS Safari 16.4+ | `client/public/manifest.webmanifest`, `sw.js`, install UI |
| R7 | Testable on real phones (needs trusted HTTPS) | README "Testing on phones", `docs/deployment.md` |
| R13 | Bonus targets: each player gets private bonus targets; claiming one gives bonus points and, for a while, an exclusive weapon (Nova Cannon), a shield or health; a lobby toggle; the same rules in practice; a subtle visual style (issue #56, ADR-0034) | `shared/bonus.ts`, `server/Room.ts`; client: `client/src/game/bonusTarget.ts`, `GameController.ts`, `PracticeAuthority.ts`, `WeaponState.ts`, `Hud.ts`, `client/src/fx/bonus.ts`, Lobby / Results |
| R14 | The game is called "Light Ops"; App Store name "Light Ops: AR Laser Tag", app ID `com.lightops.app` on both platforms (issue #100, ADR-0045) | Every text players see; guard: `client/src/ui/appName.test.ts` |
| R15 | A player in view has a name and can be hit; a stranger who gets a name now and then is tolerable (issue #110, ADR-0060). Target: a scanned opponent 2 to 8 m away is named 90 % of the time in view, within 1 second. Steps 1 and 2 (person detector, ADR-0062) and the outfit part of step 3 (ADR-0061) of `docs/design/recognition.md` are built; the target is **not reached** yet (simulated: 82 % in good light, 51 % in bad light, with four strangers; four players 67 and 37 %). Players in multicolour clothes and open jackets are told apart, also from behind | `client/src/ar/personFinder.ts`, `BestFit.ts`, `outfit.ts`, `client/src/game/scanGuide.ts`, `lookAlikes.ts`, `client/src/game/whoButton.ts`, `recognitionReport.ts` |

## Phase 2 — accounts and social (proposed, `docs/design/accounts-friends-invites.md`)
| ID | Requirement |
|---|---|
| R8 | Persistent player profiles stored in a database |
| R9 | Players can add other players as friends ("connections") |
| R10 | The room creator can invite friends directly, without sharing a code or URL |

## Process
| ID | Requirement | Implemented in |
|---|---|---|
| R11 | Every development logic and decision is documented so a new session or account knows exactly where to begin | `CLAUDE.md`, `docs/` (ADR-0011) |
| R12 | Every task is a GitHub issue; sessions on any Claude account pick their work up from the issues | Issues on `akshsisodiya/neontag-ar`, `CLAUDE.md` → "Working from GitHub issues" (ADR-0016) |

## Reference
Light Wars AR (lightwarsar.com) is a phone-only AR laser-tag app. The site could not be fetched from the
development sandbox. Light Ops follows the written requirements above with its own design and assets; it
does not copy the reference app's name, art or look.
