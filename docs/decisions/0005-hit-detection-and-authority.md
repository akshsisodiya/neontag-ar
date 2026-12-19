# ADR-0005: Shooter's phone detects hits; server is authoritative for damage and rules
- Status: Accepted (the fire-rate check is a token bucket since ADR-0019)
- Date: 2026-12-17
- Decided by: engineering

## Context
Only the shooter's phone sees the target, so the server cannot check visually whether a shot landed.

## Decision
- The shooter's client hit-tests the crosshair against screen-space body shapes of the identified person
  (head circle, torso quad, limb capsules — SPEC §5.7) and sends a shot claim: target, zone, and the hit point
  as a body-relative anchor (origin at the shoulder midpoint, unit = shoulder width).
- The server decides everything else (SPEC §4.3): fire-rate check per weapon, shooter alive, target valid /
  alive / connected / not protected / not a team-mate, damage from the weapon table, health, kills, respawns,
  team scores, match end. It broadcasts a shot event with the damage and anchor so every phone animates the
  impact at the same spot on the body.
- Firing effects play locally at once; damage numbers and kills follow the server's confirmation.

## Alternatives considered
- Server-side verification of hits: impossible without the video.
- Consensus between several phones: complex and unreliable.
- Full client authority (client sends health changes): trivial to cheat.

## Consequences
- A modified client could claim false hits. Acceptable for a proof of concept played among friends;
  plausibility checks can be added later.
- Hit feedback on the victim's phone arrives after one network round trip.
