# Design: accounts, friends and direct invites (phase 2)

- **Part 1, optional sign-in: decided (ADR-0059, #109), being built, switched off.** Endpoints and errors: SPEC §4.8. Types: `shared/account.ts`. Tables: `server/account/migrations.ts`.
- **Part 2, friends and invites: proposed** (ADR-0013). Open: D7 (push notifications).
- Requirements: R8 persistent player info, R9 friends, R10 invite friends directly (`docs/REQUIREMENTS.md`).

# Part 1: optional sign-in

## 1. Principles
- A guest sees no difference. Without a database and keys there is no button, no error and no slower start.
- A match never waits for the account, the database, Apple or Google. Rooms do not know accounts.
- Store the least: provider, subject id, saved name, saved character, times, sealed Apple token. No email, no real name, no address, no outfit scan.

## 2. What the official pages say
Read on 2027-01-01. Apple's pages could be opened. **Google's pages could not** (`developers.google.com` and `support.google.com` are not allowed in the build environment): what is said about Google comes from search results that quote those pages. Look at the
pages themselves before going live.

| Fact | Source | How sure |
|---|---|---|
| An app with Google sign-in must offer an equal login that collects only name and email, can hide the email and does not use the app's data for ads | App Review 4.8 | read |
| Without important account features people must be able to use the app without signing in; an app that creates accounts must offer deletion inside the app | App Review 5.1.1(v) | read |
| The same point says an app may not store social network tokens "off of the device". TN3194 tells apps with a server to store Apple's refresh token for revocation. We store only Apple's, only for that | 5.1.1(v), TN3194 | read; a reviewer could ask |
| Deletion may ask for a confirmation, must not go through support, and apps with Apple sign-in should call Apple's revoke endpoint. Opening the normal browser to sign in is "not appropriate" in iPhone apps | "Offering account deletion in your app" | read |
| If no token is there, still delete the account and point the person to Apple's settings. On the notice `consent-revoked` delete the account and its data | TN3194 | read |
| Authorize: `response_type=code`, scope may be left out, then `response_mode=query` is allowed; with a scope it must be `form_post`. Code valid 5 minutes, once. Cancel = `user_cancelled_authorize`. No PKCE parameters are listed | Sign in with Apple REST API | read |
| Redirect address: https, a domain name, no IP address, not localhost, no `#` | same | read |
| Client secret: ES256 JWT, `kid`, `iss` team, `sub` client id, `aud` `https://appleid.apple.com`, at most 6 months | "Creating a client secret" | read |
| Services ID for web and Android, tied to an App ID with the capability on. "You must have an existing app in the App Store that uses Sign in with Apple". Whether an app that is only in TestFlight is enough is **not clear** | "Configuring your environment" | read |
| Domains of a Services ID must be "registered and verified"; 10 addresses for a single person's team, 100 for an organisation. How they are verified today, and whether an sslip.io name passes: **not found** | same | read / open |
| Apple's button: white on dark, title "Sign in with / Sign up with / Continue with Apple", logo only from Apple's files and as high as the button, at least 140×30 pt, margin 1/10 of the height, not smaller than the other buttons, no scrolling to it. Title size 43% of the height | Human Interface Guidelines | read |
| `ASWebAuthenticationSession` gives the callback only to the app that started it, and shows a system question first | Apple, AuthenticationServices | read |
| Google refuses sign-in in embedded web views (`disallowed_useragent`); the system browser and Custom Tabs are fine | Google policies, search | search result |
| Google: a client per platform, no "web" client in a native app. Ours is used by our web server only | Google policies, search | search result; our reading |
| Google redirect address: https, no IP address, host under a public suffix, exact match | Google web server guide, search | search result |
| Domains must be ones we own or may use. For brand verification (name and logo on Google's page) the registrable domain of home page, privacy page and redirect address must be confirmed in Search Console | Google brand verification, search | search result |
| `openid`, email and profile need no scope review, no list of test users, and do not run out after 7 days in "Testing" | Google app audience help, search | search result |
| The guide says `openid` should come with `profile` or `email`. We send `openid` alone: **to be tried with a real client**. If Google refuses, add `profile`, do not read or store it, and say so on the privacy page | Google OpenID Connect guide, search | open |
| Endpoints, S256 in the discovery document, `iss` with or without `https://`, `sub` as the key for a person | Google OpenID Connect guide, search | search result |
| Google's button: dark `#131314`, line `#8E918F`, text `#E3E3E3`; light `#FFFFFF`, `#747775`, `#1F1F1F`; the coloured G unchanged | Google branding, search | search result; paddings not seen |
| `onrender.com` is on the Public Suffix List, `sslip.io` is not | the list's repository | read |
| What an installed web app on iPhone does when a sign-in leaves for another site and comes back | — | **nothing official found**; section 6 is built to cope |

**An own domain is needed before going live.** On `<ip>.sslip.io` the registrable domain is `sslip.io`, which is not ours: we cannot confirm it at Google, and the policy wants domains we own. Apple might accept it, but every sslip.io name also
shares "the same site" with ours. Buy the domain **before** the move to Oracle (`site_address` in the Terraform stack): a later change means installing the web app again, signing in again, and new addresses at Apple and Google.

## 3. Settings of the server
| Variable | Value | Secret |
|---|---|---|
| `DATABASE_URL` | `postgres://…` | yes |
| `AUTH_PUBLIC_ORIGIN` | `https://host`, no path. The only address where sign-in works | no |
| `AUTH_SECRET` | 32 random bytes as base64 or base64url (`openssl rand -base64 32`). Keep it when the server moves | yes |
| `AUTH_APPLE_SERVICES_ID` | the Services ID, client id of the flow | no |
| `AUTH_APPLE_APP_ID` | default `com.lightops.app`; also accepted as `aud` of Apple's notices | no |
| `AUTH_APPLE_TEAM_ID`, `AUTH_APPLE_KEY_ID` | 10 characters each | no |
| `AUTH_APPLE_PRIVATE_KEY` | text of the `.p8` file; real line breaks or `\n` | yes |
| `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` | from a client of type "Web application" | the second |

- Nothing set: off, without a word. Something set but incomplete or wrong: one warning per problem that names the variable and never shows its value; off, or only the complete provider.
- With `NEONTAG_TEST_HOOKS=1` only: `DATABASE_URL=memory:` (accounts in memory), `AUTH_TEST_PROVIDER_URL=http://127.0.0.1:<port>` (pretended Apple and Google: `<url>/apple/{authorize,token,keys,revoke}`,
  `<url>/google/{authorize,token,keys}`; the issuers stay the real names) and an `http://localhost` or `http://127.0.0.1` origin. Without the hook these are refused like any wrong value.
- Later `docker compose` on Oracle passes them from a root-only file; not part of this change (#41).

Addresses in use: Apple `https://appleid.apple.com/auth/{authorize,token,keys,revoke}`; Google `https://accounts.google.com/o/oauth2/v2/auth`, `https://oauth2.googleapis.com/token`, `https://www.googleapis.com/oauth2/v3/certs`.

## 4. The flow
```
web page / app                our server                                   Apple / Google
  GET /auth/start/apple ───────▶ state, nonce, (Google: PKCE) into a sealed cookie
                                 302 ──────────────────────────────────────▶ person signs in
                                 GET /auth/callback/apple?code&state ◀────── 302
                                 cookie opens, state equal, not older than 10 min
                                 POST token (code, client secret, redirect_uri) ─▶ id_token, (Apple) refresh_token
                                 check id_token; find or make the account
  web:  303 /?signin=ok + session cookie
  app:  com.lightops.app:/signin?code&state ─▶ app: POST /api/auth/exchange {code, verifier} ─▶ {token, account}
```
- **Start:** `redirect_uri` = `AUTH_PUBLIC_ORIGIN` + `callbackPath()`. Apple: `client_id, redirect_uri, response_type=code, response_mode=query, state, nonce`. Google: `client_id, redirect_uri, response_type=code, scope=openid, state, nonce,
  code_challenge, code_challenge_method=S256, prompt=select_account`.
- **Flow cookie** `__Host-lo_flow`: `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`. Content: provider, state, nonce, PKCE verifier, client, the app's challenge and state, time. One flow per browser: a second start replaces the first.
- **Sealing** (flow cookie, Apple token): AES-256-GCM, key = HKDF-SHA256(`AUTH_SECRET`, info = purpose), the purpose also as additional data, so one kind never opens as the other. Bytes: version `1`, 12 random bytes, 16 bytes tag, text.
- **ID token:** RS256 only; key by `kid` from the provider's list (cached 1 hour, asked again for an unknown `kid` at most once a minute); `iss`; `aud` equal to our client id; `exp` and `iat` with 5 minutes of tolerance; `nonce`; `sub` 1 to 255 characters.
- **Requests to providers:** 8 s, no redirects followed, answers up to 64 kB. Apple's client secret is made when needed, valid 5 minutes (`dsaEncoding: 'ieee-p1363'`).
- **Account:** `INSERT … ON CONFLICT (provider, subject) DO UPDATE`, newest Apple token wins, and orders in `apple_revocations` with the same subject hash are deleted (the person is back). Then the web session, or for apps the one-time code.
- **Web session:** a session the browser still had is deleted first.
- **One-time code:** in memory, by SHA-256, with account, challenge, client and time; 2 minutes; at most 10,000. Only people who have signed in get one, so it cannot be flooded. A restart loses it: the player taps again. No session cookie is set for an app.
- **Login CSRF:** the callback needs the cookie of this browser, and the app needs the `state` it made itself. Starting a flow from another site only leads to the person's own account.
- **Log:** never the query of `/auth/…` (also not in the general "HTTP … failed" line of `server/app.ts`), no tokens, codes, subject ids or names. "Account deleted `<id>`" is logged on purpose: after restoring a backup these have to be deleted again.

## 5. Sessions, limits, errors
- Token: 32 random bytes, base64url (43 characters); the database has SHA-256. Ends 180 days after the last use (written at most once a day), on signing out, on deleting; over 10 per account the least recently used goes. Expired rows are deleted at start and every 6 hours.
- Cookie `__Host-lo_session`: `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=15552000`, sent again when the end moves (browsers keep cookies 400 days at most).
- **Origin:** exact text comparison. The browser sends it because our requests use `fetch` in its default mode; with `mode: 'same-origin'` and our `Referrer-Policy: no-referrer` it would be `null`.
- **Limits** per client address (`resolveClientAddress`, IPv6 by /64; unknown = not limited, as in ADR-0046; its 20,000 addresses and clean-up too), generous because a mobile operator is one address. Own class in `server/account/limits.ts` on `TokenBucket`:

| What | At once, then per second | For the whole server |
|---|---|---|
| start | 60, then 1 | 300, then 20 |
| callback and exchange | 60, then 1 | 300, then 20 |
| `/api/account`, sign out | 240, then 4 | — |
| changes of one account (`PATCH`) | 30, then 0.5 | — |
| Apple's notices | — | 60, then 5 |

  The options are not limited: they cost nothing. More than 100 requests waiting for the database: 503 at once.

## 6. Clients
**Both** use `AccountStore` and the words of `accountText.ts`. `refresh()` runs when the game connection opens. No buttons until the server said `ready`; signed in and no answer: the account is still shown, with "cannot be reached". A signed-in
player who is offline plays as always; changes are marked and sent later. Name and character are saved only through `saveSettings`, so a room gets them as today. During a match nothing is shown.

**Web.** A quiet entry on Home's settings sheet ("Your account"), not on the way to a match. Buttons are links that change the page (`location.assign(signInStart(p, {client:'web'}))`), no pop-up. Before that, a typed room code is kept in
`sessionStorage` and put back. At start `?signin=` is read and removed from the address like `?room=`, then `signedIn(null)`, then the message. Not offered while in a room. `sw.js` leaves `/api/` and `/auth/` to the network: otherwise the saved start page
answers the callback.

**Installed web app on iPhone.** Its storage is separate from Safari's, so it has its own sign-in. Whether the trip to Apple stays in the app or opens over it is not documented: therefore the same window is used, and the app asks the server again
(`refresh()`) when it is shown again (`visibilitychange`, `pageshow`). If the cookie is missing on the way back, the page "Signing in was interrupted" has a button to the start. To be tried on an iPhone before going live.

**Phone apps.** New native module, same module package, no new dependency but `androidx.browser` (Custom Tabs):
```ts
// mobile/modules/neontag-native/src/specs/NativeNeonTagSignIn.ts
export interface Spec extends TurboModule {
  /** 32 random bytes as base64url, from the system's secure source. */
  randomKey(): string;
  /** base64url(SHA-256(ASCII text)), 43 characters. */
  challengeOf(verifier: string): string;
  /** iPhone: ASWebAuthenticationSession; resolves with the callback address, or null when the player closed it. Android: opens a Custom Tab (or the browser) and resolves
   *  with null at once; the answer comes through Linking. Rejects when nothing can be opened. */
  open(url: string, scheme: string): Promise<string | null>;
  /** Small secrets. iPhone: Keychain, this device only, after first unlock. Android: SharedPreferences, sealed with an AES key of the Android Keystore. Unreadable = null. */
  getSecret(key: string): string | null;
  setSecret(key: string, value: string): boolean;
  removeSecret(key: string): boolean;
}
```
- Steps: make `verifier` and `state`, store them as secret `neontag.signin` with server, provider and time (Android may end the app meanwhile), open `server + signInStart(…)`, take the answer with `parseAppCallback`, exchange, store
  `{ server, token }` as secret `neontag.account.token`, then `signedIn(account)`. `neontag.signin` is deleted after the answer, or when older than 15 minutes.
- Android: an intent filter for the scheme on `MainActivity` (it is `singleTask`); `Linking` events and `getInitialURL()`. Coming back without an answer: wait 2 s, then stop showing "Signing in…"; a late answer still counts.
- iPhone: **not** ephemeral, so Apple and Google already know the person; no entitlement and no `Info.plist` scheme needed. `ASWebAuthenticationSession` works in landscape; keep a strong reference and give it the window.
- The token is sent only to the server it came from; changing the server drops it. Only `https` servers, in debug builds also `http`. The Keychain outlives the app: a first start without any `neontag.*` storage clears both secrets.
- A 401 drops the token. Requests time out after 10 s (`AbortController`).

**Buttons.** Same size, Apple first, both visible without scrolling; white Apple button and light or dark Google button on our dark screens. Logos: only the official files, shipped with the app. Apple: the "Logo and Text" files of Apple's design resources or the
picture its button address makes. Google: `signin-assets.zip` of the branding page. Both hosts are closed in the build environment; the coloured G is also in Google's own `play-services-base` package (`googleg_standard_color_18`). **If an
official file cannot be had, leave a clearly named gap and say so. Never draw a logo.**

## 7. Database
- `pg`, at most 5 connections, 3 s to connect, 5 s per statement. Only parameters, never text put together.
- Starts beside the game server, not before it: connect, migrations under an advisory lock, then `ready`. No answer: `down`, next try after 1 s, doubling to 60 s. A query that fails for lack of a connection sets `down`; a check every 15 s sets `ready` again.
- `server/account/storage.ts` is the interface; `pgStorage.ts` for real, `memoryStorage.ts` for tests. One test file runs against both.
- **Backups (#41):** nightly `pg_dump`, kept 14 days at most, `AUTH_SECRET` somewhere else. After a restore delete again the accounts whose ids are in the log since then.
- The game container on Oracle has no internet and no database network today (`deploy/oci/compose.yaml`): #41 has to add both.

## 8. Deleting
1. In one transaction: delete the account (sessions go with it) and, with an Apple token, write an order into `apple_revocations`. 2. Ask Apple, at most 5 s. 200: delete the order, answer `done`. No answer or 5xx: `pending`. Token cannot be opened or Apple
refuses it (4xx): delete the order, `manual`. 3. Open orders are tried every 10 minutes, doubling to a day, dropped after 30 days with a warning. Google: `none`.

Apple's notices: `consent-revoked` and `account-deleted` delete the account with its token. An event older than the account is ignored: our own revocation also causes a notice, which may arrive after the person has signed in again. `event_time` is in seconds in
Apple's example; values above 10^12 are read as milliseconds. `events` may be an object or JSON text. Email events: 200, nothing done. Needs the address `<origin>/auth/apple/notify` in the App ID's settings.

## 9. Old and new versions together
| | Result |
|---|---|
| Old web app or old phone app, new server | nothing changes; no `/api` request |
| New app, old server | the options are the start page (HTML): no sign-in |
| New app, server with sign-in off (Render today) | one small request after connecting, no buttons |
| Service worker from before this change | would answer `/auth/…` with the saved start page. Only matters on an address where sign-in is switched on within days of this release; the Oracle address is new |
| Later version of the answers | `v` goes up, this app shows no buttons |

## 10. Who builds what
Contract files, **changed by nobody without telling the coordinator**: `shared/account.ts`, `server/account/migrations.ts`, `client/src/state/AccountStore.ts`, `client/src/ui/accountText.ts` and their tests, SPEC §4.8, ADR-0059, this file. Root docs
(`STATUS`, `HISTORY`): the coordinator, from the builders' reports.

| Builder | Files |
|---|---|
| **Server** | `server/**` (new: `server/account/{index,config,http,flow,providers,jwt,seal,sessions,limits,storage,pgStorage,memoryStorage,revocations}.ts`, `server/test/fakeProviders.ts`), `package.json`, `package-lock.json` (only `pg` and `@types/pg`), `docs/sign-in.md` (guide for the owner), `docs/deployment.md` |
| **Web** | the rest of `client/**` with `public/sw.js`, `public/privacy/`, `public/support/`; `vite.config.ts` (proxy `/api` and `/auth`), `e2e/**`, `playwright.config.ts` |
| **Mobile** | `mobile/**` with `src/logic/index.ts`, `PrivacyInfo.xcprivacy`; `scripts/testflight/**` (the list `COLLECTED`), `docs/testflight.md`, `docs/design/native-app.md`, `docs/phone-test.md` |

Seams: `createGameServer({ accounts })` takes `AccountService | null` (`handle(req, res, path): Promise<boolean>`, `close()`). `server/test/fakeProviders.ts` exports `startFakeProviders(opts?): Promise<{ url, close(), … }>`; its authorize page has the buttons
`data-testid="fake-continue"` and `fake-cancel` and a field `fake-subject`. Until it exists, web and mobile test against answers written by hand from `shared/account.ts`.

**Texts about privacy, the same facts everywhere:** signing in is optional; stored are the id Apple or Google gives for the person, callsign, character, times, for Apple a sealed token to end the connection; no email, no name of the person; deleted at once in the app,
from backups after 14 days at most; Apple or Google learn that the person signs in to Light Ops. As long as it is off: "not switched on yet". `PrivacyInfo` and store: **User ID**, linked, app functionality, no tracking; *Gameplay Content* becomes linked.

## 11. Tests
- **Server:** every row of SPEC §4.8 with every error; both providers through the pretended ones; state, nonce, issuer, audience, signature, age each wrong once; code used twice; wrong verifier; `Origin` missing, `null`, other; cookie and bearer together; cap of 10; two
  sign-ins of one person at once; deletion with Apple fine / silent / refusing; notices, also late ones; nothing set = today's server, byte for byte on the old paths; **a running match while the database goes away**. Against real PostgreSQL 16 when
  `TEST_DATABASE_URL` is set (programs in `/usr/lib/postgresql/16/bin`), and say in the report that it ran.
- **Web:** E2E with its own server on another port: sign in, out, cancel, second browser gets name and character, delete, server with sign-in off shows nothing.
- **Mobile:** Jest with the fake native module and the real server: whole way with the verifier, app ended meanwhile, foreign callback, other server, 401, off.
- Then a security review (#109).

## 12. Not proven until there are real keys
Google with `scope=openid` alone · Apple without scope and with `response_mode=query` · Apple's check of the domain, and a Services ID for an app that is only in TestFlight · the installed web app on iPhone · the jump back from Chrome on Android · the
system sheet on iPhone in landscape · a revocation at Apple and its notice · review by Apple with the web flow instead of the native sheet · TestFlight signing after the capability is switched on for the App ID (make a trial run).

# Part 2: friends and invites (proposed)
Only for signed-in players. `accounts.id` is the key; friends, blocks and push subscriptions refer to it with `ON DELETE CASCADE`, in new migrations. Needs a public **friend code** per account: 8 characters of the room-code alphabet, shown as `XXXX-XXXX`.
Invites need to know which account a socket belongs to. Then the WebSocket gets a check of its own (a one-time ticket from the HTTP side, or the cookie together with an `Origin` check); today it has none, on purpose.

## 13. Friends
- Mutual: request → accept / decline; either side can remove; block hides the other player and stops
  requests and invites both ways.
- Ways to add:
  1. **After playing together (main path):** "Add friend" next to each player in the lobby and results
     screens. Room snapshots include each player's public friend code so the client can show "Friend" /
     "Requested" / "Add friend" states.
  2. **Friend code / QR / link** on the profile screen: `https://<host>/?addfriend=XXXXXXXX` opens the app
     and asks for confirmation.
- No search by name (prevents strangers from finding people).
- Limits: e.g. 20 friend requests per hour per player, 100 pending outgoing requests, 500 friends.

## 14. Presence and invites
- Presence (in memory): account id → open sockets + current room code + phase. Friends see
  online / in lobby / in match / offline; changes are pushed to online friends (debounced).
- Invite flow (all in memory; invites expire after 10 minutes or when the room's match ends):
  1. In the lobby the host opens **Invite friends** (online friends first) and taps Invite.
  2. Server checks: accepted friendship, no block, room exists and is not full, invite rate limit.
  3. Delivery:
     - friend online → WebSocket message → banner "Alex invited you to a match — Join / Decline";
     - otherwise → Web Push to each of the friend's subscriptions (TTL 600 s, high urgency). The service
       worker shows the notification; tapping opens `/?room=CODE&invite=ID`. Dead subscriptions (HTTP 404 /
       410) are deleted.
  4. Join uses the normal join flow with the code; room limits and kicking still apply. The host sees
     accepted / declined / expired.
- Web Push needs a VAPID key pair (server secret, environment variable or OCI Vault) and the `web-push`
  library. Support: Android Chrome / Firefox and desktop browsers; iPhone and iPad only for Home Screen apps
  on iOS 16.4+, with permission requested from a user tap. Without push, offline friends fall back to
  "share the link".

## 15. Interfaces (sketch)
- HTTP: `GET /api/friends`, `POST /api/friends/requests`, `…/:id/accept`, `…/:id/decline`, `DELETE /api/friends/:id`, `POST` and `DELETE /api/blocks`, `POST` and `DELETE /api/push/subscriptions`. Rules of SPEC §4.8.
- WebSocket: `invite`, `invite_reply`; `presence`, `friend_request`, `friend_update`, `invite`, `invite_status`. `PlayerState` gains the friend code.
- The earlier table drafts (friendships, blocks, push subscriptions, match results) are in this file's history before 2027-01-01.

## 16. Order
1. Sign-in live (part 1, #41, #42). 2. D7. 3. Contracts for friends and invites, new ADR. 4. Server, clients, tests with several browsers.
