# ADR-0045: The game is called Light Ops
- Status: Accepted
- Date: 2026-12-29
- Decided by: product owner (name, App Store entry, IDs); what keeps the old name by engineering (#100)

## Context
The game was called NeonTag AR. The owner chose a new name and created the App Store entry with it. A store ties an app to its ID for good, so
the ID had to be right before the first store release. The only native release so far is the Android APK v1.0.1 (`com.neontag.ar`), so few people
have to change apps now. Later it would be many.

## Decision
| What | Value |
|---|---|
| Name, also under the icon | Light Ops |
| Name in the App Store | Light Ops: AR Laser Tag |
| Descriptive line | Open World Laser Tag (title of the web page and small line on the home screens, above "The world is your arena.") |
| iOS bundle ID and Android application ID | `com.lightops.app` |
| APK file | `lightops-<version>.apk` |

**Everything a player can read says Light Ops.** A test keeps it that way (`client/src/ui/appName.test.ts`).

**These keep the old name on purpose:**

| What | Why |
|---|---|
| `localStorage` / `sessionStorage` keys `neontag.*`, native stores `neontag` | Settings, outfit scan and room rejoin would be lost |
| Cache names `neontag-*` and the clean-up of that prefix | Old caches would stay on phones, and the AR data would be downloaded again |
| `window.__neontag*`, history state, worker name, recording format | Tests, the running page and saved recordings use them; nobody sees them |
| `NEONTAG_*` variables and secrets, key file names, `neontag-release.json` | Set up on GitHub and part of the release contract; a rename could stop releases |
| Android namespace and Kotlin packages, Xcode project, native modules, registered component | Only developers see them; a rename is a big change without use |
| Render service, https://neontag-ar.onrender.com, `deploy/oci/` | The installed web app, its data, invite links and the native app are tied to the address |
| Repository, package names, `[neontag]` in logs | Links and tools use them |
| Old ADRs, history, briefs, mockups | They tell what was true then |

**Android: a separate app.** Android sees `com.lightops.app` as a new app beside v1.0.1. The first release after v1.0.1 tells people to install Light
Ops, then remove the old app. `publish.mjs` finds this out by comparing `package` with the newest release that was not taken
back, so it is said once, and again only if that first release is taken back.
The signing key, the check of the certificate and the version numbers go on unchanged.

**Web app: the same app.** Address and manifest `id` stay, so an installed app updates in place and its data stays.

## Alternatives considered
- **Keep `com.neontag.ar` on Android:** v1.0.1 would update in place, but the two platforms would have different IDs, and the old name would stay in a
  public place for good.
- **Rename everything:** players would lose data, or the code would need a migration, for names nobody sees.
- **Move the storage keys with a migration:** a risk for every installed app, and no gain for players.
- **A new server address now:** every installed web app would have to be installed again. Can still be done with an own domain.

## Consequences
- Who has v1.0.1 sets name, settings and outfit scan again, and has two apps until the old one is removed.
- The old app v1.0.1 gets no updates and cannot tell its users about the new one.
- The name under the icon of a web app that is already installed is up to the phone. It may stay "NeonTag" until the app is installed again.
- The server address in invite links still says neontag.
- `docs/screenshots/native-home.png` still shows the old name: it needs an emulator or a phone.

## Open point
**The name is not legally checked.** There was only a web search for similar names, for example Nerf "Laser Ops". That is not a trade mark check and
does not say that the name may be used. The owner decides whether to have it checked before the store release.
