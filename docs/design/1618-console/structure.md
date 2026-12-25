# Console structure: what to merge, move or remove, and the design viewer (#1618)

A proposal for the owner to approve. It rests on [audit.md](audit.md) (causes C1–C10). Nothing here is built
before the approval. Labels are given as «ru» / "en"; ru uses formal «вы».

Cost: **S** is one small PR (routes, copy), **M** is one slice, **L** is several slices.

## 1. The job the structure serves

One owner, on an iPhone and a Mac equally, does four things, in this order of frequency:

1. **Decide** what the team asks (questions, designs, releases).
2. **Talk** to the PM.
3. **Look** at where the work is and why it stands still.
4. **Tune** the team, the money and the connections; rarely.

Today six account entries, six project tabs, three header links and a pane compete for the same level. The proposal
gives each job one home (rule of C5).

## 2. Proposals

### 2.1 «Ждут вас» and the project's «Вопросы»: merge

- **Now.** `/needs-you` and `/p/:slug/questions` render the same cards with the same actions (audit screens 1, 11).
- **Proposal.** One inbox, «Ждут вас» / "Needs you". The project tab «Вопросы» goes. Every project badge and link
  opens `/needs-you?project=<slug>`: the same list with the project filter set and shown as a removable chip.
  «Ответить по очереди» and «Одобрить советы команды» work on the filtered list.
- **Why.** One list to keep in mind and one badge to trust. With one project the two screens are already identical.
- **Cost.** M. The filter and the redirect, including the push link `questions/recommended`, which must still open
  the confirmation.
- **Lost.** Answering without leaving the project's sections. The chat rail of #1611 keeps the top three questions
  of the project one click away.

### 2.2 «Уведомления» and «Решения»: fold into «Ждут вас»

- **Now.** Two top-level entries. Notices is mostly empty (screen 2). A decision is an answered question, shown in
  another place.
- **Proposal.** «Ждут вас» gets three views in one switch:

  | View                                  | Holds                                                               | Badge                        |
  | ------------------------------------- | ------------------------------------------------------------------- | ---------------------------- |
  | «Ждут · 9» / "Waiting · 9"            | questions, setup alerts, the budget stop                            | the sidebar count            |
  | «К сведению» / "For your information" | today's notices (runners, limits)                                   | a dot when unread, no number |
  | «Решено» / "Decided"                  | today's decision log with its search, filters, import and supersede | none                         |

  The phone's bell button goes; a notice push opens «К сведению».

- **Why.** The question, the event and the decision are one thread. Three entries become one, and the count means
  only "you must act".
- **Cost.** M. Three pages become child routes of one page; the stores stay.
- **Lost.** One-click access to the log from the sidebar (two clicks now). The bell as a separate signal. A member
  sees no «К сведению» (owner only today), so the switch has two views for them.

### 2.3 «Аналитика» and «Лимиты»: out of the top level

- **Now.** Both are top-level. Analytics is also a project-header link to the same page with `?project=`.
- **Proposal.**
  - Project analytics becomes a project section: `/p/:slug/analytics`.
  - The all-projects comparison becomes the second view of «Проекты»: «Список» / "List" and «Аналитика» /
    "Analytics". It exists only with two or more projects.
  - «Лимиты» moves to the foot of the sidebar beside «Настройки»: account matters, opened when something stalls.
    The board's stall reason links to it.
- **Why.** Analytics is read per project. Limits is account upkeep, not a daily destination.
- **Cost.** S for Limits (placement only). M for Analytics (a route under the project, the remembered choice).
- **Lost.** Nothing with one project. With several, the comparison is one click deeper.

### 2.4 Project settings and analytics: into the project's sections

- **Now.** Two links in the project header outside the tabs. Settings opens `/settings/projects/:slug`, where the
  tabs vanish and «Назад» says «Все проекты» (screen 9).
- **Proposal.** Both are sections of the project, last in the list: «Аналитика» / "Analytics" and
  «Настройки проекта» / "Project settings" at `/p/:slug/settings` with the same sub-pages (setup, team, GitHub
  Actions, environment). The account's «Настройки» keeps its list of projects as links into them.
- **Why.** The owner stays in the project. The header keeps one thing: the screen's main action.
- **Cost.** M. The pages move from `pages/settings` to under the project route; the `canDeactivate` guard of the
  team page moves with it. Two «Настройки» in one sidebar are told apart by the word «проекта».
- **Lost.** Nothing.

### 2.5 «Все проекты» with one project: skip it

- **Now.** With one project the overview repeats the sidebar (screen 4).
- **Proposal.** With one project there is no «Проекты» entry; `/overview` redirects to the project. «Добавить
  проект» stays at the foot of the sidebar and in Settings. With two or more, «Проекты» / "Projects" appears. The
  «Пульс команд» monitor goes: its four numbers become one line under the title.
- **Cost.** S.
- **Lost.** The «Доступны на GitHub: N» hint with one project; it is shown inside «Добавить проект».

### 2.6 «Артефакты» and «Демо»: one design section, no demo tab

- **Now.** «Артефакты» is a canvas where nothing can be decided. «Демо» repeats the release card and the design
  cards of the inbox and adds a stage link (screens 17, 18).
- **Proposal.**
  - «Артефакты» becomes «Дизайн» / "Designs": the design viewer of section 5.
  - The «Демо» tab goes. The release card stays in «Ждут вас». The demo's own content (stage link, what went in,
    checks) is a panel that opens from the sprint's demo chip on the board («Демо 1 января · через 7 дней») and
    from the release card's «Подробнее».
- **Why.** A design is decided where it is seen. A release is decided in the inbox like every other question. A tab
  that is empty for most of the sprint goes.
- **Cost.** L for the viewer (section 5). S for the demo panel.
- **Lost.** A permanent «Демо» place. The stage link is on the board header all sprint long.

### 2.7 «До цели» and «Доска»: one section

- **Now.** Both show the sprint's progress and the same blockers (screens 14, 16).
- **Proposal.** One section, «Доска» / "Board", with one header: sprint, done of total, demo date, «Мешает: 4»,
  «Расхождений: 1». Under it a switch:
  - «Задачи» / "Tasks": the lanes. The «Блокеры» lane shows the reason per task as «До цели» does (waits for you,
    for someone outside, for another task).
  - «План» / "Plan": epics with progress, «Дальше» (the order the team will take tasks), discrepancies.
  - «PR»: the open pull requests.

  The five stat tiles go; the header line carries the same numbers. Runner jobs, «Запустить сейчас» and the team
  card leave the board for «Команда» (2.8). «Найти задачу» becomes the board's search field.

- **Why.** One answer to "where is the sprint". The work leads the screen, not the launch controls.
- **Cost.** L. The board widget is rebuilt; the Goal widget's blocks are reused.
- **Lost.** Goal as a calm one-screen summary. The «План» view is that summary without the repeated sprint panel.

### 2.8 The run graph: becomes the «Команда» section, list first

- **Now.** A pane behind the board. It draws the fixed pipeline; idle, every node says «свободна». On the phone it
  is already a list (screen 19).
- **Proposal.** A project section «Команда» / "Team" at `/p/:slug/team`:
  1. A status line: working, idle, paused, or standing and why (runner offline, limit, budget), with the action
     that resolves it.
  2. «Сейчас» / "Now": one row per role that is working or waiting: role, task, since when. «Ждёт вас: 9» is a row
     that links to the inbox.
  3. «Очередь и последние задания» / "Queue and recent jobs": one line per job; details open on tap.
  4. «Схема» / "Diagram": the graph as a second view, from 1000 px only. A node opens the role's details; a model
     change there is a link to «Настройки проекта» › «Команда», not an instant save (S10 P2-5).
- **Why.** The owner's question is "does it work, on what, what is stuck". The pipeline's shape changes rarely.
- **Cost.** M. The steps view exists (`run-view`); jobs move from the board.
- **Lost.** The graph on the phone, where it is not a graph today. Changing a model in one tap from the diagram.

### 2.9 The «Действия» pane: dissolve

- **Now.** A pane (K) with status, pause and resume, run now, sprint commands, ask the PM, batch approve and
  snooze. It is the third launch surface (S10 P2-16) and repeats the status.
- **Proposal.** Each command lives with its object:

  | Command                                    | New place                                                             |
  | ------------------------------------------ | --------------------------------------------------------------------- |
  | Status, run log                            | «Команда»: the status line                                            |
  | «Приостановить» / «Возобновить»            | «Команда»: the status line's action; the paused banner stays app-wide |
  | «Запустить сейчас» (planning, dev, review) | «Команда»: the main action's menu                                     |
  | «Перенести демо», «Создать спринт»         | «Доска»: the sprint header's menu                                     |
  | «Попросить PM»                             | «Чат»: the same request is a message; the button opens the composer   |
  | «Одобрить советы команды»                  | «Ждут вас» (already there)                                            |
  | «Отложить уведомления»                     | «Настройки проекта» and the project chip's menu in «Ждут вас»         |

  K opens «Команда». On «Проекты», a card's «Действия» button becomes a menu with pause or resume and «Открыть
  команду».

- **Why.** One launch surface, one status. The header is free for the screen's main action.
- **Cost.** M, after 2.7 and 2.8.
- **Lost.** Every command from any screen in one press. Mitigation: K still leads to the commands of the team.

### 2.10 Two looks: keep one

- **Now.** Settings offers «Классический» and «Пульт». Every screen is designed and tested twice.
- **Proposal.** The chosen direction replaces both; the switch goes. Light and dark stay.
- **Cost.** S to remove, and it halves the cost of every later slice.
- **Lost.** The choice of look.

## 3. Resulting navigation

Project sections, in order: «Чат» / "Chat", «Доска» / "Board", «Команда» / "Team", «Дизайн» / "Designs",
«Аналитика» / "Analytics", «Настройки проекта» / "Project settings". A project opens on «Чат» (on «Доска» while
the chat is switched off).

Placement is the direction's choice. The recommendation: on the desktop the sections are rows under the current
project in the sidebar, not a second strip in the page header; on the phone they are the bottom bar.

### Desktop

```
One project                 Several projects              Member, restricted
--------------------------  ----------------------------  ----------------------------
Ждут вас              9     Ждут вас               16     Ждут владельца
                            Проекты
team-console                ПРОЕКТЫ                       ПРОЕКТЫ (only theirs)
  Чат                       alpha                   4     alpha
  Доска                       Чат                           Чат          (read only)
  Команда                     Доска                         Доска
  Дизайн                      Команда                       Команда      (no launch)
  Аналитика                   Дизайн                        Дизайн       (no decision)
  Настройки проекта           Аналитика                     Аналитика
                              Настройки проекта
                            beta                   12
                            gamma
--------------------------  ----------------------------  ----------------------------
+ Добавить проект           + Добавить проект             Настройки (this device)
Лимиты                      Лимиты
Настройки                   Настройки
```

- Only the current project is unfolded. Pinned projects and «Ещё N» work as today.
- **Member.** The inbox is called «Ждут владельца» / "Waiting for the owner": the cards are read-only and say who
  decides, and there is no count. No «К сведению», no «Лимиты», no «Настройки проекта», no «Добавить проект»
  (each answers 403 today). «Решено» shows scope and design decisions of their projects, as today. Not verified:
  what a member may write on the board.

### Phone

The bottom bar has five places. The first is the account's inbox; the rest belong to the project named in the top
bar. Tapping the name opens the project list.

| Slot | One project    | Several projects               | Member            |
| ---- | -------------- | ------------------------------ | ----------------- |
| 1    | «Ждут вас» · 9 | «Ждут вас» · 16 (all projects) | «Ждут владельца»  |
| 2    | «Чат»          | «Чат»                          | «Чат» (read only) |
| 3    | «Доска»        | «Доска»                        | «Доска»           |
| 4    | «Дизайн»       | «Дизайн»                       | «Дизайн»          |
| 5    | «Ещё» / "More" | «Ещё»                          | «Ещё»             |

«Ещё» opens a sheet: «Команда», «Аналитика», «Настройки проекта»; below a rule «Проекты» (several only), «Лимиты»,
«Настройки», «Добавить проект». The top bar holds the project name and the screen's main action; the bell, the
gear and the sliders go.

## 4. Routes

Every old address keeps working through a redirect; query parameters are kept.

| From                                                        | To                                                           | Note                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------- |
| `/`                                                         | last place, else `/needs-you`                                | unchanged                               |
| `/needs-you`                                                | `/needs-you`                                                 | view «Ждут»                             |
| `/notices`                                                  | `/needs-you/updates`                                         | push links land here                    |
| `/decisions`                                                | `/needs-you/decided`                                         | `?project=&epic=&kind=&q=` kept         |
| `/decisions/import`                                         | `/needs-you/decided/import`                                  |                                         |
| `/overview`                                                 | `/overview`; with one project `/p/:slug`                     | label «Проекты»                         |
| `/analytics`                                                | `/overview/analytics`; with one project `/p/:slug/analytics` | `?range=` kept                          |
| `/analytics?project=:slug`                                  | `/p/:slug/analytics`                                         |                                         |
| `/limits`                                                   | `/limits`                                                    | `?runner=` kept                         |
| `/settings`, `/settings/runners`, `/settings/environment/…` | unchanged                                                    |                                         |
| `/settings/projects/:slug`                                  | `/p/:slug/settings`                                          |                                         |
| `/settings/projects/:slug/team`                             | `/p/:slug/settings/team`                                     | the unsaved-changes guard moves with it |
| `/settings/projects/:slug/actions`                          | `/p/:slug/settings/actions`                                  |                                         |
| `/settings/projects/:slug/environment/…`                    | `/p/:slug/settings/environment/…`                            |                                         |
| `/settings/projects/new`                                    | add project                                                  | unchanged                               |
| `/admin/…`                                                  | unchanged                                                    |                                         |
| `/p/:slug`                                                  | `/p/:slug/chat`                                              | `/p/:slug/board` while the chat is off  |
| `/p/:slug/questions`                                        | `/needs-you?project=:slug`                                   |                                         |
| `/p/:slug/questions/recommended`                            | `/needs-you/recommended?project=:slug`                       | still opens the confirmation (#1323)    |
| `/p/:slug/chat`                                             | unchanged                                                    |                                         |
| `/p/:slug/board`                                            | unchanged                                                    | `?view=tasks` (default), `plan`, `prs`  |
| `/p/:slug/goal`                                             | `/p/:slug/board?view=plan`                                   |                                         |
| `/p/:slug/find?q=`                                          | `/p/:slug/board?q=`                                          |                                         |
| `/p/:slug/t/:n`, `/p/:slug/prs/:number`                     | unchanged                                                    | panes beside the board                  |
| `/p/:slug/run`                                              | `/p/:slug/team`                                              |                                         |
| `/p/:slug/artifacts`                                        | `/p/:slug/designs`                                           | opens the first waiting design          |
| —                                                           | `/p/:slug/designs/:id`                                       | new; `?screen=&compare=`                |
| `/p/:slug/demo`                                             | `/p/:slug/board?demo=open`                                   | opens the demo panel                    |

## 5. One main action per screen

| Screen                    | Main action                                                                         |
| ------------------------- | ----------------------------------------------------------------------------------- |
| «Ждут вас» · «Ждут»       | «Ответить по очереди · N» / "Answer in turn · N"                                    |
| «Ждут вас» · «К сведению» | none; each notice has its own link                                                  |
| «Ждут вас» · «Решено»     | search (the field has focus on arrival on the desktop)                              |
| «Проекты»                 | open a project; «Добавить проект» is secondary                                      |
| «Чат»                     | «Отправить» / "Send"                                                                |
| «Доска»                   | «Новая задача» / "New task" (T)                                                     |
| Task pane                 | «Изменить» / "Edit"                                                                 |
| PR pane                   | «Открыть на GitHub» / "Open on GitHub" until #1556 gives it more                    |
| «Команда»                 | «Запустить команду», or «Приостановить» while it runs, or the fix for what stops it |
| «Дизайн»                  | «Утвердить» / "Approve"                                                             |
| «Аналитика»               | the period switch; no button                                                        |
| «Настройки проекта»       | the first step that is missing; «Сохранить» on «Команда»                            |
| «Лимиты»                  | none while all is well; «Настроить раннер» when a limit stops work                  |
| «Настройки»               | none; a list                                                                        |
| «Раннеры»                 | «Подключить раннер» / "Connect a runner"                                            |
| Not found                 | «К проектам» / "To projects"                                                        |

## 6. Every present capability and its new place

| Capability today                                                                      | New place                                                     |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Answer a question; reason on reject; go, no-go, override                              | «Ждут вас» · «Ждут»                                           |
| «Ответить по очереди»; «Одобрить советы команды»                                      | «Ждут вас» · «Ждут», also on a project filter                 |
| Setup alert of a project; budget stop and «Возобновить на этот месяц»                 | «Ждут вас» · «Ждут»                                           |
| Design previews on a question card                                                    | the card's «Смотреть дизайн», which opens the viewer          |
| Notices list; open runners from a notice                                              | «Ждут вас» · «К сведению»                                     |
| Decision log: search, filters, edit date, supersede, import                           | «Ждут вас» · «Решено»                                         |
| «Решения проекта» link                                                                | «Решено» with the project filter                              |
| Project cards, state, countdown, pin and unpin                                        | «Проекты» · «Список»; pin stays in the sidebar                |
| Add a project; repositories available on GitHub; archive                              | «Добавить проект»; archive in «Настройки проекта»             |
| Analytics for all projects                                                            | «Проекты» · «Аналитика»                                       |
| Analytics of a project: period, spend, delivery, quality, load, tables, cost by stage | project «Аналитика»                                           |
| Limits now, runner usage, concurrency rule, costly tasks                              | «Лимиты» (sidebar foot; «Ещё» on the phone)                   |
| Chat: thread, suggestions, files, action cards                                        | «Чат» (#1611)                                                 |
| Sprint header, lanes, tier legend, move a task, PR list                               | «Доска» · «Задачи» and «PR»                                   |
| New task (T); edit, comment, attach, request a change                                 | «Доска» and the task pane                                     |
| Find a task                                                                           | the search field of «Доска»                                   |
| Epics, blockers by reason, discrepancies, «Дальше»                                    | «Доска» · «План»; reasons also in the «Блокеры» lane          |
| Move the demo; create a sprint                                                        | the sprint header's menu on «Доска»                           |
| Demo: stage link, what went in, checks                                                | the demo panel on «Доска»; the release card in «Ждут вас»     |
| PR page: gate and verdicts                                                            | the PR pane beside «Доска»                                    |
| Start and stop the team; run now; queue; recent jobs; run log                         | «Команда»                                                     |
| Pause and resume development                                                          | «Команда»; the paused banner everywhere                       |
| Team graph; role details                                                              | «Команда» · «Схема» (desktop)                                 |
| Quick model change from the graph                                                     | a link to «Настройки проекта» › «Команда»                     |
| Runner help entry («why no runner takes the work»)                                    | the status line of «Команда»; the sidebar entry stays         |
| Ask the PM (move a task, a sprint)                                                    | «Чат»                                                         |
| Snooze a project's notifications                                                      | «Настройки проекта»; the project chip's menu in «Ждут вас»    |
| Design canvas: all designs, filters, jump, themes, devices, rounds, links, decisions  | «Дизайн»: the list and the stage (section 7)                  |
| Design viewer: pictures, all screens, interactive version                             | «Дизайн»: the stage                                           |
| «Правка»: layers, block comments, send to the designer, withdraw, reply               | «Дизайн»: «Правка» on a live screen; comments from any screen |
| Setup checklist, GitHub Actions launch, project environment                           | «Настройки проекта»                                           |
| Team settings: set of models, roles, budget, rules, schedule, history, import         | «Настройки проекта» › «Команда»                               |
| GitHub connection, runners, install the app, push, language, theme                    | «Настройки»                                                   |
| Choice of look («Классический», «Пульт»)                                              | removed (2.10)                                                |
| Operator area                                                                         | `/admin`, linked from «Настройки» as today                    |
| Project switcher, skip link, shortcuts T and K                                        | the shell; K opens «Команда»                                  |

## 7. The design viewer, from the task

**Job.** The team changed a screen and waits. The owner wants to see what waits, compare it with what was, decide,
and go to the next one. On the phone as often as on the Mac.

**Entry.** A design card in «Ждут вас» («Смотреть дизайн» / "View the design"), a push, the «Дизайн» section. All
three open `/p/:slug/designs/:id` on the first design that waits, at its first changed screen. The viewer is a
route, not a dialog: the address can be shared and Back works.

**Reused.** The answer flow and its errors (`features/answer-question`), the picture viewer's stage, modes and
loading queue (`features/design-viewer`, `image-load-queue`), the live renderer, «Правка» (`features/design-edit`),
theme and device choice, rounds, stamps and links from the canvas.

### Layout

```
Desktop (>= 900)                                             Phone
+----------------+------------------------------------+     +----------------------+
| Ждут вас · 2   | #20 Экран дизайна и демо           |     | < Дизайн   1 из 2    |
|  #20 …         | Было | Стало | Рядом   iPhone Mac  |     | #20 Экран дизайна…   |
|  #21 …         | +--------------------------------+ |     | [ Было ][ Стало ]    |
| В работе · 5   | |                                | |     | +------------------+ |
| Утверждено · 9 | |          the screen            | |     | |    the screen    | |
| Влито · 62     | |                                | |     | +------------------+ |
| [ найти ]      | +--------------------------------+ |     | o o • o o o o  2/7   |
|                | ‹  2 из 7 · подпись  ›   [strip]   |     | Команда советует: …  |
|                | Команда советует: утвердить. …     |     +----------------------+
|                | [Утвердить] [Отклонить] Комментарий|     | Отклонить | Утвердить|
+----------------+------------------------------------+     +----------------------+
```

1. **What waits.** The list is grouped by state; only «Ждут вас» is unfolded, the other groups show a count. A row
   is the number, the title, a thumbnail and the count of screens.
2. **Before and after.** «Было» / "Before", «Стало» / "After", «Рядом» / "Side by side". Changed screens come
   first and are marked «Изменён» / "Changed" or «Новый» / "New".
3. **Decide.** The team's recommendation and what each answer leads to stand above the buttons (the «Если
   утвердите» and «Если отклоните» lines of the card). «Отклонить» asks «Что переделать» / "What to change"
   (required). «Комментарий» / "Comment" attaches a note to the current screen without deciding; notes ride along
   with a rejection.
4. **Next.** After an answer the bar turns into a receipt: «Утверждено. Команда берёт задачу в работу.» /
   "Approved. The team takes the task." and «Следующий дизайн · остался 1» / "Next design · 1 left". After the
   last one: «Все дизайны просмотрены» / "All designs reviewed" and «К доске» / "To the board". Nothing advances
   by itself.

### States

| State                  | What the owner sees                                                                                                                                                                                                                       | Way forward                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Nothing waits          | The list opens on «В работе». The stage: «Ничего не ждёт вашего решения» / "Nothing waits for your decision".                                                                                                                             | open any design                                                       |
| No designs at all      | «Дизайнов пока нет» / "No designs yet". «Они появятся, когда команда приложит экраны к задаче.» / "They appear when the team attaches screens to a task."                                                                                 | «К доске»                                                             |
| No pictures            | «Команда не приложила экраны» / "The team attached no screens". «Решить можно по описанию в задаче или попросить экраны.» / "Decide from the task's description or ask for screens." The decision bar stays.                              | «Попросить экраны» / "Ask for screens"; «Открыть задачу»              |
| New screen, no «Было»  | The compare switch is replaced by «Новый экран — сравнивать не с чем» / "New screen, nothing to compare with". «Стало» alone.                                                                                                             | —                                                                     |
| 78 designs             | Groups with counts; rows are drawn as they scroll into view; search by number or title («Найти дизайн» / "Find a design", key `/`). Only the open design's pictures load.                                                                 | —                                                                     |
| Partial GitHub read    | One line under the list title: «Показано не всё: GitHub отдал не все файлы.» / "Not everything is shown: GitHub returned only part of the files." If the open design is affected: «Вы видите 5 экранов из 9.» / "You see 5 of 9 screens." | «Повторить»; «Открыть остальные на GitHub»; approving asks to confirm |
| Loading                | A skeleton: six list rows and a stage frame in the device's proportions. A picture keeps its box while it loads.                                                                                                                          | —                                                                     |
| Failed load            | «Не удалось загрузить дизайны» / "Couldn't load the designs". «GitHub или консоль не ответили.» If an earlier read exists it stays, with «Показано на 12:28: обновить не удалось.»                                                        | «Повторить» / "Try again"                                             |
| One picture failed     | In the stage: «Этот экран не загрузился» / "This screen did not load". The other screens work.                                                                                                                                            | «Повторить»; «Открыть на GitHub»                                      |
| Changed after approval | The row is marked «Изменён после утверждения» / "Changed after approval" and moves back to «Ждут вас». «Вы утвердили вариант от 24 декабря. С тех пор изменено экранов: 2.» The compare reads «Утверждено» / «Сейчас».                    | «Утвердить изменения» / "Approve the changes"; «Отклонить»            |
| Answer failed to send  | The bar keeps the choice and the typed text: «Ответ не записан. Ничего не изменилось.» / "The answer was not recorded. Nothing changed." The known causes keep their own text (GitHub not connected, another owner, the task is closed).  | «Повторить»; the cause's own fix                                      |
| Offline                | «Нет сети. Ответ не отправлен, текст сохранён на этом устройстве.» / "You are offline. The answer was not sent; the text is kept on this device."                                                                                         | «Повторить» when the network is back                                  |
| Member                 | No decision bar: «Решает владелец» / "The owner decides".                                                                                                                                                                                 | —                                                                     |

Two of these need data the console does not have today (checked in `libs/shared/contracts/src/lib/design-board.ts`):
a «Было» picture per screen, and the commit an approval was given on. See question 3.

### Keyboard, focus, screen reader

| Key                 | Does                                                             |
| ------------------- | ---------------------------------------------------------------- |
| `←` `→`             | previous, next screen                                            |
| `Shift+←` `Shift+→` | previous, next design                                            |
| `B`                 | switch «Было» and «Стало»                                        |
| `A`                 | focus «Утвердить» (Enter confirms)                               |
| `R`                 | open «Отклонить» with focus in «Что переделать»                  |
| `C`                 | comment on the current screen                                    |
| `/`                 | search the list                                                  |
| `Esc`               | close the comment or the zoom, then leave the stage for the list |

- Keys work only outside text fields and are listed under «?». No decision is taken by one key press.
- Tab order: list, compare switch, device and theme, stage, screen strip, decision bar.
- Focus: on arrival, the design's title. After an answer, «Следующий дизайн». After the last one, the title of the
  finished state. After a failure, the error's «Повторить». Closing a comment returns focus to «Комментарий».
- A polite live region says «Экран 2 из 7: подпись» and «Было» or «Стало» on a change, and the existing «Ответ на
  #20 записан: утверждено» after an answer. Each picture has the existing alt «Экран 2 из 7: подпись».
- Reduced motion: screens and the compare switch change at once, with no slide.

### Phone

- The list is the section's first screen; a row opens the viewer full screen. The bottom bar gives way to the
  decision bar, which sits above the safe area: «Отклонить», «Утвердить», a comment button. All are 44 px or more.
- Swipe changes the screen; the arrows stay for those who do not swipe. Pinch zooms the picture.
- «Рядом» is not offered under 600 px; «Было» and «Стало» switch in place so the eye stays on one spot.
- «Правка» on the phone is view, select and comment, as today.

### What survives of the canvas

| Part of the canvas                                                            | Fate                                                                           |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Pan and zoom camera, minimap, zoom levels, the canvas grid, the 72 % tall box | Removed. They serve looking at 78 designs at once, which nobody reads at 27 %. |
| Filters «Ждут вас», «В работе», «Влито»                                       | Become the list's groups.                                                      |
| «Перейти к дизайну» (J)                                                       | Becomes the list search.                                                       |
| Theme and device choice, the fallback when only one theme exists              | Kept in the stage.                                                             |
| Rounds, stamps, links to the task, the PR and the decisions                   | Kept: in the list row and under the design's title.                            |
| Live frames and «Правка»                                                      | Kept in the stage.                                                             |
| The frame of one design with all its screens                                  | Kept as the stage's «Все экраны» / "All screens" view.                         |
| The picture loading queue                                                     | Kept.                                                                          |

Lost: seeing every design of the project side by side. If the owner misses it, a flat page of thumbnails by group
gives the same overview without a camera.

## 8. Order and dependencies

1. S: the two bugs of the audit (points 15, 16), the Limits placement, the single-project redirect.
2. The viewer (2.6, section 7) and the chat (#1611) with the chosen direction.
3. The inbox (2.1, 2.2).
4. The board and the team (2.7, 2.8), then the pane (2.9).
5. Project settings and analytics under the project (2.3, 2.4).

## 9. Acceptance additions for the PM

- Every address in the route table opens its new place with its query kept; push links included.
- With one project the sidebar has no «Проекты» entry and `/overview` opens the project.
- A design that waits opens in at most two actions from «Ждут вас», at its first changed screen.
- Each viewer state of section 7 has a test or a story; the keyboard table is covered by an e2e walk.
- No answer is sent by one key press, and no screen advances by itself after an answer.
- Every screen has one primary button at most (section 5).
- A member sees no control that would answer 403.

## 10. The owner's decisions (2026-12-25)

- **Direction:** «выбираю «Разбор» с изменениями и лентой из «Табло»». The rules are in [system.md](system.md).
- **One inbox and no canvas:** «да на оба». Sections 2.1, 2.2, 2.6 and 7 stand. Nothing the owner approved on the canvas is deleted.
- **«Было»:** «да на оба». The team attaches the picture to every PR that changes the interface; without it the console shows the
  last approved version of the screen.

With «Разбор» the sections of a project live in the top bar, not under the project in the sidebar (section 3): the direction has
no sidebar. «Сегодня» is the project's first section and takes over what the single-project overview would have shown.
