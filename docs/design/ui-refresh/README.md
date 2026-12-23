# UI refresh (#57): design directions

- Status: **waiting for the owner to pick a direction** (2026-12-20). Nothing is implemented in the app yet.
- Owner brief: for the iOS / Android launch, make the UI **more subtle instead of flashy**, with the focus on
  **better graphics and asset quality**. Today's look is cyan / magenta neon glow with Rajdhani / Orbitron fonts
  (see `docs/screenshots/`).

## The three directions
Each direction is shown as two landscape phone screens (844×390): **Home** and the **in-match HUD** over the
camera.

| | Direction | Palette | Type | Idea |
|---|---|---|---|---|
| A | **Graphite**: tactical minimal | Graphite #0D0F11 / #121518; hairlines #23292D; text #F1F3F4; one ice-teal accent #8FD3CA | Inter Tight + Inter, tabular numbers | A HUD of thin outlined instruments, no glow; quiet target-lock bracket; line-art weapon |
| B | **Glass**: frosted, native-feeling | Dark glass rgba(22,22,24,.5) with blur; white text; warm accent #F4C38F; shield #B4D0EC | Manrope | Light frosted pills floating over the camera, like a native iOS app; one warm colour where the glow was |
| C | **Arena**: esports broadcast | Charcoal #121316 / #1A1C20; amber #FFA51F where you act; team blue #4DA3FF / red #FF5A4E | Barlow Condensed + Barlow | A premium broadcast overlay: split score bar, slim red-tagged nameplates, crisp small radii |

Previews: `directions-A-B.png`, `directions-C.png`.

## Files
- `*.dc.html`: the source of each screen (a "Design Component" HTML file: static markup, inline styles, one
  Google Fonts link). The owner's interactive canvas for comparing them is a private claude.ai design canvas;
  these files are the same content.
- `canvas.json`: its layout.

## Next steps (for whoever continues #57)
1. The owner picks a direction, or a mix, on issue #57.
2. Design Lobby, Results, the outfit scan, sheets and overlays in that direction, and get approval.
3. Write an ADR for the design direction (tokens: colours, type, radii, spacing, icon style) and implement it:
   - `client/src/ui/*.css`;
   - the Canvas effects in `client/src/fx` (nameplates, health bars, tracers, impacts, guns, drones, bonus
     crystal);
   - icons and app icons;
   - bundled fonts (#11).
4. Keep the mobile performance rules (no `shadowBlur` per frame, DPR ≤ 2) and the landscape layouts
   (568×320 to 932×430), and update the E2E screenshots.
5. The same tokens become the visual reference for the native apps (#58, #59).
