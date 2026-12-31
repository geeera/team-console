# ADR 0012: Visual direction — «Пульт»

Status: superseded by [ADR 0017](0017-visual-direction-razbor.md) («Разбор», one look; owner, 2026-12-25, #1618,
#1649). Kept for the history of `.tc-night`, `--night-*` and the role hues, which stay until their last screen moves.

Was: accepted (owner, 2026-12-03, on #1160: «Да, вся консоль», questions 1–5 as recommended). Supersedes
[ADR 0002](0002-visual-direction.md) decision 1 (Paper Desk). ADR 0002 decision 2 (a bilingual interface, ru and en)
stands. Design: the exploration on #1160 (draft PR #1176) and the approved «Пульт» look of the team graph (#781).

## Context

The UX 2.0 epic (#784) gave the team graph (#781) a signature look the owner named «Пульт»: an ink control-room
screen with a faint grid, one hue per role family, live glow and the «Влито» stamp. The canvas (#780) and analytics
(#783) were designed in it. Reviewing #783, the owner asked for one style across the console. #1160 then showed every
key screen in «Пульт», with a light («день») and a dark («ночь») scheme, built as a theme layer over the existing
kit. The owner chose to move the whole console to it.

## Decisions

| # | Decision | Why | Rejected |
| - | -------- | --- | -------- |
| 1 | **«Пульт» is the visual direction of the whole console.** There is one skin with two schemes: «день» (light) and «ночь» (dark). They follow the device theme as Paper Desk's light and dark do today. | One language for the UX 2.0 features and the rest of the console; the owner's choice. | «Пульт» for the new features only, with two languages side by side for good; Paper Desk everywhere. |
| 2 | **The skin is a token layer, not per-screen CSS.** `data-skin="pult"` on `<html>` remaps the existing semantic tokens (`--bg`, `--surface*`, `--text*`, `--border*`, `--accent*`, the state pairs, `--focus`, `--scrim`, `--shadow-*`, the role hues) and declares the derived `color-mix` tokens again. Components keep reading semantic tokens only; `tools/design-lint` stays the rule. | Every kit primitive follows with no code change. The #1160 prototype renders all three looks from one stylesheet. | A second set of component styles per skin; per-screen overrides. |
| 3 | **«Пульт» adds a few kit primitives and nothing else:** `Monitor` (the ink screen, built on #1154's `.tc-night` remap), `TeamGlyph` and the role hues (#1154), the page grid on the shell, a `Seal` tone `ink`, a live glow on `Card`, and `--r-surface` for the crisper card radius. | The signature lives in reusable pieces that screens compose, so a screen adopts «Пульт» by markup alone. | Bespoke decoration per screen. |
| 4 | **Monitors stay ink in both schemes.** The graph, analytics and every hero monitor keep the dark screen on a light «день» page. | It is the signature and was already approved for #781 and #783; it reads as a window onto the team at work. | Light monitors in «день». |
| 5 | **Type and stamps carry over from Paper Desk.** Titles keep the serif display face; numbers and ids use the mono face. The stamp stays the signature moment («Одобрено», «Принято», «Влито»), re-inked with a glow on dark. | Continuity for the owner, and a calm voice against a technical screen. | All-sans titles; dropping the stamps. |
| 6 | **Contrast is part of the token contract.** Every text pair is ≥ 4.5:1 and every control edge is ≥ 3:1 in both schemes (table on #1160). A token spec pins the table, as `role-contrast.spec.ts` does for the role hues. | A palette change cannot quietly break accessibility. | Checking contrast by eye in review. |

## Consequences

- The migration runs as the sub-issues of #1160, in this order:
  1. the token layer and a «Вид» setting (off by default);
  2. the kit primitives;
  3. screens adopt them;
  4. the browser and status-bar colours follow the scheme;
  5. the default flips after a QA pass in both schemes.
- **Prerequisites:**
  - #1154: role tokens, `TeamGlyph`, `.tc-night`.
  - #1145 batches B1, B4 and B5: control density, the inset and radius rules, type roles, selection. These are skin-neutral, and «Пульт» relies on them.
- **«Классический вид» (Paper Desk)** stays selectable in Settings › App for one release after the flip, then its token blocks go.
- **The skin belongs on `<html>`.** CDK sheets and dialogs are portalled under `<body>`, so a wrapper element would leave them in Paper Desk.
- **Scope:** no database, API, runner or plugin change.
- **CLAUDE.md:** its "Paper Desk, ADR 0002" note becomes "«Пульт», ADR 0012" once the default flips. Until then both skins are live.

## Amendment (#1641)

The line grid of decision 3 is gone: from the shell's page, from every `Monitor`, and from the team graph, analytics and
the design canvas. The owner found text on it hard to read. The page and the monitors are plain surfaces; a monitor
keeps its frame and colour field. `tools/design-lint` (`line-grids.ts`) fails on a new one.
