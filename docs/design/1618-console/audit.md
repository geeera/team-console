# Console audit for the redesign (#1618)

UX half of the audit. The visual directions are in `src/`; what to merge, move or remove is in
[structure.md](structure.md).

## Method and limits

- **Evidence.** 22 screens captured from `origin/dev` with mock data at 1440×900 and 390×844, dark and light, ru,
  plus measured facts per screen (typefaces, text sizes, control heights, framed boxes, grid layers, page height).
  The owner's own walk of 2026-12-25 (22 screens, dark, about 1500 px) was looked at and is not reproduced here.
- **Code.** Claims about behaviour were checked on `origin/dev` at `7003d79a`; file and line are given.
- **Severity.** P1 misleads the owner or stops the job. P2 costs time on every visit. P3 is polish.
- **Not checked.**
  - Motion and transitions: still pictures only, so C7 rests on the code and on one loading screen of the owner's walk.
  - The «Классический» / "Classic" look: every capture is the «Пульт» look.
  - en and the other five languages; 768 px; a member's session; a team that is running (the mock team is idle).
  - The PR page (`/p/:slug/prs/:n`) is not in the mock set; it was seen only in the owner's walk.
  - Contrast was not re-measured (S10 found no serious axe issue).

## What changed since the S10 audit

Reference: `origin/audit/1423-s10:docs/ux-audit/2026-12-S10.md`. Its findings are not repeated; ids below are its ids.

| S10 slice                    | State on `origin/dev`             | Seen in today's captures                                                                                                                                      |
| ---------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S10a (P1-1…3, P2-1…3)        | merged, #1566                     | Overview and board agree for `private-product`. P2-3 not checked: the mock sprint project is on GitHub.                                                       |
| S10b (P1-6, P1-7, P2-7…10)   | merged, #1520, #1574              | Skip link fixed in `app-shell.html:2`. Sidebar rows are links. The rest was not re-tested.                                                                    |
| S10c (P1-5, P2-11…13, P3-3…6) | merged, #1521, #1526, #1538       | 390 px is clean. P3-6 is only half fixed: the canvas still opens at 27 %. P3-4 stays by decision (#1532, #1611).                                              |
| S10d (P1-4, P2-4…6)          | merged, #1591                     | «Настройки проекта» is in the project header, projects are listed in Settings, the pane is called «Действия».                                                 |
| S10f (P2-19, P3-9…15)        | merged, #1575                     | Outline «Отозвать», start-aligned 404, grouped Needs-you header.                                                                                              |
| **S10e** (P2-14…18, P3-7, P3-8) | **no commit found**            | Still on the board: «Слот PM», «Запустить» twice plus «Запустить команду», runner jobs under «Задачи команды». P2-17 and P2-18 not checked (ru captures only). |

## Screens

Desktop is 1440 px, phone is 390 px. "Light" lists only what differs from dark. Causes C1–C10 are defined below.

| #   | Screen (route)                                              | The owner comes to                                    | What gets in the way: desktop                                                                                                                                                                                                                       | Phone                                                                                                                                                              | Light                                                                         | Sev | Causes             |
| --- | ----------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | --- | ------------------ |
| 1   | «Ждут вас» `/needs-you`                                     | answer what blocks the team                           | 19 framed boxes, three levels deep (card, «Команда советует», «Если утвердите»). Two columns of unequal cards, so the eye zigzags. The bulk action is as loud as the queue action. The same cards are on Questions and Demo.                        | 4303 px for 9 cards (5.1 screens, about 480 px a card). Two full-width buttons and a banner come before the first card, which starts at y≈190.                     | —                                                                             | P2  | C2, C4, C5, C9     |
| 2   | «Уведомления» `/notices`                                    | see what happened to the runners                      | A top-level place for a list that is usually empty; one line and one button on a 1184 px page.                                                                                                                                                      | Same; the bell in the top bar leads here too.                                                                                                                      | —                                                                             | P3  | C5, C6             |
| 3   | «Решения» `/decisions`                                      | find what was decided and why                         | Search and three filters above an empty state centred in the page while everything else starts at the left edge.                                                                                                                                    | Same.                                                                                                                                                              | —                                                                             | P3  | C4, C5             |
| 4   | «Все проекты» `/overview`                                   | pick the project that needs attention                 | «Пульс команд» is a 90 px monitor for four numbers, two of them dashes. With one project the page repeats the sidebar. Each card has its own «Действия» button. A second grid inside the monitor.                                                   | The card foot truncates «Открыть наст…» and «До цели · ниче…».                                                                                                     | The monitor stays dark on a light page.                                       | P2  | C1, C5, C6, C10    |
| 5   | «Аналитика» `/analytics`                                    | learn whether the team delivers and what it costs     | With little data: dashes, «мало данных для сравнения», an empty chart box. The h1 sits on a darker strip that cuts the grid. Project analytics is a second door to the same page from the project header.                                           | Same.                                                                                                                                                              | The whole page is dark beside a light sidebar; at 390 the dark field ends mid-page. | P2  | C1, C5, C6, C10    |
| 6   | «Лимиты» `/limits`                                          | see how much of the subscription is left              | Three grid layers. Four 120 px tiles say «до 1 сессии», «0 сессий», «нет», «неизвестно» in 28 px mono. Two meters of dashes with «Нет данных». The owner's question (how much is left, when it resets) has no answer above the fold.                | 2611 px (3.1 screens).                                                                                                                                             | The «Лимиты сейчас» monitor stays dark.                                       | P2  | C1, C3, C6, C10    |
| 7   | «Настройки» `/settings`                                     | change a connection, the language, a device setting   | A two-column label and content list here, a side index on Runners and Team, a checklist on project setup: three layouts for one area. A 52 px control beside 36 px ones.                                                                            | 1561 px. «Это устройство» comes first, which is right.                                                                                                             | —                                                                             | P3  | C4                 |
| 8   | «Раннеры» `/settings/runners`                               | check the machine works, connect one                  | 2036 px. Three paragraphs of explanation before the runner. Controls of 23, 28, 36 and 47 px on one screen.                                                                                                                                         | 2464 px; the runner card starts below the fold at y≈295.                                                                                                           | —                                                                             | P3  | C4, C9             |
| 9   | Project setup `/settings/projects/:slug`                    | see why the project is not working                    | Entered from the project, it leaves the project: the tabs go and the back link says «Все проекты». The fifth step is wrong for runner projects (point 16). «Проект готов» heads a list with one step still «Ждём».                                  | 1608 px.                                                                                                                                                           | —                                                                             | P1  | C5, C8             |
| 10  | «Команда» `/settings/projects/:slug/team`                   | set models, budget, roles                             | 28 controls of 28 px and 23 of 36 px; every role is a row of three selects. The same model can be changed from the run graph (S10 P2-5).                                                                                                            | 4900 px (5.8 screens), 53 controls.                                                                                                                                | —                                                                             | P2  | C4, C5, C9         |
| 11  | «Вопросы» `/p/:slug/questions`                              | answer this project's questions                       | The same cards as screen 1 with a «Решения проекта» link on top. 2024 px.                                                                                                                                                                           | 4622 px.                                                                                                                                                           | —                                                                             | P2  | C2, C5, C9         |
| 12  | «Вопросы», empty                                            | confirm nothing waits                                 | Good: one state with a way forward. Three different left edges (link, icon, text).                                                                                                                                                                  | Same.                                                                                                                                                              | —                                                                             | P3  | C4                 |
| 13  | «Чат» `/p/:slug/chat`                                       | ask the PM and get an answer                          | A 720 px column in a 1120 px body, 400 px empty. The grid runs behind the empty state and the chips. Nothing says who the PM is or whether it can answer now. Covered by #1611.                                                                     | The composer floats mid-screen under the chips; the lower half is empty grid.                                                                                      | —                                                                             | P2  | C1, C4, C7         |
| 14  | «Доска» `/p/:slug/board`                                    | see what is done, in work, stuck                      | Five stat tiles, then lanes, then PRs, then «Запустить сейчас», the team, the queue and the recent jobs in one right column (1868 px; in the owner's walk each finished job is a full table). Three launch buttons. Controls of 19 to 83 px.        | Three header buttons wrap into two rows and four tiles follow, so the first task is at y≈540 of 844. The tier legend buttons are 19 px tall.                       | The run mini-monitor stays dark.                                              | P2  | C2, C4, C5, C8, C9 |
| 15  | «Доска», no sprint, no runner                               | learn why nothing moves                               | The left column is one line; the right column carries the runner callout, the team and the queue. The reason («Нет раннера для этого проекта») is not the first thing on the page.                                                                  | Only «PR 0» and «Прогоны 0»; the runner callout is behind the second tab.                                                                                          | —                                                                             | P2  | C4, C6             |
| 16  | «До цели» `/p/:slug/goal`                                   | see how far the goal is and what blocks it            | The sprint monitor repeats the board's tiles («Готово: 10 из 20» in 28 px mono). «Что мешает» lists the board's blockers again. A second grid.                                                                                                      | 1913 px.                                                                                                                                                           | The sprint monitor stays dark.                                                | P2  | C1, C3, C5, C10    |
| 17  | «Артефакты» `/p/:slug/artifacts`                            | look at the design that waits and decide              | Opens at 27 % on every design at once: text is 3–5 px, frame controls are 8, 11 and 15 px tall. A design cannot be approved here; that is done on the question card. Header, filters and a notice take 240–370 px. The page is 921 px in a 900 px window, so it scrolls while the canvas pans. The minimap is unreadable. | The first frame is cut at the right edge; 26 controls are 17 or 23 px tall; the chip rail clips the third chip.                                                    | The canvas stays dark and fills the light page.                               | P1  | C1, C5, C6, C9, C10 |
| 18  | «Демо» `/p/:slug/demo`                                      | decide the release, open the stage                    | The first card is the release card of screen 1, the second is the design card of screens 1 and 11. The stage cannot be framed («Эту страницу нельзя показать в консоли»), so the tab adds a link and two lists.                                      | 3625 px; five controls of 20 px.                                                                                                                                   | —                                                                             | P2  | C5, C9             |
| 19  | «Команда» (run) `/p/:slug/run`                              | see whether the team works and on what                | The graph is the fixed pipeline of roles and models; when idle every node says «свободна». The «Вы» node says «ничего не ждёт» beside a sidebar badge of 9 (point 15). A second grid. Reached only through the board.                               | The graph becomes a 1511 px list of the same nodes.                                                                                                                | The canvas stays dark.                                                        | P1  | C1, C6, C8, C10    |
| 20  | Task `/p/:slug/t/:n`                                        | read or edit one task                                 | The pane squeezes the board to four tiles in a 2×2 grid; the page is 2632 px. (The mock task is missing, so the pane content was not audited.)                                                                                                      | A separate page; fine.                                                                                                                                             | —                                                                             | P3  | C4                 |
| 21  | «Найти задачу» `/p/:slug/find`                              | find a task by number or words                        | A whole page for one field, with an empty page below; no entry on the board itself.                                                                                                                                                                 | Same.                                                                                                                                                              | —                                                                             | P3  | C5                 |
| 22  | Not found                                                   | get back                                              | Fine since #1575.                                                                                                                                                                                                                                   | Fine.                                                                                                                                                              | —                                                                             | —   | —                  |
| —   | PR page `/p/:slug/prs/:n` (owner's walk only)               | see why a PR is not merged                            | One line in a full-width card and an empty page. Content is #1556.                                                                                                                                                                                  | Not captured.                                                                                                                                                      | Not captured.                                                                 | P3  | C6                 |

## System causes

One list. Each cause names the rule that ends it; the rules are inputs to the chosen direction, not a direction.

### C1. Grids are decoration behind text, and there are several

- **Evidence.** `.tc-page-grid::before` draws a 40 px grid under the whole page
  (`libs/console/shared/ui/src/styles/base.css:797-808`, `--grid-cell: var(--space-10)`). Headings, leads, links and
  the chat chips have no surface, so the lines cross them. Monitors draw a second grid: 9 of 22 screens have two grid
  layers, Limits has three. The canvas grid moves with the camera (`design-canvas.css:118-127`); the Analytics and
  team-graph grids start at their own corner (`analytics.page.css:14-17`, `team-graph-canvas.css:12-15`), so they are
  out of step with the page grid.
- **Screens.** All; worst on 4, 5, 6, 13, 14, 16, 17, 19.
- **Rule.** Text never sits on a grid. At most one grid on a screen, and only on a surface the owner pans (a canvas).
  A page has one background.

### C2. Every box has the same weight

- **Evidence.** Framed boxes per screen at 1440: Questions 19, Needs you 19, Artifacts 18, Board 14, Task 13, Demo 13.
  A question card nests three levels. Coloured top lines, a glow and a pill appear together on Limits and Analytics.
- **Screens.** 1, 5, 6, 11, 14, 17, 18.
- **Rule.** Two levels at most: the page and a card. Inside a card, parts are separated by space or a rule, not a
  frame. One accent per screen, and it marks the main action or the item that waits.

### C3. Three typefaces with no roles

- **Evidence.** 12 of 22 desktop screens use three faces. The serif sets the h1, card titles, state titles and the
  team's recommendation (16 serif nodes on Questions). Mono sets numbers at 28 px on Limits and Goal. Eight text sizes
  are in use (11, 12, 14, 15, 16, 18, 22, 28 px) and 5–8 on one screen.
- **Screens.** All; loudest on 1, 6, 11, 16.
- **Rule.** A role table: which face for interface text, which (if any) for titles, where mono is allowed (ids, code).
  Numbers use tabular figures of the interface face. Five sizes.

### C4. No page template

- **Evidence.**
  - Control heights at 1440, tiles excluded: 19, 23, 28, 30, 32, 35, 36, 39, 47, 52 px.
  - Width: chat 720 of 1120 px; Notices, Decisions, Find and the empty states use about a third of the page; the
    board, Needs you and Limits use all of it.
  - The main action is top right (Needs you, run), inside a card half-way down (board), at the bottom (chat), or
    absent (Goal, Analytics).
  - Height: 900 px (eight screens, mostly empty) to 2632 px (task).
  - Settings has three layouts.
- **Screens.** All.
- **Rule.** Three templates: a queue, a workspace with a pane, a form. Each fixes the title, the one primary action
  at the same place, the column widths and what scrolls. Three control heights: 28, 36, 44 px.

### C5. One object lives in several places

- **Evidence.**
  - A question card: Needs you, the project's Questions and Demo (the same two cards on all three captures).
  - Sprint progress: the overview card, the board tiles, the Goal monitor, the «Действия» status.
  - Launch: the board header, «Запустить сейчас» on the board, «Запустить команду», the «Действия» pane.
  - Blockers: the board lane and «Что мешает» on Goal.
  - A role's model: the run graph and Settings › Team.
  - Analytics and project settings: a sidebar or Settings entry and a project-header link to the same page.
- **Screens.** 1, 2, 3, 4, 5, 9, 10, 11, 14, 16, 17, 18, 21.
- **Rule.** One home per object. Any other place shows a count and a link to that home, never a second copy with
  its own actions.

### C6. Screens open on a container, not on the thing that waits

- **Evidence.** Artifacts opens on the whole canvas at 27 %; the design that waits is one click and a search away.
  The run page opens on the fixed pipeline. Limits, Analytics and the overview draw full monitors for «—», «нет»,
  «неизвестно», «Нет данных». The no-runner board hides the reason in the second column.
- **Screens.** 2, 4, 5, 6, 15, 17, 19, PR page.
- **Rule.** A screen opens on the next item of its job. A panel with no data is not drawn: one line says what is
  missing and when it appears. A blocking reason is the first thing on the page.

### C7. Nothing answers the hand

- **Evidence.** Loading is a title-only state block or a lone spinner (`tc-state-block kind="loading"`, for example
  `app-shell.html:68`; the owner's Demo capture is a spinner on an empty page). The kit has no skeleton; three features drew their own (design preview, attachment viewer, cost breakdown). A sent
  chat message, an answered card and a tab change swap content in place. Motion itself was not measured.
- **Screens.** All that load; 13 and 18 most.
- **Rule.** A load longer than 200 ms shows a skeleton of the final layout. Every action answers in place within
  100 ms (pressed, busy, receipt). List changes move for 150–200 ms and not at all under reduced motion.

### C8. Words are not tied to the data they describe

- **Evidence.** Points 15 and 16 below: an unknown count is worded as zero, and a setup step states a rule that
  stopped being true. S10e is unmerged, so «Слот PM», three launch verbs and «Задачи команды» for runner jobs remain.
- **Screens.** 9, 14, 19.
- **Rule.** Unknown is never shown as zero or as "nothing": it is worded as unknown or left out. A sentence about
  behaviour is chosen from the same state the behaviour reads. One glossary (S10 P2-14).

### C9. The phone is the desktop stacked

- **Evidence.** Heights at 390: Team settings 4900, Questions 4622, Needs you 4303, Demo 3625 px. A question card is
  about 480 px. On the board the first task is at y≈540. Controls under 44 px: board 19 px ×3, Demo 20 px ×4,
  Artifacts 17 and 23 px ×26. Six bottom tabs of 65 px each.
- **Screens.** 1, 8, 10, 11, 14, 17, 18.
- **Rule.** The phone is designed first. The first screenful holds the main item and its action. A card is folded
  to title, recommendation and actions; the rest opens on tap. Five tabs at most.

### C10. Dark "monitors" inside the light theme

- **Evidence.** In light: the whole Analytics page, «Пульс команд», «Лимиты сейчас», the Goal sprint panel, the run
  graph and the design canvas stay dark (`analytics.page.css:1-3` says so by design). At 390 the dark Analytics field
  ends mid-page.
- **Screens.** 4, 5, 6, 14, 16, 17, 19.
- **Rule.** A theme is whole. Only media (a screenshot, a live design) may differ from the page's theme.

## Points 15 and 16 of the issue

### 15. The run graph says nothing waits for the owner: confirmed, a bug

- **Where.** `libs/console/entities/team-graph/src/lib/team-graph.model.ts:333-336`:
  `const questions = graph.owner.openQuestions ?? 0`, then the state is `teamGraph.you.idle`
  («ничего не ждёт», `ru.json:4684`). The edge to the node does the same at line 468.
- **Why.** `apps/api/src/routes/team-graph.ts:191,199` reads questions only for a console-tracker project. A project
  on GitHub Issues gets `openQuestions: null`, and the comment at lines 166-167 says null is "not 0". The model turns
  it into 0.
- **Seen.** Mock capture `run-1440-dark.png`: «Вы · ничего не ждёт», sidebar badge 9, queue «в GitHub Issues».
- **Verdict.** File separately, `kind:bug`, `sev:medium`. Fix: for `null`, either read the count the shell already
  has (`needsYou` per project) or show no state line; never «ничего не ждёт». It does not depend on the redesign.

### 16. Project setup says the PM does not answer without the routine token: confirmed, a bug

- **Where.** `libs/console/entities/project/src/lib/project-setup.ts:114` marks the `routine` step `missing` for every
  project without the secret. The copy is `ru.json:1710` («Секрета {{secret}} нет. Пока его нет, PM не отвечает в
  чате.») and `en.json:1710`.
- **Why it is wrong.** A chat message queues a runner `chat` job (`apps/api/src/routes/chat.ts:201-208`,
  `apps/api/src/chat/chat-wake.ts`); neither file reads the routine token. The token still serves the routine-based
  «Запустить сейчас» of GitHub-mode projects (`apps/api/src/routes/team-commands.ts:815`).
- **Effect.** A project with a working runner and chat shows a missing setup step, and the summary counts it as a
  step left (`setupSummaryOf`, `project-setup.ts:147-158`), so the project never reads as ready.
- **Verdict.** File separately, `kind:bug`, `sev:medium`. Fix: the step is required only when the project launches
  through routines; its text says what the token is for («запуск по расписанию и «Запустить сейчас» через рутину»);
  with a runner serving the project the step is done or absent. It does not depend on the redesign.
