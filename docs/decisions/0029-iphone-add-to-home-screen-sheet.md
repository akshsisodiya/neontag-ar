# ADR-0029: iPhone / iPad "Add to Home Screen" sheet chosen by browser, re-shown after a few days
- Status: Accepted
- Date: 2026-12-19
- Decided by: product owner (request, issue #45) + engineering (how)

## Context
iOS has no install prompt API: installing means Share → Add to Home Screen, which most players do not know. The
installed app runs full screen, keeps its own storage (not evicted like a Safari site's) and is where the update
prompt (ADR-0028) and the AR data cache (ADR-0027) work best. Until now Home showed a small note that disappeared
for good once dismissed. Many players open a shared link inside another app's browser (Instagram, Facebook,
Gmail, ...), which cannot add to the Home Screen at all; since iOS 16.4 Chrome, Edge and Firefox can, through
their share menu.

## Decision
- `iosInstallGuide(userAgent, maxTouchPoints)` (`client/src/ui/install.ts`, unit-tested) picks the method:
  - `safari`: Share → Add to Home Screen → Add;
  - `share-menu`: Chrome (`CriOS`), Edge (`EdgiOS`), Firefox (`FxiOS`), Opera on iOS 16.4+ (also when no iOS
    version can be read, e.g. an iPad in desktop mode: assume a current iOS);
  - `open-in-safari`: in-app browsers (known app tokens such as `FBAN`/`FBAV`, `Instagram`, `GSA/`, `TikTok`,
    `Snapchat`, `LinkedInApp`, or any web view without the `Safari/` token) and third-party browsers before 16.4;
    the sheet offers "Copy link".
- The sheet (`client/src/ui/installSheet.ts`) shows three numbered, icon-illustrated steps for that method first,
  then the app icon and why it helps (full screen, camera permission remembered, starts instantly; hidden when the
  viewport is at most 640 px tall), then the actions in normal flow (not a sticky bar), so the first screenful of a
  small iPhone shows the instructions. Text is static or set with `textContent`.
- The Safari steps describe the Share button by its icon, not its position ("the square with an arrow; don't see
  it? tap ••• first"), and say where Add to Home Screen hides (scroll, View More / Edit Actions): Safari's toolbar
  moves between layouts and orientations, iOS 26's default layout puts Share behind "•••", and Safari 26 reports an
  older iOS version, so the text cannot be chosen by version.
- Link previews inside other apps (SFSafariViewController in Gmail, Slack, X, Discord, ...) and some browsers send
  exactly Safari's user agent but have no Add to Home Screen: the Safari steps add "No Add to Home Screen? You are
  in an app's browser: open the page in Safari" and the sheet offers "Copy link" for this method too.
- It opens by itself on Home 1.2 s after Home appears, once per app start, when: iOS in a browser tab (not
  standalone / not installed), no `?room=` link is being joined, no room is joined or being resumed (so never
  during a match), no other sheet is open. Dismissing that sheet stores `{ dismissedAt, count }` in
  `localStorage['neontag.iosInstallPrompt']`; it opens by itself again after 3 days, at most 3 times (the old
  "hint dismissed" flag counts as one dismissal).
- Home keeps a permanent "Add to Home Screen" button on iOS browsers; it opens the same sheet.
- Android / desktop Chrome keep the `beforeinstallprompt` "Install app" button; nothing is shown in standalone.

## Alternatives considered
- **Keep the one-line hint**: easy to miss, no help for in-app browsers.
- **Show on every visit until installed**: nagging; players who cannot install (shared iPad, managed device)
  would see it forever.
- **Show over a room link**: the player came to join a game; the sheet waits for a later visit to Home.

## Consequences
- More iPhone players install, so they get persistent storage and full screen.
- User-agent sniffing can misclassify new in-app browsers; the Safari steps still apply in most of them, and both
  the Safari note and the `open-in-safari` text tell the player what to do when Add to Home Screen is missing.
- In a Safari tab the AR data does not download by itself (ADR-0027): the installed app has separate storage.
- Tests: `client/src/ui/install.test.ts` (method, iOS version, re-show rule, stored record), and
  `e2e/pwa-update.spec.ts` with an iPhone user agent (opens by itself, dismissed, Home entry, standalone, in-app).
