# ADR-0010: Deviations from the original contracts accepted during the build
- Status: Accepted
- Date: 2026-12-18
- Decided by: engineering (module engineers, reviewed by the lead)

## Context
Module engineers found places where the original contracts were wrong or incomplete. They worked around them
in their own files and reported them. Check `SPEC.md` for whether the integration step has folded each one in.

## Decision — accepted deviations
1. **Camera constraints** (SPEC §5.1): add `resizeMode: { ideal: 'none' }`. Without it Chrome crops a
   720×1280 portrait camera to a 720×720 square, cutting off heads and legs.
2. **Delegate policy** (SPEC §2): default `'auto'` skips the GPU on software WebGL (SwiftShader / llvmpipe),
   where GPU took ~488 ms/frame vs ~95 ms on CPU. `delegate: 'GPU'` keeps the plain GPU-then-CPU order.
3. **Identity runner-up margin** (SPEC §5.5): "beats the runner-up" counts the evidence lost by the best
   alternative assignment, including moving another track out of the way; avoids stalemates.
4. **Outfit scan distance check**: shoulder width is measured in units of the frame's shorter side, so
   portrait and landscape behave the same; frames with visible shoulders but no descriptor count as
   "too close".
5. **Test hooks**: `GameDebugState.phase` is `'practice'` in practice mode; `window.__neontag.calibration`
   exists while the outfit-scan screen is mounted.
6. **App-shell screens**: Home, Lobby and Results take a `ShellContext` (AppContext + RoomStore +
   install manager + join-code state) instead of a plain `AppContext`. Game and Calibrate screens still take
   `AppContext`.
7. **Room store shot patch**: besides target health and shooter stats, a shot event also updates kills,
   deaths, respawn time and protection locally for instant HUD feedback; the server's next snapshot replaces
   them (no double counting).

## Consequences
Future changes must respect these behaviours or supersede this ADR.
