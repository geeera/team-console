# Decision import (earlier owner answers from GitHub)

Source: #1327 slice 4. The import copies the owner's earlier answer comments on a GitHub-tracked project into the
decision log («Решения»). It runs once per project from the console; running it again is safe.

**Who runs it: the owner**, from the console (`/decisions/import`, or «Перенести прежние решения» on an empty
«Решения»). Agents never start it with the owner's session and never touch a remote D1.

## How it works

- `POST /api/v1/projects/:slug/decisions/import` only queues a run (an `imports` row, `kind = 'decisions'`).
- The api Worker's `*/5` Cron (`sweepDecisionLog`) advances every queued or running run under one budget of
  `DECISION_LOG_SUBREQUESTS = 40` GitHub calls per invocation (the free plan allows 50). One project with 1,000
  comments takes about two ticks (10 minutes); several projects share the budget, oldest first.
- Each tick reads `GET /repos/{repo}/issues/comments?sort=created&direction=asc&per_page=100` from the saved cursor,
  judges every comment and appends what passes. The cursor and the counts are saved after every page, so a Worker
  restart, a deploy or a closed browser lose nothing.
- A comment is imported only if **all** hold (AC4, #1402):
  - its author's numeric GitHub id is the connected owner's (`owner_connections.user_id`) — a login is never trusted;
  - it was never edited (`updated_at == created_at`);
  - its first owner command line reads as an answer (`ownerAnswerReadingOf`); quoted, fenced and team-note commands
    do not count;
  - a decision-record comment matches the console's own write (`own_writes`, same comment and revision);
  - it is on an issue, not a pull request, and the issue still exists.
- Imported rows have `via = 'import'`: they are history only. Nothing reads `decision_log` to authorise anything
  (`tools/workspace-checks/src/decision-log-advisory.spec.ts` keeps it so).

## What the counts mean

| Screen row | Server reason(s) | Meaning |
| --- | --- | --- |
| Прочитано комментариев | `read` | Every comment of the repository the run looked at |
| Перенесено решений | `imported` | New log entries |
| Другой автор | `not-owner` | Someone else's comment, or the owner's login on another account id |
| Изменён после публикации | `edited` | Edited after posting; the owner re-answers it by hand (links listed, up to 50) |
| Не ответ владельца | `no-command` | No owner answer in the first command line (discussion, quotes, code, team notes) |
| Не разобран | `invalid` | An answer the grammar refuses (links listed, up to 50) |
| Запись решения не из консоли | `not-own-write` | A decision-record body the console never wrote (logged as a warning) |
| Уже есть в журнале | `duplicate`, `duplicate-revision` | Already logged, or a later answer to the same question revision (#1402: the first wins) |
| В пул-реквесте | `pull-request` | Answers on pull requests are not decisions |
| Задача недоступна | `issue-gone` | The issue answered 404 (deleted or transferred) |

`masked` (not shown) counts imported entries whose words had a secret masked.

## States and what to do

| State on screen | `imports.state` / `error` | What to do |
| --- | --- | --- |
| В очереди / Читаем | `queued` / `running` | Nothing; the Cron advances it every 5 minutes |
| Пауза: GitHub ограничил запросы… | `running`, `cursor.notBefore` set | Nothing; it resumes after the time shown |
| Остановлено: вы остановили перенос | `failed` / `stopped` | «Продолжить» resumes from the saved point (a tick that was running keeps the comments it judged) |
| Остановлено: нет доступа к репозиторию | `failed` / `no-access` | «Проверить подключение GitHub» opens Settings; check the GitHub App is installed on the repository, then «Продолжить» |
| Остановлено: GitHub не подключён | `failed` / `owner-not-connected` | Connect GitHub in Settings, then «Продолжить» |
| Остановлено: ошибка GitHub | `failed` / `github` | Try «Продолжить» later |
| Остановлено: сбой консоли… | `failed` / `internal` | Three ticks in a row failed for the console's own reason (`cursor.failedTicks`); read the `decision import tick failed` errors, fix, then «Продолжить» |
| Готово | `done` | Nothing |

Every stop keeps the cursor past the last comment it judged, so «Продолжить» counts each comment once. A
resumed run keeps a rate-limit wait (`cursor.notBefore`) that is still ahead.

## Re-running

Start it again as the owner with `POST /api/v1/projects/:slug/decisions/import` (the summary screen offers
«Перенести …» only for a project never imported). A re-run reads everything
again and writes nothing twice: the log's UNIQUE comment and revision indexes turn every earlier entry into
`duplicate`. A live run of the same project answers 409 `import-active`.

## Checking a run (read-only)

```sh
npx wrangler d1 execute team-console-dev --env dev --remote --command \
  "SELECT project_slug, state, error, started_at, updated_at, finished_at, cursor, stats FROM imports WHERE kind = 'decisions' ORDER BY started_at DESC LIMIT 5"
```

The api log has `decision import queued` and `decision import stopped by the owner` (the routes), then
`decision import done`, `decision import rate limited`, `decision import stopped` (with the GitHub status) or
`decision import tick failed` (with `failedTicks`) from the Cron; a `not-own-write` comment is a `decision import
refused` warning. An epic the app is refused for is set to none (`decision log epic not read`); any other epic
failure is retried on a later tick without holding back the entries behind it.
