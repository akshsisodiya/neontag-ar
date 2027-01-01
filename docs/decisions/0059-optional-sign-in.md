# ADR-0059: Optional sign-in with Apple and Google, run by our own server
- Status: Accepted; built switched off until the Oracle server has a database, keys and a domain of its own
- Date: 2027-01-01
- Decided by: product owner (what, #28, #29, #31); engineering (how, #109)
- Supersedes: the identity part of ADR-0013 (automatic guest accounts). Friends and invites stay proposed there.

## Context
Players want their name and character on their next phone. Nobody has to sign in to play. The server had no database, and it runs on Render's free
plan, which has none that lasts. The design, all numbers and the work split: `docs/design/accounts-friends-invites.md`; endpoints: SPEC §4.8.

## Decision
**Product owner**
- Signing in is **optional**. Guests play exactly as before and have no account on the server.
- Two buttons, **Apple and Google**. No passwords, no email.
- Accounts live in **PostgreSQL on the future Oracle server** (`deploy/oci`). No accounts on Render. Until then the feature is built, tested and **off**.
- First version: sign in, sign out, name and lobby character saved across phones, delete the account. No friends, match history, outfit scans or email.

**Engineering**
1. **Our server runs the authorization-code flow for web, Android and iPhone.** No script of Apple or Google runs in our pages or apps. `state`, `nonce`, PKCE at Google (Apple's pages list no PKCE
   parameters), ID token checked with `node:crypto`. The only new server package is `pg`.
2. **We ask for nothing but who it is:** Google `scope=openid`, Apple no scope. Without a scope Apple may answer with a normal GET (`response_mode=query`), so the cookie of the flow can be
   `SameSite=Lax`. Stored: provider, subject id, saved name, saved character, times, and Apple's refresh token (point 7). An email in an ID token is not read.
3. **The state of a flow is a sealed cookie** (`__Host-lo_flow`, AES-256-GCM, 10 minutes), not server memory: it survives a restart, cannot be filled up, and ties the answer to the browser that asked.
4. **Web session:** 32 random bytes in `__Host-lo_session` (`HttpOnly; Secure; SameSite=Lax`); the database has only the SHA-256. 180 days after the last use, at most 10 per account.
   Every request that changes something needs our exact `Origin`. This is what protects against other sites, not SameSite: on sslip.io every other name counts as the same site. `__Host-` also stops those names from
   planting a cookie.
5. **Phone apps** open the same flow in `ASWebAuthenticationSession` (iPhone) or a Custom Tab (Android) and get back `com.lightops.app:/signin?code=…&state=…`. The code works once, for 2 minutes, and only
   with the verifier that never left the app. It is exchanged for a bearer token, kept in the Keychain or sealed with a key of the Android Keystore.
6. **No native Sign in with Apple on iPhone for now.** It is the nicer sheet (Face ID at once). But it needs an entitlement, and the TestFlight workflow signs an archive that was built unsigned (ADR-0047): the entitlement would
   have to be put in at that step, which nobody has tried. It also brings a second client id for tokens and their revocation. Guideline 4.8 asks for an equal private sign-in, not for the native sheet. Apple's ID for a person belongs to the developer team,
   so it can be added later without losing accounts (from general knowledge, not from a page read now).
7. **Deleting** removes the account at once, then tells Apple to withdraw the access. Apple needs a token for that, so the refresh token is kept, sealed with a key from `AUTH_SECRET`, and used for nothing else. If Apple does not
   answer, an order without the account (sealed token, keyed hash of the subject) is retried for at most 30 days. Google gives us no lasting token; the app says where to end the connection.
   Apple's notices "consent revoked" and "account deleted" delete the account too, as Apple's TN3194 asks.
8. **One account per button.** No linking in the first version: without emails nothing could be suggested, and merging needs rules for which name wins. The app shows which button was used.
9. **Rooms do not know accounts.** The app copies name and character into its local settings and sends them like a guest. No protocol change; the server believes no more than today; two equal names get a number as before
   (ADR-0056). If the database stops, matches go on.
10. **`GET /api/auth/options` decides what is shown.** It says `off`, `down` or `ready` with the working buttons. Clients ask when the game connection is open, so a sleeping server is not waked twice. An older server answers with
    its start page, which counts as "no sign-in". On iPhone Google is never shown without Apple. `/healthz` stays as it is: a broken database must not restart the game server.
11. **A wrong or missing setting turns sign-in off and never stops the game server**, as for `TRUST_PROXY` (ADR-0046).
12. **Going live needs a domain of our own.** Google's rules want domains that we own, and check the registrable domain. `sslip.io` belongs to somebody else. The domain should exist before the move to Oracle, because installed
    web apps, cookies and the addresses registered at Apple and Google are all tied to it.

## Alternatives considered
- **Apple's and Google's sign-in scripts or SDKs:** third-party code in our pages and apps, three flows instead of one.
- **Native Google sign-in on Android (Credential Manager):** nicer, but one more client, Play services and a tie to the signing key. Google says not to use a *web* client for a native app; here the client is our web server,
  and the app only sees our own code.
- **A login service (Auth0, Firebase, Supabase):** one more company that sees the players.
- **JSON Web Tokens as sessions:** cannot be ended without a table, so there is no gain over a table.
- **Flow state in memory or in the database:** anybody can start flows without signing in.
- **Ask for Apple's sign-in again when deleting, and store no token:** the least data, but deletion would depend on a second trip to Apple, and TN3194 expects stored tokens.
- **App Links / Universal Links instead of a custom scheme:** another app could not register for the answer, but they tie the app to one domain and one signing key. The verifier makes a stolen code useless. What stays possible: a malicious
  app starts a sign-in of its own with our name on the page. It would get a callsign and a character.
- **Name taken from the account by the server at `join`:** rooms would need the database, and a guest may type any name anyway.

## Consequences
- New secrets for the owner: a database password, `AUTH_SECRET`, a Sign in with Apple key, a Google client secret. Losing `AUTH_SECRET` ends no session, but Apple can then not be told about deletions.
- The game container on Oracle has no way to the internet today (`backend` network, `internal: true`). It needs one to reach Apple and Google, and one to the database (#41).
- Backups contain accounts. After a restore, accounts deleted since then have to be deleted again (ids are in the log). Backups are kept 14 days at most.
- The privacy page, `PrivacyInfo.xcprivacy`, the store answers and the review notes change.
- Proven only with pretended providers until real keys exist. List of what to try first: design, "Not proven".
