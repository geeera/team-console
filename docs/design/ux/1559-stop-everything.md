# UX spec: Stop everything (#1559)

Wireframe: `docs/design/ux/1559-stop-everything.html` (`?state=<id>&device=both|mac|phone|phone320`). The names, projects,
computers and times in it are invented.

## Job and entry points

**Who.** The account owner. Often on the phone, often away from the desk, and often worried: a run is spending
faster than expected, a PR looks wrong, a computer was lost, or a job is doing something it should not.

**Job.** Stop every piece of work in the account with one deliberate action. Then see what really stopped and what
has not reported yet. Later, after looking around, turn work back on as a separate step.

**Entry points.** One fixed place in the shell, on every screen inside the console (see "Where the control lives"). The
console's other "stop" controls stay as they are and solve smaller jobs: the run's «Остановить» (one run, #1035),
«Приостановить разработку» (one project), and cancelling one job. This control does not replace them and is not drawn
next to them.

## Words

| Concept | Russian | English | Why |
| --- | --- | --- | --- |
| the control | «Остановить всё» | "Stop everything" | the issue's name; short enough for a 320 px row |
| the state | «Работа остановлена» | "Work is stopped" | "остановлена" already means the owner's stop (`run.last.stopped`); "пауза" stays the project pause |
| turning it back on | «Возобновить работу» | "Resume work" | the console says «Возобновить» for every way back (`commands.resume.*`, `budget.stop.resume`) |
| the machine | «компьютер» in sentences, its runner name in lists | "computer" | the console already shows «раннер» on its own pages, so the result page links to «Раннеры». The sheet uses plain words |
| what a job loses | «доступ к консоли закрыт» | "its access to the console is closed" | this is what the server can promise. We never say "token" |
| unknown outcome | «ещё не ответил» | "hasn't answered yet" | never «остановлен» until the computer has said so |

## Where the control lives

**Mac (sidebar, ≥ the tablet breakpoint).** One `ListRow` at the bottom of the sidebar foot, under «Настройки», with a
divider above it. It has the `stop` icon (a square) and the label «Остановить всё». It uses the neutral tone, like
every other row: no red, no badge. The danger tone appears only on the confirm button inside the sheet. A quiet row at
the edge of the sidebar is easy to find when you look for it and does not make each screen look alarming. If it is
clicked by accident, the sheet catches it.

**Phone and tablet (top bar).** It is **not** an action in the top bar, so the «Ещё» fold never touches it. It is a row
in the navigation sheet that the bar's title opens on every screen (`projects-sheet.html`). It is the last row of the
navigation list, after «Лимиты», with the same divider and icon. The title button never folds (#1423 S9a keeps the
name's room even at 320 px), so the control is always **two taps away, plus the confirmation**. At 320 px the row is
one line, «Остановить всё». It is never truncated, because the sheet is full width.

Rejected:
- A top-bar icon. It folds into «Ещё» at 320 px, unpredictably, behind other actions.
- A floating button. It is always in sight, alarming, and the easiest thing to hit by accident.
- A keyboard shortcut. Too easy to fire by accident. It can come later, if ever.

**While work is stopped**, the same row becomes «Работа остановлена» with a `Chip` «Стоп», and it opens the stop page
(below). The stop control and the resume control are never the same element and never sit in the same place.

**Who sees it.** Only a person who owns at least one account. A member who owns nothing sees no row (ADR 0013:
start/stop is the account owner's alone).

## Flow

```mermaid
flowchart TD
  A[Any screen] -->|Mac: sidebar row / Phone: title, then row| B[Confirm sheet]
  B -->|Не останавливать / Esc| A
  B -->|Остановить всё| C[Stopping…]
  C -->|200: stop opened or already open| D[Stop page: result]
  C -->|offline before send| B1[Sheet: nothing stopped, retry]
  C -->|network lost / 5xx / timeout| U[Sheet: checking…]
  U -->|GET says stopped| D
  U -->|GET says not stopped| B2[Sheet: not stopped, retry is safe]
  U -->|GET fails too| B3[Sheet: unknown, retry is safe]
  D -->|polling| D2[Rows move from 'waiting' to 'stopped']
  D --> E[Banner on every screen, start buttons off]
  E -->|banner Подробнее / sidebar row| D
  D -->|Возобновить работу… at the bottom| R[Resume sheet]
  R -->|Возобновить| F[Stop page: resumed]
  R -->|409 another stop / already resumed| R2[Sheet: refresh]
```

1. The owner opens the control. The confirm sheet opens right away. It needs no read first, so it works on a slow
   network. The `Idempotency-Key` is made when the sheet opens.
2. «Остановить всё». The button reads «Останавливаем…», and the sheet ignores a second tap. `POST …/accounts/:id/stop`.
3. 200 (a new stop, or the stop that was already open): the sheet closes and the console goes to `/stop`. The
   result is drawn from the POST's answer, so no second round trip is needed. Focus moves to the page heading.
4. The stop page reads `GET …/stop` every 10 s while the tab is visible and any row is waiting. After 5 minutes it
   reads every 60 s, and again whenever the tab comes back into view. Rows move from «Ждём ответа» to «Завершились»
   as computers answer.
5. Every screen shows the stopped banner. Every button that starts work is off, with the reason.
6. Resume is at the bottom of the stop page, after the list and after "what will resume". It opens its own
   confirmation. The request sends the `stopId` the page showed.

**Several owned accounts.** A person who owns more than one account stops all of them with the one confirmation: "stop
everything" means everything they own. The sheet names the accounts. The client sends one POST per account in
parallel, and the result page has one section per account. If one account fails, its section has its own error and
«Повторить». Resume is per account (one section, one button). An atomic "all my accounts" route can come later.

## Confirm sheet (exactly one confirmation)

Kit `ConfirmDialog`, using its `title`, `items`, `note`, `action`, `busyLabel` and `errorMessage`. There is no typed
phrase, no checkbox and no field. Both sheets of this feature have items and no message, so the kit makes
`ConfirmOptions.message` optional. An item may have a lead in bold (the «Остановится:» run-in below): the kit's items
gain an optional `lead`. When the body scrolls under the footer, as at 320 px, the footer casts the kit's lifted shadow
(`tc-sheet__foot--lifted`). On the phone the confirm is the full-width primary of the sheet footer, in thumb reach. The kit's footer order
applies: the confirm comes first and «Не останавливать» sits below it.
The sheet never gets a default action: Enter does not confirm unless focus is on the button.

| Part | Russian | English |
| --- | --- | --- |
| title | **Остановить всю работу?** | **Stop all work?** |
| title, 2+ owned accounts | **Остановить всю работу в ваших аккаунтах?** | **Stop all work in your accounts?** |
| accounts line (2+ only) | Аккаунты: «Студия Север», «Личный». | Accounts: "North Studio", "Personal". |
| item: stops | **Остановится:** идущие задания отменятся, их доступ к консоли закроется сразу. На компьютерах, которые на связи, они прервутся в течение минуты. Новые задания не начнутся, расписания пропустят запуски. | **Stops:** running jobs are cancelled and lose access to the console at once. On computers that are online they end within a minute. No new jobs start, and schedules skip their runs. |
| item: may be lost | **Может пропасть:** несохранённая работа идущих заданий. То, что не отправлено в GitHub, удалится с компьютера. | **May be lost:** unsaved work of running jobs. Anything not yet pushed to GitHub is deleted from the computer. |
| item: kept | **Сохранится:** задачи, комментарии, PR и всё, что уже отправлено в GitHub. Решения, ответы и правка задач продолжат работать. | **Kept:** tasks, comments, PRs and everything already pushed to GitHub. Approving, answering and editing tasks keep working. |
| item: cannot stop (only when such projects exist) | **Не остановится:** сессии в claude.ai, которые уже идут в проектах на GitHub-трекере: storify. Новые из консоли не запустятся. | **Won't stop:** claude.ai sessions already running in projects on the GitHub tracker: storify. The console won't start new ones. |
| item: other accounts (only for a person who is also a member elsewhere) | Аккаунты, где вы участник, это не затронет. | Accounts where you're a member aren't affected. |
| note | Возобновить работу можно в любой момент, отдельной кнопкой на странице остановки. | You can resume work at any time with a separate button on the stop page. |
| confirm (danger) | Остановить всё | Stop everything |
| cancel | Не останавливать | Keep working |
| busy | Останавливаем… | Stopping… |

The sheet gives no counts of running jobs. Counts would need a read before the sheet could open, and they would be
stale by the time the owner taps. The result gives exact numbers.

**Sheet errors.** The sheet stays open. The message is an alert above the buttons, and the confirm label changes as
shown.

| Case | Russian | English | Confirm becomes |
| --- | --- | --- | --- |
| offline, known not sent | Нет сети. Ничего не остановлено. Попробуйте, когда связь вернётся, или остановите с другого устройства. | You're offline. Nothing was stopped. Try again once you're back online, or stop from another device. | «Повторить» |
| lost connection / 5xx / timeout (while re-reading) | Проверяем, остановилась ли работа… | Checking whether work stopped… | none: no confirm button while it checks; «Не останавливать» stays, held (`aria-disabled`) |
| re-read: not stopped | Работа не остановлена: консоль не приняла запрос. Повторите, это безопасно. | Work wasn't stopped: the console didn't accept the request. Try again; it's safe. | «Повторить» |
| re-read failed too | Не знаем, остановилась ли работа: связь прервалась. Нажмите ещё раз. Если работа уже остановлена, повтор ничего не изменит. | We don't know whether work stopped: the connection dropped. Press again. If work is already stopped, nothing changes. | «Остановить всё» |
| 403 (rights changed) | Остановить всю работу может только владелец аккаунта. Ничего не изменилось. | Only the account owner can stop all work. Nothing changed. | none, «Закрыть» |
| 401 session expired | Сессия истекла. Войдите снова, затем остановите работу. | Your session expired. Sign in again, then stop work. | «Войти» (returns to the current path) |

A retry is always safe because a repeat of the POST answers the open stop and writes nothing. That is why "unknown"
offers a plain retry and no warning.

## Result: the stop page `/stop`

An account-level route, like `/limits`, titled «Остановка работы» / "Stopping work". It is reachable from the banner,
from the sidebar or sheet row, and by URL. DOM order is the reading order on both widths. On the Mac it is a single
column, max 720 px.

| # | Block | Content |
| --- | --- | --- |
| 1 | Heading `h1` | «Работа остановлена» / "Work is stopped" |
| 2 | Who and when | «Остановили вы, сегодня в 14:05.» / "You stopped it today at 14:05." A co-owner: «Остановила Анна К., сегодня в 14:05.» |
| 3 | Summary line (`role="status"` for later changes) | «Отменено заданий: 6. Завершились: 2. Ждём ответа: 2. В GitHub Actions: 1. Не успели начаться: 1.» / "Jobs cancelled: 6. Ended: 2. Waiting for an answer: 2. In GitHub Actions: 1. Hadn't started: 1." Parts that are zero are left out |
| 4 | «Ждём ответа» / "Waiting for an answer" | jobs on computers that have not answered yet, first, because they are what may need the owner |
| 4b | «В GitHub Actions» / "In GitHub Actions" | Actions runs, matching the summary's separate count. Their access is closed, but they never answer the console, so they are neither waiting nor ended |
| 5 | «Завершились» / "Ended" | rows whose computer reported the end, newest first. Below them, under their own heading «Не успели начаться» / "Hadn't started", jobs no computer had taken |
| 6 | «Консоль не может остановить» / "The console can't stop" | GitHub-tracker projects (only if any) |
| 7 | «Пока работа остановлена» / "While work is stopped" | what is held: queue count, schedules, Run now, PM chat |
| 8 | «Возобновить работу» / "Resume work" (`h2`) | what will resume and what won't, then the button |

**Rows.** One row per cancelled job: what it was, which project, which task, which computer, and what we know. The
row is a kit `ListRow` with the status in words first. A `Chip` repeats the status and is never its only carrier.

| Row state | Chip | Russian | English |
| --- | --- | --- | --- |
| waiting, computer online | Ждём | Задание отменено. Ждём ответа от mac-studio, обычно до минуты. | The job is cancelled. Waiting for mac-studio to answer, usually under a minute. |
| waiting, computer offline | Не на связи | mac-mini не на связи с 13:52. Задание на нём может ещё идти. Когда компьютер выйдет на связь, задание прервётся в течение минуты: доступ к консоли у него уже закрыт. Даже без сети раннер должен прервать его сам не позже 15:40. | mac-mini has been offline since 13:52. The job may still be running on it. Within a minute of the computer coming back online, the job ends: its access to the console is already closed. Even offline, the runner should end it by 15:40 at the latest. |
| offline, deadline passed, still silent | Не на связи | mac-mini не на связи с 13:52. Предел времени задания прошёл в 15:40, но компьютер так и не ответил. Закончилось ли задание, консоль не знает. | mac-mini has been offline since 13:52. The job's time limit passed at 15:40, but the computer never answered. The console doesn't know whether the job ended. |
| GitHub Actions, running | GitHub | Запуск в GitHub Actions: доступ к консоли закрыт. Сам запуск консоль не видит. Чтобы прервать его, отмените его в GitHub. | GitHub Actions run: its access to the console is closed. The console can't see the run itself. To end it, cancel it on GitHub. |
| confirmed | Завершено | mac-studio сообщил в 14:06: задание завершено. | mac-studio reported at 14:06 that the job ended. |
| cancelled before it began (a GitHub run was requested, but no job started) | Отменено | Не успело начаться: отменено в 14:05. | Hadn't started yet: cancelled at 14:05. |

Under each row's status, quietly: the job kind, the project and the task (`Разработка · atlas · «Экспорт отчёта в
PDF»`), and «Стоимость неизвестна» / "Cost unknown". A cancelled job's cost never reaches the spend, and the page must
not show it as zero.

**What the owner can do about a silent computer.** Each offline row has a disclosure «Что можно сделать» / "What you
can do", collapsed. It holds three lines, mildest first:
1. «Подождать. Как только компьютер выйдет на связь, задание прервётся само.» / "Wait. As soon as the computer is back
   online, the job stops by itself."
2. «Выключить компьютер или остановить на нём раннер. Задание прервётся вместе с ним.» + «Как это сделать» (opens the
   existing runner help for that runner, `widgets/runner-help`) / "Turn the computer off or stop its runner. The job
   ends with it." + "How".
3. «Отключить компьютер от аккаунта на странице «Раннеры». Его придётся подключать заново.» + «Открыть раннеры» /
   "Disconnect the computer from the account on the Runners page. You'll have to connect it again." + "Open Runners".

An Actions row has «Открыть запуск в GitHub» / "Open the run on GitHub" instead.

**Never inferred.** A row turns «Завершились» only when that job's own runner reports the job's end (its `finish`), never from
anything else. A job that no computer had taken when the stop landed goes under «Не успели начаться»; one a computer had
taken but not begun stays under «Ждём ответа» until that computer answers. A heartbeat, a later claim by the same computer or a passed deadline
changes nothing but the wording. It is the computer's own word, so the row says «сообщил» ("reported"), and the page
never says that everything has stopped.

**Moving from waiting to stopped.** On each read, a confirmed row leaves «Ждём ответа» and is placed at the top of
«Завершились». The move is instant, with no animation. The summary line updates. One polite announcement per read
that changed something: «mac-studio ответил: завершено 1 задание. Ждём ещё 1.» / "mac-studio answered: 1 job
ended. Still waiting for 1." Reads that change nothing stay silent. When the last row confirms: «Все компьютеры
ответили.» / "All computers have answered."

**Section 6** (only if the account has such projects): «storify: проект на GitHub-трекере. Сессии в claude.ai,
которые уже шли, консоль остановить не может. Остановите их в claude.ai. Новые запуски из консоли выключены.» + «Открыть
claude.ai». / "storify: a project on the GitHub tracker. The console can't stop claude.ai sessions that were already
running. Stop them in claude.ai. The console won't start new ones."

**Section 7, while stopped:**
- «В очереди ждут: 5 заданий. Начнутся после возобновления.» / "5 jobs are waiting in the queue. They start after you
  resume."
- «Расписания пропускают запуски. Сами расписания не выключены.» / "Schedules skip their runs. The schedules
  themselves aren't switched off."
- «Запуск вручную и запуск команды выключены.» / "Run now and starting the team are off."
- «Сообщения PM сохраняются. Он ответит после возобновления.» / "Messages to the PM are kept. The PM answers after you
  resume."

**Nothing was running.** Block 3: «Ничего не выполнялось, отменять было нечего. Новые задания не начнутся, пока вы не
возобновите работу.» / "Nothing was running, so nothing was cancelled. No new jobs start until you resume." Blocks 4
and 5 are not drawn.

**Already stopped.** If the POST answers an existing stop, block 2 reads «Работа уже была остановлена: вы, сегодня в
14:02, с другого устройства или вкладки.» / "Work was already stopped: by you today at 14:02, from another device or
tab." For a co-owner: «…: Анна К., сегодня в 14:02.» Nothing else changes.

**Page states.** Loading: `StateBlock kind="loading"`, «Читаем состояние остановки» / "Reading the stop". A failed read:
«Не удалось прочитать состояние остановки» + «Повторить» / "Couldn't read the stop" + "Try again". The banner stays
up: the shell knows the account is stopped even when the details fail. Offline: `Banner` «Нет сети. Показано
состояние на 14:12.» / "You're offline. Showing the state at 14:12." Resume is then off, with that reason. Not
stopped (opened by URL): heading «Работа идёт» / "Work is running", the last stop as one line if there was one, and
the «Остановить всё» button (the same sheet).

## The stopped state across the console

**Banner, every screen inside the shell** (owned accounts). It is a kit `Banner` in tone `warning`, the "the owner
chose this" tone of the project pause (#114). It sits at the top of `main`, above the outlet, and cannot be dismissed.
It is present on load, so it is not a live region.

| Width | Russian | English |
| --- | --- | --- |
| Mac | **Работа остановлена в 14:05.** Новые задания не начинаются, расписания пропускают запуски. «Подробнее» | **Work stopped at 14:05.** No new jobs start and schedules skip their runs. "Details" |
| Phone, 320 px | **Работа остановлена в 14:05.** «Подробнее» | **Work stopped at 14:05.** "Details" |

Below 520 px the phone banner takes two rows: the kit's `Banner` puts its action («Подробнее») on a row of its own,
at the end.

There is no resume button in the banner (see "Resume"). Each owned account that is stopped has its own banner, named
when the person owns more than one account: «Студия Север: работа остановлена в 14:05.»

**Buttons that start work.** They stay where they are, `aria-disabled="true"`, focusable, with `aria-describedby`
pointing at the reason. This is the kit `ActionBar` pattern. The server's 409 `account-stopped` is the backstop.
Inside «Ещё» they are disabled menu items with the reason as their description.

| Control (existing) | Reason shown |
| --- | --- |
| Board «Запустить» (Run now), `jobs.runNow` | Работа остановлена. Сначала возобновите её. / Work is stopped. Resume it first. |
| «Запустить команду» (`orchestration.start`) | same |
| Older GitHub-tracker run start (routines) | same |
| A member's «Начать» on an assignment, and their auto-queue | Владелец остановил работу в аккаунте. / The owner stopped work in this account. |

**Screens.**
- **Run view / orchestration controls.** The state line reads «Работа в аккаунте остановлена. Текущий шаг отменён;
  прогон продолжится после возобновления.» / "Work in the account is stopped. The current step was cancelled; the run
  continues after you resume." (owner question 1 = A). The run's own «Остановить» stays available, so the
  owner can end the run for good.
- **Job lists and job cards.** A queued job shows the `JobHeldLine` with the new reason `account-stopped`: «Ждёт: работа
  остановлена» / "Waiting: work is stopped". A cancelled job shows «Отменено: работа остановлена в 14:05» /
  "Cancelled: work stopped at 14:05", with cost «неизвестна» / "unknown".
- **Schedule settings.** One line under the switch: «Пока работа остановлена, запуски по расписанию пропускаются.» /
  "While work is stopped, scheduled runs are skipped." A skipped slot reads «…пропущен: работа была остановлена» /
  "…skipped: work was stopped". This needs the new outcome `account-stopped`; see "Server side".
- **PM chat.** The composer stays on. A note above it: «Работа остановлена. PM ответит после возобновления, сообщение
  сохранится.» / "Work is stopped. The PM answers after you resume; your message is kept." A sent message shows «Ответ
  после возобновления» / "Answer after you resume" in place of the usual pending line.
- **Needs you, decisions, board, task, PR, designs, analytics.** These are reading and deciding screens. They keep
  working, and only the banner is added.
- **Runners page.** No change in v1. The stop page links to it.

**Members** (once ADR 0013's members exist; an account another person owns and stopped). There is no stop page and no runner names (ADR 0013: runner
names are owner-only). The banner shows on that account's project screens only: «Владелец аккаунта остановил всю
работу в 14:05. Новые задачи не начнутся. Ваши идущие задания отменены.» / "The account owner stopped all work at
14:05. No new tasks start. Your running jobs were cancelled."

**A person who owns one account and is a member of others.** Their row, sheet and stop page act on the account they
own. A stop in an account where they are a member shows only the member banner, on that account's project screens. A
stop in their own account shows the owner banner on every screen.

## Resume

**Where.** Only at the bottom of the stop page, as section 8, after the list and after what will resume. It is never
in the banner, never in the sidebar row, and never at the place where the confirm button of the stop sheet was. The
button is in normal flow, never sticky. After a stop the page opens at its heading, so on the phone the resume button
is below the fold. A double tap that confirmed the stop lands on the heading or the list, never on resume. Resuming
then takes its own confirmation. That makes three separate, deliberate actions from stop to running again.

**Section 8 text.**
- «Возобновится: задания из очереди, прогоны команды со следующего шага, расписания, запуск вручную, ответы PM.» /
  "Resumes: queued jobs, team runs from their next step, schedules, Run now, PM answers."
- «Останется как есть: проекты на паузе, остановка по бюджету, выключенные расписания, прогоны, которые ждут вашего ответа.» / "Stays as it is: paused
  projects, budget stops, schedules that are off, runs waiting for your answer."
- «Отменённые задания не перезапустятся. Запустите их заново, если они нужны.» / "Cancelled jobs don't restart. Start
  them again if you need them."
- Button «Возобновить работу…» / "Resume work…" (secondary, not danger, not primary).

**Resume sheet** (kit `ConfirmDialog`):

| Part | Russian | English |
| --- | --- | --- |
| title | **Возобновить работу в аккаунте «Студия Север»?** | **Resume work in the "North Studio" account?** |
| item: starts | Начнут выполняться: 5 заданий из очереди. Продолжит прогон: atlas. PM ответит на 2 сообщения. | Will start: 5 queued jobs. A run continues: atlas. The PM answers 2 messages. |
| item: stays off | Не включится: пауза проекта storify, остановка по бюджету в harbor. Расписание atlas остаётся выключенным. | Stays off: the pause of storify, the budget stop in harbor. The atlas schedule stays off. |
| item: computer still silent (only if any row waits) | mac-mini ещё не ответил. Его задание отменено и не продолжится. Когда компьютер выйдет на связь, он прервёт его и сможет взять новое. | mac-mini hasn't answered yet. Its job is cancelled and won't continue. When the computer is back online, it ends that job and can take a new one. |
| confirm | Возобновить | Resume |
| cancel | Отмена | Cancel |
| busy | Возобновляем… | Resuming… |

The run part agrees with the count: «Продолжит прогон: atlas.» for one project, «Продолжат прогоны: atlas, harbor.» for
more. A project stopped by its budget or paused is never in it: it is listed under "stays off" instead. If there are none, the "starts" and "stays off" items drop their empty parts. With nothing queued and nothing held,
"starts" reads «Новые задания снова смогут начинаться.» / "New jobs can start again."

**After resume.** The sheet closes. The page heading becomes «Работа возобновлена» / "Work resumed", with «Возобновили
вы в 14:40.» / "You resumed it at 14:40." Focus moves to the heading. The banner disappears and the sidebar row
returns to «Остановить всё». The rows of the stop stay on the page and keep updating while any waits. Those jobs are
still cancelled, and the owner may still want to see when mac-mini answers.

**Resume errors** (in the sheet):

| Case | Russian | English | Confirm becomes |
| --- | --- | --- | --- |
| 409, a newer stop is open (stale tab) | Пока страница была открыта, работу остановили снова в 14:30. Обновите страницу и проверьте, что сейчас идёт. | Work was stopped again at 14:30 while this page was open. Refresh and check what's running now. | «Обновить страницу» |
| 409, already resumed | Работа уже возобновлена в 14:20 (Анна К.). | Work was already resumed at 14:20 (Anna K.). | «Закрыть», page re-reads |
| offline | Нет сети. Ничего не изменилось, работа по-прежнему остановлена. | You're offline. Nothing changed; work is still stopped. | «Повторить» |
| lost connection / 5xx | Проверяем, возобновилась ли работа… then the matching result, or «Не знаем, возобновилась ли работа. Обновите страницу.» | Checking whether work resumed… / "We don't know whether work resumed. Refresh the page." | «Обновить страницу» |
| 403 | Возобновить работу может только владелец аккаунта. | Only the account owner can resume work. | «Закрыть» |

## How other devices learn

The shell needs the stop state on every screen without a new heavy poll. It reads the state with the account
memberships it already loads, again when the tab comes back into view, and on any 409 `account-stopped`. A 409
`account-stopped` from any request flips the shell into the stopped state at once and refreshes the state. So a
phone and a Mac never disagree for longer than one tab focus. Every owner of the account also gets a notice.

## Accessibility

- **Order.** On Mac, the sidebar row is the last stop in the sidebar's Tab order. On the phone, the title button →
  the navigation sheet → the row. On the stop page: heading → who and when → summary → «Ждём ответа» → «В GitHub Actions» → «Завершились» → «Не успели начаться» →
  sections 6 and 7 → resume.
- **Focus.** Opening a sheet → its title (kit). Cancel or Esc → back to the control that opened it. On the phone that
  is the bar's title button, because the navigation sheet closed when the row was chosen. Stop done → the stop page
  `h1` (`tabindex="-1"`). Resume done → the same `h1`, now «Работа возобновлена». A sheet error → the alert text, then
  the changed confirm. «Подробнее» in the banner → the stop page `h1`.
- **Names.** The sidebar and sheet row is «Остановить всю работу» / "Stop all work". When stopped:
  «Работа остановлена с 14:05. Открыть подробности» / "Work stopped since 14:05. Open details". The resume button is
  «Возобновить работу в аккаунте «Студия Север»». A disabled start button reads its reason through `aria-describedby`.
- **Live regions.** The banner is not live (it is present on load). The summary line is `role="status"` (polite) and
  announces only changes after load, at most once per read. A sheet error uses `role="alert"`. While stopping,
  `aria-busy` on the confirm and the busy label «Останавливаем…» are read.
- **Keyboard.** Every row action and disclosure works with Enter or Space. Esc closes a sheet. The stop sheet has no
  Enter-to-confirm from elsewhere in the sheet. There is no global shortcut.
- **Touch.** Every control is ≥ 44 px (`--control-h-touch`). The stop confirm is full width at the bottom of the
  phone sheet. The resume button is never under it.
- **Not by colour alone.** The banner has an icon and words. Every row's status is a sentence, and the chip repeats
  it in words. «Ждём» and «Завершились» rows also differ by their section heading. The danger tone of the confirm
  button repeats the words «Остановить всё».
- **Contrast.** Banner text and chips meet ADR 0012's ≥ 4.5:1 for text and ≥ 3:1 for control edges, in «день» and
  «ночь».
- **Reduced motion.** No pulsing dot and no row animation between groups. The sheets appear without sliding, and
  skeletons do not shimmer. Without reduced motion, a row may fade in its new place in ≤ 150 ms (motion tokens).

## First version vs later

**First version:** a notice to every owner of the account on a stop and on a resume; the row in the sidebar and in the navigation sheet; the confirm sheet; the stop page with live
confirmation and the silent-computer help; the banner; start buttons off with reasons; the held-line and cancelled
reasons; the schedule outcome; the chat note; resume with its sheet and errors; the member banner; audit rows; stops
across several owned accounts, done by the client.

**Later:** keeping a copy of unsaved work on the computer; an atomic route for several accounts; notices to members; a reminder after 24 h stopped («Работа остановлена уже сутки»); a Needs-you item; a list of past
stops; a way for a holder to pause their own computer for every account (ADR 0013 "the holder can pause at any
moment"); a shortcut, if ever.

## Server side

The mechanism, the rights and the threat model are in `docs/security/1559-stop-everything.md`. What this spec relies on:
the stop read returns facts per job (computer, last contact, time limit, GitHub run link) and a preview of what a resume
starts and leaves off; schedules record their own outcome `account-stopped`; a step cancelled by the stop is not a failed
run; a refused resume says whether a newer stop is open or work was already resumed; the shell gets the stop with the
accounts it already reads.

## Reused components

`ListRow` (the sidebar foot and navigation sheet row), `ConfirmDialog` (both sheets), `Banner` tone `warning` (stopped,
offline), `StateBlock` (page load and error), `Chip` (row status), `JobHeldLine` (+ reason `account-stopped`), the
`ActionBar` disabled-with-reason pattern, `widgets/runner-help` (silent-computer help), `Button`, `Icon` (`stop`). New
components: none. The stop page is new composition from these.

## Acceptance additions (for the PM)

- [ ] On Mac, the sidebar shows «Остановить всё» on every screen in the shell. On phone and tablet, at 390 and 320 px,
      the row is in the navigation sheet opened by the bar's title, and it never folds into «Ещё».
- [ ] One confirmation, no typed text. A double tap on the confirm sends one request, and a retry reuses the
      `Idempotency-Key`.
- [ ] The result lists each cancelled job under «Ждём ответа», «В GitHub Actions», «Завершились» or «Не успели начаться». A row turns «Завершились» only after the
      server recorded the computer's own answer. An offline computer and an Actions run are never shown as stopped
      because time has passed.
- [ ] A confirmed row moves groups within one read (≤ 10 s in the first 5 minutes), with one polite announcement per
      read that changed something.
- [ ] While stopped, every shell screen shows the banner, and Run now, «Запустить команду», routine starts and members'
      «Начать» are `aria-disabled` with the reason. A forced request gets 409 and the shell shows the stopped state.
- [ ] The PM chat accepts a message while stopped and shows «Ответ после возобновления».
- [ ] Resume is reachable only from the stop page's last section and needs its own confirmation. After resume, paused
      projects, budget stops and switched-off schedules are unchanged, and cancelled jobs did not restart.
- [ ] A tab holding an older stop gets the «работу остановили снова» error and does not resume the newer stop.
- [ ] A member sees the member banner on that account's project screens, has no stop row and no stop page, and never
      sees runner names.
- [ ] A cancelled job's cost shows «неизвестна», never 0.
- [ ] Every state in the wireframe exists in Storybook at 390 and 1280 px, in both schemes, with no horizontal scroll at
      320 px.
- [ ] The audit log holds `account.stopped` and `account.resumed` with who and when.

## Owner questions

1. **After resume, does held work start by itself?**
   - A: Yes. Queued jobs start, and each team run continues from its next step. A run that was already waiting for the
     owner's answer keeps waiting. The resume sheet lists what will start before you confirm. **Recommended.**
   - B: Nothing starts by itself. Queued jobs are cancelled at the stop, and each run waits for «Продолжить».
2. **Unsaved work of the jobs that were running.**
   - A: It is lost, as with today's Stop. Everything already pushed to GitHub stays. **Recommended** for the first version.
   - B: The computer keeps a copy for a few days. Needs a change on the computers, so the button comes later.

3. **Resume without signing in again.** The console cannot ask for a fresh sign-in yet.
   - A: Until it can, a resume needs only its own confirmation, and every owner gets a notice. Someone who got into the
     owner's open session could turn work back on. **Recommended:** the notice and the audit log show it at once.
   - B: Hold the feature until the console can ask for a fresh sign-in.

Team defaults: everything else in this spec. Notably, one confirmation covers every account the person owns and each
resumes on its own; when members' own computers start taking work (ADR 0013, not built), the stop covers their jobs in the
owner's projects too.
