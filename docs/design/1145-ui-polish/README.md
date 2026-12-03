# #1145 UI polish audit: alignment, spacing and proportions

Audit for #1145 (epic #784). Written 2026-12-03 against `origin/dev` at `04d3638e`. **No production code changes yet.**
The owner approves the proposal (§4) and answers the questions (§0). Then the fixes land in the batches of §5.

**Sources**
- Every Storybook component on https://team-console-storybook.pages.dev. One or two representative stories per
  component, 390 and 1440 px, light and dark (383 captures).
- The key screens on the local e2e stack, the same bundle as dev with seeded data. Dev sits behind Cloudflare Access.
  Covered: All projects, Needs you, the board (console tracker and GitHub), the task, the run view, the PR page, chat,
  questions, artifacts, Settings, Runners, Settings › Team, Notices. Each at 390 (iPhone) and 1440 (Mac), light and
  dark.
- A static pass over all 136 console stylesheets: how each token is actually used.

The screenshots in this folder are a selection. `pair-*-before.png` / `pair-*-after.png` are real renders of the same
seeded screen. The "after" applies the proposed token and primitive changes as a stylesheet on top.

**Out of scope.** The run view `/p/:slug/run` is being redesigned as the team graph (#781). It is only listed here and
not restyled. #781 is affected by the token changes in T1 and T5. The hub relays them to that session before batch 1
lands.

## 0. Questions for the owner (each with a recommendation)

1. **Control height on a Mac.** *Recommended:* one height for every control on a Mac, **36 px**: buttons, fields,
   tabs, segmented choices, pickers and list rows. Small buttons are 28 px. On the phone everything stays 44 px, as UX
   spec §5 requires. *Alternatives:* 40 px on a Mac, which is roomier and makes pages longer; or 44 px everywhere,
   which keeps the Mac as roomy as the phone.
2. **What "selected" looks like.** *Recommended:* **raised paper**: the selected tab or choice is a `--surface` chip
   with a hairline and `--shadow-1`. The Mac section tabs already look like this. *Alternative:* the solid ink block
   that Tabs, SegmentedRadio, the lane switcher and an open picker use today. In dark theme that block becomes a
   near-white slab (F-C3).
3. **Where reading pages sit on a wide screen.** *Recommended:* **left-aligned** to the same edge as the page title,
   at the same reading width as today. *Alternative:* centred as today, which leaves the column floating between two
   empty margins and off the title's edge (F-G1).
4. **The project header on a Mac.** *Recommended:* the title and the actions (Find, Commands, New task) on one row, the
   section tabs under the title. *Alternative:* everything on one row, with Find shrunk to an icon so that New task
   stops wrapping onto a row of its own.

## 1. What is wrong, in one paragraph

The tokens are good. The grid is 4 px, the type scale is short, and the colours are calm. The disharmony comes from
**how the primitives combine them**:
- On a Mac, five control heights sit side by side in one row: 30, 34, 40, 44 and 52 px.
- The same label role ("kicker") is declared 22 times with three different looks.
- Reading pages float in the middle of a wide screen while the project header is pinned to the left.
- Row parts are centred vertically against multi-line titles.
- A few per-screen leftovers waste a whole row, for example «Создать спринт» and «Новая задача» each sitting on a row
  of their own.

Fix the primitives and most screens fix themselves.

## 2. Findings, grouped by root cause

Severity: **H** is visible on most screens, **M** on several, **L** on one.

### A. Control heights (the biggest single cause)

| # | Sev | Where | Finding | Evidence |
|---|-----|-------|---------|----------|
| F-A1 | H | Kit: `Button` (34 px; `sm` 30), `IconButton` (40), `Field` / `Tabs` / `Segment` / `PickerButton` / `ListRow` / `Menu` row (44, `--control-h-touch`), `LedgerRow` (44 + 8 = 52) | On a Mac, a button next to a field, tab strip or picker is a different height. The 44 px touch minimum applies on every screen size, not only on touch. Only Button and IconButton switch by width, and they switch to different sizes. | [board header](mac-board-console-light.png): tab strip about 42 px, Find and Commands 34, sprint actions 30. [Settings › Team](mac-settings-team-light.png): segmented 44 beside buttons 34 |
| F-A2 | M | Kit: `Button.sm` on the phone | `sm` keeps the 44 px height on the phone (`--control-h-touch-sm`) but drops to `--fs-xs`. The result is a tall button with tiny text. | [storybook Button/Variants, phone](storybook-kit-controls-phone.png) «Маленькая» |
| F-A3 | M | Phone top bar (project space) | The Commands control is a bordered `tc-button` whose label is hidden at ≤ 400 px. It reads as a boxed outlier between the bare icon buttons. With six controls in the bar, the project name truncates to «tea…». | [phone board](phone-board-console-light.png), [phone questions](phone-questions-gh-light.png) |

### B. Type scale, line height and the kicker

| # | Sev | Where | Finding | Evidence |
|---|-----|-------|---------|----------|
| F-B1 | H | 22 stylesheets (Lane, Card, ListHeading, Menu, StateBlock, Recommendation, Ledger, board, settings, …) | There is no shared "kicker" (small label) style. 18 rules use uppercase text and 4 use small caps, with different sizes (`2xs`, `xs`, `sm`), weights, letter spacing and colours. On one task screen, «СТАТУС» (ledger, small caps, regular, `text-2`) sits under «ПОДРОБНОСТИ» (uppercase, semibold, `text`). | [task, Mac](mac-task-light.png), [runners](mac-settings-runners-light.png) |
| F-B2 | M | 90 rules with `--fs-xs` / `--fs-2xs` | Small text inherits the body line height of 1.55, which is meant for 15 px prose. Meta lines and subtitles become airy, and a wrapped label shows a gap like a paragraph break. Example: «ПОСЛЕДНИЙ РАЗ НА / СВЯЗИ». | [runners](mac-settings-runners-light.png) |
| F-B3 | M | Section and card titles | Heading roles are not defined. The same level is serif 22 in one place (Settings › Team section cards, «Задачи команды» on the board) and sans semibold 18 in another («По умолчанию для аккаунта»). Sibling sections mix a kicker heading («ПОСЛЕДНИЕ ПРОГОНЫ») with a serif h2 («Задачи команды»). A collapsed row title in serif 22 wraps onto two lines on the phone. | [board side column](mac-board-console-light.png), [Settings › Team phone](phone-settings-team-dark.png) |
| F-B4 | M | Kit `Stat` | The value is `fs-md` (15 px), and drops to `fs-sm` (14 px) in a tile under 12 rem, which covers every tile on the phone and with a pane open. Its label is `fs-xs` (12 px), so the board's numbers do not read as numbers. | [board tiles](mac-board-console-light.png), [storybook Stat](storybook-kit-controls-phone.png) |
| F-B5 | L | Task screen body | The task details are set in the display serif at `fs-input` (16 px) with `lh-prose`. Every other body text is sans 14–15 px, so on the phone the details read like a heading. | [task phone](phone-task-light.png) |

### C. Selection, radii and surfaces

| # | Sev | Where | Finding | Evidence |
|---|-----|-------|---------|----------|
| F-C1 | M | Card-like surfaces | Card padding comes in four variants: `Card` uses `--pad-card` 18/20, which is off the 4 px grid; `StatusCard` 16/20; team-config section cards 14/16; `Stat` 8/12. Cards that sit next to each other do not share an inner edge. | [Settings › Team](mac-settings-team-light.png), [runners](mac-settings-runners-light.png) |
| F-C2 | M | Board | The same "card" role uses `--r-md` (10, the stat tiles) and `--r-lg` (16, the task cards and PR list) side by side. Nothing states when to use which radius. | [board](mac-board-console-light.png) |
| F-C3 | M | Kit `Tabs`, `SegmentedRadio`, `Lane`, `PickerButton[open]` | Selected means solid `--text` with `--surface` text: an ink block in light theme and a near-white slab in dark theme. The Mac `TabBar` marks selection with raised paper instead. Two selection languages are on one screen. | [phone board](phone-board-console-light.png) (Задачи / Блокеры), [Settings › Team dark](phone-settings-team-dark.png) |
| F-C4 | L | Board sprint row | The demo chip («Демо 15 января · …») is serif, 2 px accent top border and `r-md`. Every other chip is sans, pill and 22 px. | [board](mac-board-console-light.png) |

### D. Icons and optical alignment

| # | Sev | Where | Finding | Evidence |
|---|-----|-------|---------|----------|
| F-D1 | M | Rows with a number or icon column (`SprintItemList` tasks and PRs, `ListRow`) | `align-items: center` centres the number («#40»), the tier icon and the ⋯ menu against a two- or three-line title and its chips. They should sit on the title's first line. | [board PR list](mac-board-console-light.png), [board with pane](pair-mac-task-light-before.png) |
| F-D2 | M | Icons in a container | There are three ad-hoc "icon in a box" treatments: the tier icon (filled square), the private-repo lock (filled circle after «geeera ·», which raises the row) and the runner status (circle). They have different sizes and shapes and none is shared. | [overview](mac-overview-light.png), [runners](mac-settings-runners-light.png), [board](mac-board-console-light.png) |
| F-D3 | L | Needs-you banner | The lock icon is top-aligned while the one-line text is centred, so the icon sits about 3 px high. | [Needs you](mac-needs-you-light.png) |

### E. Grid, edges and width

| # | Sev | Where | Finding | Evidence |
|---|-----|-------|---------|----------|
| F-G1 | H | `.tc-page` (`base.css`), `.space__body` (log width), `.thread` (chat) | Reading pages are centred in a 680 px column. On a 1440 Mac their left edge is about 240 px right of the page title. The project header and the board use the full width from `--pad-x`. Pages also use two side paddings: 16 px for `.tc-page` and 32 px for the project space. | [PR](mac-pr-dark.png), [Needs you](mac-needs-you-light.png), [runners](mac-settings-runners-light.png), [chat](mac-chat-light.png) |
| F-G2 | H | Sidebar (`ProjectSwitcher` rows) | Project rows have no leading-icon slot, so their text starts 30 px left of the nav rows. The hidden pin action takes its own flex column, so the selected project's highlight is about 40 px narrower than a selected nav row. Project rows are also taller (40 px icon button vs 34 px rows). | [board](mac-board-console-light.png), [overview](mac-overview-light.png) |
| F-G3 | M | Overview | One column holds two widths: a narrow grid of project tiles (318 px) and a 648 px GitHub block. Each tile also spends a row on its «Команды» button alone. | [overview](mac-overview-light.png) |
| F-G4 | M | Board with a task or the run pane open | The board keeps two columns in about 680 px. Cards shrink to 233 px, titles wrap, and the tier legend wraps. | [task pane](mac-task-light.png) |
| F-G5 | M | Phone lane switcher | Six equal cells across 358 px truncate the lane names («Предло…», «Одобре…»). | [phone board](phone-board-console-light.png) |
| F-G6 | M | PR page gate card | The role list is a wrapping flex row. «QA» and its reason sit on one line, while «REVIEW» and «SECURITY» push their reasons onto the next line. The «Не хватает» items are prose paragraphs, each with its own margin. | [PR](mac-pr-dark.png) |
| F-G7 | M | Kit `SegmentedRadio` (Settings › Team presets), phone | Reported by the #1160 design session: on an iPhone the preset labels truncate («Рекомендуемо…») in both skins. Equal-width segments cannot hold a long label at 390 px. | Reported by #1160; fixed in B5 |

### F. Density and empty space

| # | Sev | Where | Finding | Evidence |
|---|-----|-------|---------|----------|
| F-E1 | H | Project header (Mac) | Title, tabs, Find, Commands and New task do not fit on one row at 1440 px with the sidebar. New task wraps alone onto a second row, so the header is about 120 px tall. | [board](mac-board-console-light.png) |
| F-E2 | H | Board (`BoardSectionPage`) | «Создать спринт» has a row of its own above the sprint (about 60 px on Mac, 70 on phone). The sprint already has an actions row, and the phone shows the same button again under «Следующий спринт». | [board Mac](mac-board-console-light.png), [board phone](phone-board-console-light.png) |
| F-E3 | M | Task pane | The key «TC−1» appears twice: in the pane header and in the meta line under it. On the phone the back row centres it in the space left over. | [task Mac](mac-task-light.png), [task phone](phone-task-light.png) |
| F-E4 | M | Ledger rows (task, runners) | Rows are 52 px with a 14 px value, so on a Mac the ledger is about 40 % air. The Sprint picker's text starts about 6 px right of the other values. | [task](mac-task-light.png) |
| F-E5 | L | Settings › Team | Section cards repeat their title as the first field label («Как команда обращается к Claude» twice). | [Settings › Team](mac-settings-team-light.png) |
| F-E6 | L | Runners | There is a double space in the machine line («e2e-mac.local  · darwin»). The gap between h2 and lead differs between «Машины» (about 20 px) and «Размещение» (about 4 px). | [runners](mac-settings-runners-light.png) |
| F-E7 | L | Chat, empty (Mac) | The composer sits right under the empty state at the top instead of at the bottom. The empty state uses a success tick. | [chat](mac-chat-light.png) |

## 3. What is fine and stays

The colour palette in both themes, the 4 px spacing scale, the font pairing, the bottom tab bar and safe areas, the
board's three-column wide layout (#766), the motion tokens, and the focus rings (2 px, offset 2).

## 4. Proposal: tokens first, then shared primitives, then the few per-screen fixes

### 4.1 Tokens (`libs/console/shared/ui/src/tokens/tokens.css`)

| # | Change | Fixes |
|---|--------|-------|
| T1 | **Density-aware control heights.** `--control-h: 36px` and `--control-h-sm: 28px` on a fine pointer from 520 px. Both are **44 px** under `(pointer: coarse), (max-width: 519.98px)`. `--icon-button-size: var(--control-h)`. `--control-h-touch` stays 44 for the touch-only chrome: the tab bar, the phone top bar and the sheet grab. `--control-h-touch-sm` is retired, because `sm` becomes "narrower" on touch, as the UX spec already says. | F-A1, F-A2, F-E4 |
| T2 | **Off-grid insets onto the scale.** Add `--inset-card: var(--space-4) var(--space-5)` (16/20), the one inset of every card-like surface. `--pad-card` becomes an alias of it. `--gap-log` becomes `var(--space-5)`. | F-C1 |
| T3 | **Type roles as `font` shorthands.** Each role pairs a size with its line height: `--type-page-title` (serif 28/1.25), `--type-section-title` (serif 22/1.25), `--type-card-title` (serif 18/1.25), `--type-row-title` (sans 14 semibold/1.4), `--type-body` (15/1.55), `--type-meta` (12/1.4) and `--type-kicker` (11 semibold, uppercase, `--ls-kicker`, `text-3`). Components use `font: var(--type-…)`, so small text stops inheriting 1.55. | F-B2, F-B3, F-B4 |
| T4 | **The radius rule written down.** Every surface you can put content on (card, tile, list, panel) uses `--r-lg`. Things inside a surface (a row highlight, a control, a picker) use `--r-md`. Chips and counts use `--r-pill`. Only sheets use `--r-sheet`. `Stat` moves to `--r-lg`. | F-C2 |
| T5 | **Selection tokens.** Add `--selected-bg: var(--surface)`, `--selected-border: var(--border-strong)` and `--selected-shadow: var(--shadow-1)`, used by TabBar, Tabs, SegmentedRadio, Lane and an open PickerButton. Depends on question 2. | F-C3 |
| T6 | `--icon-badge: var(--avatar-size)` for the one icon-in-a-box size (below). | F-D2 |

`tools/design-lint` keeps raw values out. Add one design-lint rule: `--control-h-touch` is allowed only in the files of
the touch chrome, so T1 cannot regress.

### 4.2 Shared primitives (`@console/shared/ui`)

| # | Change | Fixes |
|---|--------|-------|
| S1 | `Field` (input, textarea and select), `Tabs`, `Segment`, `PickerButton`, `ListRow`, menu rows and `IconButton` read `--control-h` instead of `--control-h-touch`. Their stories gain a "Mac / phone density" pair. | F-A1 |
| S2 | `ListRow`: (a) `align="start"` (default for rows whose title can wrap): leading, trailing and the row action sit on the first line; (b) a `[tc-row-action]` overlays the surface's end (the surface keeps the full width and reserves the action's width as padding), so a selected row is as wide as its neighbours; (c) `leading="none"` keeps the leading slot's width, so text edges line up in the sidebar. | F-D1, F-G2 |
| S3 | `Ledger`: the label uses `--type-kicker`; the row is `min-height: var(--control-h)` with `--space-2` padding; `PickerButton` inside a ledger has one inline offset, so picked values and plain values start on one edge. | F-B1, F-E4 |
| S4 | `Stat`: value in `--type-card-title` (sans, semibold, `fs-lg`), label `--type-meta`, inset `--space-3 --space-4`, `--r-lg`. | F-B4, F-C2 |
| S5 | A global `.tc-kicker` class in `base.css` (`font: var(--type-kicker)`) replaces the 22 local declarations. | F-B1 |
| S6 | `.tc-page` and the project-space body: from 900 px both start at `--pad-x` from the content edge (no `margin: 0 auto`) and keep `--log-max` as their width; one side padding (`--pad-x`) on a Mac. `ChatThread` follows. Depends on question 3. | F-G1 |
| S7 | `IconBadge` (new, three consumers: tier icon, private lock, runner status): `--icon-badge` square, `--r-sm`, tone input, icon `sm`, aligned to the text's cap height. | F-D2, F-D3 |
| S8 | `Chip` gains `tone="demo"` instead of the board's own demo chip. | F-C4 |

### 4.3 Per-screen fixes (only what the primitives cannot fix)

| # | Screen | Change | Fixes |
|---|--------|--------|-------|
| X1 | Project header (Mac) | The title on the left and Find, Commands and New task on the right share row 1. The section tabs go under the title on row 2. Depends on question 4. | F-E1 |
| X2 | Board | «Создать спринт» joins the sprint's actions row on a Mac. On the phone it appears only under «Следующий спринт». | F-E2 |
| X3 | Board with a pane | The board falls back to one column (lanes, then PR and runs) when the body is narrower than a new `--cq-split-min` (960 px). | F-G4 |
| X4 | Phone top bar | Commands becomes a `tc-icon-button`. The environment mark moves to the projects sheet, so the project name has room. | F-A3 |
| X5 | Phone lane switcher | The cells take their natural width in a horizontal scroller with a fade at the edge, and the selected lane is scrolled into view. | F-G5 |
| X6 | Task pane and page | The key is shown once (the meta line). The pane header keeps only the close button. | F-E3 |
| X7 | PR gate card | The role list is a two-column grid (role, reason) on one baseline. «Не хватает» is a compact list. | F-G6 |
| X8 | Overview | Tiles use the same grid width as the GitHub block. «Команды» moves into the tile's footer line beside «N ждут вас». | F-G3 |
| X9 | Settings › Team, Runners, Needs you, chat | Drop the duplicated section label. Unify the h2 → lead gap (`--space-2`). Remove the double space. Fix the lock alignment (S7). Pin the composer to the bottom when the thread is empty, and use a neutral empty-state icon. | F-E5, F-E6, F-E7, F-D3 |

The run view (#781) is not touched; it picks up T1 to T5 and S1 to S7 through the kit.

## 5. Before / after

These are real renders. The "after" applies T1, T2, S2 (b, c), S6, X1, X2 and X7 to the same seeded data.

1. **Board, Mac (light).** The header becomes one row of actions with the tabs underneath. «Создать спринт» joins the
   sprint actions. Every control in a row is now 36 px. The sidebar's project rows share the nav's text edge and
   full-width selection. The board starts about 60 px higher.
   [before](pair-mac-board-console-light-before.png) · [after](pair-mac-board-console-light-after.png) · dark:
   [before](pair-mac-board-console-dark-before.png) · [after](pair-mac-board-console-dark-after.png)
2. **Task beside the board, Mac.** Row numbers, tier icons and ⋯ sit on the first line of the title. The ledger and
   picker heights match the buttons.
   [before](pair-mac-task-light-before.png) · [after](pair-mac-task-light-after.png)
3. **PR page, Mac.** The page starts at the title's edge instead of floating in the middle. The gate's roles and
   reasons line up as two columns.
   [before](pair-mac-pr-light-before.png) · [after](pair-mac-pr-light-after.png)
4. **Runners (Settings), Mac.** The same edge rule on a settings page, with one side padding.
   [before](pair-mac-settings-runners-light-before.png) · [after](pair-mac-settings-runners-light-after.png)
5. **Board, phone.** The «Создать спринт» row is gone, and the sprint starts about 70 px higher. Heights stay 44. This
   mock still shows the button in the sprint actions; X2 drops it on the phone.
   [before](pair-phone-board-console-light-before.png) · [after](pair-phone-board-console-light-after.png)

Also: [Needs you before](pair-mac-needs-you-light-before.png) · [after](pair-mac-needs-you-light-after.png).

## 6. Batches (each one PR, with before/after screenshots and Storybook updates; QA + REVIEW per the review brief)

| Batch | Scope | Size | Risk |
|-------|-------|------|------|
| **B1 Tokens and control density** | T1, T2, T4. S1 (every control reads `--control-h`). The design-lint rule for `--control-h-touch`. Stories: a density pair for Button, Field, Tabs, Segmented, PickerButton and ListRow. | M | Touches every screen. The e2e `tap-target` check must stay green on `iphone`, so 44 px on touch is unchanged. |
| **B2 Frame: sidebar, header, page edge** | S2 (b, c), S6, X1, X2, X4. | M | The shell and project-space layout. Wide-screen rules from #766 are kept. Screenshots at 390, 768, 1440 and 1920. |
| **B3 Rows, ledgers, stats** | S2 (a), S3, S4, S5 (the kicker class and the 22 call sites), X6, X7. | M | Many files, mechanical. The `.tc-kicker` sweep is a pure CSS refactor. |
| **B4 Type roles and headings** | T3 (adopted by the kit and the headings of the board side column, Settings › Team and Runners), X8, X9 (headings and spacing part). | M | Visual only. Copy unchanged. |
| **B5 Selection and icon badges** | T5 and S7, S8 (after question 2), X3, X5, the rest of X9. F-G7: a segment's label never truncates. On the phone the segments size to their labels, and the group stacks when they do not fit. | S–M | T5 changes how every selected tab looks, so it waits for the owner's answer. |

Order: B1, then B2, then B3 and B4 in parallel (different files), then B5. Every batch takes its "before" from `dev`
and its "after" from the PR head with the same seed. The capture spec used here becomes a QA helper, kept out of the
CI suite.
