# Slices of the redesign (#1618)

Issues in order. Slices 1 to 9 are approved; **10 to 17 and B1 wait for the hub.** Rules and values: [system.md](system.md); structure and
routes: [structure.md](structure.md). Paths under `libs/console/` are written without that prefix. Every slice changes the six other locales
with ru and en when it changes copy, brings before and after pictures at 390, 1440 and 1920 px in both themes, and passes axe and the budgets
(initial 470 kB warning, 500 kB error; component style 4 kB warning, 8 kB error).

**Two sessions work next to this.** #1553 and #1555 own the chat's data and composer: `entities/chat`, `widgets/chat-thread`,
`features/send-message`. #1556 owns the PR page: `entities/gate`, `pages/project-space/src/lib/pr-section.page.*` (PR 1638 is open).
A slice marked **after #…** starts when their open PR on those files has merged, and says so on their issue.

## First: what the owner complained about

### 1. No lines behind text (S)

Issue #1641, approved.

Remove the page grid and the second grids: the shell's `<main>`, Limits, the session screen, monitors, the team graph, analytics, the design
canvas. A lint rule keeps them out.

- **Files:** `shared/ui/src/styles/base.css`, `shared/ui/src/tokens/tokens.css` (`--pult-grid`, `--grid-cell`), `shared/ui/src/lib/monitor/monitor.css`,
  `widgets/app-shell/src/lib/app-shell.html`, `pages/limits/src/lib/limits.page.ts`, `pages/analytics/src/lib/analytics.page.css`,
  `widgets/team-graph/src/lib/canvas/team-graph-canvas.css`, `widgets/design-canvas/src/lib/design-canvas.css`,
  `apps/console/src/app/session-expired.ts`, `apps/console-e2e/src/support/axe.ts`, `tools/design-lint/src` (new rule), `pult-contrast.spec.ts`.
- **Done when:** no text on any route has a line pattern behind it, in both looks; axe scans without the exception for decorative layers.
- **Conflicts:** none with #1553 or #1556.

### 2. One calm focus for every text input (S)

Issue #1642, approved.

The edge becomes ink and 2 px, no glow and no gap, from one token.

- **Files:** `shared/ui/src/tokens/tokens.css`, `shared/ui/src/styles/controls.css`, `shared/ui/src/lib/{field/field,number-input/number-input,time-field/time-field,date-picker/date-picker,select/select,search-field/search-field}.css`,
  `features/comment-item/src/lib/item-comment.css`, `features/send-message/src/lib/send-message.css`, `shared/ui/src/tokens/{role,pult}-contrast.spec.ts`.
- **Done when:** the eight inputs look the same on focus in a story; the change is at least 3:1; forced colours keep an outline.
- **Conflicts:** one rule in `send-message.css` (#1553, #1555): a small PR, merged between theirs. Closes the focus part of #1611.

### 3. The chat uses its space and reads well (M) — after #1553

Issue #1643, approved.

Centred conversation, rails with what waits and what is being worked on, replies as plain text on a solid page, link lists as rows, long
replies opened at their first line.

- **Files:** `widgets/chat-thread/src/lib/chat-thread.{html,css,ts}`, new `widgets/chat-thread/src/lib/chat-rail.*`,
  `entities/chat/src/lib/chat-message-row.{html,css}`, `pages/project-space/src/lib/{chat-section.page.ts,project-space.page.css}`,
  `shared/markdown/src/lib/markdown.ts` (link rows; also used by question cards), `apps/console-e2e/src/chat*.e2e.ts`.
- **Done when:** at 1440 and 1920 px no side of the conversation is an empty field; a reply line has at most 68 characters; a list of nine links
  with descriptions shows five and «Показать ещё 4»; the phone keeps one column.
- **Conflicts:** the action card (`chat-action-card.*`) is not touched.

### 4. The chat moves (M) — after slice 3

Issue #1644, approved.

Sent, queued, working with seconds, answer, failure and retry, «Новый ответ» when scrolled up; the new motion values for the whole console.

- **Files:** `shared/ui/src/tokens/{tokens.css,motion.ts}`, `shared/ui/src/styles/motion.css`, `widgets/chat-thread/src/lib/{chat-thread,chat-wake-line}.*`,
  `entities/chat/src/lib/chat-message-row.css`, `apps/console-e2e/src/{chat,monitor-motion,route-motion}.e2e.ts`.
- **Done when:** each event of the motion table in `system.md` has a test or a story; under reduced motion no animation runs. Closes #1611.

## Second: the new look

### 5. Type and colour of «Разбор», one look (L)

Issue #1649, approved.

The token values of `system.md`, IBM Plex Sans, ADR 0017 that supersedes 0002 and 0012, and the end of the two looks.

- **Files:** `shared/ui/src/tokens/{tokens.css,pult-contrast.spec.ts,role-contrast.spec.ts}`, `shared/ui/src/styles/base.css` (fonts), `apps/console/public/fonts`,
  `shared/ui/src/lib/button`, `features/skin-setting` (removed; the theme choice and `theme-color-sync.ts` stay), `apps/console/src/index.html`,
  `apps/console/src/app/{app.config,session-expired}.ts`, `pages/settings/src/lib/settings.page.html`, `apps/console/ngsw-config.json`, `docs/decisions/0017-*.md`, `CLAUDE.md`.
- **Done when:** every route is legible in both themes without a change of its own CSS; a stored choice of look is ignored without an error.
- **Risks:** the largest visual jump, so it ships in one PR behind no switch and is checked on all 22 routes. Live designs (`design.json`) render
  with the real kit, so old approved designs will show the new look; their pictures keep the approved one, and the viewer shows the picture for them.
  Plex Sans latin-ext has to be added from its OFL release: a new file in the repository.

### 6. The kit follows (M)

Issue #1650, approved.

Lists without cards, flat segmented control, left-aligned states, receipt with the drain line; new `skeleton` and `page-actions`.

- **Files:** `shared/ui/src/lib/{list,segmented,tabs,state-block,receipt,toast,recommendation,callout,banner,count-badge,chip,chip-pill,sheet,menu}`, new
  `shared/ui/src/lib/{skeleton,page-actions}`, `shared/ui/src/index.ts`, stories and specs beside them.
- **Done when:** each piece has stories for its states in both themes; no page shows a lone spinner where a skeleton belongs.

### 7. The top bar, «Ещё» and the project switcher (L)

Issue #1651, approved.

The sidebar goes; the phone bar gets five places; the switcher becomes a popover or a sheet with search.

- **Files:** `widgets/app-shell/src/lib/*`, `features/project-switcher/src/lib/*`, `pages/project-space/src/lib/project-space.page.*`, `entities/project/src/lib/space-routes.ts`,
  `shared/ui/src/lib/{top-bar,tab-bar,tabs}`, `apps/console-e2e/src/{keyboard-nav,narrow-layouts,phone-pass}.e2e.ts` and the page objects.
- **Done when:** every section is reachable by keyboard at 900, 1280 and 1920 px and on the phone; skip link, badges and shortcuts still work.
- **Conflicts:** `project-space.page.*` is the frame of the PR page; agree the day with #1556.

## Third: the screens

### 8. «Ждут вас»: one list (L)

Issue #1652, approved.

Questions of all projects, designs, actions, releases, setup alerts and the budget stop; views «Ждут», «К сведению», «Решено»; the project as
a filter; answer, receipt, next.

- **Files:** `pages/{needs-you,notices,decisions}`, `widgets/{question-list,answer-queue,notice-list,decision-log}`, `features/{answer-question,batch-approve,import-decisions,supersede-decision}`,
  `pages/project-space/src/lib/{questions-section.page.ts,project-space.routes.ts}`, `entities/{question,notice,push}`, `apps/console/src/app/app.routes.ts`, their e2e.
- **Done when:** every address in the route table still opens its place with its query, push links included; the count is the same in the bar and in the list.
- **Decided (owner, 2026-12-25, «да на оба»):** an answer is sent ten seconds after it was given, or when the console is closed if that is
  sooner; «Отменить» until then. An answer that did not arrive leaves the question in the list. The server accepts each answer once.

### 9. «Дизайн»: the review queue replaces the canvas (L)

Issue #1653, approved.

List by group, one design at a time, «Было» and «Стало» in one box, «Рядом», approve, reject, comment, «Правка» on live screens.

- **Files:** new `widgets/design-review`, new `shared/ui/src/lib/compare` (two pictures in one box), `features/{design-viewer,design-edit}`, `entities/{design,design-board}`, `pages/project-space/src/lib/{artifacts-section.page.ts,project-space.routes.ts}`,
  `entities/project/src/lib/space-routes.ts`; removed at the end: `widgets/design-canvas`. E2e: `artifacts`, `design-viewer`, `design-revision`, `designs-demo`.
- **Where the canvas's content goes:**

  | On the canvas today | New place |
  | --- | --- |
  | A design that waits | group «Ждут вас», first |
  | A design in work; one without pictures | group «В работе»; without pictures it says so and offers «Попросить экраны» |
  | An approved design, with its stamp | group «Утверждено», with its rounds and date |
  | A merged design | group «Влито» |
  | All screens and rounds of one design | «Все экраны» and the round picker of that design |
  | Links to the task, the PR and the decisions | the line under the design's title |
  | The owner's comments, edits and replies | the same design's notes; no record is moved or rewritten |
  | `/p/:slug/artifacts?f=<issue>&s=<screen>` | `/p/:slug/designs?f=<issue>&s=<screen>`, by redirect |
  | Links in old questions, pushes and chat | the same redirect; an unknown screen opens its design |

- **Done when:** a test lists every design the board API returns for the sample project and finds each in «Дизайн»; no file under `docs/design`, no revision
  row and no approval is deleted; the canvas is removed only in the slice's last commit.
- **Fallback for «Было»:** the last approved round comes from git through the API that serves design pictures today, so this part does **not** wait for R2. It is
  labelled «Последний утверждённый вид». If a round's approval cannot be tied to a commit, the viewer says that there is nothing to compare with.

### 10. Numbered marks on the picture (M) — after slice 9

- **Console:** `shared/ui/src/lib/compare` (marks), `widgets/design-review`, `libs/shared/contracts/src/lib/designs.ts` (optional marks per screen), `libs/worker/read-models/src/lib/designs`.
- **Plugin:** `reference/design-system.md` (the `screens.json` format), `agents/ui-designer.md`, `scripts/tc-design` (writes the coordinates when it takes the picture).
- **Done when:** a design without marks looks finished, with the plain list of changes.

### 11. «Сегодня» with the sprint axis (M)

- **Files:** new `pages/today`, new `shared/ui/src/lib/sprint-axis`, `entities/{sprint,question,team-run,runner-limits}` (read only), `pages/overview` (kept for several projects),
  `pages/project-space/src/lib/project-space.routes.ts`, `apps/console-e2e/src/{overview,overview-merged}.e2e.ts`.
- **Done when:** labels never touch at 360 px; a sprint without a demo date is drawn.

### 12. «Доска»: tasks, plan, PRs (L)

- **Files:** `widgets/{sprint-board,goal,task-screen}`, `features/{create-task,create-sprint,sprint-controls,move-item,find-item}`, `pages/project-space/src/lib/{board,goal,demo,find,task}-section.page.*`.
- **Conflicts:** the PR list links to #1556's page and does not change it. `task-screen` also belongs to #1555.

### 13. «Команда» and the end of the «Действия» pane (L) — after slice 12

- **Files:** `widgets/{run-view,team-graph,commands-panel,runner-help}`, `features/{orchestration,run-now,team-commands,project-dispatch,snooze}`, `pages/project-space/src/lib/{run-section.page.ts,space-pane.ts}`, `entities/team-run`.
- **Done when:** each command of the table in `structure.md` 2.9 has its new place and an e2e step; K opens «Команда».

### 14. «Аналитика» of a project (M)

- **Files:** `pages/analytics`, `widgets/analytics-dashboard`, `features/cost-breakdown`, `pages/project-space/src/lib/project-space.routes.ts`.
- **Done when:** each chart states its finding and has a table; with no data the page says when there will be some.

### 15. Settings of the project and of the account, «Лимиты» (L)

- **Files:** `pages/{settings,limits}`, `widgets/limits-panel`, `features/{team-config,team-quick-edit,schedule,limit-policy,runner-policy,actions-setup,push-subscribe,manage-runner,add-runner,archive-project,add-project}`.
- **Done when:** the settings template is the only one; the guard for unsaved changes works at the new addresses.
- Likely two PRs: the project's settings, then the account's.

### 16. The PR page in the new look (S) — after #1556

- **Files:** `pages/project-space/src/lib/pr-section.page.*`, `entities/gate/src/lib/*.{html,css}`. Style only; the content is theirs.

### 17. Clean-up (S), last

`--night-*`, `.tc-night`, role stripes, `monitor`, `frame`, `status-card`, `seal`, `paper-note`, the serif files, stories and e2e of the old look
(`pult-screens`, `monitor-motion`). Redirects stay.

## Blocked: pictures of «Было» on every PR

### B1. The team attaches «Было» (plugin) and the console shows it (console)

**Blocked by R2**, which the owner has to switch on in Cloudflare. **R2 alone is not enough:** ADR 0016, decision 6, says that a job reads files and never uploads them.
A job needs a narrow permission to upload pictures for its own PR, which changes the threat model (`docs/security/1555-file-attachments.md`) and needs a security review.

- **Plugin** (product-team-plugin): a «Before and after» block in the PR body rules of `skills/task/SKILL.md`; the same step in `agents/fullstack-dev.md`, `-light` and `-heavy`; the check in
  `agents/qa.md` and `reference/qa-checklists.md`: a PR that changes the interface and has no «Было» is an unmet criterion, unless the screen is new; an upload command in `scripts/pr`.
- **Console** (with #1556): `apps/api` (upload route for a job: `apps/api/src/attachments`, `apps/api/src/auth/policy.ts`), `libs/shared/contracts`, `entities/gate`, the PR page, and `shared/ui/src/lib/compare` from slice 9.
- **Until then** the PR page shows the last approved design of its task, if there is one, labelled as such.

## Order at a glance

| Can start now | Waits for a neighbour | Waits for an earlier slice | Blocked |
| --- | --- | --- | --- |
| 1, 2 | 3 (#1553), 16 (#1556) | 4 (3), 5 (1, 2), 6 (5), 7 (6), 8 to 15 (7), 10 (9), 13 (12), 17 (all) | B1 (R2, ADR 0016) |

After slice 7, slices 8, 9, 11, 12, 14 and 15 touch different widgets and can run in parallel, two at a time; each adds its own line to
`project-space.routes.ts`, which is the one file they share.
