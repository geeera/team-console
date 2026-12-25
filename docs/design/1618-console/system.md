# Design system of the console: «Разбор» (#1618)

The owner chose this direction on 2026-12-25: «выбираю «Разбор» с изменениями и лентой из «Табло»». It replaces
Paper Desk (ADR 0002) and «Пульт» (ADR 0012); the first token slice writes the ADR. This document is the source for the slices.
Raw values live only in `libs/console/shared/ui/src/tokens/tokens.css`; the names below are today's names unless marked **new**.

## 1. Principles

1. **One page, one question.** A screen shows one thing to decide or read, one main action, and where to go next.
2. **Order comes from size, weight and space.** Frames, glows, coloured stripes and grids do not carry hierarchy.
3. **Text sits on a solid colour.** Nothing is drawn behind words: no grid, no gradient, no picture.
4. **Colour has two meanings.** Accent: this waits for you. Red: this is broken. Everything else is ink.
5. **Every action answers.** Within 100 ms something on the screen says that the press was taken.

## 2. Tokens

### Type

One family for the interface, IBM Plex Sans in 400 and 600. The serif goes. Code blocks keep Source Code Pro. Issue and PR
numbers use the text face with tabular figures (`--font-id: var(--font-body)`).

| Token               | Now | New                         | From 1700 px | Used for                                          |
| ------------------- | --- | --------------------------- | ------------ | ------------------------------------------------- |
| `--fs-2xs`          | 11  | 12                          | 12           | the phone's tab labels only                       |
| `--fs-xs`           | 12  | 14                          | 14           | meta lines, captions                              |
| `--fs-sm`           | 14  | 15                          | 16           | the interface: rows, buttons, tables              |
| `--fs-md`           | 15  | 17                          | 19           | reading: question text, the PM's replies          |
| `--fs-input`        | 16  | 16                          | 16           | fields (iOS zooms below 16)                       |
| `--fs-lg`           | 18  | 17                          | 19           | card titles                                       |
| `--fs-xl`           | 22  | 20                          | 22           | section titles                                    |
| `--fs-2xl`          | 28  | 32                          | 40           | the page title                                    |
| `--fs-hero` **new** | –   | `clamp(34px, 5.4cqi, 56px)` | same         | the one sentence on «Сегодня» and «Всё разобрано» |

`--font-display` becomes the sans, `--fw-display` 600, titles at line height 1.12 and −0.015em. Reading text has line height 1.5
and at most 68 characters per line (`--measure: 68ch`). A question title longer than 90 characters is set at 23 px as a sentence.

**Font files.** `docs/design/fonts` holds Plex Sans latin and cyrillic (77 kB for both weights). The app also needs
latin-ext for Polish; that file is not in the repository, so the slice adds it from the same OFL release, with its licence.

### Colour

| Token                                        | Light     | Dark      |
| -------------------------------------------- | --------- | --------- |
| `--bg`, `--surface`                          | `#ffffff` | `#161819` |
| `--bg-sunken`, `--surface-2`                 | `#eff1f1` | `#25292b` |
| `--mat` **new** (behind design pictures)     | `#eceeee` | `#0e0f10` |
| `--text`                                     | `#14181a` | `#eceeed` |
| `--text-2`                                   | `#454d51` | `#bcc2c5` |
| `--text-3`                                   | `#5f676b` | `#9aa1a5` |
| `--border`                                   | `#e2e5e6` | `#2c3032` |
| `--border-strong`, `--control-edge`          | `#848b8f` | `#747c80` |
| `--accent`, `--accent-text`, `--focus`       | `#08686f` | `#7cc8cd` |
| `--accent-soft`                              | `#e3f0f1` | `#1b3234` |
| `--danger`, `--danger-text`                  | `#b3261e` | `#f2938a` |
| `--danger-soft`                              | `#fbeae8` | `#3a2220` |
| `--action` **new** (fill of the main button) | `#14181a` | `#eceeed` |
| `--action-contrast` **new**                  | `#ffffff` | `#14181a` |

- `--surface` equals `--bg` on purpose: a card is separated by space or a hairline, not by a second background.
- Success and warning have no hue. `--success-*` and `--warning-*` resolve to ink on `--bg-sunken`, and an icon carries the
  meaning. A warning that stops work is red.
- The role hues and the chart series stay inside analytics charts, where they tell series apart. Lists and headings do not use them.
- `--night-*`, `.tc-night` and the `--pult-*` tokens go when their last screen has moved.

Contrast, computed for both themes on `--bg`, `--bg-sunken`, the hover fill, `--mat` and both soft fills: the lowest text pair is
4.95:1 (`--text-3` on `--mat` or a soft fill, light); the lowest control edge is 3.05:1 (on `--bg-sunken`, light). `role-contrast.spec.ts`
pins the table.

### Space, shape, elevation

- Spacing keeps the 4 px scale. Page padding: 16 on the phone, 32 from 900, 48 from 1100, 72 from 1700 px of width.
- Between sections 40, between blocks of a section 24, between lines of one thing 4 to 8. Groups are told apart by space first,
  a hairline (`--border`) second, never by a frame inside a frame.
- Radii: controls and rows 10 (`--r-md`), pictures 8, sheets 16, pills only for chips a person can remove.
- **Three levels of elevation.** 0: everything on the page, no shadow. 1: a design picture on the mat. 2: what floats (menu, sheet,
  dialog, toast). `--shadow-1` is for level 1, `--shadow-2` for level 2. `--shadow-3` and the glows go.
- **No page grid.** `.tc-page-grid`, the monitor's grid, the team graph's grid and the analytics grid are removed. A `design-lint`
  rule forbids a repeating line pattern outside a chart or the date picker's hatched days.

### Focus

| Where                                                             | Look                                                                                                     |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Any text input, select, number, date and time field, the composer | The edge becomes ink and 2 px thick (1 px border plus 1 px inset). No glow, no colour, no gap, no shift. |
| Everything else, after a key                                      | A 2 px `--focus` ring, 2 px away, following the control's radius.                                        |
| Everything else, after a click or a tap                           | No ring. `data-input` already tells the two apart.                                                       |
| A heading focused on arrival                                      | No ring: it is not a control, focus only tells a screen reader where to start.                           |

The field's edge goes from `--control-edge` to `--text`: 5.2:1 between the two states in light and 3.7:1 in dark, and at least
15:1 against the page. The edge is drawn as an outline inside the field, so forced-colours mode shows it too.
It is one rule in the kit (`--field-focus-edge` **new**, on `.tc-input` and `.tc-field-edge`; slice 2, #1642), not seven copies: `field.css`, `number-input.css`, `time-field.css`, the
date picker, `send-message.css`, `item-comment.css` and the search field read it.

### Motion

| Token             | Now          | New            | Used for                                     |
| ----------------- | ------------ | -------------- | -------------------------------------------- |
| `--dur-fast`      | 140          | 120            | hover, press, a value that changes in place  |
| `--dur-base`      | 240          | 200            | content that replaces content                |
| `--dur-slow`      | 380          | 320            | the next item of a queue, a message, a sheet |
| `--ease-standard` | `(.2,0,0,1)` | `(.2,.8,.2,1)` | everything that enters or moves              |

| Event                    | What moves                                                                                                        |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Press                    | the control gives to 0.97 for 120 ms                                                                              |
| Answer recorded          | the action bar becomes a receipt (up 10 px, 240 ms), the check draws itself, a line drains over the undo time     |
| Next item                | the answered row leaves to the left, the list closes the gap, the next page rises 28 px                           |
| Queue empty              | «Всё разобрано» with the check; nothing loops                                                                     |
| «Было» / «Стало»         | the pictures cross-fade in the same box; nothing moves                                                            |
| Marks                    | appear with the picture in order, 30 ms apart                                                                     |
| Message sent             | the composer empties, the message rises 18 px                                                                     |
| PM waiting, then working | one line changes its words; the seconds count; only the dot of real work breathes                                 |
| Answer arrives           | the line gives way to the answer; if the reader has scrolled up, nothing jumps and a «Новый ответ» button appears |
| Failure                  | the line says what failed, with «Повторить»; no shaking                                                           |
| Loading                  | skeletons in the shape of what comes, after 200 ms; never a lone spinner on a page                                |
| Phone, one level deeper  | the page slides in 32 px from the right, back slides out                                                          |

Only `transform` and `opacity` move. Under reduced motion every change is instant, dots stand still, the drain line is hidden and
the seconds still count. Nothing depends on motion to be understood.

## 3. Layout

- **The top bar** (56 px) is the whole navigation from 900 px: the project switcher, then the sections, then the account. The
  sidebar goes. Sections: «Сегодня», «Ждут вас», «Чат», «Доска», «Команда», «Дизайн», «Аналитика», «Настройки». What does not fit
  moves into «Ещё», from the right.
- **The phone** has five places: «Ждут вас», «Чат», «Доска», «Дизайн», «Ещё». «Ещё» holds «Сегодня», «Команда», «Аналитика»,
  «Настройки» and the account.
- **Four page templates**; a page picks one:

| Template         | From 900 px                                                            | Screens                                          |
| ---------------- | ---------------------------------------------------------------------- | ------------------------------------------------ |
| Queue            | list (`clamp(320px, 26%, 440px)`), page, action bar at the bottom      | «Ждут вас», «Дизайн»                             |
| Page with a rail | work in the middle, a quiet rail beside it; a second rail from 1500 px | «Чат», «Доска», «Команда»                        |
| Document         | one column up to 1120 px, centred                                      | «Сегодня», «Аналитика», task and PR on the phone |
| Settings         | section list on the left, one form column up to 720 px                 | «Настройки» of the project and of the account    |

- **One scroll per column.** No box scrolls inside a scrolling page.
- **The main action** sits in the action bar at the bottom right for a queue, at the top right for a page. One filled button per screen.
- **Width is used by adding a neighbour, not by stretching text.** Below 900 px the list and the page are two steps.
- **Empty, error and loading** use the template of the screen they replace, so nothing jumps when the content arrives.

### Chat

The owner's first real answers showed two facts to design for: long lists of links with descriptions, and reply text on a grid.

- The conversation is a column of 68 characters in the middle, on a solid page; what waits and what is being worked on stand in the rails.
- The PM's reply is plain text at the reading size: no bubble, no serif. The owner's words sit on `--bg-sunken`.
- **A list of links** (three or more items that each begin with a link) becomes link rows: the title on its own line, the
  description under it in `--text-2`, a hairline between, the site's name for an outside link. A link to a task, PR, design or
  question of this project takes its icon and number. More than six rows: the first five and «Показать ещё N».
- Headings in a reply are 17 px and bold, never page titles. Tables scroll inside their own box. Code wraps on the phone.
- A reply taller than the window starts at its first line, not at its end.
- The composer keeps one width with the conversation and stays at the bottom.

## 4. Kit

| Piece                                     | Today                                                                          | Change                                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Button                                    | `button`                                                                       | `primary` reads `--action`; `secondary` loses its frame and gets a hover fill; press gives     |
| Fields                                    | `field`, `number-input`, `time-field`, `date-picker`, `search-field`, `select` | the one focus rule; edge `--control-edge`                                                      |
| List row                                  | `list`                                                                         | no card around lists; hairlines; the current row is a `--bg-sunken` fill                       |
| Segmented                                 | `segmented`                                                                    | flat track, the chosen part on `--bg`                                                          |
| Tabs, top bar, tab bar                    | `tabs`, `top-bar`, `tab-bar`                                                   | the desktop top bar with «Ещё»; an underline for the current section                           |
| State block                               | `state-block`                                                                  | left-aligned, page title size, says what to do next                                            |
| Receipt, toast                            | `receipt`, `toast`                                                             | the drain line; undo time from `--undo-ms`                                                     |
| Recommendation, callout, banner           | same                                                                           | text with an icon, no coloured stripe or fill, except a failure                                |
| Card, status card, frame, monitor         | `card`, `status-card`, `frame`, `monitor`                                      | `card` stays for an object inside a conversation; the other three leave with their last screen |
| Chip, chip-pill, count badge              | same                                                                           | a count is an accent number without a pill; chips only where they can be removed or chosen     |
| Seal, paper note, live glow, role stripes | `seal`, `paper-note`                                                           | go; the receipt is the moment of approval                                                      |
| **Action bar of a page** **new**          | –                                                                              | `page-actions`: advice at the left, actions at the right, the receipt in the same place        |
| **Skeleton** **new**                      | –                                                                              | `skeleton`: line, row, picture                                                                 |
| **Link rows** **new**                     | –                                                                              | used by the markdown renderer of the chat                                                      |
| **Compare** **new**                       | –                                                                              | two pictures in one box, «Рядом», numbered marks                                               |
| **Sprint axis** **new**                   | –                                                                              | days, today, demo, goal                                                                        |

`action-bar` already exists for folding toolbar actions, hence the other name for the new piece.

### Numbered marks

A mark is a 1 px outline around the changed place and a number at its corner, the same number as in «Что изменилось». They show on
«Стало» only. «Отличия» (D) switches them. Pointing at a line of the list lights its mark, and the reverse. On the phone the number stays
and the outline goes when the place is smaller than 44 px. Marks need coordinates from whoever makes the picture; a design
without them shows the plain list of changes.

### Sprint axis

One line with a tick for every day: the past is thick, «сегодня» is a pointer, the demo a diamond with its date and the days left, the goal a
flag. It stands on «Сегодня» under the sentence, full width. On the phone it shows three labels at most: today, demo, goal. When
two labels would touch, the later one moves below the line. Without a demo date the axis ends at the sprint's end. It is a picture with a text
alternative, and «Демо 1 января, через 7 дней» is also written beside it.

## 5. What each decision changes

- **One list «Ждут вас».** Questions, designs, actions, releases, the budget stop and setup alerts, across all projects, with the project as a
  removable filter. Views: «Ждут», «К сведению», «Решено».
- **No canvas.** See `structure.md` section 7 for the fate of each part. Every design stays reachable in «Дизайн», approved ones in
  the group «Утверждено» with their rounds, comments and links. Nothing is deleted from the repository or the database.
- **«Было».** Attached by the team to every PR that changes the interface; without it the last approved version, labelled
  «Последний утверждённый вид». A new screen says that there is nothing to compare with.

## 6. Choices made while drawing the eight screens

Direction `d` of the prototype settles what the sections above left open.

- **Titles.** A page name is 32 px. A task, a question and a design are objects: on the phone their title is 23 px.
- **720 to 899 px.** One column, 688 px wide, with the phone's bottom bar.
- **«Дизайн».** From 1200 px «Что изменилось» stands beside the picture. Marks are always `#08686f`, because the picture is always light.
  «Было» keeps the list of changes and hides the marks.
- **«Команда».** The status is the page title. Role details open in the right column, on the phone in a sheet. Jobs live here, not on the board.
  «Схема» appears from 1000 px. When the runner is away, no job and no resource line says it is running.
- **«Аналитика».** The conclusion is the title. Series are ink and the edge grey, the budget is a dashed line, every chart opens as a table.
- **«Настройки».** Every change goes through one save bar, and leaving with unsaved changes asks first. Archiving asks for the project's name.
- **Navigation.** Eight sections in the top bar; what does not fit goes to «Ещё». On the phone: «Ждут вас», «Чат», «Доска», «Дизайн», «Ещё».
- **Not drawn.** Tables and code in a chat reply. Slice 3 must design them.
