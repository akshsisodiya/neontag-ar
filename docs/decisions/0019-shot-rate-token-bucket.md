# ADR-0019: Per-shooter token bucket for the shot rate limit
- Status: Accepted
- Date: 2026-12-18
- Decided by: engineering

Supersedes the rate-check rule in SPEC §4.3 that used `SHOT_RATE_TOLERANCE` (ADR-0005's "fire-rate check
per weapon" stays; only how it is checked changes).

## Context
The server accepted a shot only if it arrived at least `fireIntervalMs * SHOT_RATE_TOLERANCE` (0.6) after the
shooter's previous accepted shot. That compares arrival times, but the client fires on its own clock: exactly
every `fireIntervalMs`, with a small catch-up when a frame is late (`WeaponState`). Mobile network jitter and
TCP bunching often deliver two shots much closer together than 0.6 × the interval. For the Pulse Rifle
(automatic, 110 ms) any gap under 66 ms dropped the shot silently: no damage, no feedback (finding GAME-3).
Practice mode (`PracticeAuthority`) copied the same rule.

## Decision
- Each shooter has a token bucket, `takeShotToken(bucket, weapon, now)` in `shared/rules.ts`. Its capacity is
  `SHOT_BURST` (3) shots of the weapon being fired. It refills with one shot per `fireIntervalMs` of that weapon.
- The bucket is stored in milliseconds of fire time, not in shots. It grows by 1 ms per ms. When a shot is
  checked, the bank is capped at `SHOT_BURST * fireIntervalMs` of the weapon being fired. An accepted shot
  costs one `fireIntervalMs`. For weapon `w` the bank holds `bank / fireIntervalMs(w)` tokens, so this is a
  token bucket for the current weapon that also works across weapon switches:
  - time banked with the slow Rail Lance is capped at `SHOT_BURST` shots when the fast rifle fires;
  - time banked with the rifle (at most 330 ms) is worth only 0.3 Rail Lance shots.
  So in any window of length T, the fire intervals of the accepted shots add up to at most
  T + `SHOT_BURST` × the longest fire interval used. With one weapon, that is at most T / `fireIntervalMs` +
  `SHOT_BURST` shots.
- The bucket is full when a player joins and is reset to full at every match start. Death and respawn do not
  change it: it refills while the player is dead (respawn takes at least 3 s), so there is nothing to abuse.
  A clock that goes backwards adds no tokens.
- Rejected shots are still dropped silently (no protocol change). The server and practice mode call the same
  function. `SHOT_RATE_TOLERANCE` and `minShotIntervalMs` are removed.
- The arrival-time jitter this absorbs is (`SHOT_BURST` − 1) × `fireIntervalMs`: 220 ms for the rifle (about
  190 ms after the client's frame catch-up of up to 30 ms), 560 ms for the Volt Pistol and 2.2 s for the Rail
  Lance. Unit tests feed nominal-rate fire with up to that much jitter (0–180 ms for the full client
  `WeaponState` schedule with weapon switches) through the bucket and require every shot to be accepted.

## Alternatives considered
- **Lower `SHOT_RATE_TOLERANCE`** (for example 0.3): still drops any shots that arrive bunched together (gap
  near 0). A low enough value also lets a modified client fire about 3× faster for as long as it likes.
- **Check the client's timestamps:** the client could send its fire time, but a modified client could fake
  it, so the server could not trust it. It would also need a protocol change.
- **A bucket counted in shots** (refill 1 token per `fireIntervalMs` of the current weapon, each shot costs 1):
  abusable. Bank 3 tokens with the rifle in 330 ms, then fire 3 Rail Lance shots, and repeat.
  Counting in milliseconds of fire time closes this.
- **A larger burst** (4–5): more jitter tolerance for the rifle (330–440 ms), but a modified client gets a
  bigger instant burst. 3 is the smallest burst that covers about 200 ms of jitter for the rifle. It is one
  constant (`SHOT_BURST`), easy to raise if rifle drops are still seen on real networks.

## Consequences
- Pulse Rifle shots that arrive bunched by up to about 200 ms are no longer lost. The tolerance is the
  peak-to-trough variation of the one-way delay over a whole continuous spray (at the nominal rate the bucket
  never refills): about 190 ms for the rifle after the client's catch-up. Larger variation, e.g. a TCP
  retransmit on a cellular link, still drops a shot silently: one per 110 ms beyond the tolerance.
  Raising `SHOT_BURST` to 4 would give the rifle about 300 ms, at the cost of a 4-shot instant burst.
- A modified client can fire `SHOT_BURST` shots at once after being idle (for example 3 Rail Lance shots).
  Its long-run rate is still capped at one shot per `fireIntervalMs`.
- Switching from the rifle straight to the Rail Lance needs a full 1.1 s of banked time. The client already
  waits `fireIntervalMs` of the new weapon after the last shot (and the 350 ms switch), so real players are
  not affected.
- Each player record keeps a two-number bucket. No per-shot allocation.

## Note (2026-12-19, ADR-0034)
Bonus weapons (the Nova Cannon) and bonus-target claims go through the same bucket: `takeShotToken` takes any
`AnyWeaponId` and uses `weaponDef(weapon).fireIntervalMs`. It is still one millisecond bank per shooter, so mixing
regular and bonus weapons cannot raise the rate. A bonus-weapon shot that the server refuses (not held, no
charges, out of time) is dropped before the bucket and costs no token.
