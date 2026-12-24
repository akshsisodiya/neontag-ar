# Lobby redesign (#74): three directions

Status: **waiting for the owner to pick a direction** (2026-12-24). Nothing is built into the app. Colours, fonts and icons stay as in ADR-0035; only the
structure changes. Every current function has a place in all three.

| | Direction | Idea | Best at | Price |
|---|---|---|---|---|
| A | **Squad board** (recommended) | Fixed board of 8 places; the QR code fills the empty space and shrinks as people join; own duties and Start / Ready in one bar | Seeing at a glance who is ready and who still has to scan, also with 8 players and on small phones | On small phones the match length takes two taps |
| B | **Get ready** | Own steps on the left (scan, motion, match), players on the right | Telling a newcomer what to do next | Most work to build; 5 or more players in one team scroll on small phones |
| C | **Control rail** | Code, own duties and Start fixed on the left; tabs Players, Match, Invite | Least work to build | The rail takes a third of the width; QR code and most settings are behind a tab |

Pictures: `lobby-a.png`, `lobby-b.png`, `lobby-c.png` (844x390 and 568x320, host and guest, 2 and 8 players, teams, settings, invite).
In A and C the first tap on Ready or Start would explain motion access before the phone asks, if it was not decided yet (a small change to ADR-0044). B does the same.
