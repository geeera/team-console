# UI spec: the project chat on wide screens, waiting states, input focus (#1611)

Builds on the UX spec `docs/design/ux/1611-chat-space.md` (flow, states, copy). This file fixes only the visuals.
Demo: `index.html` (every state, «Как сейчас / Как будет», both themes, «Пульт» and Paper Desk, reduced motion).
Pictures: `after/`. All sample data is invented (project demo-shop, tasks DS-14…).

## 1. Layout

| Width (body = space-body container) | Thread | Rail | Gap |
| --- | --- | --- | --- |
| phone, 768 (phone frame) | full width, edge-to-edge sheet | none | — |
| body < 1104 (900–1279, or Commands pane open) | `min(--page-w-chat, body)` | none | — |
| 1440 (body 1120) | 696 | 392 (`--pane-w`) | 32 (`--space-8`) |
| 1920 (body 1600) | 880 (`--page-w-chat`) | **688** | 32 |
| > 2048 | 880 | grows to the `--page-max` frame | 32 |

- **Rule for the 1920 gap:** `grid-template-columns: minmax(0, var(--page-w-chat)) minmax(var(--pane-w), 1fr)`. The
  thread never grows past 880; the rail takes everything the thread leaves, never less than 392. Nothing sits
  between them but the 32 px gap. From a 560 px rail (`@container rail`) each row gains a right-hand state column
  («на проверке») instead of a second line, so the wide rail is filled with data, not padding.
- Rail visible when `@container space-body (min-width: 1104px)` and the pane is closed (UX rule, unchanged).
- Rail: `position: sticky; top: var(--space-4)`; kicker «Коротко о проекте» (`.tc-kicker`), then the two blocks
  stacked, `gap: var(--grid-gap)`. A block is the kit's surface: `--surface`, `--border`, `--r-surface`,
  `--shadow-1`, padding `--space-4`. Rows: `min-height: --control-h`, padding `--space-2`, `--r-md`, hover `--hover`,
  focus = the list-row outline (inset). Task key in `--font-id` (mono under «Пульт»). The team dot is still.
  Implementation note: give the rail `max-height: calc(100dvh - <header>)` with `overflow: auto`, so a long rail
  never runs past the window on a 900 px tall screen.
- **The grid behind text:** the thread is a *sheet*: `--surface-2`, `--border` hairline, `--r-surface` top corners,
  open at the bottom and running to the window's edge (`margin-bottom: -var(--space-8)`, the body's bottom padding).
  The «Пульт» grid shows only in the gutters and around the rail. The composer's sticky band uses the sheet's own
  colour, so it no longer cuts a bare patch out of the grid; a `--space-6` gradient (`transparent → --surface-2`) above
  it lets lines fade instead of meeting an edge. Sheet padding: `--space-5 --space-6 0`.
- Empty thread (#1423 O5): the sheet closes under the composer (full border, `--r-surface`); on the phone it stays
  full height. Short thread (#1518): unchanged, anchored at the bottom of the sheet.
- Phone: the same sheet, edge to edge, no border or radius (`margin` = minus the body's `--space-body-pad-*`).
- Measure: PM prose `.tc-markdown { max-width: var(--measure) }` (72ch of the serif, about 600 px); owner bubble
  `max-width: min(82%, var(--measure))`; wake line `max-width: calc(var(--measure) * 1.2)` (72ch is measured in
  14 px sans there, ×1.2 ends it where the PM's text ends).
- Action cards (#1600) and attached files (#1555) are untouched: they keep their place under the reply and over the
  composer. The demo's card is a stand-in in the kit card look.

## 2. Tokens to add (tokens.css)

| Group | Token | Value | Per theme × skin |
| --- | --- | --- | --- |
| 4 layout | `--page-w-chat` | `880px` | same everywhere |
| 4 sizes | `--focus-halo-w` | `3px` | same everywhere |
| 7 motion | `--pending-opacity` | `0.72` | same everywhere; text on a sending bubble ≥ 5.1:1 in all four |
| 11 derived | `--field-focus-edge` | `var(--text-2)` | Pult day `#424e5d`, Pult night `#a9b6c5`, Paper light `#5b5449`, Paper dark `#bdb4a5` |
| 11 derived | `--field-focus-edge-key` | `var(--text)` | Pult day `#111821`, Pult night `#e8edf3`, Paper light `#29251f`, Paper dark `#eee8dd` |
| 11 derived | `--field-focus-halo` | `color-mix(in oklab, var(--focus) 22%, transparent)` | from `--focus`: `#2d5fa8`, `#8fb3ea`, `#3e6a48`, `#a8d0aa` |
| 11 derived | `--field-invalid-halo` | `color-mix(in oklab, var(--danger-text) 22%, transparent)` | from `--danger-text` |

The four derived tokens are declared on `:root, [data-theme], [data-skin='pult']` (and `.tc-night`), like the
other mixes in group 11, so they follow a scoped theme or skin. No colour is new; no duration is new.

## 3. Input focus (kit-wide)

One rule for `.tc-input` (field), `.tc-number-input__group`, `.tc-date-picker__input`, `.composer__box`,
`.tc-item-comment__box`, and SearchField/TimeField/Select's text box, which share the edge. A text field always matches
`:focus-visible`, even after a click, so the look depends on **how focus arrived**:

| Focus arrived by | Edge (the 1 px border already there) | Halo |
| --- | --- | --- |
| click or tap | `--field-focus-edge` (quiet grey) | none; the caret marks the field |
| Tab, a shortcut or any key | `--field-focus-edge-key` (ink) | `--focus-halo-w` of `--field-focus-halo` |
| either, invalid field | `--danger-text` | `--focus-halo-w` of `--field-invalid-halo` |

- `data-input` (`input-modality.ts`) cannot drive this: the first typed letter flips it to `keyboard`, so the halo would
  pop up while typing after a click. Extend that tracker with a second attribute, `data-focus-by`, copied from the
  modality on `focusin`. Until the first `focusin`, or without the script, use the keyboard look (the safe default).
- No layout shift (the halo is a shadow; the composer keeps `--shadow-1`). `border-color` and `box-shadow` change over
  `--dur-fast` / `--ease-standard`, as in `field.css` today. Buttons, links, chips and rows keep the `--focus-w` outline.
- In forced-colors mode shadows vanish: keep a transparent `outline` instead of `outline: none`.

Contrast (WCAG luminance ratio; halo composited over its backdrop):

| Theme × skin | Click edge vs surface / surface-2 / bg | Click edge vs resting edge | Key edge vs surface / surface-2 | Key edge vs halo, lowest | Key edge vs resting edge | Invalid edge vs fill / its halo |
| --- | --- | --- | --- | --- | --- | --- |
| Pult day | 8.5 / 8.0 / 7.5 | 2.3 | 17.9 / 16.8 | 11.6 | 4.8 | 7.1 / 4.5 |
| Pult night | 8.0 / 8.5 / 9.0 | 2.6 | 14.0 / 14.9 | 8.9 | 4.6 | 7.6 / 5.7 |
| Paper light | 7.4 / 6.9 / 6.8 | 1.9 (composer 4.4) | 15.0 / 14.1 | 10.1 | 3.9 | 7.2 / 4.7 |
| Paper dark | 7.7 / 8.1 / 8.5 | 2.2 (composer 4.7) | 13.0 / 13.6 | 7.7 | 3.7 | 7.6 / 5.4 |

Both edges pass 1.4.11 (≥ 3:1 against what is next to them). For keyboard users the change from the resting edge is also
≥ 3:1; after a click it is smaller on purpose (today: 1.7 / 2.5 / 1.6 / 2.6). Focus and invalid differ by hue, the error
text and the icon, not by luminance.

## 4. Waiting line, bubble states, "new message"

- Wake line (`tc-chat-wake`): mark column `--icon-size-sm` + `--space-2`, text `--fs-sm`/`--lh-snug`, `--text-2`; the
  first clause as `.wk__lead` (`--text`, semibold) for scanning; S2 suffixes (`В очереди с 14:05.`) in `--text-3`,
  tabular. Actions sit beside the text and wrap under it as a unit.
- Four tones: **wait** (clock or pause icon, `--text-3`: queued, unanswered, hold, runner offline / paused / limited,
  console unreachable with an offline icon above the last state); **blocked** (today's `wake__line--paused` strip,
  `--warning-soft`/`--warning-text`: team paused, budget, failure streak, no runner, PM switched off); **failed**
  (alert icon, `--danger-text`, [Повторить] `tc-button sm`: stalled, no answer, not woken, wake failed);
  **working** (8 px `--accent` dot pulsing, text in the display face, italic, as today's «PM печатает»).
- Bubble: sending = `--pending-opacity` + meta «Отправляем…»; sent = time + check; failed = meta in `--danger-text`
  with alert icon «Не отправлено» and [Повторить]; the text stays in the bubble.
- New-message button: pill (`--r-pill`), `--surface`, `--border-strong`, `--shadow-2`, `--type-row-title`, arrow
  icon in `--accent-text`, centred over the composer's top edge, `--space-2` above it.

## 5. Motion (transform and opacity only, existing tokens)

| Moment | Property | Duration | Easing | Reduced motion |
| --- | --- | --- | --- | --- |
| Own message rises from the composer (sending) | translateY(3 × `--motion-shift`) → 0, opacity 0 → 1 | `--dur-base` | `--ease-enter` | opacity over `--dur-fade` (shift is 0) |
| Sent: bubble settles | opacity `--pending-opacity` → 1 | `--dur-base` | `--ease-standard` | instant (token collapses) |
| Sent: check appears | scale 0.6 → 1, opacity | `--dur-fast` | `--ease-emph` | opacity over `--dur-fade` |
| Send failed | none: colour and icon swap | — | — | — |
| Wake line changes text | opacity (`.m-fade` in, `.m-leave` out) | `--dur-fast` | `--ease-standard` / `--ease-exit` | `--dur-fade` |
| PM working | dot opacity 1 → 0.35 → 1, loop | `--dur-pulse` | `--ease-standard` | stopped, dot at full strength |
| Answer arrives | wake `.m-leave`, then reply `.m-enter`; card `.m-stagger` `--i: 1` | `--dur-fast`, `--dur-base` | `--ease-exit`, `--ease-enter` | fades over `--dur-fade`, no stagger |
| New-message button | in `.m-enter` (rises from the composer edge), out `.m-leave` | `--dur-base` / `--dur-fast` | `--ease-enter` / `--ease-exit` | fade only |
| Scroll to the end / to the reply | smooth scroll | browser | — | instant |
| Rail data replaces skeleton | `.m-fade` | `--dur-fast` | `--ease-standard` | `--dur-fade` |
| Field focus | border-color, box-shadow (paint only, one element, as today) | `--dur-fast` | `--ease-standard` | 1 ms |

Waiting, blocked and failed states never move. Skeleton rows are still (no shimmer). The scale 0.6 of the check is
the only non-token number; under `[data-motion=reduce]` the check uses `m-fade` instead.

## 6. Reused, not new

Tokens: `--pane-w`, `--measure`, `--space-*`, `--r-surface`, `--r-md`, `--r-pill`, `--surface(-2)`, `--border(-strong)`,
`--control-edge`, `--warning-soft/-text`, `--danger-text`, `--accent(-soft/-text)`, `--skeleton`, `--hover(-solid)`,
`--shadow-1/2`, `--count-h`, `--control-h(-sm)`, `--focus-w`, `--focus-offset`, every motion token.
Classes: `.m-enter`, `.m-fade`, `.m-leave`, `.m-stagger`, `.tc-kicker`, `.tc-button` (`--sm`, `--primary`, `--quiet`),
`.tc-icon`, `.tc-state-block`, `.tc-action-chip`, `.wake__line--paused` (the blocked strip), LiveDot's keyframe
shape (the pulse), the list-row focus outline, the `space-body` container.

## 7. Notes against the UX spec

- The demo uses the fonts the console ships. Source Serif 4 ships only at weight 600, so PM replies look semibold and
  **bold** inside them cannot be seen. That is today's behaviour, not part of this design; see the follow-up on #1611.
- Rail at 1920 is 688 px, not "up to 480": the spec allowed widening; 480 would still leave a 240 px void.
- The phone loses the grid behind the thread (the sheet is edge to edge). The spec asked for an unchanged phone frame;
  header, tab bar and composer position are unchanged, only the grid under messages is gone, as for wide screens.
- «Раннер в сети, но не берёт задачу…» (stalled) uses the failed tone because it offers [Повторить]; still, as asked.
- The new-message button shows an arrow icon where the copy has «↓» (same meaning, screen readers hear the words).
- Copy length: the budget line (≈ 105 characters) and «Нет раннера…» plus the member sentence wrap to 3–4 lines at
  375–390 px; they fit on one line from 1440. Not shortened here; the UX designer may want a shorter phone form.
- Rail rows invented for the demo («Предложение PM: Создать задачу» + task title as a second line, «Вопрос #12 · DS-19»
  as the question's second line, «Команда работает: 2 задачи») follow the UX table; exact wording comes from
  `teamShownStateOf` and the questions read.
- `state-member-1440-light.png` hides «Все вопросы: 5»; members can open that tab, so the link stays for them.
