# ADR-0014: First-person gun scales with orientation and mirrors in left-handed mode
- Status: Accepted
- Date: 2026-12-18
- Decided by: engineering (integration step)

## Context
Screenshot review found two layout problems: in landscape the first-person gun covered a large part of the
right half of the view (and people standing there), and in left-handed mode the HUD controls moved to the left
while the gun stayed bottom-right, so the weapon panel overlapped the gun grip.

## Decision
- The gun's reference size depends on the screen shape, so it is smaller in landscape (`client/src/fx/gun.ts`,
  covered by a unit test).
- `HudRenderState` (contract, `client/src/types.ts`) gains an optional `leftHanded` flag. `GameController`
  sets it from the player's settings, and the effects engine then draws the gun mirrored at the bottom-left.

## Consequences
- Contract change is additive (optional field); SPEC §6 describes the behaviour.
- The HUD controls and the gun always sit on opposite sides.
