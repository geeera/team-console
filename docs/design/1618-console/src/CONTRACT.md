# Prototype contract (#1618)

Three directions, the same screens and content, one page.

- `content.js` and `shots.js` hold all sample content. A direction may show less of it, never change the facts.
- A direction is `src/dir-<a|b|c>.js` plus `src/dir-<a|b|c>.css`. The module exports
  `meta = { id, name, line }` and `mount(root, state) -> { set(patch), destroy() }`.
  `root` is a shadow root; the build passes the css into it. No global CSS, no external requests, no framework.
- `state = { screen, theme, motion, scene }`:
  - `screen`: `home | questions | chat | board | designs`; the direction's own navigation calls `state.onNavigate(screen)`;
  - `theme`: `light | dark`; `motion`: `on | off` (the page also passes `off` under prefers-reduced-motion);
  - `scene`: `normal | empty | error | loading`.
- Layout uses **container queries only** (`:host { container-type: size }`), never media queries or viewport units, so one
  page can show the direction at 1280, 1500, 1920 and 390 side by side. Phone below 600 px, tablet below 900 px.
- Fonts: declared once for the page by `fonts.json` (`[{family, weight, file, range}]`, files from `docs/design/fonts`
  or `apps/console/public/fonts`). Cyrillic is required. All weights that a direction uses must be listed.
- Everything visible works: navigation, answering a question, before/after, approve, comment, sending a message
  through its waiting states, opening a task. Keyboard, visible focus and 44 px touch targets on the phone included.
- Text is Russian with formal «вы».
