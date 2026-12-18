# ADR-0001: Deliver the proof of concept as a PWA
- Status: Accepted
- Date: 2026-12-17
- Decided by: product owner ("this game is a progressive web app for the first poc purpose")

## Context
The product is a multiplayer AR shooting game for phones. The first version is a proof of concept: it must
reach testers quickly on both Android and iPhone and be easy to iterate on.

## Decision
Build a mobile web app that is installable as a Progressive Web App: camera via `getUserMedia`, on-device ML
in the browser, a web manifest, a service worker for offline app-shell caching, "Install app" on Android and
an "Add to Home Screen" hint on iOS.

## Alternatives considered
- Native iOS / Android apps (ARKit / ARCore): better tracking and depth, but two codebases, app-store review
  and distribution friction — too slow for a proof of concept.
- WebXR AR: not available in iOS Safari.
- A game engine export (Unity WebGL): large downloads and weak mobile-browser camera integration.

## Consequences
- Needs trusted HTTPS everywhere (camera, service worker, install) — affects local testing and deployment.
- No ARKit/ARCore: people are found by ML pose estimation on 2D video (no depth, no occlusion).
- Performance depends on the phone's browser; heavy work runs in a Web Worker.
- iOS specifics: push notifications only for Home Screen apps (iOS 16.4+); Safari and the installed app keep
  separate storage.
- Sharing is a link; updates ship instantly without app-store review.
