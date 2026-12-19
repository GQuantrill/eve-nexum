# Help page images

The screenshots on /help/ live in `web/public/help/img/`. Retake one when the
screen it shows changes. Captions are the `cap_*` keys in
`web/public/help/i18n.js` (English is in `index.html`).

| File | Shows | Topic |
| --- | --- | --- |
| main-screen.webp | Whole app, Home selected, number markers 1-6 | maps |
| link-sides.webp | Animated: link selected, moved to another dot, side locked | linkSides |
| link-sides-still.webp | Last frame, for reduced-motion browsers | linkSides |
| signatures.webp | Signatures panel: age tints, Drifter row, +1 buttons | sigEdit |
| chain-numbers.webp | A 10-system chain numbered from home | chainNum |
| heatmap.webp | The same chain with the Jumps heatmap, intensity 300% | heatmap |
| jump-planner.webp | Amamake to Tama, Command Carrier, fewest jumps | jumpPlan |

Rules: standard Nexum theme, seasonal theme off, "Route links around systems"
off (it draws links differently), a demo map, and no real pilot, corp or alliance
names. Save as WebP, about 1,550 px wide, quality 82.

The chain in these pictures is the starter map: `seedDemoMap` in
`server/src/services/demoMap.ts` creates it on a new account's first login.
