# ADR-0053: The app holds back the system's edge gestures while playing
- Status: Accepted
- Date: 2026-12-29
- Decided by: engineering (#79)

## Context
FIRE, the weapon panel and MENU are 10 to 14 dp from the side of the screen. The back gesture of Android starts there too. A thumb that holds FIRE and rolls inwards starts it: the system takes the
finger away, FIRE stops and the menu opens in the middle of a fight. On an iPhone a swipe near the bottom edge leaves the app.

## Decision
- **A small native module, `NeonTagEdges.protect(places)`**, on both platforms. The HUD calls it while nothing covers it, and gives everything back for the menu, for questions and on leaving.
- **Android 10 and newer:** `systemGestureExclusionRects` for the places of FIRE, weapon panel and MENU, out to the edge. Together they are at most 200 dp per side, which is what Android allows; a test checks it. Between
  them the back gesture still works.
- **iPhone:** the app's root view controller (`SceneDelegate.swift`) returns the bottom and side edges from `preferredScreenEdgesDeferringSystemGestures`. The first swipe only shows the bar, the second one leaves.
  The module tells it by a notification, so the app does not have to import the module's code.

## Alternatives considered
- Moving the buttons inwards: they would be harder to reach, and on small phones there is no room.
- Blocking the edges for the whole app: the back gesture is useful in every other screen.

## Consequences
- The bottom edge of Android belongs to the system: a swipe up there still leaves the app.
- `RootViewController` replaces React Native's own, which follows its `StatusBar` component. The status bar is always hidden; an app that wants to show it has to change this class.
- How often this happens and whether it feels right can only be seen on phones (`docs/phone-test.md`).
