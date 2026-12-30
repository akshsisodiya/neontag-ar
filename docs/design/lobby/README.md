# Lobby redesign (#74): three directions

Status: **decided and built: the squad stage at the end of this page** (2026-12-30, ADR-0056, web app). The three directions below are kept for the record.
Colours, fonts and icons stay as in ADR-0035; only the structure changes. Every function has a place in all three.

| | Direction | Idea | Best at | Price |
|---|---|---|---|---|
| A | **Squad board** (recommended) | Fixed board of 8 places; the QR code fills the empty space and shrinks as people join; own duties and Start / Ready in one bar | Seeing at a glance who is ready and who still has to scan, also with 8 players and on small phones | On small phones the match length takes two taps |
| B | **Get ready** | Own steps on the left (scan, motion, match), players on the right | Telling a newcomer what to do next | Most work to build; 5 or more players in one team scroll on small phones |
| C | **Control rail** | Code, own duties and Start fixed on the left; tabs Players, Match, Invite | Least work to build | The rail takes a third of the width; QR code and most settings are behind a tab |

Pictures: `lobby-a.png`, `lobby-b.png`, `lobby-c.png` (844x390 and 568x320, host and guest, 2 and 8 players, teams, settings, invite).
In A and C the first tap on Ready or Start would explain motion access before the phone asks, if it was not decided yet (a small change to ADR-0044). B does the same.

## Bobblehead players (owner's wish, 2026-12-24)
Every player is a bobblehead character: head larger than the body, so the face is easy to tell apart. Drawn on layout A in two styles, both original work:
`bobblehead-p3d.png` (3D toy figures, recommended) and `bobblehead-flat.png` (flat cartoons).
- Before the scan: a plain grey figure without a face. After it: the full character, its top in the scanned colour; the player can pick another look.
- Ready: smile and thumbs up. Offline: grey. The words stay beside every picture.
- No photo is used or sent. The chosen look has to be sent to the room: one optional number in the protocol.

## Squad stage (owner's wish, 2026-12-24): approved, built 2026-12-30
No boxes: all players stand together in the middle on one arena floor, you in front (`stage-1.png`, `stage-2.png`). Replaces the board of layout A; its top bar,
bottom bar and sheets stay. With 1 to 4 players the QR code stands at the right, from 5 players on it moves to the invite sheet. Teams stand as two groups.
Labels above the heads carry the state in words. About 450 kB of pictures for all ten looks; a phone loads only the looks in the room.
