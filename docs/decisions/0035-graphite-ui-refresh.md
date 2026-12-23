# ADR-0035: Graphite UI refresh: tactical minimal look, bundled Inter fonts, matte canvas effects
- Status: Accepted
- Date: 2026-12-22
- Decided by: product owner (direction A · Graphite on issue #57) + engineering (implementation details)
- Changes: `client/src/ui/styles.css`, `client/src/ui/game.css`, new `client/src/ui/fonts.ts`, `ui/dom.ts` icons,
  Home / Lobby / Results / outfit-scan screens, `game/Hud.ts`, `game/hudFormat.ts`, everything under
  `client/src/fx/` (new `fx/palette.ts`), `shared/constants.ts` (`PLAYER_COLORS`, `TEAM_COLORS`,
  `WEAPONS[*].accent`), `client/public/` (icons, manifest, `sw.js` offline page), `ui/swBuild.ts` (fonts precached),
  new `scripts/make-icons.mjs` (`npm run icons`); SPEC §1, §2, §6, §7.3, §7.5, §7.6, §7.7.
- See also: ADR-0033 (landscape only), ADR-0034 (bonus targets), ADR-0022 / ADR-0032 (precache).

## Context
Issue #57 asked for a subtler UI with higher asset quality before the native apps (#58, #59). The app used a
"dark neon sci-fi" look: cyan / magenta neon, additive glows, gradients, corner brackets, scanlines and the
Rajdhani / Orbitron fonts, which were never bundled (devices fell back to whatever they had). Three directions
were drawn (`docs/design/ui-refresh/`); the owner picked **A · Graphite** and approved building it.

## Decision
1. **Look.** Graphite surfaces, 1 px hairlines, one ice-teal accent (`#8FD3CA`), no glow, no gradients for glow.
   Primary button filled light teal (`#D8ECE8`, text `#0D1513`); secondary outlined; uppercase letter-spaced
   eyebrow labels; tabular numbers; 1.5 px line icons; radii 6 / 10 / 16. Tokens:
   `docs/design/ui-refresh/graphite/tokens.css` (SPEC §7.6). Legacy CSS variable names are kept with new values.
2. **Fonts bundled.** Inter (UI) and Inter Tight (display) from `@fontsource-variable`, latin subset, declared in
   `styles.css` and precached with the other `/assets/` files so the installed app works offline. `fontsReady()`
   loads both at boot (≤ 2.5 s, never rejects); the game screen redraws cached canvas text once they are in.
3. **HUD over the camera:** translucent `#0C0E10B8` panels with a 1 px `#FFFFFF14` border and **no**
   `backdrop-filter` (it would be recomputed every video frame). SCOPE and RELOAD are stacked beside FIRE, SWITCH
   sits next to the weapon panel; the outfit-scan panel on landscape phones moves to the bottom-left (it was
   bottom-right, ADR-0033), as in the mockup.
4. **Canvas:** normal `source-over` compositing only (no additive blending), no `shadowBlur`, no glow sprites. The
   visor cracks, death glitch / scanlines, rail spiral and the gun glow layer are removed. The bonus shield tone is
   the accent teal (was pearl); practice drones are coral `#E5867A`; the target-lock brackets frame the body, not
   the nameplate.
5. **Palette contract:** `PLAYER_COLORS`, `TEAM_COLORS` (`#E5867A`, `#8FB6EE`) and weapon accents become muted
   (same slot order and meaning). Player colours: teal `#8FD3CA`, rose `#E2A9C8`, sage `#B9D58A`, sand `#E2C48F`,
   lavender `#C2AEEA`, coral `#E59A8C`, steel blue `#9DB8EC`, pale grey `#C9D0D4` (the last two from `tokens.css`);
   every pair is at least CIEDE2000 10 apart, checked by `shared/constants.test.ts`. These are only display colours: the protocol and rules are unchanged.
6. **Icons:** the crosshair-in-circle brand mark, generated from one SVG by `npm run icons`; theme colour
   `#0D0F11`. A 1024 px master is kept in `docs/design/ui-refresh/graphite/app-icon-1024.png` for the native apps.

## Alternatives considered
- B · Glass and C · Arena (`docs/design/ui-refresh/`): not chosen by the owner.
- Backdrop blur on HUD panels: closer to the mockup, but too costly over live video on mid-range phones.
- System fonts only: no download, but inconsistent across devices and no tabular display face.

## Consequences
- About 90 KB of fonts (two variable woff2 files) are added to the precache; first paint may briefly use the fallback stack.
- Elements from the mockups that need new data were not built: distance to the target and the shield amount next
  to the crosshair / nameplate, the team-place line in the vitals panel, a weapon silhouette in the weapon panel,
  and the colour name on the scan result. Each would need a contract change (e.g. `TargetLabel.distanceM`).
- The e2e reference screenshots in `docs/screenshots/` were regenerated in the new look.
