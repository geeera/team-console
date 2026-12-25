# #1559 Stop everything: visual pass

A static mock of the agreed UX (`docs/design/ux/1559-stop-everything.md`, mechanism in
`docs/security/1559-stop-everything.md`) in «Пульт» (ADR 0012). It uses real tokens only: `tokens.css` is a snapshot of
the library file at 4b5af4ee, and `kit.css` copies the kit's own rules. The shell copies
`libs/console/widgets/app-shell` and its navigation sheet. The account «Студия Север», the projects atlas, harbor and
storify, and the computers mac-studio and mac-mini are invented.

Open `index.html?state=<id>&theme=light|dark&device=mac|phone|phone320`. Add `&shot=1` to hide the toolbar,
`&at=resume` to scroll to the resume section, and `&audit=1` to get the contrast and overflow report. The screenshots
are Mac 1280 at 1x and phone 390 at 2x, with reduced motion.

| File | What it shows |
| --- | --- |
| `mac-01-control-{light,dark}`, `phone-01-control-{light,dark}` | Where the control is: the sidebar foot on Mac; on the phone, the navigation sheet opened from the bar's title |
| `mac-02-confirm-light`, `phone-02-confirm-{light,dark}` | The one confirmation |
| `mac-03-result-{light,dark}`, `phone-03-result-{light,dark}` | Just after a stop: one computer online, one offline with its help open, one Actions run in its own group, two ended, one that had not started |
| `mac-04-stopped-light`, `phone-04-stopped-dark` | An ordinary screen while work is stopped: the banner, «Запустить» off with its reason, the team run's state line, a queued job's reason |
| `mac-05-resume-light`, `mac-05-resume-confirm-light`, `phone-05-resume-light`, `phone-05-resume-confirm-light` | The resume section and its confirmation |
| `phone-06-checking-light`, `phone-06-unknown-light` | The connection drops inside the confirmation: re-reading, then "we don't know" |
| `phone320-*` | The 320 px check: both navigation sheets, the confirmation, the stop page and the board |

## Decisions

1. **The control is quiet.** It is a plain `ListRow` with the neutral ink (`--text-2`, icon `--row-sub`), in a group of
   its own under «Настройки». The divider above it is the foot's own rule (`--border-w` `--border`). There is no red and
   no badge anywhere in the shell. The phone uses the same row and divider after «Лимиты» in the navigation sheet.
2. **One new glyph: `stop`.** The kit has no stop icon, so it gets one kit-first:
   `M8 6h8a2 2 0 012 2v8a2 2 0 01-2 2H8a2 2 0 01-2-2V8a2 2 0 012-2z`. It is a 12 px rounded square on the 24 grid, drawn with
   the kit's 1.8 stroke. It marks the row, the stopped row and the banner, so the three read as one thing.
3. **The stopped state is ochre.** The banner is `Banner tone="warning"` (`--warning-soft` / `--warning-text`), the tone
   of the project pause: the owner chose this, and nothing is broken. The stopped row keeps its neutral ink and adds a
   `Chip tone="warning"` «Стоп» that matches the banner. «Подробнее» is the banner's link action. Below 520 px the kit
   moves it to a row of its own, at the right.
4. **Danger appears exactly once:** the confirm button of the stop sheet (`Button variant="danger"`, `--danger` /
   `--danger-contrast`). On the phone it is the full-width top button in the footer. Resume is `primary` in its own
   sheet and a plain secondary `Button` on the page, as the spec says.
5. **Confirmation.** It is `ConfirmDialog` in the Sheet frame: the head with an X, a scrolling body, and a footer
   (`--dialog-max-w` dialog on the Mac, `--r-sheet` bottom sheet on the phone). Each item's lead word («Остановится:»,
   «Может пропасть:», …) is set in `--text` `--fw-semibold`, and the rest of the item in `--text-2`. A worried owner
   scans the leads. The kit's `items` are plain strings today, so the kit gains an optional `lead` per item, and
   `message` becomes optional (both sheets have items only). The note is the kit's `--border-strong` rule in
   `--text-3`. When the body scrolls under the footer (320 px), the footer casts the kit's lifted shadow.
6. **Sheet errors by meaning.** A refusal that left nothing changed ("offline", "not accepted") uses the kit's
   `tc-confirm__error` (`--danger-soft`). A wait or an unknown ("checking", "we don't know") uses the kit's
   `tc-confirm__caution` (`--warning-soft`), because nothing failed and a retry is safe. While it is checking, the line
   carries the kit `Spinner`, and the footer keeps only «Не останавливать», held. That is the spec's "busy, no button".
7. **The stop page** is a `.tc-page--read` (720 px) column. The `h1` is `--type-page-title`. The summary is
   `--type-row-title` at `--fs-md` in `--text`, and each count keeps its words together when the line wraps. The groups
   («Ждём ответа», «В GitHub Actions», «Завершились», «Не успели начаться») are `tc-kicker` headings over a kit
   `List`. Each row is a static `ListRow align="start"`. Its title is the status
   sentence in `--text` at regular weight, so a long one reads as prose. The facts and «Стоимость неизвестна» are the
   subtitle in `--text-3`. The help or the GitHub link is the detail slot. Runner names never break across lines.
8. **Row chips repeat the words and never carry them alone.** «Ждём» is neutral with the chip's static dot (no pulse).
   «Не на связи» is `warning` with the `offline` glyph, because it may need the owner. «GitHub» is neutral with the
   `github` glyph. «Завершено» is `success` with `check`. «Отменено» is neutral. On the phone the chip moves above the
   sentence. It is `aria-hidden`, so the reading order stays words first.
9. **"Что можно сделать"** is a disclosure in the row's detail slot. The summary is in `--accent-text` with a chevron
   that turns `--dur-base` and stays still under reduced motion. It holds a numbered list in `--text-2`, and its two
   links are 44 px tall.
10. **Start buttons while stopped** are the kit's `Button off`: dashed `--border-strong`, `--text-2`, full opacity, so
    they pass AA. The reason sits right under each button in `--text-2`. The queued job keeps `JobHeldLine` (the
    `--warning-text` hourglass) with «Ждёт: работа остановлена».
11. **The example data agrees with itself.** harbor is stopped by its budget, so it has no jobs; storify is paused.
    Every job in the examples is in atlas, the atlas team run is the one that «Продолжит прогон», and the board's lanes
    hold the tasks the stop page names.
12. **Motion.** No new motion. The sheets use the kit's rise and settle, which collapse under reduced motion. The row
    moving between groups is instant (spec).
13. **Contrast.** A script measured every visible text pair in 14 states × 3 widths × 2 themes (2,482 text elements).
    The lowest is 4.78:1: the sidebar's «Проекты» kicker, which the shell already has. Every text pair this feature adds
    is at least 5.25:1. No width had horizontal scroll, and no element went past the right edge, at 1280, 390 or
    320 px.
