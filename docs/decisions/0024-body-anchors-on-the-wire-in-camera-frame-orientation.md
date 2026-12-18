# ADR-0024: Body anchors cross devices in camera-frame orientation
- Status: Accepted
- Date: 2026-12-18
- Decided by: engineering (review + fix pass, finding VIS-1)

## Context
A `BodyAnchor` (`{u, v}` in shoulder widths) tells other phones where a shot landed. `u` was measured along the
screen's right direction, after the viewport had mirrored the image for a selfie (front) camera. When the
shooter's view was mirrored (a device with only a front camera), `+u` meant the target's anatomical right, while
an unmirrored observer read it as the anatomical left: the scorch mark appeared on the wrong side of the body,
often beside it.

## Decision
- On the wire (shot claims, server echoes, `ShotEvent.hit.anchor`, `blocked.anchor`) `+u` points towards
  camera-frame `+x`, i.e. screen right in an UNMIRRORED view. Locally anchors stay screen-relative (they are
  computed from and drawn with `BodyShapes.right`).
- `wireAnchor(anchor, mirrored)` (BodyModel.ts) negates `u` for a mirrored view; it is its own inverse.
  GameController converts when sending a claim and when reading any echoed / remote anchor.
- No message format change: unmirrored devices (the usual rear camera) send exactly what they sent before.

## Alternatives considered
- Anatomical orientation (`+u` towards the LEFT_SHOULDER landmark): MediaPipe's left/right labels are not
  reliable for people seen from behind, so it would be wrong in other cases.
- Changing `BodyShapes.right`: it also orders the torso polygon and the local effects.

## Consequences
- Mirrored and unmirrored phones agree on the side of the body. Observers looking at the target from the
  other side still see the mark mirrored (inherent to a 2D, per-view anchor).
- `shared/protocol.ts`'s `BodyAnchor` comment still describes the old "as seen on screen" wording and should be
  updated to this definition (file owned by the server side of the review).
