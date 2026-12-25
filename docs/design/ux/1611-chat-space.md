# UX spec — the project chat on wide screens, its waiting states and motion (#1611)

Job: the owner opens `/p/:slug/chat` to ask the PM something, usually «что в работе» or «что ждёт моего решения»,
and waits for the answer. Entry points: the «Чат» tab, a notification, a suggestion chip. Members read only.
All sample text below is invented; the project is called «Пример» / "Example".

## 1. Layout

| Option | At 1440 | At 1920 | Verdict |
| ------ | ------- | ------- | ------- |
| (a) Centre the 720 px column | 200 px empty on each side | 440 px empty on each side | Breaks #1145 (the column starts at the title's edge), still answers nothing. Rejected. |
| (b) Thread plus a project rail | thread 696 + rail 392 | thread 880 + rail 688 | Fills the width with the two answers the owner asks the PM for most, without waiting for a PM turn. **Recommended.** |

**Thread column.** It still starts at the title's edge (#1145). Its width is `min(880px, available)`, a new token in place
of `--page-w-read` for the chat only. Message text stays at `--measure` (72ch): PM bubbles on the left edge, the owner's
on the right, so the wider column only separates the two voices. The composer spans the column, which leaves room for
the #1555 file list. Action cards (#1600) stay under their reply, inside the bubble's width. Neither is redesigned.

**Project rail** («Коротко о проекте» / "Project at a glance"). It is at least `--pane-w` (392 px) wide and sits at the
frame's right edge, under the header's actions, which is where the Commands pane opens. It sticks under the header. It reads
only data that already exists. It never announces anything and is not a live region.

| Block | Rows | Source (existing) | Action |
| ----- | ---- | ----------------- | ------ |
| «Ждут вашего решения» (member: «Ждут решения владельца») | PM proposals still open in this chat («Предложение PM: Создать задачу»), then owner questions of this project, 3 at most, then «Все вопросы: 5» | chat actions in `ChatStore` (`GET …/chat/actions`); `projectQuestionsUrl(slug)`, the «Вопросы» tab's read | proposal row: scrolls to its card and focuses it; question row and the «all» link: `/p/:slug/questions` |
| «В работе» | team line; sprint name and demo date; up to 5 tasks in progress (key and title); «Открыть доску» | `TeamStatusStore` (the banner's and Commands' store, worded by `teamShownStateOf`); the sprint board read («Доска») | task row: `t/:n`; link: `/p/:slug/board` |

Empty blocks: «Ничего не ждёт вашего решения.» / "Nothing is waiting for your decision." and «Сейчас ничего не в
работе.» / "Nothing is in progress right now." Loading: two skeleton rows per block. Each block has its own error:
«Не удалось загрузить.» [Повторить] / "Couldn't load." [Try again]. The rail reads when it is shown, again on the 60 s
idle poll, and when `latestMessageId` or `actionsChangedAt` moves, because a PM reply often changes the board.

| Width (viewport) | Behaviour |
| ---------------- | --------- |
| 375, 768 | Same frame, but the page grid no longer runs behind the messages: full-width thread, composer above the tab bar, no rail. Only the states, motion and the "new message" button below are added. |
| 900–1279 | One column, `min(880, body)`; no rail (the body is 580–959 px). |
| 1440 | Body 1120: thread 696 + 32 gap + rail 392. |
| 1920 | Body 1600: thread 880 + 32 gap + rail 688. The rail takes all the width the thread leaves, so no gap is empty; each row then shows its state on the right. |
| > 2048 | `--page-max` caps the frame as on every section. |
| Commands pane open | The rail hides; the pane takes its place on the same edge (its team line would repeat the rail's). The thread is `min(880, body)`. |

Rule: the rail shows when the body container is ≥ 1104 px (thread ≥ 680 beside it) **and** the pane is closed.

## 2. Short and empty thread: both earlier decisions kept

- **#1518 stays.** A short thread sits at the bottom, on the composer. Top-anchoring would bring back the composer
  that creeps down with every message. On wide screens the rail fills the top right.
- **#1423 O5 stays.** An empty thread shows its empty state at the top, then the chips, then the composer. The rail
  shows next to it from 1104 px, which is the "useful context" C2 asked for.

## 3. Waiting states

Principle for the ui-designer: **movement means something is working right now** (a send in flight, the PM's run).
Waiting is still. A failure does not move, so no shake. Each state is one line under the last message (`tc-chat-wake`).
The line is a single polite live region that speaks only when its text changes, never on a poll that changed nothing.
`{n}` is the project name. Owner-only links are hidden from members.

| State | Trigger (all existing data unless marked S2) | ru | en | Screen reader | Movement |
| ----- | ------------------------------------------- | -- | -- | ------------- | -------- |
| Sending | own POST in flight | bubble meta «Отправляем…» | "Sending…" | nothing yet | bubble rises from the composer into the thread, dimmed |
| Sent | POST 2xx | ✓ «Отправлено» | ✓ "Sent" | «Отправлено» once | bubble settles to full strength, the check draws once |
| Send failed | POST failed | «Не отправлено» [Повторить]; text stays in the bubble | "Not sent" [Try again] | «Сообщение не отправлено» | colour and icon swap, no movement |
| Queued, runner ready | `wake: queued`, `runnerAvailability: ready`, no pause | «Сообщение в очереди к PM: раннер в сети и начнёт, как только возьмёт задачу.» | "Queued for the PM: a runner is online and starts as soon as it picks up the job." | the line once | still |
| … with more than one waiting | `pending > 1` | prefix «Сообщений без ответа: 2.» | "Unanswered messages: 2." | part of the line | — |
| … since when (S2) | job list: `createdAt`, `held` | suffix «В очереди с 14:05.» or the board's `jobs.hold.*` line («Ждёт сброса лимита в 15:30») | "Queued since 14:05." / `jobs.hold.*` | part of the line | — |
| Stalled | `wake: stalled` (queued > 10 min, runner ready) | «Раннер в сети, но не берёт задачу больше 10 минут. Сообщение сохранено.» [Повторить] | "A runner is online but hasn't taken the job for over 10 minutes. Your message is saved." [Try again] | the line | still |
| Runner offline | `runnerAvailability: offline` | «Раннер не в сети. Сообщение ждёт в очереди: PM начнёт, когда раннер подключится.» owner: [Раннеры] | "The runner is offline. Your message waits in the queue; the PM starts once a runner connects." [Runners] | the line | still |
| Runner paused | `paused`; time from `RunnersStore` (owner only) | «Раннер на паузе до 15:30 — лимит использования. До этого сообщение ждёт в очереди.» Without a time: «Раннер на паузе. Сообщение ждёт в очереди.» | "The runner is paused until 15:30, on a usage limit. Your message waits in the queue until then." / "The runner is paused. Your message waits in the queue." | the line | still |
| No runner | `none` | «Нет раннера для этого проекта, поэтому PM не может начать. Сообщение сохранено.» owner: [Открыть Настройки › Раннеры]; member: «Подключить раннер может владелец аккаунта.» | "No runner serves this project, so the PM can't start. Your message is saved." [Open Settings › Runners] / "The account owner can connect one." | the line | still |
| Runner limited | `limited` | «Все раннеры ждут, пока освободится лимит Claude. Сообщение в очереди.» | "Every runner is waiting for the Claude limit to free up. Your message is queued." | the line | still |
| Team paused | `pausedBy: owner/other` | «{n} на паузе: команда не работает. PM начнёт, когда команду возобновят.» | "{n} is paused: the team isn't running. The PM starts once the team resumes." | the line | still |
| Budget | `pausedBy: system:budget` | «{n}: бюджет месяца исчерпан. PM начнёт, когда работу возобновят на этот месяц или увеличат бюджет.» | "{n}: the month's budget is used up. The PM starts once work resumes this month or the budget is raised." | the line | still |
| Failure streak | `system:failure-streak` | «{n}: команда остановилась сама — три прогона подряд упали. PM начнёт, когда команду возобновят.» | "{n}: the team paused itself after three failed runs in a row. The PM starts once the team resumes." | the line | still |
| PM working | `wake: running` | «PM работает над ответом» (replaces «PM печатает»: there is no live typing) | "The PM is working on a reply" | the line once | the only looping motion: a calm pulse (`--dur-pulse`) |
| … for how long (S2) | job list: `startedAt` | suffix «· 3 мин» | "· 3 min" | not announced | — |
| Answer arriving | `latestMessageId` moved, reply read | the wake line leaves, the reply takes its place | — | the log reads the reply (PM, then text); the wake region stays silent | pulse stops, line fades, reply fades and rises in place, its action card one stagger step later |
| No answer | `wake: failed` | «Прогон PM прервался без ответа. Сообщение сохранено.» [Повторить] | "The PM's run stopped without a reply. Your message is saved." [Try again] | the line | still |
| Not woken | `wake: stale`, not waking | «PM не ответил. Сообщение сохранено — повторите.» [Повторить] (today's copy) | today's copy | the line | still |
| Wake failed | wake POST refused | the `jobs.err.*` line + «Сообщение сохранено.» [Повторить] | same + "Your message is saved." | the line | still |
| PM switched off | `wake: role-disabled` | «PM выключен в настройках команды, поэтому ответа не будет. Сообщения сохраняются.» owner: [Настройки проекта] | "The PM is switched off in the team settings, so there will be no reply. Messages are kept." [Project settings] | the line | still |
| Console unreachable | a status poll fails while the thread is shown | «Нет связи с консолью. Статус обновится, когда связь вернётся.» The last state stays under it. | "Can't reach the console. The status updates once the connection is back." | the line once | still |
| New message, scrolled up | a message arrives while the thread's end is out of view | a button over the composer: «PM ответил ↓», or «Новых сообщений: 3 ↓» | "The PM replied ↓" / "3 new messages ↓" | «PM ответил» once | button rises from the composer edge; it leaves when the end comes into view |

The thread does not jump while the reader is scrolled up. Sending always scrolls to the end.

## 4. Accessibility of the flow

- **Tab order:** «Показать раньше», then the messages' links and action cards, the wake line's button, the "new message"
  button, the chips (empty thread), the composer, the rail. The rail is an `aside` named «Коротко о проекте».
- **Focus after actions:** after Send it stays in the field. After [Повторить] on a bubble or the wake line it moves to
  the field, because the button is gone. The "new message" button moves focus to the first unseen message
  (`tabindex="-1"`). A rail proposal row moves it to the card's heading.
- **Announcements:** one polite region for the wake line. The `role="log"` reads the replies. Nothing is assertive.
  The rail is silent.
- **Reduced motion:** the existing tokens apply. Enters become a 120 ms fade, the pulse holds still, scrolling is
  instant. State is never told by motion alone: every state has words.
- **Input focus (kit-wide, issue point 2):** one token-driven focus style for every text input (`field`, `number-input`,
  `date-picker`, composer, `item-comment`). It is calmer than today's outline and reaches 3:1 against neighbouring
  colours in light, dark and «Пульт»: quiet after a click or tap, clear after a key (UI spec §3). It changes with a `--dur-fast` transition. Visuals are the ui-designer's.

## 5. Wireframes

```
375                              1440 (sidebar 256, body 1120)
+-----------------------+        +------+------------------------------------+------------------+
| < Пример          ... |        | nav  | Пример                 [Команды][...]                    |
| Чат Доска Вопросы     |        |      | Чат  Доска  Вопросы  До цели                              |
|                       |        |      |                                     | Коротко о проекте |
| PM 10:02              |        |      | PM 10:02                            | Ждут вашего       |
| [В работе две задачи] |        |      | [В работе две задачи: ...    ]      |  решения          |
|       [Что мешает?]   |        |      |              [Что мешает команде?]  | - Предложение PM: |
|         10:04 v       |        |      |                          10:04 v    |   Создать задачу  |
| * PM работает над     |        |      | * PM работает над ответом · 3 мин   | - Вопрос #12 ...  |
|   ответом             |        |      |                                     | Все вопросы: 5    |
|     [PM ответил v]    |        |      |                                     | В работе          |
| [Сообщение     ] [>]  |        |      | [Сообщение                   ] [>]  | Команда работает  |
| Чат Доска Вопр. Ещё   |        |      |<---------- 696 ------------>   32   |<----- 392 ------> |
+-----------------------+        +------+------------------------------------+------------------+

1920 (body 1600)
+------+-------------------------------------------------------------------------------------------+
| nav  | Пример                                                              [Команды][...]          |
|      | Чат  Доска  Вопросы  До цели                                                              |
|      | PM 10:02                                                            | Коротко о проекте   |
|      | [text at 72ch ...................... ]                              | Ждут вашего решения |
|      |                          [Что мешает команде?]                      | В работе: 3 задачи  |
|      | * Сообщение в очереди к PM: раннер в сети ...                       | Спринт 4, демо 30.12|
|      | [Сообщение                                          ] [>]           | Открыть доску       |
|      |<------------------- 880 ------------------->  32  |<------------- 688 -------------> |
+------+-------------------------------------------------------------------------------------------+
```

## 6. Slices

| Slice | Needs | Contents |
| ----- | ----- | -------- |
| S1 | nothing new | the chat column token and the text measure; all state copy from `ChatStatusDto`; motion; the "new message" button; announcement rules; kit input focus (can ship alone) |
| S2 | new client reads of existing endpoints | the rail (chat actions, project questions, team status, sprint board); «с 14:05», «· 3 мин» and `jobs.hold.*` from the project's job list (`JobDto.createdAt/startedAt/held`) for `status.job.id` |
| S3, later and optional | API change | `queuedAt`/`startedAt`/`held` on `ChatStatusDto` (saves the job-list read); PM steps from structured job events; a reply that streams in |

Issue AC 1 (uses the width) is met only when S2 ships. S1 alone just widens the column.

Checked on dev: members may read the job list, questions, sprint and chat actions (`tracker-matrix.ts`), so the rail and
the S2 details work for them too, and «Все вопросы» is shown to everyone. A failed status poll keeps the thread on screen.
Open proposals come from the loaded messages: a proposal lives 30 minutes, so its message is near the end.

## 7. Acceptance additions

- At 1440 and 1920 with the pane closed, the rail is present, the thread starts at the title's edge, and no message line
  is longer than 72ch. With the pane open, the rail is gone and nothing overlaps.
- 375 and 768 keep today's frame (top bar, tab bar, composer), apart from the added states and the plain ground.
- Each row of §3 can be reached with fixtures and shows its exact copy. Members see no owner-only link.
- Only «Отправляем…» and «PM работает над ответом» move. Under `prefers-reduced-motion` nothing slides or loops.
- Scrolled up, a new reply shows the button and does not scroll. The button moves focus to the reply.
- A screen reader hears each wake state once, the reply once, and nothing from polls that changed nothing.

## 8. Owner choices

1. **Layout:** (b) thread plus project rail, or (a) a centred column. *Recommend (b).*
2. **Thread width on wide screens:** 880 px with text at 72ch, or keep 720. *Recommend 880.*
3. **Short and empty thread:** keep #1518 (bottom) and O5 (empty at top). *Recommend keep.*
4. **Wait details («с 14:05», «· 3 мин», hold reason):** S2 by reading the job list, or wait for API fields (S3).
   *Recommend S2.*
