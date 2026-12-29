# ADR 0017: Visual direction — «Разбор»

Status: accepted (owner, 2026-12-25, on #1618: «выбираю «Разбор» с изменениями и лентой из «Табло»»; one look, on
#1649: «да на оба»). Supersedes [ADR 0002](0002-visual-direction.md) decision 1 (Paper Desk) and
[ADR 0012](0012-visual-direction-pult.md) («Пульт») as a whole. ADR 0002 decision 2 (a bilingual interface) stands;
the console has since grown to seven languages. Design: `docs/design/1618-console/{system,slices,structure}.md` on the
design branch of #1611; the token values below are system.md §2.

## Context

Two looks lived side by side: Paper Desk (warm paper, a serif voice) and «Пульт» (an ink control room with grids,
glows and role hues), chosen in Settings › App. The owner's audit for #1618 found the console hard to read: frames,
glows, coloured stripes and a page grid carried hierarchy that size and space should carry, text stood on patterns,
and colour said too many things. The owner chose the «Разбор» direction of the #1618 prototype and asked for one look.

## Decisions

| #   | Decision | Why | Rejected |
| --- | -------- | --- | -------- |
| 1   | **One look, «Разбор», with a light and a dark theme.** The choice between «Классический» and «Пульт» is gone; the theme choice (light, dark, as the system) stays. A stored look is ignored and its key cleaned up. | Two looks doubled every screen's review and kept the console in two languages. | Keeping «Пульт» as an option; a third skin layer. |
| 2   | **Text sits on a solid colour; order comes from size, weight and space.** White page and ink in light, near-black and off-white in dark. No page grid, no glow, no third shadow: elevation 0 for the page, 1 (`--shadow-1`) for a picture on the mat, 2 (`--shadow-2`) for what floats. | The owner could not read text on grids and glows; frames inside frames hid what mattered. | Restyling the grid and glow quieter. |
| 3   | **Colour has two meanings.** The accent (`#08686f` / `#7cc8cd`) says «this waits for you», red says «this is broken». Success and warning carry no hue: ink on the sunken fill, an icon says which. The main button of a screen is ink (`--action`), not the accent. Role hues stay inside analytics charts. | Colour that means everything means nothing; a filled accent button competed with what waits. | A green success, an ochre warning; an accent primary button. |
| 4   | **One family, IBM Plex Sans, at 400 and 600**, titles included; code keeps Source Code Pro. The files come from `@fontsource/ibm-plex-sans` at an exact version (OFL-1.1, no install script), latin, latin-ext and cyrillic. `--fw-bold` is 600, so no 700 is faked. Glyphs Plex's subsets lack (↗ → ↩ ≈ ≤ ≥ ⋮ ⋯ ⌘ ✓, and U+2011) fall back to the system face only where they are text between values («Настройки → Приложение», ≈ 5 мин, keys ⌘ ↩). Where a symbol is an icon it is a `tc-icon`: the trailing ↗ of an outside link is `external`, the trailing → of a link `arrow-right`, and a set is drawn whole (a trend's ↑ ↓ → are all icons, never two fonts). The copy never uses U+2011: Linux Chromium draws it over the next letter, so a plain hyphen. `font-coverage.spec.ts` pins the list. | One voice, Cyrillic and Polish in one family, no serif against a technical screen. | Keeping the serif for titles; `@ibm/plex-sans` (runs telemetry on every install); loading a 700. |
| 5   | **A focused text input is calm:** its edge takes the accent at 1.5 px (`--field-focus-w`), one rule in `controls.css` through `--field-focus-edge`. An invalid input keeps its red edge and takes the ring's 2 px on focus, so focus still shows where 1.5 px snaps to one device pixel. Every other control keeps the 2 px `--focus` ring after a key. | The owner found the 2 px ink edge heavy (#1684). | An ink edge; a glow; a ring around fields. |
| 6   | **Contrast is part of the token contract.** Every text pair holds 4.5:1 on the page, the sunken fill, the hover fill, the mat and both soft fills; every control edge, the focus ring and the focused input's edge hold 3:1 where a control stands, in both themes. `look-contrast.spec.ts` pins the system.md table. | A palette change cannot quietly break accessibility. | Checking contrast by eye in review. |

## Consequences

- `tokens.css` holds the «Разбор» values in its theme blocks; the `[data-skin='pult']` layer and its `--pult-day-*`
  tokens are gone. `--night-*`, `.tc-night` and three `--pult-night-*` fills stay until their last screen (the team
  graph, analytics, the monitors) has moved (#1618 slices 6–12).
- The web manifest and the pre-boot `theme-color` take the light theme's page and accent colours.
- The kit follows in later slices (#1650 and on): lists without cards, a flat segmented control, the top bar with
  «Ещё», the receipt with its drain line. Until then a piece may still draw a frame that system.md removes.
- Live designs (`design.json`) render with the real kit, so old approved designs show the new look; their stored
  pictures keep the approved one.
- **Scope:** no database, API contract, runner or plugin change. The vendored designer renderer
  (`.claude/product-team/scripts/tc-design/renderer.html`) carries a copy of the tokens and follows with the next
  plugin vendoring.
