# ADR-0034: Private bonus targets, timed rewards and a score that ranks the match
- Status: Accepted (engineering defaults from issue #56; the owner may adjust the constants and the open questions
  recorded on #56)
- Date: 2026-12-19
- Decided by: engineering (owner request, issue #56)
- Changes: contracts in `shared/constants.ts` (`PROTOCOL_VERSION` 2, `MIN_PROTOCOL_VERSION`,
  `BONUS_PROTOCOL_VERSION`, `BonusWeaponId` / `AnyWeaponId` / `BONUS_WEAPONS`, `BONUS_*`, `KILL_POINTS`,
  `SHIELD_*`, `HEAL_FRACTION`, `REWARD_*`, `PRACTICE_BONUS_*`, `GameSettings.bonuses`), `shared/protocol.ts`
  (`ShieldState`, `SpecialWeaponState`, `PlayerState.protocol / bonusPoints / bonusClaims / shield / special`,
  `RoomSnapshot.teamPoints`, `Standing.bonusPoints / bonusClaims / score`, `MatchResults.bonuses / teamPoints`,
  `shot.bonus`, `ShotHit.shielded / shield`, `Reward`, `bonus_spawn`, `bonus_end`, `bonus_claimed`,
  `reward_end`), `shared/rules.ts` (`isBonusWeaponId`, `isAnyWeaponId`, `weaponDef`, `playerScore`,
  `limitReached`, `teamPointTotals`; `computeDamage`, `takeShotToken`, `rankStandings`, `computeResults` over the
  new types), new `shared/bonus.ts`; `server/Room.ts`, `server/validate.ts`, `server/RoomManager.ts`,
  `server/config.ts` (`NEONTAG_TEST_HOOKS`); SPEC §1, §4. Client (same issue): `client/src/types.ts`
  (`GameAuthority.sendShot(…, bonus?)` / `bonus()` / `onBonus()`, `RoomStoreApi.myBonus` / `onBonus`, `ActiveBonus`,
  `BonusMessage`, `BonusVisual`, `HudRenderState.bonus / shield / reducedMotion`, `TargetLabel.shield / special`,
  `ScreenPointer.kind / progress`, `CrosshairState 'bonus'`, `FxEngineApi.shieldHit / shieldTaken / bonusClaimed`,
  `confirmHit(…, shielded)`, new `SfxName`s and `HapticPattern`s), `RoomStore`, `PracticeAuthority`, `WeaponState`,
  new `game/bonusTarget.ts` and `fx/bonus.ts`, `GameController`, `Hud`, `targeting.ts`, nameplates, crosshair,
  gun, screen effects, Lobby / Results / Home; SPEC §6, §7, §8.
- See also: ADR-0005 (hit authority), ADR-0019 (shot token bucket), ADR-0031 (practice drones, world-locked).

## Context
The owner asked for **bonus targets that grant exclusive weapons for some time, or an ability such as a shield or
health** (issue #56). Constraints:
- Phones share no AR frame: there is no common world coordinate system, so a target that everybody sees at the
  same physical place is impossible. A target can only be private to one phone.
- ADR-0005 trusts the shooter's device for what it hit; the server checks everything it can check (ownership,
  time, rate, state). ADR-0019 already rate-limits shots with a token bucket in milliseconds of fire time.
- Store apps for iOS and Android are coming. Installed PWAs already apply updates only after a tap, and store
  apps will lag behind for weeks: old clients must keep working against a newer server.
- The kill limit ends a match when one player reaches N kills. If bonus points count towards the ranking, the
  player who reaches N kills could still lose (9 kills + 5 bonuses > 10 kills).

## Decision
1. **Private, server-scheduled targets.** Each bonus-capable player (protocol >= 2, connected, alive, match
   `playing`, `settings.bonuses`) has at most one active target. Life `BONUS_LIFETIME_MS` (10 s). The first one
   comes U(20 s, 35 s) after the player became eligible (staggered per player); the next one U(30 s, 45 s) after
   the previous ended (claim / expiry / withdrawal), multiplied by a crowd factor (+5 % per connected player above
   2, at most x1.3) and a mild, disclosed catch-up (leader x1.15 ... last x0.85). None in the last 12 s of the
   match. The schedule is relative to eligibility: a mid-match joiner and a player whose protocol changed use the
   'next' delay; a respawn gates the next spawn by 2 s, a resume by 5 s (camera restart). `bonus_spawn` goes to the
   owner only. A resume with a protocol below 2 also takes the player's shield and bonus weapon (that client can
   neither show nor use them).
2. **A claim is a field of `shot`** (`bonus: id`, with `hit: null`), so it inherits the ADR-0019 bucket. The
   server accepts it in [spawn + 300 ms, expiresAt + 300 ms] (`claimCheck`); the client waits until spawn + 450 ms
   (clock-offset margin). 'too_early' and 'unknown' claims are dropped silently (the target stays claimable); a
   claim after the grace ends the target as 'expired'. `bonus_end` is sent only for terminal states (expired,
   withdrawn, match_end).
3. **The reward is rolled at claim time** with context weights (`rewardWeights`): weapon 40 x (0.75 + 0.5 x
   standing), halved while held; shield 30, halved while held; heal 0 at >= 90 % health, 60 at <= 40 %, else 30.
4. **Rewards.** Nova Cannon (`BONUS_WEAPONS.nova`: 100 / 70 / 45 damage, 600 ms, 6 charges, no reload, 15 s); a
   shield of 50 % max health for 10 s that absorbs damage before health, checked after spawn protection; a heal
   of +40 % max health. The bonus weapon is validated by the server (held, charges left, before `until` + 300 ms)
   before the rate check, so a forged nova shot costs no token, and it shares the shot bucket (ADR-0019 holds:
   the bank is in milliseconds, mixing weapons cannot raise the rate). Death takes every reward and withdraws the
   active target without a `reward_end` (clients clear them on `hit.killed`); a refresh replaces the reward.
5. **Score = 100 x kills + 25 x claims** ranks the standings (`rankStandings`: score, deaths, hits, name, id).
   With bonuses on, the kill limit becomes a **score limit of killLimit x 100** (per player in FFA, team points
   in teams), so the finisher always wins and a claim can end the match. The wire keeps `EndReason`
   'kill_limit'. Teams: team points (100 x team kills + members' bonus points) are live in
   `RoomSnapshot.teamPoints` and decide the winner. With bonuses off, everything is exactly as before.
6. **Protocol 2, `MIN_PROTOCOL_VERSION` 1.** Every addition is optional or additive. The server records each
   connection's protocol (`PlayerState.protocol`). v1 players get no targets and no bonus / reward messages; a
   nova shot reaches them relayed as `legacyAs` ('rail', a second `sink.send`); after a claim they get a
   (throttled) snapshot with the new score. `MIN_PROTOCOL_VERSION` is raised by hand, with an ADR.
7. **Lobby toggle** `settings.bonuses` (host, default on). A room created by a protocol-1 client starts with bonuses
   **off**: its lobby has no toggle and shows kill-based rules, so the rules everyone plays by match what the host
   sees. (A v1 player who becomes host later keeps the setting the previous host chose; they cannot change it.)
8. **Practice** uses the same pure rules (`shared/bonus.ts`) with faster timing (6 s first, 15–22 s), rewards
   weapon / shield only; nothing in practice damages the player, so the shield is given once (second claim) as a
   labelled preview of the match reward and later claims give the weapon.
9. **Targeting rule (client):** a person always wins over the bonus target under the crosshair.
10. **Visual language (client):** a subtle gold crystal recognised by shape, baked sprites at the canvas resolution
    (about 3.9 MB at DPR 2, 1 MB at DPR 1; see the client notes), every HUD element in existing panels,
    reduced-motion variants.
11. **Test hooks** `BONUS_FIRST_MS`, `BONUS_INTERVAL_MS` (clamped 500–60 000 ms) and `BONUS_FORCE_REWARD` (one
    kind, or a comma-separated list cycled per player claim) are honoured only with `NEONTAG_TEST_HOOKS=1`, which
    logs a warning at startup and is never set in production.
12. **Screen mode is claimable:** without motion sensors (front camera, iOS permission denied, desktop, no gyro)
    the crosshair cannot move over the picture, so the target comes to it: an eased figure-eight through the screen
    centre that passes under the crosshair 1.2–3.5 s after it appears and again about 5 s later. Claiming there is a
    timing skill rather than an aiming one; people still always win the aim.

## Alternatives considered
- **A shared world target:** impossible without a shared AR frame.
- **A separate claim message:** would need its own rate limit; the shot path already has one.
- **Revealing the reward at spawn:** players would ignore some targets; a roll at claim time also lets the weights
  follow the current health / standing.
- **A full-invulnerability shield:** a few seconds of immunity is frustrating for the shooter and hard to read.
- **Bonus points as a tie-breaker only:** claims would barely matter.
- **Keeping the kill limit with score ranking:** the player who ends the match can lose.
- **A hard protocol bump:** strands installed PWAs and store apps that have not updated.
- **Strong or hidden catch-up:** strong feels unfair, hidden feels like cheating once discovered.
- **Kill-feed rows for claims; 512 px x 8-frame sprites:** too loud for the subtle HUD; too much memory on 2–3 GB
  phones. 256 px square sprites for every screen (the first build) were upscaled 2–3x on DPR-2 phones (blurry):
  replaced by sprites baked at the canvas DPR, cropped to the crystal, with 4 instead of 6 frames.
- **Screen mode: a fixed spot away from the centre with a small drift** (the first build): never reachable by the
  fixed crosshair (0 of 500 simulated spawns), so players without sensors could never claim. **Tap the crystal to
  claim** was considered; it would add a second input model only for this case.

## Consequences
- The ranking and the match limit change only when bonuses are on; bonuses-off rooms behave as before.
- A modified client can auto-claim its own targets (an aimbot-class cheat, accepted by ADR-0005). The gain is
  bounded: about 25 points and one reward per ~40 s. It cannot claim foreign, fake, stale or duplicate targets,
  claim outside the window, while dead or outside 'playing', faster than the bucket, fire the nova without a
  pickup or beyond its charges / time, or get faster targets by rejoining or reconnecting.
- Mixed v1 / v2 rooms are unfair to v1 players (no targets, rankings by a score they cannot see); the lobby tags
  them. Rooms created by v1 clients default to bonuses off, so a v1 host never sees kill rules while score rules
  apply. A nova shot costs two sends while a v1 player is in the room.
- Online play now uses the motion sensor for world-locked targets; iOS asks for the permission at Ready / Start.
- The constants (lifetime, intervals, crowd factor, nova damage, shield 50 %, heal 40 %, 25 points, 300 / 450 ms
  claim gates) need tuning after playtests on real phones and mobile data.

## Client notes (implementation, same date)
- The bonus target's state lives in the store (`myBonus`) / practice authority and the game follows it every frame,
  so a screen mounted later (resume, countdown → game, back from Calibrate) shows a live target; an ended id is never
  shown again even if the authority still lists it for its 300 ms grace.
- Screen mode keeps the target inside a play band (x 12–88 %, y 20–74 %) so it never sits under the HUD panels, and
  eases it away from people's boxes; the person-first aim rule is the guarantee, the repulsion only keeps it visible.
- The Nova Cannon reuses the lance geometry in a gold finish (baked on first use) rather than a fourth gun model.
- The bonus weapon of a remounted game screen comes from the snapshot (`me.special`, once per `until`), so a reload
  or resume within the grace keeps the nova with the server's charges; shield and heal live on the server anyway.
- Online the camera pose is updated every frame while bonuses are on, and the target is placed by the frame, never
  from the `bonus_spawn` handler, so it spawns 20–60° beside the current heading (not the heading of the last
  bonus). After three unanswered claims the target fizzles locally instead of keeping a gold lock.
- Sprites: the crystal (4 + 1 frames) is baked for a 140 CSS px hull at the canvas DPR (≤ 2) and cropped to
  1.15 × 1.55 hull widths (322 × 434 px at DPR 2); the hex shell at 256 CSS px × DPR with its line widths scaled.
- Practice shows the shield as "◇ 10s" in the stats row (it has no HP panel); practice never rolls heals. The
  "matches also drop heals" tip line and an in-game motion chip for online play are not built (the lobby asks for
  the motion permission instead).
