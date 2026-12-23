# Direction A · Graphite: remaining screens (#57)

The owner picked **direction A · Graphite** on 2026-12-22 (Home and Match HUD: `../A-*.dc.html`). These boards
show the remaining screens in the same style. They are static HTML at 844×390 (rotate prompt: 390×844),
rendered at DPR 2 to the matching `.png`. Overview: `graphite-screens.png`.

| Board | Screen | Notes |
|---|---|---|
| `Lobby.html` | Lobby, host view | Room code + QR + copy/share; match length segmented control and bonus switch up front (#53, #56); player rows with outfit and ready state, old-app tag, overflow menu (kick); Start match shows players · ready |
| `Results.html` | Match over | Outcome card (place, score, K/D, accuracy) with Back to lobby + Leave; standings table with score, K, D, accuracy, headshots and bonus claims |
| `Scan.html`, `Scan-done.html` | Outfit scan | Dashed body guide and torso sample frame over the camera; progress ring; result card with colour swatch, quality meter, Save / Rescan |
| `Sheets.html` | Update banner + iPhone install sheet | Banner: Later / Update (ADR-0028); bottom sheet with three steps (ADR-0029) |
| `Rotate.html` | Rotate prompt (portrait) | ADR-0033 copy; the phone icon turns sideways (static with reduced motion) |

`tokens.css` holds the design tokens (colours, player colours, radii, type) that the app CSS will use.
`qr.js` only draws a placeholder QR for the mockup. Render again with Playwright: screenshot `.frame`
at deviceScaleFactor 2.
