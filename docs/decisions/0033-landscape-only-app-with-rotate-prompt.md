# ADR-0033: Landscape-only app — Android lock, rotate prompt everywhere else
- Status: Accepted; the outfit scan may also be used upright since ADR-0038
- Date: 2026-12-19
- Decided by: owner (issue #52), implemented by engineering
- Changes: `client/public/manifest.webmanifest` (`orientation: landscape`), SPEC §7.2, §7.5, §7.6, §7.7 (new), §8;
  contracts in `client/src/types.ts` (`OrientationApi`, `AppContext.orientation`); `GameDebugState.inputBlocked`;
  `ButtonOptions.lockLandscape` (`ui/widgets.ts`); new `ui/orientation.ts`; landscape layouts in `ui/styles.css`
  and `ui/game.css`; E2E fixtures and viewports.

## Context
The app followed the phone's auto-rotation: every screen had a portrait layout and a partly working landscape one.
The owner wants the **whole app — Home, Lobby, Results, the outfit scan and the game — in landscape**, as a game held
sideways in both hands. The web platform cannot fully enforce that:
- `screen.orientation.lock()` works on Android Chrome only in fullscreen (or in an installed app), needs a user
  gesture for the fullscreen request, and rejects everywhere else.
- iOS Safari (tab and Home Screen app) has no orientation lock API at all, and with Portrait Orientation Lock on
  in Control Center the page stays portrait even when the phone is held sideways.
- The manifest's `orientation` is honoured by Android for the installed app (WebAPK), not by iOS.

## Decision
1. **Android, installed app:** `manifest.webmanifest` `orientation: "landscape"` (either landscape direction).
2. **Android, browser tab:** buttons that start something (Create / Join / Return, Practice, Scan, Ready, Start,
   Back to lobby, marked with `lockLandscape` → `data-lock-landscape`) ask, inside the tap, for
   `document.documentElement.requestFullscreen({ navigationUI: 'hide' })` and then `screen.orientation.lock('landscape')`
   (`landscapeLockPlan`: `'fullscreen-lock'` in a tab, `'lock'` when already fullscreen or installed, `'none'` on
   desktop, iOS, without the API or without fullscreen). A global capture-phase click listener in `main.ts` does it,
   so no screen needs to know; the room-code field's keyboard Go / Enter key (which joins without a tap on Join)
   asks the same way. Every refusal is ignored; the prompt below covers it.
3. **Everywhere else, and whenever the lock failed:** while a **phone or tablet** (`isHandheld`: iOS / iPadOS,
   Android, or a touch-only device without hover) shows a **portrait viewport** (height > width), a full-screen
   "Turn your phone sideways" prompt (`rotate-prompt`) covers the whole app — screens, sheets, toasts and the update
   banner. On iOS it adds "Still upright? Turn off Portrait Orientation Lock in Control Center." On Android, when a
   lock is possible, it offers **Play in landscape** (fullscreen + lock from that tap); a refused lock hides the
   button. Desktop browsers never show it, whatever the window shape; neither does a portrait window on a landscape
   screen (split screen, Slide Over), where turning the phone cannot help. A phone turned upright while typing (the
   soft keyboard makes the viewport wider than tall) still gets it: while a text field has focus, a screen type that
   went from landscape to portrait counts as portrait.
4. **No software rotation** (rotating the page 90° with CSS): it breaks touch coordinates, the camera / pose
   mapping, the motion-sensor frames of the practice drones and the system UI (keyboard, sheets).
5. **A portrait moment does not end anything.** The app under the prompt stays mounted: `#app` becomes `inert`
   (no taps, no focus; a focused field is blurred, closing the keyboard), the game releases a held trigger and
   ignores fire input (`AppContext.orientation.blocked`, debug `inputBlocked`), while the camera, detection, the
   match clock, the connection and the room session go on. Turning back continues where the player was. The outfit
   scan holds while the prompt shows (no samples from frames the player cannot see) and starts a fresh scan after.
6. **Landscape is the main layout.** Under `@media (orientation: landscape)` the shell screens use two columns
   (Home: hero + Practice / Scan | the create / join card; Lobby from 640 px: invite + your outfit + settings + tips |
   players, so the columns stay balanced as people join; one column: the players right after the invite; Results:
   banner | standings, actions in one row), sheets are centred and at most 640 px wide with their actions kept at
   the bottom of the panel, and short screens (≤ 500 px tall) get compact headers, buttons, banners and toasts. The
   in-game menu uses two columns on short screens, overlays scroll from their top instead of being cut off, the
   "ELIMINATED" title is sized by the height too, and the outfit scan's panel moves to the bottom-right corner
   (narrower below 720 px wide) so the framing guide and the person stay visible. The portrait rules stay for desktop windows.
   Checked at 568×320, 667×375, 740×360 and 844×390 (with the iPhone notch insets).

## Alternatives considered
- **Software rotation on iPhone** (rotate the app with a CSS transform while the viewport is portrait): rejected by
  the owner and for the reasons in decision 4.
- **Prompt only during a match:** the owner wants the whole app in landscape; a portrait lobby / Home would need a
  second set of layouts kept working.
- **Lock on any first tap (e.g. focusing the name field):** entering fullscreen while typing a name is surprising;
  the buttons that start something are natural moments, and the prompt has its own button.
- **Detecting phones by screen size or `pointer: coarse` alone:** touch laptops and small desktop windows would get
  the prompt; the user agent (iOS / Android) plus "touch only, no hover" is more reliable.

## Consequences
- iPhone players with Portrait Orientation Lock must switch it off to play; the prompt says how. Android players in
  a tab enter fullscreen when they start something (Back / the system gesture leaves fullscreen; the next start
  enters it again).
- Portrait layouts are no longer seen on phones; they remain for desktop browser windows and split screens.
- E2E tests run in landscape phone viewports with landscape camera fixtures (`solo_landscape`,
  `solo_red_landscape`, `duo_landscape`, `empty_room` — all 1280×720); `rotate.spec.ts` covers the prompt, the
  desktop exception, a portrait moment in a lobby, in practice (holding the automatic rifle's trigger), in a running
  online match and during the outfit scan, joining with the keyboard's Go key, and the smallest layout;
  `practice-drones.spec.ts` checks that the drones keep their room position across a portrait round trip.
- Real devices still need a check: Android Chrome's fullscreen + lock, iOS Safari / Home Screen app rotation with
  and without Portrait Orientation Lock, and the notch insets on a real iPhone.
