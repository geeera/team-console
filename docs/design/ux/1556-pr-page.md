# UX spec — the PR page: what changes, before and after, merge (#1556, with #1322)

Wireframe: `docs/design/ux/1556-pr-page.html` (`?state=<id>&device=mac|phone`). Builds on `/p/:slug/prs/:number` (#1106).

## Job and entry points

The account owner, often on the phone, wants to know three things about one PR, in this order: can it go in, what will
change for me, does it look right. Then merge it into the project's merge branch without GitHub. Entry: a board PR row, a task's
linked PR, a chat link, a notification. Members come the same ways and only read.

## Words

The console already says «слить / слияние / Слит» (`gate.pr.state.merged`, `gate.source.*`), so the button is «Слить в dev», not
the PM draft's «Смёрджить»: one word for one act, and not jargon. `dev` is the project's merge branch, which the
account owner sets (see "Turning it on"), never a constant.

## Information order

| # | Block | Why here |
|---|-------|----------|
| 1 | Crumbs: «Доска», «Открыть в GitHub» (today's) | way back and way out |
| 2 | Header: `#1612` title, «Открыт · в dev · проверено в 14:05», «Обновить» | which PR, how fresh |
| 3 | **Readiness card** with the merge action | the first question; also where every unhappy path lands |
| 4 | «Что изменится для вас» (S2), labelled «Со слов автора PR» | meaning, in Russian |
| 5 | «До и после» (#1322): changed pairs first, then recordings (S5) | evidence |
| 6 | «Файлы» (S4) | attached evidence |
| 7 | «Подробности для разработчиков», collapsed: today's `GateCard`, `VerdictList`, head sha, base | engineers only |

Mac (≥ 960 px container): two columns. Blocks 4-7 in the main column; the readiness card in a 360 px right column held by the
kit `PinnedColumn` (#507), so the decision stays beside the pictures while the owner scrolls them. Phone: one column in the
table's order. DOM order is the table's order on both, so Tab and the screen reader read the card before the evidence.

Phone guard against merging unseen: when the set has changed pairs, the card shows «Изменились экраны: 3. Посмотреть» above
the button; the link scrolls to block 5 and focuses its heading. No sticky bottom bar: a button that follows the scroll is
the easiest one to press for an old version.

## Flow

1. Open → skeleton card and blocks → the read answers (cache up to 60 s, «Обновить» bypasses it).
2. The card says ready or lists what is missing. While CI runs, the page re-reads every 60 s while the tab is visible, for
   at most 20 min, then says «Нажмите «Обновить», чтобы проверить снова».
3. Owner presses «Слить в dev» → confirm sheet naming PR, target branch and version (below). The `Idempotency-Key` is made
   when the sheet opens, for that head; Cancel discards it.
4. «Слить» → the button reads «Сливаем…», the sheet stays open and inert to a second tap → `POST …/merge
   {expectedHeadSha, expectedBase}`.
5. 200: the sheet closes, the card turns into the merged result, focus on its heading. 202: «Проверяем, прошло ли слияние»;
   the page reads `GET …/merge` every 10 s until it settles (at most about 2 min, the server's own limit).
6. 409 head moved / base moved: the sheet's error line says so and its confirm becomes «Обновить страницу»; nothing is retried.
7. Other refusals: «Не удалось слить» with the reason; the card re-reads; the button comes back only if the new read is ready.

**Old head rule.** The button carries the head sha it was drawn for. Whenever a read (refresh, polling, a 409) shows another
head, the button is removed in the same render, replaced by «Обновить»; the sheet, if open, switches to its stale error. Never
a disabled-then-enabled swap that leaves the old sha on a live control.

## Readiness card and merge action

Card heading «Готовность к слиянию» / "Ready to merge?" (h2). Each state: status line (large), body, action. The status chip's
colour only repeats the words. «Слить в dev» when not available is `aria-disabled` (still focusable) and `aria-describedby`
the reason list, as the kit `ActionBar` does. Members never see it.

| State | Russian | English | Action |
|-------|---------|---------|--------|
| loading | skeleton; screen reader «Проверяем готовность» | "Checking readiness" | none |
| ready | **Можно слить.** Проверки прошли, ревью одобрило последнюю версию. | **Ready to merge.** Checks passed and the review approved the latest version. | «Слить в dev» / "Merge into dev" |
| not ready | **Пока нельзя слить.** Чего не хватает: (list, reasons below) | **Not ready yet.** What's missing: | button off + «Станет доступно, когда всё будет готово» / "Available once everything is ready" |
| CI running | **Идут автоматические проверки.** Обычно 5–10 минут. Обновим сами. | **Automated checks are running.** Usually 5–10 minutes. We'll update this. | button off |
| could not check | **Не удалось проверить готовность.** GitHub не ответил или настройки проекта не прочитались. Пока проверка не пройдёт, слить нельзя. | **Couldn't check readiness.** GitHub didn't answer or the project settings couldn't be read. You can't merge until the check works. | «Повторить» / "Try again" |
| stale head | banner: **В PR появились новые изменения.** Обновите страницу, чтобы проверить их перед слиянием. | **This PR has new changes.** Refresh to check them before merging. | «Обновить» only |
| stale base | **Целевая ветка PR изменилась.** Обновите страницу, чтобы проверить заново. | **The PR's target branch changed.** Refresh to check again. | «Обновить» only |
| conflict | **PR конфликтует с dev.** Разработчик должен обновить ветку; из консоли это не исправить. | **This PR conflicts with dev.** The developer needs to update the branch; the console can't fix this. | button off |
| draft | **Это черновик.** Слить можно, когда автор отметит PR готовым. | **This is a draft.** It can be merged once the author marks it ready. | button off |
| fork | **PR из чужой копии репозитория.** Такие PR сливаются только в GitHub. | **This PR comes from a fork.** Fork PRs can only be merged on GitHub. | «Открыть в GitHub» |
| base ≠ merge branch | **PR направлен в main, а не в dev.** Из консоли сливаются только PR в dev. | **This PR targets main, not dev.** The console only merges PRs into dev. | «Открыть в GitHub» |
| owner hold (#1322) | **Вы остановили слияние.** Причина: «…» (plain text) | **You stopped this merge.** Reason: "…" | «Снять остановку» / "Lift the stop" (#1322's flow) |
| merge switched off | readiness as usual, then: Слияние из консоли выключено. Слить можно в GitHub. | Merging from the console is turned off. You can merge on GitHub. | «Открыть в GitHub» |
| changes CI settings | readiness as usual, then: PR меняет настройки автоматических проверок. Такой PR сливается в GitHub. | This PR changes the automated check settings. Merge it on GitHub. | «Открыть в GitHub» |
| target changed recently | **Целевую ветку PR недавно меняли.** Слить можно после нового ревью, но не раньше чем через 10 минут. | **The PR's target branch changed recently.** It can be merged after a new review, and no sooner than 10 minutes. | button off |
| merges paused | **Слияния из консоли приостановлены.** PR #1598 попал в ветку main вместо dev. Проверьте его, потом включите слияния снова. | **Console merges are paused.** PR #1598 landed on main instead of dev. Check it, then turn merging back on. | «Открыть PR #1598», «Проверено, включить» |
| permission missing | У приложения консоли нет права сливать PR в этом репозитории. Владелец выдаёт его в GitHub один раз. | The console's app isn't allowed to merge in this repository. The owner grants this once on GitHub. | «Как выдать доступ» (settings help) |
| someone else merging | **Слияние уже идёт** из другой вкладки или устройства. Результат появится здесь. | **A merge is already running** from another tab or device. The result will appear here. | none; polls `GET …/merge` |
| confirm | sheet, below | | |
| merging | button «Сливаем…», `aria-busy` | "Merging…" | none |
| unknown | **Проверяем, прошло ли слияние.** GitHub не ответил вовремя. Повторно не сливаем; ответ будет в течение 2 минут. | **Checking whether the merge went through.** GitHub didn't answer in time. We won't try again; you'll know within 2 minutes. | none |
| merged | **Слито в dev.** Коммит 9f8e7d6 · 14:07. Dev-консоль обновится примерно через 4 минуты. | **Merged into dev.** Commit 9f8e7d6 · 14:07. The dev console updates in about 4 minutes. | «Коммит в GitHub» / "Commit on GitHub" |
| failed | **Не удалось слить.** + reason sentence | **Couldn't merge.** + reason | «Обновить» |
| already merged | **PR уже слит** 24.12 в 18:40. | **This PR is already merged** (Dec 24, 18:40). | «Открыть в GitHub» |
| closed | **PR закрыт без слияния.** | **This PR was closed without merging.** | «Открыть в GitHub» |
| offline | banner: **Нет сети.** Показано состояние на 14:05. Слить можно, когда связь вернётся. | **You're offline.** Showing the state at 14:05. You can merge once you're back online. | button off |
| member view | readiness as for the owner, then: Слить PR может только владелец аккаунта. | Only the account owner can merge this PR. | none |

The sentence about the dev console updating is shown only for a project that has one; other projects see the line without it.

**After a pause.** «Проверено, включить» is the account owner's only, sends the incident's id and asks for confirmation once. The server
clears only that incident and writes an audit row. If another one happened since, merging stays paused and the page shows the newer
one. It never turns on either switch. Members see the paused text without the button.

**Not-ready reasons** (one sentence each, from the gate's machine codes, never its English text):

| Code | Russian | English |
|------|---------|---------|
| review: none | Ревью кода ещё не сделано. Команда запустит его сама. | The code review hasn't run yet. The team will start it. |
| review: changes | Ревью попросило изменения. Разработчик их внесёт, потом ревью посмотрит снова. | The review asked for changes. The developer will make them, then it's reviewed again. |
| review: older | Ревью одобрило прошлую версию. Новую проверят ещё раз, это запустится само. | The review approved an earlier version. The new one will be checked again automatically. |
| qa: none | Тестирование ещё не пройдено. Команда запустит его сама. | Testing hasn't been done yet. The team will start it. |
| security: none | Нужна проверка безопасности: PR меняет доступы или зависимости. Команда запустит её сама. | A security check is needed because the PR changes access or dependencies. The team will start it. |
| ci: fail | Автоматические проверки не прошли. Разработчик исправит; подробности в GitHub. | Automated checks failed. The developer will fix them; details are on GitHub. |
| no item | PR не связан ни с одной задачей. Команда должна указать задачу. | This PR isn't linked to a task. The team needs to link one. |
| unknown code | Есть ещё одна причина. Подробности — в разделе для разработчиков. | There's another reason. See the developer details. |

**Failed reasons**: GitHub refused the rules «GitHub не разрешил слияние: ветка dev требует условий, которые ещё не выполнены.»
/ "GitHub didn't allow the merge: dev requires conditions that aren't met yet."; workflow files «PR меняет настройки
автоматических проверок. Такой PR нужно слить в GitHub.» / "This PR changes the automated check settings. Merge it on GitHub.";
timed out with PR still open «Слияние не прошло. PR остался открытым.» / "The merge didn't go through. The PR is still open.";
other «GitHub отказал в слиянии. Подробности в GitHub.» / "GitHub refused the merge. Details are on GitHub."

**Confirm sheet** (kit `ConfirmDialog`: `title`, `items`, `note`, `action`, `busyLabel`, `errorMessage`):
title «Слить PR #1612 в dev?» / "Merge PR #1612 into dev?"; items «PR: Доска открывается без двойной загрузки», «Куда: dev»,
«Версия: a1b2c3d, проверена в 14:05» / "PR: …", "Into: dev", "Version: a1b2c3d, checked at 14:05"; note «Изменения войдут в dev
одним коммитом. Dev-консоль обновится примерно через 4 минуты.» / "The changes go into dev as one commit. The dev console updates
in about 4 minutes."; buttons «Слить» / «Отмена» ("Merge" / "Cancel"); busy «Сливаем…». Stale error in the sheet: «Пока окно
было открыто, PR изменился. Обновите страницу и проверьте снова.» / "The PR changed while this was open. Refresh and check
again.", confirm becomes «Обновить страницу». The PR title is bound as text; the author's summary never appears in the sheet.

## Turning it on

Settings › Team, under the gate source, account owner only: «Слияние из консоли» / "Merge from the console", off by default. Turning it on
asks for one branch, with none preselected: «В какую ветку можно сливать из консоли?». If it is the repository's default branch, the
page asks once more: «Это основная ветка репозитория. Если слияние в неё сразу обновляет продукт у пользователей, выберите другую.» /
"This is the repository's main branch. If merging into it updates the product for users right away, choose another." The save is an
owner-only, audited write; changing the branch never affects an attempt already running. The page says which switch is missing when the environment itself has merging off.

## Before and after (#1322 pairs, S5 recordings, S4 files)

Heading «До и после» / "Before and after". Caption under it: «Снимки сделаны кодом этого PR, версия a1b2c3d.» / "Screenshots
made by this PR's code, version a1b2c3d." Mac: each changed pair side by side, «До» / «После» captions, tap opens the kit `Sheet`
(`size: 'full'`) with zoom, as #1555's viewer. Phone: one picture per pair with a kit `Segmented` «До / После». Then «Показать
все экраны (24)» / "Show all screens (24)".

| State | Russian | English |
|-------|---------|---------|
| ready | «Изменились экраны: 3 из 24» + pairs | "3 of 24 screens changed" |
| building | skeleton pairs + «Готовим снимки экранов, обычно до 10 минут.» | "Making screenshots, usually under 10 minutes." |
| none / not applicable | «PR не меняет экраны консоли, поэтому снимков нет.» | "This PR doesn't change console screens, so there are no screenshots." |
| no visual change | «Экраны не изменились: все 24 снимка совпали с dev.» | "No visual change: all 24 screenshots match dev." |
| failed | «Не удалось сделать снимки. На готовность к слиянию это не влияет.» + «Подробности в GitHub» | "Couldn't make the screenshots. This doesn't affect merging." |
| expired | «Снимки удалены: прошло 14 дней после закрытия PR.» | "Screenshots were removed 14 days after the PR closed." |
| outdated | old pairs dimmed, label «Прошлая версия PR» + «Снимки новой версии готовятся.» | "Previous version" + "Screenshots of the new version are on the way." |

Recordings (S5) follow as «Записи» / "Recordings": a poster with play and length, never autoplay; building «Готовим запись»;
fork «Запись недоступна для PR из форка» / "No recording for fork PRs"; other states as above. Files (S4): «Файлы» list as in #1555;
until storage is on, one line «Файлы пока выключены.» / "Files are turned off for now." Pictures and videos are evidence only:
nothing in this block changes the card.

Summary block: author's text as plain text, `dir="auto"`, up to 1,000 characters; missing «Автор не описал изменения для вас.»
/ "The author didn't describe what changes for you." (the title is already in the header).

## Accessibility

- **Order**: crumbs → «Обновить» → card (status, reasons, action) → summary → before/after → files → developer details.
- **Focus**: opening the sheet → its title (kit). Cancel / Esc → back to «Слить в dev». Merged, unknown, failed → the card's
  status heading (`tabindex="-1"`). Stale head → «Обновить». After «Обновить» → the header title. «Посмотреть» → «До и после».
- **Live regions**: one polite `role="status"` in the card announces changes that happen after load (CI done, settled,
  «В PR появились новые изменения»), never on first render; failed uses `role="alert"`. Polling that changes nothing is silent.
- **Screen reader**: button name «Слить PR #1612 в dev»; disabled state reads its reasons through `aria-describedby`; pairs
  have alt «Доска, телефон, светлая тема — до» / «— после»; `Segmented` is a radio group named «Какую версию показать».
- **Touch and keyboard**: every control ≥ 44 px on touch (`--control-h-touch`); Enter/Space on buttons, arrows in `Segmented`,
  Esc closes the sheet and viewer; visible focus everywhere.
- **Reduced motion**: no pulsing live dot, no sheet slide, the merged stamp just appears; skeletons don't shimmer.

## Settled after the visual pass (`docs/design/1556-pr-page/`)

- A stale page has one «Обновить», in the card; the header's and the banner's are not drawn. The card says «Состояние на 14:05 устарело.
  Кнопки слияния нет, пока страница не обновлена.» / "The state from 14:05 is out of date. Refresh to get the merge button back."
- Once merged, the header shows the merge time instead of the check time and has no «Обновить».
- The seal reads «Слито», the word the page uses everywhere.
- The pinned column is `--pane-w` (392 px). Below a 960 px container the page is one column.
- A thumbnail must not hide the change: until the manifest says where a screen changed, a picture taller than its frame is shown whole,
  scaled to fit, and opens at full size. The mock's top crop is a placeholder.
- The live dot is decorative and hidden from screen readers; the words say what is happening.

## Reused components

`StateBlock` (page load/error), `Callout` (card frame and result heading), `Chip` (status), `Banner` (stale head, offline),
`ConfirmDialog` (confirm sheet), `PinnedColumn` (Mac right column), `Segmented` (До/После), `Sheet size: 'full'` (viewer, as #1555),
`LiveDot` (CI running), `Button`, `Icon`; `GateCard` and `VerdictList` move unchanged into the developer details.

## Acceptance additions (for the PM)

- [ ] A new head, seen by any read, removes «Слить в dev» in the same render; no request ever carries a sha the page didn't show.
- [ ] The confirm sheet names the PR number and title, the target branch and the short head sha, and the request sends that sha.
- [ ] Double tap on «Слить» sends one request; Cancel drops the key; a retry in the same sheet reuses it.
- [ ] Each state in the card table is reachable in Storybook and e2e on 390 and 1280 px with no horizontal scroll.
- [ ] After merged/unknown/failed, focus is on the card's status heading and the change is announced once.
- [ ] Members never get the button; they see «Слить PR может только владелец аккаунта».
- [ ] Screenshot states never change readiness; a failed or expired set leaves the button as it was.
