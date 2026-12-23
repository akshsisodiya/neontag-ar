# ADR-0038: The outfit scan works with the phone upright
- Status: Accepted
- Date: 2026-12-23
- Decided by: owner (issue #70, after trying the app on a phone), implemented by engineering
- Changes: refines ADR-0033 (landscape-only app); SPEC §7.4, §7.7; `OrientationGate.setUprightAllowed`,
  `ViewState.uprightAllowed`

## Context
ADR-0033 made the whole app landscape-only, the outfit scan included. A standing person fills an upright picture
and only a narrow strip of a sideways one, so the scan was harder to frame than it needs to be, and an upright phone
showed "Turn your phone sideways".

## Decision
1. **The scan screen works both ways.** No rotate prompt there, and scanning goes on while the phone turns. On a
   sideways phone the hint recommends upright. Every other screen keeps ADR-0033.
2. **Android lock.** While the scan is shown, main.ts calls `OrientationGate.setUprightAllowed(true)`. Where the app can
   lock the screen without a tap (installed, or a tab in fullscreen) it applies `lock('any')`, and `lock('landscape')`
   again when the scan closes. `unlock()` is not used: in the installed app it returns to the manifest's landscape.
3. **The Scan buttons no longer ask for fullscreen + landscape.** Leaving the scan does (Save, Cancel), since the next
   screen is landscape-only.

## Alternatives considered
- **Upright only:** propping a phone sideways is sometimes the only way to make it stand; both cost nothing extra.
- **A portrait layout for Home and Lobby too:** not asked for, and the owner wants the app in landscape.

## Consequences
- Android Chrome maps `lock('any')` to the user's auto-rotate setting. With auto-rotate off (portrait), the scan is upright
  only, however the phone is held; before this change it was sideways only.
- The rotate prompt appears 0.45 s late everywhere, so that it does not flash while Android turns the screen after a scan;
  input is blocked from the start as before. Toasts are drawn above it ("Outfit saved").
- On an iPhone, or when the lock is refused, a player who opens the scan sideways and turns the phone upright sees the
  rotate prompt after Save until the phone is sideways again.
- An outfit scanned upright is matched during a sideways match. The outfit is sampled relative to the body and the scan
  measures distances against the shorter side of the picture, so it does not depend on how the phone is held.
- Not yet verified on real phones: that `lock('any')` turns the screen in the installed Android app.
