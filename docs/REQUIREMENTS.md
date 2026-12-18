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

## Phase 1 — proof of concept (in progress)
| ID | Requirement | Implemented in |
|---|---|---|
| R1 | Players see each other through the phone camera (AR view) | `client/src/ar` (camera, pose detection, tracking), Game screen |
| R2 | Each opponent's health ("life") is shown above their head, with their name | `client/src/fx` nameplates; identity: `client/src/ar/IdentityResolver.ts` |
| R3 | Gunshots are animated on screen, on the opponent's body: tracers, impacts, scorch marks that stick to the body, damage numbers, kill burst | `client/src/fx` |
| R4 | Players join a match with a common room code (also link and QR code) | `server/RoomManager.ts`, Home / Lobby screens |
| R5 | Multiplayer with server-authoritative health, kills and match rules | `server/Room.ts` |
| R6 | Delivered as an installable PWA for Android Chrome and iOS Safari 16.4+ | `client/public/manifest.webmanifest`, `sw.js`, install UI |
| R7 | Testable on real phones (needs trusted HTTPS) | README "Testing on phones", `docs/deployment.md` |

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
development sandbox. NeonTag AR follows the written requirements above with its own design and assets; it
does not copy the reference app's name, art or look.
