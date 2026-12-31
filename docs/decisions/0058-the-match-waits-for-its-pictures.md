# ADR-0058: The match waits for its pictures, names stay clear of the HUD, the lobby is painted ahead
- Status: Accepted; seen in the preview and on a slow Android emulator, not on a phone
- Date: 2026-12-30
- Decided by: engineering, after a review of all pictures of the native app (#79, #74)
- Changes: ADR-0055 (how the weapon panel gets its pictures), ADR-0057 (how long the lobby's pictures live), ADR-0056 (removing a player)

## Context
The owner saw a FIRE button without a gun and no lobby. A look at every picture found more ways to get there: the HUD did not wait for the gun, the lobby began as names floating on black, a bolt was drawn for one or two
frames at 30 fps, and the name and health of a player 2 to 3 m away were hidden behind the match clock, on the web too.

## Decision
- **"Getting ready…" stays until the first weapon, the shots and the drones are loaded or have failed**, at most 4 s. Then the HUD appears and stays. A gun that is still loading after 0.6 s is a plain barrel (web too).
- **Pictures are decoded one at a time with a pause between them**, so that Home can be used meanwhile. The four side views of the weapon panel are PNG files in the app (`mobile/assets/hud`, made by `npm run hud-pictures`;
  a copy of 55 kB) instead of being converted at the start.
- **`FxEngine.setPanels()`: the HUD says where its panels are.** A nameplate that would be behind one moves beside the head, or below the panel when the head is behind it too, and stays there until there is clearly room.
- **A bolt starts at more than half of its way**, is thicker and lives 120 to 150 ms. It is drawn over the caption at the crosshair.
- **The caption at the crosshair steps aside for the player's own gun**, whose reach per weapon is a small table in `fx/gun.ts`. Rejected: above the crosshair (there is "Anna?" on low screens, and the damage numbers), and
  over the gun (it would hide where the bolt comes from).
- **Home paints the arena and the own character before the lobby opens**, the results those of the whole room. One set of pictures for the app; a match frees it. The stage fades in as one piece once everybody on it is
  painted; after 2.5 s it shows the names without figures. A source file is closed when its figure is painted; figures on the stage are never freed.
- **Drawing that fails is tried three more times, then the lobby goes on with plain figures.**
- **Removing a player takes a second tap** ("Tap again to remove", 4 s) in both lobbies: who was removed cannot come back into the room.

## Alternatives considered
- Moving the clock away from the middle: every other place is taken on small phones, and plates also meet the health and ping panels.
- No time limit for the pictures: a phone that cannot read them could never play.

## Consequences
- New pictures of a gun need new numbers in the table `REACH` of `fx/gun.ts`.
- A new panel at the top of the HUD has to be in `Hud.measurePanels()` and `topPanels()`.
- **Not proven:** the time all this takes on a phone, the longest pause of the JavaScript thread, and memory. Nothing was measured there.
