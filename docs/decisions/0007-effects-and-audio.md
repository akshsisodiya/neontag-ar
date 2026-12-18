# ADR-0007: Canvas 2D additive effects, synthesized audio
- Status: Accepted
- Date: 2026-12-17
- Decided by: engineering

## Context
The game's appeal depends on juicy, readable effects on top of a live camera image, on mid-range phones.

## Decision
- A Canvas 2D overlay above the video draws nameplates, health bars, crosshair, tracers, impacts, scorch
  marks, damage numbers, kill bursts, screen effects and three procedurally drawn first-person weapons.
- Glow via cached sprites and additive `'lighter'` compositing; no per-frame `shadowBlur`; particle cap
  (~600); canvas DPR ≤ 2; minimal per-frame allocation.
- Effects attach to body-relative anchors, so scorch marks follow a moving person; if the person disappears
  the last known body fades out.
- Text has dark outlines / backplates to stay readable on bright scenes.
- All sound effects are synthesized with WebAudio (no audio files); haptics use `navigator.vibrate`.

## Alternatives considered
- WebGL / Three.js effects: more capability, more complexity and download size.
- Sprite sheets and audio files: larger downloads and an asset pipeline.

## Consequences
- Small download, crisp at any pixel density; measured ~1.9 ms/frame of JavaScript under heavy load in
  headless Chromium (raster cost on real phone GPUs still to be measured).
- Additive glow is weaker over very bright backgrounds (compensated with solid beam cores and outlines).
- iOS does not support `navigator.vibrate`; haptics silently do nothing there.
