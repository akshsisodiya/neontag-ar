# ADR-0004: Tell players apart by outfit colour signatures
- Status: Accepted (matching rules refined by ADR-0035)
- Date: 2026-12-17
- Decided by: engineering

## Context
Pose detection finds people but not who they are. With three or more players, the game must put the right
name and health bar over the right person, without extra hardware.

## Decision
- Each player scans their outfit before the match ("Scan my outfit"). The client computes a 56-value colour
  signature: two regions (shirt, trousers) × 28 bins (12 hues × 2 saturation levels + 4 achromatic). The
  signature and a display swatch are sent to the server and shared with the room.
- During play, every tracked person's descriptor is compared with the other players' signatures (Hellinger
  distance, region weights 0.65 / 0.35). `IdentityResolver` assigns people to players — SPEC §5.5:
  - one candidate: assign when distance < 0.6;
  - several candidates: evidence moving average + one-to-one Hungarian assignment + hysteresis.
- Two-player games need no scan: the only other player is the candidate.
- Unidentified people show a grey "?" label.

## Alternatives considered
- Printed markers / badges: needs props and good camera angles.
- Face recognition: biometric data, consent and privacy issues.
- Bluetooth / UWB / GPS positioning: not available or not precise enough in browsers.

## Consequences
- Players should wear clearly different coloured tops; lighting changes colours; similar outfits confuse
  identity. Tips are shown in the lobby and README.
- With a single candidate, anyone within distance 0.6 is labelled as that player (confidence can be 0.3).
- Signatures are clothing colours, not biometrics, and are only used for the match.
