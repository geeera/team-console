# 0011 — PM chat on the console

Status: accepted (team decision under `reference/decision-policy.md`, 2026-11-30, on the architect note of #17; the
owner approved #17's scope and its Paper Desk design and asked to start it on 2026-11-30). Supersedes [ADR
0001](0001-stack-and-architecture.md) decisions 11 and 12 (a `team:pm-chat` GitHub issue, `pt-chat` markers and a
routine `/fire`). Fills in [ADR 0006](0006-console-source-of-truth.md)'s Phase 4 row (`chat_messages`, the `GET|POST
…/projects/:slug/chat` matrix row with `pm` as the `chat` job's writer). Threat model: `docs/security/309-threat-model.md`,
the #17 rows of C1, C2, C8, C9 and RR15. Amended for #1553 (chat actions) below; that amendment is **proposed,
pending SECURITY review** until the review of slice 2's PR records it.

## Context

The owner writes to a product's PM and reads the whole conversation in one place. ADR 0001 planned the chat as comments
on a GitHub issue that woke a cloud routine; #26 (that wakeup) is closed and routines are gone: ADR 0006 moved team work
to the console's job queue and runners, and ADR 0010 showed how the console wakes work without a waiting process. The
chat moves onto the same footing: messages are console rows, the PM's turn is a runner job, and an owner message is what
wakes it.

## Decisions

| # | Decision | Why | Rejected |
| - | -------- | --- | -------- |
| 1 | **A message is a `chat_messages` row written by the identity that owns it** (migration 0053). An owner row only from an owner identity (`author_user_id` from the identity, never the body); a `pm` row only from the project's own **live `chat` job**, enforced twice: the route (role `pm` and `jobs.kind = 'chat'`) and the trigger `chat_messages_pm_by_live_chat_job`. Rows are append-only but for the `[scrubbed]` marker in `body` (0043's pattern) and go with their account. | Authorship by authentication (ADR 0006 decision 4), not by markers in comment text; a PM reply from an `orchestrate` step's `pm` child or a `task` developer is impossible in the schema, not only in the route. | Comments on a GitHub issue with `pt-chat` markers (ADR 0001 d.11, retired with the GitHub grammar at Phase 6); a generic `messages` table shared with tracker comments (different authorship, paging and wake). |
| 2 | **The PM's turn is a `chat` job** — the kind already seeded in `job_kinds` and mapped by the runner to the plugin skill `pm-chat`. One live `chat` job per project through the dedupe key `<slug>:chat` (0022's partial UNIQUE index); the claim is untouched (ADR 0010 decision 3 applies). Priority 2 puts it ahead of a queued `orchestrate` step on a one-slot runner: the owner is waiting and the job is short (`max_minutes` ≤ 15). | One PM answers at a time, the same control that keeps one orchestrator per project; no new kind, no claim change. | A routine `/fire` per message (gone with ADR 0006); a long-lived chat process (the one-slot runner would deadlock it, ADR 0010 decision 1). |
| 3 | **An owner message wakes the job; text never does.** The send writes the row first, then enqueues the `chat` job (or finds the live one); the job's payload carries no text and no cursor. The skill reads `GET …/chat/unanswered` (owner messages after the PM's last reply) with its job token and posts `POST …/chat/replies`. A message that lands while a job is already running is answered by three layers: the skill re-reads `unanswered` before it finishes (at most `CHAT_REPLIES_PER_JOB` = 5 replies per job, judged inside the INSERT); the console asks for a wake when the status reads `stale` (pending messages, nothing live, the last job finished); and the runner's `finish` re-wakes the PM after a `chat` job that *finished* when an owner message sent after that job was claimed is unanswered (`wakeChatAfterFinish`, requested by `system:chat`, audited `chat.woken`). The resume of a stopped account (#1559) wakes the same way each turn that stop cut off while messages waited. | Text in a prompt reopens the injection surface ADR 0010 decision 6 closes; every layer is bounded so an injected PM cannot loop. | Interpolating the message into the prompt; re-waking after a failed job (a failing PM would loop — the owner's Retry is the re-wake then). |
| 4 | **The wake status is derived, never stored**: from the live job, the newest `chat` job, `team_state` and runner availability (`idle` \| `queued` \| `running` \| `stalled` \| `failed` \| `stale` \| `role-disabled`, plus availability and the pause reason; `stalled` is a job queued longer than `CHAT_QUEUE_STALL_MINUTES` (10) while a runner is ready, and the owner's Retry cancels it and queues a fresh one). | Every value is a function of rows the lease sweep, `max_minutes`, Stop and cancel already move, so nothing can spin forever. | A status column (it would need its own sweep to stay true). |
| 5 | **A reply is pushed directly, not as an account notice**: to the owners of the project's account, each device in its own language, `topic` per project, tap `/p/<slug>/chat`, capped per account per hour; a push failure never fails the reply. | The thread is the record and the push a nudge; `account_notices` is being rebuilt by #1085 and a chat reply in the Notices list is a separate product call. | A notice row per reply (touches #1085's table); a push from the hooks Worker (replies no longer arrive as webhooks). |
| 6 | **Idempotency lives on the row** (`client_key`, unique per project): the console mints one ULID per send and keeps it across Retry, a job uses `<jobId>:<n>`. A repeat with the same body answers the first row; another body is refused. | A double tap, a retried request or a reconnect posts once without rebuilding `idempotency_keys` for one more result kind. | `Idempotency-Key` over `idempotency_keys` (its `result_kind` CHECK, 0019, would need a rebuild). |

## Data model

`apps/api/migrations/0053_chat_messages.sql`: `chat_messages (id ULID, account_id, project_slug, author_kind owner|pm,
author_user_id NULL, job_id NULL, body 1..4000 characters and ≤ 16 KB, client_key NULL, created_at)`, with `(author_kind
= 'pm') = (job_id IS NOT NULL)` and no author user on a `pm` row. Indexes for the thread `(project_slug, id)`, the last
reply `(project_slug, author_kind, id)`, the per-job cap `(job_id)` and the unique client key. Triggers: the account
equals the project's, a `pm` row needs a live `chat` job of the project, append-only but for the scrub marker, never
replaced, deleted with the account. No retention: the thread is the product, bounded by the body cap and the send rate
limit. `ChatMessagesRepo` (`@worker/db`) is the only reader and writer; contracts in `@shared/contracts` `chat.ts`;
audit kinds `chat.sent`, `chat.replied`, `chat.woken` (ids and enums only).

## Consequences

- The plugin needs a `pm-chat` skill coded to decision 3 (and a plugin lock bump for the tracker fixtures). Until it
  ships, the console's chat stores and shows messages and the `chat` job ends `failed` with Retry — never a spinner.
- Members read the chat and do not write it until the tracker knows a `user` actor (T-3), as for comments.
- An owner-pasted secret is stored as typed (RR15); the scrub route is a follow-up, the schema already admits it.
- The hooks Worker's GitHub-era `pm-reply` push and `own_writes.kind = 'chat'` stay until Phase 6 drops the comment
  grammar; they lead to the same screen.

## Amendment (#1553) — actions from the chat

Status: proposed by the architect note on #1553 (2026-12-23), amended after SECURITY's first review of the design (PR #1568),
**approved by SECURITY** in its second review of PR #1568 (review 6480626648, with conditions D-a to D-d, built as recorded in
"As built (slice 2a)" below). The owner approved the
scope of #1553 (the chat replaces the Claude Code session the owner steers the team from). Decisions 1–6 stand. The
rules the owner and the hub fixed and this amendment does not reopen: only an owner message authorises an action;
text from tasks, PRs, files or other agents never does; money, access, secrets, legal, production releases and
deletions always need the console's own confirmation, not chat text alone.

| # | Decision | Why | Rejected |
| - | -------- | --- | -------- |
| 7 | **An owner-only action runs only inside an owner request.** Start, pause, resume and stop of a run, and every owner decision (approve, reject, go, no-go, override, done) asked for in the chat are executed by the Worker inside `POST …/chat` (the owner's send) or `POST …/chat/actions/:id/confirm` (a tap on the receipt card), under the owner identity, CSRF and `projectOwnerRefusal`, through the same code as the console's own buttons (`startOrchestrationRun`, the team-state pause, `decide()` with `via: 'chat'`). The route-matrix rows `POST …/orchestration/start\|stop`, `POST …/team/pause\|resume`, `POST …/items/:key/decisions` stay `OWNER_ONLY`; no row is widened for the `pm` role. Chat decisions exist only on console-tracker projects; `decision_log` learns `via: 'chat'` with the table. | Threat-model invariant 1 and ADR 0006 decision 4 ("the owner's decisions are never a job's write") hold as written: the `chat` job reads untrusted text with a `pm` token and is assumed injectable, so nothing it sends can be an authorisation. | Widening the matrix so the `pm` job starts runs or writes decisions "when the owner said so" (the Worker cannot tell an owner's words from a task body's, and a skill rule in prose is not a control). |
| 8 | **A `chat`-kind job has no direct write; its one write beside replies is `POST …/chat/actions`, and every chat write consumes an owner message.** `POST …/chat/actions {kind, target, binding, authorisedBy, clientKey}` (table `chat_actions`, slice 2's migration, the next free number when it is built): `kind` an enum, `target` ids and numbers, `binding` what the target looked like (the item's `version`, the open ask id, `team_state.orchestrate_run_id`, a PR's `head_sha`), `text` for `item.create`, `item.edit` and `comment.note` alone (`title`, `body`: the tracker's own size caps, `withoutInvisibles`, the `body-secret` check; stored on the row, shown as plain text only), `authorisedBy` the id of an `owner` `chat_messages` row of this project (never a `pm` row) that is at most `CHAT_ACTION_MESSAGE_MAX_AGE` (30 min) old, with no exception (after an outage the PM asks again), with budget left — `CHAT_ACTIONS_PER_MESSAGE` (3), `CHAT_ACTIONS_PER_JOB` (5), judged inside the INSERT by counting the `chat_actions` rows that name the message or the job (`chat_messages` stays append-only). Admitted to the `pm` role **and** `jobs.kind = 'chat'` (route and a trigger of that migration, the `chat/replies` pattern). **Tier A** kinds — `item.create` (a `proposed` item with its scope ask), `item.edit` (title, body, `kind` or `severity` of an item without `approved_at`), `item.plan` (sprint and queue place of an item without `approved_at`) — are executed in that same batch as the job actor through the existing transition table (`ownerOnlyRefusal`, `transitionRefusal`) and stored `executed` with a receipt only when the cited message itself asks for that kind, judged by the Worker (`CHAT_WORK_WORDS`: the verb is the **first word** of the normalised message, so «не заводи» and a quoted verb ask for nothing — `заведи`/`создай`/`добавь` for `item.create`; an edit or plan verb, with the target's key in the message, for `item.edit` and `item.plan`; the matched word is recorded on the row and in the audit); otherwise the row is stored `proposed` and waits for the owner like an owner-only kind. No kind sets or clears a label, `tier` or an agent. **Owner-only** kinds — `item.plan` on an approved item, `comment.note` (developer and orchestrator jobs read comments), `run.start`, `run.stop`, `team.pause`, `team.resume`, `decision.<command>`, `item.close` (closing is deletion-like) — are stored `proposed` and change nothing. The `kind` enum is closed and a kind nobody classified is console-confirm-only (d.10). Team configuration, runners, members, the schedule, the gate source, budgets, credentials and every other access or settings write are never chat kinds. One open proposal per `(project, kind, target)`; the same binding and text answer the open row, a different one replaces it (d.11). | The owner's rule as a Worker control: a `chat` job cannot create, edit, label, queue, link, comment or ask through the matrix rows at all (d.12), so a planted instruction writes nothing: with no owner message, or with one that asks for something else («что по прогрессу?»), there is at most a card the owner can ignore. What the `pm` token did before without any message is now bounded (3 per message, 5 per job, 30 min) and visible in the thread. | A recent owner message as enough on its own (an injected PM could cite «что по прогрессу?» to create a task); (a) the matrix writes carrying an owner message id in a header (two judges of one rule, and the plugin's `backlog` scripts would need the id on every call); receipts after the fact (`authorisedBy` as a label, not a check); a free-text command parsed out of a reply (decision 3); labels in `item.plan` (a steered PM could take `security` off an item and with it the SECURITY verdict the merge gate requires, or steer the model through `tier:*`); an age limit that stretches to the unanswered window (an hours-old message would authorise work after an outage). |
| 9 | **A confirmation names its card; a bare word confirms nothing.** The owner's send carries `confirms: <actionId>` when it answers a proposal card — the card's «Да»/«Нет» quick replies, or the composer with a removable «Подтверждаю: …» chip the console attaches only while that card is the newest open proposal on screen; the chip keeps the id it was attached with, a newer card never retargets it, and a replaced, expired or ended id is a 409, never redirected. In `POST …/chat`, after the row is stored, the Worker requires all of: the id names an open, unexpired proposal of this project; the message postdates it; the normalised body (`withoutInvisibles`, trim, lower-case, trailing punctuation off) is a word of that kind's lexicon (`CHAT_CONFIRM_WORDS`: `да`, `ок`, `ok`, `yes`, `давай`, `подтверждаю`, `confirm`); for `decision.*` the word must name the kind (`одобряю`/`approve`, `отклоняю`/`reject`) or the body carry the item key — a generic «да» never confirms a decision. Without `confirms` (a device that has not loaded the card, a push tap, which opens `/p/<slug>/chat` and loads the cards first) the message is stored, nothing runs, and the PM points at the card. **Owner command words** in the owner's own send need no proposal. The **whole** normalised body must be the command, never a part of it («не запускай» and «стоп, паузу не надо» run nothing; fixtures hold these negatives): a target-less `запускай`/`старт`/`start`, `пауза`/`pause`, `продолжай`/`resume`, `стоп`/`stop` (graceful) runs its own kind even while a proposal of another kind is open (a command, not a confirmation; the proposal stays open); `одобряю`/`отклоняю TC-12` with no proposal runs the decision when the Worker can bind it alone (the item's section admits the command, the open console ask is bound by its row, no sensitive category, an item the console does not mark untrusted), otherwise nothing runs and the PM proposes. Any other text is a message for the PM. Each command that runs writes its own `chat_actions` row (`executed`, `authorised_by` and `confirmed_by_message_id` = that message, `confirmed_by_user_id`) and a `chat.action-executed` audit row. **A send runs at most once:** the message row, the `chat_actions` transition and its audit row are one batch, the effect runs only for the request whose batch made that transition, and a repeat of the same `clientKey` answers the stored outcome. | The confused deputy: an injected PM proposes «approve TC-99» and asks «Запустить команду?» — the owner's «да» carries no card id, or a card whose kind the word does not match, and nothing runs. «запускай» and «одобряю TC-12» stay one message long; the judge is deterministic code in the owner's own request, never the model. | "Exactly one open proposal older than the message" as the only rule (it does not stop the swap above); a model-side reading of «да»; fuzzy matching; a bare «да» for low-impact kinds without `confirms` (one rule is easier to hold than two). |
| 10 | **Console-confirm-only kinds take the console's own confirm flow and never a word or a one-tap «Да»**: the card's button opens the same dialog the console shows today (`Sheet.confirm`, the reason sheet for reject, no-go and override, the waiver's confirm) and the Worker requires the same inputs, the `confirmationProblem` acknowledgement included. They are release decisions (`go`, `no-go`, `override`), any decision whose categories `confirmationProblem` marks sensitive (money, legal, access, release — the rule the decision route already enforces), a hard-cancel stop, resume with `waiveBudget`, `item.close`, a budget waiver or raise, and every kind nobody classified. Starting a run or lifting a plain pause is not "spending" here: it works inside the budget the owner set, which still stops it. The word path never sets `confirmed` for them. | The owner's rule for money, access, secrets, legal, releases and deletions. | A stronger word («подтверждаю оплату») for them. |
| 11 | **Execution re-judges the binding** and the row's state: compare-and-set `proposed → confirmed`, then the target as it is now (item `version`, open ask, run id, head sha); a mismatch ends the row `stale` (409 `chat-action-stale`), nothing else written, and the PM is woken (`cause: 'action'`) to re-propose. Proposals expire after `CHAT_PROPOSAL_TTL` (30 min), derived at read, no sweep; a newer proposal of the same `(kind, target)` with another binding or text ends the older one `stale` in its own batch. The re-propose wake counts under the chat's existing re-wake caps, so a proposal that keeps going stale cannot loop. | A proposal is a snapshot; what the owner confirmed must be what runs (the decision route's `ask-not-open`/`question-changed` rule, carried over). | Executing on the stored binding; a status column with its own sweep (decision 4's reason). |
| 12 | **The `chat` job is narrowed by kind, before the skill ships (slice 1a).** The job identity carries `kind` from the job row (`job-auth.ts`); a `chat` job passes the matrix `READ` rows and an explicit allow-list — `GET …/chat`, `GET …/chat/unanswered`, `POST …/chat/replies`, from slice 2 `POST …/chat/actions` — and is refused every other row (403 `chat-kind`), a new matrix row included until it is listed (fail-closed; `tracker-matrix.spec.ts` walks every row for the kind). Every `pm` job of another kind is refused `chat/replies` and `chat/actions`. The local stand-in (`local-job.ts`) gains an optional `kind` member: absent, the identity keeps today's role rows, so the plugin's existing contract fixtures hold; the chat fixtures send `"kind": "chat"`. The runner launches `chat` with `subagents: false`, `WebFetch`/`WebSearch` disallowed, `--tools Bash,Read` as the whole tool set (`SendMessage`, `ListAgents`, `CronCreate` and `ScheduleWakeup` ask for no permission, so `dontAsk` let them run on CLI 2.1.325; a signed-in account is offered more) and `--permission-mode dontAsk` with an allow-list of exactly the skill's own commands (`chat unanswered\|thread\|progress`, `chat reply --body-file -`, from slice 2c `chat act --body-file -`, `backlog show\|list`; the CLI's read-only commands run inside the clone without a rule) and no setting source, since a rule in the operator's user settings would add to the list, and its prompt names the skill file in the clone; no VCS write token is ever minted for it. Checked on CLI 2.1.325 (the pinned one) and 2.1.322 against a stand-in API: without the allow-list every Bash call of a job is refused ("requires approval"), and with it a redirect to a file, another flag, `env` and `curl` are refused, and so is any part of a pipe or a chain that is not itself allowed. Corrected by QA on PR #1600: each part is judged on its own, so an allowed command fed by a read-only command inside the clone (`cat notes.md | …`, `… < notes.md`) or by a here-document under any quoted word runs, and a here-document whose body holds a `{` followed by a quote is refused; the real-CLI spec in `launch-argv.spec.ts` replays the skill's examples. This PR merges before the re-vendor PR brings the `pm-chat` skill to `dev`. | Least privilege per kind, the shape of ADR 0013's `assign` profile; the first skill that reads owner text with a `pm` token must not hold the `pm` writes; the web tools are exfiltration paths the skill never needs. | A new `chat` role (the model/limits tables and the plugin's agents know `pm`); narrowing after slice 2 (slice 1's reply-only skill would run with full `pm` writes meanwhile). |

Data model: `chat_actions (id ULID, account_id, project_slug, job_id → jobs, message_id → the pm reply that carries
the receipt, authorised_by_message_id → chat_messages, kind, target JSON of ids and numbers, binding JSON, text JSON NULL (the three text kinds, scrubbable), matched_word NULL, state
proposed|confirmed|executed|stale|dismissed, confirmed_by_message_id NULL, confirmed_by_user_id NULL,
decision_id NULL → owner_decisions, client_key, created_at, confirmed_at, ended_at)`; the caps
count rows by `authorised_by_message_id` and `job_id`; `job_id` is NULL only on a row an owner's command word made; triggers: account
equals the project's, a non-NULL `job_id` a live `chat` job of the project at insert, an owner-only kind is never inserted
`executed`, an `executed` owner-only row names a confirming message or user, state moves forward only, never
replaced, deleted with the account; partial UNIQUE on `(project_slug, kind, target)` while `proposed`;
`(project_slug, client_key)` UNIQUE. `owner_decisions.via` gains `'chat'` by a CHECK rebuild of the table by copy
(0019's pattern, every append-only and `*_never_replaced` trigger recreated) in the same migration — decided here, a technical call. Audit kinds `chat.action-proposed`,
`chat.action-executed`, `chat.action-confirmed {via: card|word|tap}`, `chat.action-stale`, `chat.action-dismissed` —
ids and enums only. The receipt reaches the thread as `ChatMessageDto.action {id, kind, target, state, link}` and the
console renders it in its own words, with «Да»/«Нет» while `proposed`.

Consequences: `team-chat`'s rule "nobody here records a decision for the owner" becomes "the PM proposes, the owner
confirms on the card or by a word that names it in their own message"; the plugin's `pm-chat` skill is coded to
decisions 3 and 8–9 and never calls a matrix write. Residual, stated plainly (threat model RR30): when the owner
does ask for a Tier-A action, an injected PM can distort its content or repeat it within the caps — another title or
body for the task asked for, another edit of the item the owner named — each a receipt in the thread naming that
message, each undoable by the owner. A message that asks for nothing of the kind authorises nothing. Slice 5 (the PM writes first) adds a `system:chat-notify`
wake with an enum reason in the payload and the same caps as the finish re-wake.

### As built (slice 2a, #1553)

The server side of decisions 8, 9 and 11 for the four kinds `item.create`, `item.edit`, `item.plan` and
`comment.note` (migration `chat_actions`, `routes/chat-actions.ts`, `chat/chat-actions.ts`, `@shared/contracts`
`chat-actions.ts`, `ChatActionsRepo`). Run, team, decision and close kinds are later slices. Where the build reads the
design more strictly, or a condition of the approval adds to it:

- **The kinds are a lookup table**, `chat_action_kinds (kind, tier)` with `tier` `tier-a|owner|console` defaulting to
  `console` (the `job_kinds` pattern of migration 0045), so a new kind is one `INSERT` and is console-confirm-only until
  someone classifies it. `chatActionTierOf` in the contracts mirrors the table and answers `console` for any kind it
  does not list; a spec holds the two equal. The word path and the tap refuse a `console` kind (409
  `chat-action-console-only`, D-d), the schema's update guard refuses to
  confirm or run it by word or by tap (the slice that brings the first such kind also brings its way through), and its card's `confirmWith` is
  `console`, never `word`.
- **The signature** is `{kind, target, binding, text?, change?, authorisedBy, clientKey, reply}`. `change` holds the
  non-text fields as enums and numbers (`kind`, `severity` for create and edit; exactly one of `sprint` or `move` for a
  plan), so text stays in `text` alone (D-b). Unknown members are refused, and no member sets or clears a label, `tier`
  or an agent. `reply` is the PM's message that carries the card: it is written in the same batch as the action, counts
  under `CHAT_REPLIES_PER_JOB`, and becomes the row's `message_id`; the receipt is `ChatMessageDto.action` on that reply.
- **An order is judged by its shape, stricter than d.8's first word plus a key anywhere** (QA and SECURITY on slice 2a:
  «Уточни, что с TC-1?» and "Update me on TC-1" let an edit run at once). `workWordOf` reads the first line only: a verb
  and «задачу» for a new item; a verb and the item's own key for an edit, with a field named («описание TC-12») unless
  the verb is itself about text («переименуй»), since «исправь TC-12» may mean the defect in the product; a verb, the
  key and its place right after it («в спринт 2», «в начало очереди», «выше», "to the top"), ending the clause, for a
  plan. What may follow the object is closed too (SECURITY's Low residuals on PR #1583): for a new item the end of the
  line, a colon and the item, or «про»|«о»|«на тему»|`about`|`for`|`to`; for an edit the end of the line, `:`, `,`, `.`
  or a dash, how the text should change («короче», `shorter`), «на»|`to` after a field and «в»|`to` after a rename, and
  a bare «перепиши»|`rewrite` only with how the text should change — so «задачу в Jira», «задачу — в Jira», "a task
  list", "a feature branch", "TC-12 in Rust", "TC-12, in Rust", "TC-12's endpoint" and "TC-12 demo at the top of the
  hour" order nothing. Nor does a first line that takes the order back or puts it off («нет, не надо», «не сейчас»,
  «потом», "never mind", "not now") or starts a second order in a later clause («…, потом закрой TC-3», "…, then close
  it"; PR #1590). Verbs that also start questions or other orders («уточни», «добавь»,
  `update`, `change`, `add`) are not in the list, and a message with a question mark orders nothing. Whatever does not
  fit is a card, which costs the owner one tap. Slice 2c replaces the first line with the whole message (below).
- **The order authorises only what it names** (QA on the plugin PR, PR #1590). The route passes the action's own
  `change` and `text` to `workWordOf`, judged against the stored owner message, and a mismatch is a card, never a
  refusal. A plan runs at once only when the place the order names equals `change` exactly: «в спринт 2»|"to sprint 2"
  is `{sprint: 2}`, «из спринта»|«в бэклог»|"out of the sprint"|"to the backlog" is `{sprint: null}`, and «в начало
  очереди»|«наверх»|"to the top"|`first` is `{move: 'first'}`, «выше»|«вверх»|`up` `up`, «ниже»|«вниз»|`down` `down`.
  «В конец»|"to the bottom" has no move in the contract, and a relative sprint («в следующий спринт», "current sprint",
  «в спринт» without a number) cannot be checked from the text, so both are cards. An edit runs at once only when it
  changes no `change` member (kind, severity) and only the text the order named: the title for «заголовок|название»|
  `title|name` or a rename, the body for «описание|текст»|`description|text`, and either for «опечатку»|`typo` or a
  bare text verb. Orders pinned before this that are now cards: «перенеси TC-12 в следующий спринт».
- **`item.create` makes the `proposed` item only.** Its scope ask would carry text outside the signature, so it waits for
  a later slice.
- **The binding is the item's `version` for every item kind, a note included.** It is re-judged at execution inside
  the transition's compare-and-set (for a note, which bumps no version, by the row's own guard; for the others also by
  the item UPDATE's own version check). Confirmation goes `proposed → executed` in one statement; `confirmed` stays in
  the state list for the console-dialog kinds that come later.
- **`item.edit` of an approved item's text is refused** (403 `transition-owner-only`, `edit-after-approval`); a
  `kind` or `severity` edit of an approved item, and a plan of one, are proposals.
- **A confirmed action runs as the PM job's actor** (`pm`, holding no item) through `transitionRefusal`,
  `planItemUpdate`, `queueMoveTransition` and `commentKindRefusal`, never as the owner, since the model wrote it. A
  confirmed `comment.note` is the job's `note`, its body headed `[PM chat · owner message <id>]` (D-a).
- **A confirming send is judged before anything is stored** (stricter than "after the row is stored"): the id must name
  an open, unexpired proposal of this project older than the message, the whole normalised body must be a confirmation
  word, and the kind must not be console-only. A refusal stores nothing, the message included (409
  `chat-action-ended|-expired|-stale|-console-only`, 404 `chat-action-not-found`, 422 `chat-confirm-word`). On success
  the message, the transition, the effect and the audit rows are one batch; the transition statement also requires the
  confirming message to exist, so a concurrent replay of the same send aborts its own batch and answers the stored
  outcome. A tap (`POST …/chat/actions/:id/confirm`) records `confirmed_by_user_id` from the session user, or the
  environment owner's fixed user for the Access door; the schema takes that id or an owner of the account, no other.
- **A card outlives its job**: a confirmation after the `chat` job ended still runs as that job's actor.
- **The card's text has no scrub route yet** (open item): the schema admits the `[scrubbed]` marker and the repo has the
  statement; the text is judged by `body-secret` before it is stored.
- **A binding that no longer holds** ends the row `stale` in its own batch with a `chat.action-stale` audit row, and
  answers 409. The PM's re-wake with `cause: 'action'` is not built yet (open item).
- **One open proposal per `(kind, target)`** is a partial UNIQUE index. All `item.create` proposals share the empty
  target, so at most one create proposal is open at a time; a new one ends the older `stale`. An identical proposal
  answers the open row with no write, unless the new message asks for the kind, in which case it runs and the open row
  ends `stale`.
- **`job_id` NULL** (D-c) is admitted by the insert trigger only in one shape: inserted `executed`,
  `message_id` = `authorised_by_message_id` = `confirmed_by_message_id`, that message an owner row of the project, and a
  `tier-a` or `owner` kind. No route writes such a row yet (the owner command words come with the run and team kinds).
- **Reads:** `GET …/chat` pages attach each card to the reply that carries it, as it is now. `ChatStatusDto.actionsChangedAt`
  is the newest `changed_at` of the project's cards; when it moves, the console reads
  `GET …/chat/actions?changedSince=<instant>&limit=` (`ChatActionListDto`, oldest change first), so a card changes on
  screen without a message being rewritten. Expiry is derived from `expiresAt`; nothing sweeps it.
- **The card DTO carries `text`** as plain text, to be rendered by interpolation only (d.8 "shown as plain text only");
  the threat model's "never text" is corrected to that. Audit rows and logs carry ids, enums and numbers only.
- **`decision_id`** is only created here; slice 4 fills it and keeps `owner_decisions.via` as it is (see below).

### As built (slice 2b, #1553): the console

- **The card is the console's words.** Heading, field labels, values of `kind`, `severity`, `sprint` and `move`, the
  state and the buttons are copy keyed by the card's kind, target and enums; the PM's `title`, `body` and note are shown
  as plain text (`textContent`, `dir="auto"`), never markdown or HTML, with a line saying the PM wrote them. A text over
  280 characters or six lines starts folded behind a control that names its length. The confirm button names the action
  («Да, создать задачу»); a `console` card has none; a member sees the card without buttons. A finished card is a
  compact receipt: title, state with a small mark (not the kit's side stamp, which would take a column on the phone)
  and the task link stay in view, the fields wait behind one Details control.
- **The chip never moves, and never comes back by itself** (PR #1590). It names the newest open proposal on screen
  whose `confirmWith` is `word` and which this console understands, by its action and the PM's title («Подтверждаю:
  создать задачу «Экспорт доски в CSV»», the title folded to one line, cut at 48 characters and bidi-isolated), and
  that card says «· «да» в поле» and is the only one whose status line promises a «да» in the field. It attaches by
  itself only over an empty field and only until a chip has gone in this view. When another card becomes the newest
  open one, or the chip's card closes (expiry, staleness, an answer by tap), the chip goes and a line says so whatever
  the field holds; the same happens when the owner removes it with ×. From then on a chip comes only from the owner's
  own act on a card: «Ответить «да» в поле сообщения», offered on the newest open card a word confirms while no chip is
  up. Typing and clearing the field is not such an act, since a replacement can read the same. A chip's own landed
  confirmation lets the next card get one by itself again. At send the chip must still name the newest open card, or
  nothing is sent and the line says the chip went. A send carries `confirms` only with that chip and
  `isChatConfirmBody`; anything else is an ordinary message.
- **A card that just moved takes no tap** (PR #1590): «Да» and «Нет» ignore activation for `CHAT_CARD_TAP_GUARD_MS`
  (600 ms) after the card first appears and after each of the thread's own scrolls to the end, so a card sliding under
  a finger already on its way down never takes that tap. The buttons stay focusable and look the same; keyboard and
  screen-reader activation work once the guard is over (slice 2c narrows the guard to pointer taps, below). The card exposes `data-armed`, which the e2e waits on.
- **A refused confirmation stores nothing on screen either**: no "not sent" row, the text stays in the field with the
  reason, and the card is read again (or marked expired at once on `chat-action-expired`). The same holds for the
  thread's Retry of a failed «да»: the store keeps why it left the pending list (`takeRefusal`), so the composer never
  reads a refusal as landed and keeps the text with the reason (PR #1590). A raced write (`chat-action-conflict`) keeps
  the row and Retry, with the same card.
- **A card this console does not understand is never confirmed here** (PR #1590): an unknown `kind`, or a member of
  `target`, `text` or `change` the contract does not name (`isChatActionUnderstood`), gets «Нет» and a line asking to
  update the app, no «Да» and no chip. The DTO guards check the members they know and let the others through, so one
  such card cannot fail the message list it rides on.
- **Expiry needs no read**: an open proposal shows `expired` at `expiresAt` by the client's clock, one timer for the
  soonest one.

### As built (slice 2c, #1553)

- **An order that runs at once is the whole message, one line and one clause** (SECURITY's Low residual 1 on PR #1590:
  "Move TC-12 to sprint 2, no, 3" ran sprint 2). Once a closing run of `.`, `!` or `…` is off, the message may hold no
  line break, comma, semicolon, `&`, inner `.`/`!`/`…` or spaced dash; and a plan's place must be everything after the
  key but that closing punctuation. This is a closed rule rather than a longer list of correction words: whatever comes
  in a later clause or sentence ("…, or 3", "…! Wait, sprint 3", «…, точнее в 3», «в спринт 2.5», "Create a task about
  export, no", a later line) leaves a card, whatever its words. A new item's or edit's text with a comma or a second
  line is a card too, and so is «Перенеси TC-12 в бэклог, позже», which ran before.
- **A second order inside the clause is a card** (QA on PR #1590): a word joined by «и», «а», "and" or "plus" starts
  one when it is a verb the chat knows to order with (the work words plus a short list such as «удали», «отмени»,
  `close`, `delete`, `merge`) or, in Russian, has an imperative's ending (`-й` but not an adjective's `-ый`/`-ий`,
  `-ь`, `-йте`, `-ьте`, `-ите`), which is what catches «закрой» (it is not in the list); «затем», «также», "then" and "also" start one anywhere. «Импорт и экспорт» in a title
  still runs; a noun with such an ending («и роль») is a card, since in doubt a card costs only a tap.
- **Only narrower.** Every phrase in the spec tables and these, across every kind, key and action shape, was judged by
  the slice 2b and 2c code side by side: nothing that was a card runs now. Left as before, and bounded by RR30: an
  alternative inside the clause with no punctuation and no order verb ("Create a task about export or not", "Rename
  TC-12 to Export or Import") still runs.
- **The tap guard holds back pointer taps alone** (QA on PR #1590): it swallowed Enter, Space and screen-reader
  activation for 600 ms, silently. A click is held back when a mouse, touch or pen pointer went down on the button
  while the card was unsettled, every such click and not the first alone (SECURITY on PR #1600), a fast double tap
  and a press that lifts after the guard included. A click with `detail` 0 always passes: Enter, Space and
  pointer-less assistive clicks report no click count in Chrome, Firefox and Safari. A pointer on a button that had
  focus already when the card last appeared or moved passes too; focus gained since proves nothing, a tap gives it.
  Left: an assistive tool that sends a full pointer sequence on a button it has not focused before the card moved is
  held back until the guard is over.
- **The runner allows `chat act --body-file -`** (plugin 0.14.0, vendored in this slice): exact, like `chat reply`; no
  other argument or path, no chain to a command that is not allowed, no redirect to a file. The CLI judges each part of
  a pipe on its own, so text from a read-only command inside the clone (`cat`, `echo`, `< file`) and a here-document
  under any quoted word reach it; that adds nothing the turn could not already put in a reply. A here-document whose
  body has a `{` followed by a quote is refused by the CLI (QA on PR #1600), so 0.14.0's JSON example of `chat act`
  never ran.
- **`chat act` reads a plain form, not JSON** (plugin 0.15.0, vendored in this slice): `name: value` lines, then a
  `reply:` block and an optional `body:` block, every block line indented by two spaces. The script turns it into the
  same request as before, so the Worker's checks are unchanged; the CLI admits it on 2.1.322, 2.1.325 and 2.1.326.
- **Each here-document ends with a marker the `chat` script made** (plugin 0.16.0, vendored in this slice): every
  answer of `chat` ends with `marker`, `TC_END_` and 20 random letters and digits, and the next `reply` or `act` ends
  its here-document with it, once; the skill prints the template `TC_END_XXXXXXXXXXXXXXXXXXXX`. Any other `TC_END_…` in
  what the script prints reaches the model as `TC_END_[hidden]`, and a reply, action or log text holding a marker or
  that mask is refused. Before 0.16.0 the PM made up each marker (`ACTION_` or `REPLY_` plus letters and digits), a
  rule only the model kept: real runs used short markers and repeated them, so a text in the thread could hold the
  next marker. Under a known marker a line in the body that is only the marker ends the here-document, and a following
  line that opens a second allowed command runs it (SECURITY on geeera/product-team-plugin#98). Such an escaped `chat
  act` could look up a real owner message id with `chat thread` and cite it, so it was judged by the Worker like any
  other action, within RR30, not always refused. The shell still consumes the marker before `chat` runs, so the script
  cannot see the end line; what changed is that the model no longer chooses it and cannot read the next one in any
  text. QA repeats the attack on every CLI the runner allows (`prompts.spec.ts` against the model in CI,
  `launch-argv.spec.ts` on the real CLI): an old marker still splits into two commands, a fresh one does not.
- **The runner allows `chat act` only with 0.16.0 or later.** It reads the plugin's `MANIFEST.json` version from the
  commit it copied the plugin from and checks that the job's clone holds that commit's plugin and skill unchanged;
  an older, missing, malformed or pre-release version, or a clone that differs, withholds `chat act` alone (one
  notice, enums only; runbook › "Which plugin may use `chat act`"). A version proves nothing about the code: the check
  keeps an old plugin from running with a command it was not written for, not a hostile repository.
- **The owner's words are stored as sent** (0.15.0's skill): a note's body is the owner's text without the order, a new
  task's body the owner's text under «Со слов владельца:» and then the PM's acceptance criteria; only text in curly
  braces is put into words. A text the owner pastes into an order therefore lands in the item as it was pasted: orders
  and urgency inside it are the third party's, never the owner's, but downstream jobs read it under the owner's
  heading. The item still waits as `proposed` for the owner's approval, item bodies are data to every job, and
  `body-secret` refuses a pasted credential; SECURITY's notes on that review (a sentence saying a paste is content, a
  heading that says it is quoted) belong to the plugin.

### As built (slice 3, #1553): start, pause, resume and stop from the chat

- **Kinds** `run.start`, `run.stop` (graceful), `team.pause`, `team.resume`, tier `owner` (migration
  `0077_chat_run_kinds`). There is no hard-stop, waiver or account kind: a hard cancel, a waived month, lifting a
  budget pause and the account's stop (#1559) stay the console's own.
- **Three ways in, one code path each.** A command word that is the whole message (`CHAT_COMMAND_WORDS`: `запускай`,
  `старт`, `start`, `стоп`, `stop`, `пауза`, `приостанови`, `приостановить`, `pause`, `продолжай`, `продолжить`,
  `возобнови`, `возобновить`, `resume` — the board's own button words included; trailing `.`, `!`, `…` ignored) runs in the
  owner's send; a PM card runs on the owner's tap or on a send that carries `confirms` with a confirm word or the card's
  own command word. Each passes `projectOwnerRefusal` and runs through the buttons' own code — `startOrchestrationRun`,
  the graceful stop, the team-state pause and resume — never a second start path. The owner message, the effect and
  the receipt row are one batch; the receipt row's state is `executed` only when the batch's own effect is proven by
  the row it wrote (the step, the stopping mark, the pause or its lift; for pause, resume and stop, also that this request's
  own write changed the row), else the batch aborts and nothing is written.
  A replayed `clientKey` answers the stored receipt. The receipt is a job-less `chat_actions` row naming the message,
  audited `chat.action-executed` with `via: word` and the matched word, or `chat.action-confirmed {via: card|tap}`
  (a confirming send is now `card`, slice 2a's `word`). Ids and enums only.
- **A card binds the team as the PM saw it**: `{run}` for start and stop, `{pausedAt}` for pause and resume. The PM
  reads both from `GET …/orchestration`: `runId`, and `pausedAt` with `pausedBy` (`team_state.paused_at`, and who
  paused as `ChatStatusDto` names it from `CHAT_TEAM_PAUSERS`; both `null` while not paused). A card
  whose binding no longer holds ends `stale`, and a PM card that could not run now is refused when proposed. A
  confirmation reads the team once and runs on the state it judged, so a resume lifts exactly the pause the card bound.
- **Refusals** answer 409 `chat-command-refused` with `reason` from `CHAT_COMMAND_REFUSALS` (for a word, the send's
  `commandRefused`), worded by the console under the message with what to do next. The order of judging: the start
  switch, then the tracker (`not-console-tracker` off the console tracker), then per kind — start: `account-stopped`,
  `team-paused`, `run-stopping`, `run-active`, `no-runner`, `runner-offline` (stricter than the button, which queues for
  an offline runner), and from the start itself `job-exists`, `access-source-hosted`; stop: `run-idle`,
  `run-stopping`; pause: `team-already-paused`; resume: `team-not-paused`, `budget-stop` (a budget pause is lifted only
  in the console), and `pause-changed` when the pause is no longer the one judged: a chat resume lifts only that pause
  (`paused_at` and `paused_by` equal, never `system:budget`), judged inside its own write, and a card bound to an
  earlier pause ends `stale`. The button's resume is unchanged.
- **Starting from the chat ships switched off**: `CHAT_RUN_START_ENABLED` (`apps/api/src/chat/chat-run-switch.ts`) is
  `false` and the Worker answers every start — word, card, tap, confirming send — with `start-off`, which the PM relays
  («Запустить команду» on «Доска»). Pause, resume and stop do not depend on it. It is switched on, by changing the
  constant in a reviewed PR, only after a plugin release whose `pm-chat` skill stops on the console's answer is vendored.
  Plugin 0.17.0 is the first such release and is vendored; the switch is still off and changes in a PR of its own.
- **The PM makes run-control cards** (plugin 0.17.0): `chat act` takes the four kinds with no binding in the form; the
  script reads the team from `GET …/orchestration` just before it posts and binds the card to what it read, a resume to
  the pause in force.
- **A stopped account** (#1559): a start answers `account-stopped`; a resume may lift the project's own pause, and no job
  is handed out and no step taken until the account is resumed in the console.
- **Whose pause.** «продолжай» also lifts the team's own pause after failed runs in a row (`system:failure-streak`),
  as the button does. Owner decision, 2026-12-25: «оставь так, без подтверждения» — no confirmation is asked, and the
  cause is always shown: the thread's paused line names it before the owner types (with the word only where it runs: a
  console-tracker project, an owner, an account that is not stopped; on GitHub Issues it points to «Действия» →
  «Возобновить»), an open resume card names it, and the receipt names the pause it really lifted. That is a closed
  enum stored with the receipt row (`lifted_pause`, `lifted_while_account_stopped`, migration 0077; `ChatActionDto`
  `liftedPause`, `liftedWhileAccountStopped`), so a reload and a replay say the same; on a stopped account the receipt
  says the pause is lifted, never that the team works again (`ChatStatusDto.accountStopped`).
- **Consent.** `acceptUnattendedRisk` is the schedule's alone (a start nobody watches); the board's Start asks for none,
  and a word or tap in the chat is the owner's own attended request, so it asks for none either.
- **Beside the kinds.** When the runner withheld `chat act` because the project's plugin is too old or names no version,
  `ChatStatusDto.pluginUpdate` says so (from the newest `chatAct` notice of the last five `chat` jobs, an enum) and the
  thread tells the owner that updating the team's plugin fixes it. An owner message that queues the PM's turn refreshes
  the project's open pull requests in `waitUntil` through the existing sync (12 GitHub subrequests, only with a
  registered installation, never failing the send, under its own cache key so it never answers a full sync), so the PM's `GET …/prs` shows a new head's CI; the job gains no
  right.

### As built (slice 4, #1553): approve, reject and done from the chat

The server, then the console's cards. The PM cannot propose these kinds until the plugin learns them, so no card appears
before that release.

- **Kinds** `decision.approve`, `decision.reject`, `decision.done`, tier `owner` (migration `0082_chat_decisions`), on
  console-tracker projects. The PM only proposes; the owner's tap or word decides, through the decisions route's own
  judge and batch (`tracker/decision-judge.ts`, taken out of `routes/tracker/decisions.ts` and used by both).
- **What stays the console's** (409 `decision-console-only` with `reason`, judged at the proposal and again at the
  confirmation): the whole release section (`go`, `no-go`, `override` are no kind here), the whole design section (the
  owner approves a design in the viewer), any sensitive category (money, access, legal, release — the item's or its open
  question's), an approve with options on an item whose text is not all the owner's (`untrusted-options`), and a plain
  approve of a `security` or `release-blocker` item (`protected`).
- **Whose text it is.** An item's text is the owner's only when the owner made the item, the chat did not, and no event of
  the item by anyone but the owner carries a `title` or `body` (`ItemEventsRepo.hasTextByOthers`). A masked edit still
  counts, and so does an event that cannot be read. A later edit by the owner does not undo an earlier one by a job.
- **Provenance: a departure from d.7 and the data model above.** They planned `via = 'chat'` by rebuilding
  `owner_decisions`. That table is not rebuilt: it is append-only behind its own guards, other tables name its rows, and
  a copy would put the owner's whole record at risk for one label. `via` stays `web`, and
  `chat_actions.decision_id` (UNIQUE) is the record that a decision came from the chat. Triggers hold it: it is set only
  as the card goes `proposed → executed`, and names a decision of the same project, item, command and moment, made by
  the owner for this very card; a decision card never ends `executed` without one, but for the plain approve. Every read
  joins it: `DecisionDto`, the project's decisions feed and the decision log's entry carry `channel: 'chat'` and
  `chatMessageId`, the owner message that authorised it.
- **What a card binds.** The PM sends `{version, askId, revision}`; the Worker checks them against the item and adds
  `extras`, a digest of the item's files, its links both ways (its parent and blockers, its children and the items it
  blocks, the latter two through `item_links_target`) and its newest decision (none of these moves the version), and
  `plain`. Any difference at the confirmation ends the card `stale`; the version, the newest decision, files and links
  are also judged inside the batch, so a decision made at the same moment in the console leaves exactly one. The
  console's own decision takes the same guard: overtaken, it answers 409 `already-answered`. **Comments are not bound**:
  the team comments all the time, and a decision answers the item and its question, not the discussion.
- **A plain approve** is an approve of an open `proposed` item with no section and no open question: it does what the
  console's status change does (`status: approved`, the owner's event) and leaves no decision row. The DTO says so
  (`decision.isPlainApprove`) and carries the item's whole body, because approving releases that text to a developer.
- **The words** (`CHAT_DECISION_WORDS`): `одобряю`/`утверждаю`/`approve`, `отклоняю`/`reject`, `готово`/`сделано`/`done`,
  alone or followed by the item's key, with `confirms`. A general «да» or another kind's word is 422
  `chat-confirm-word` and nothing is stored. With two or more decision cards open the key is required; it is compared
  letter for letter after NFKC, so a longer number or Cyrillic letters never match. The answer's `confirm` says what is
  missing (`word`, `key` or `tap`). A tap alone confirms a card with options, any card about an item whose text is not
  all the owner's (made or edited by a job, an import or the chat), and an approve that answers a question on a
  `security` or `release-blocker` item. A decision word without `confirms` is an ordinary message, answered with `commandRefused: 'decision-needs-card'` on a project that takes tracker writes (`takesTrackerWrites`, the rule of `trackerWriteRefusal`); on one still on GitHub Issues no card can come, so the answer carries none. `GET …/chat/unanswered` says which with `tracker: 'github' | 'console'`. A send with files never confirms.
- **The reason of a reject** is the owner's whole message that the PM cites, less a leading «отклоняю» and the item's
  key. The PM cannot send a reason or any text; it does choose which owner message of the last 30 minutes to cite, and
  the card shows the reason that makes. An empty reason, one over the limit (it is never cut) and a message whose
  «отклоняю» is followed by another item's key are 422 `decision-reason-invalid` with `reason` `missing`, `too-long` or
  `other-item`, judged again at the confirmation. `reversesCommentId` is always null: reversing a decision stays the console's.
- **Who.** `projectOwnerRefusal`, as on the decisions route: the service identity, a member and any job are refused.
- **The card in the console** draws only what the Worker sends in `decision`, as plain text: the task's title, its open
  question, each question with the chosen option, a reject's reason, and the whole text an approve is about; a plain
  approve says that the team may take the task at its next run. It offers a yes only when it shows all it decides
  (`isChatActionUnderstood`: no member this console does not know, one drawn option per choice, a reason on a reject, the
  text on an approve). `decision: null` on an open card means the task moved: the card says so and only closes. States
  have words of their own, so declining an approve card («Пока не решено») never reads as rejecting the task.
- **The word in the console.** The composer's chip takes a `word` card and names its own word with the key
  («одобряю TC-12»); `confirms` goes only with that kind's word, alone or with this item's key (`confirmsChatAction`).
  «да», another kind's word and another key are ordinary messages. A `tap` card never gets the chip.
- **Ten seconds to take it back.** A tapped yes on a decision card waits in the browser (`ChatStore.answer`, the kit's
  `UNDO_DURATION_MS`) with «Отменить» in place of the answers; nothing is sent until then. It leaves sooner when the
  page is hidden or closed, when the thread is left (`keepalive`), or shortly before the card expires. A send that does
  not arrive leaves the card open. The Worker knows nothing of the wait and judges the binding when the call comes. The
  owner's own word, a «Пока не решать» and a repeat after a failure go at once.
  While an answer waits or is on its way the composer's chip and hint are away, and a card the owner's own button closed
  leaves no «Подтверждение снято» line.
  A refused word that only needs its key or the right word keeps the chip, so the next word confirms; a refusal that
  only the card's button can answer drops it and says so.
- **After the batch** the waiting run is woken (`answer`), and a failing wake never fails the decision. Audit rows and
  logs carry ids, enums and the matched word, never the reason or the question; no push is sent.

### As built (slice 5a, #1553): the console writes first

The server alone; the console's lines, the switch's screen and the push are slice 5b, the plugin's `chat thread` 5c.
The PM writes nothing here: these lines are the console's own, written in the batch of the event they tell.

- **A notice is not a message** (migration `0089_chat_notices`, `ChatNoticesRepo` the only reader and writer of
  `chat_notices`). `chat_messages`, its triggers and `unansweredSql` are untouched, so a notice is never an owner
  message, never unanswered, never woken on and never cited: an action whose `authorisedBy` names a notice is 409
  `not-found`. Kinds are the `chat_notice_kinds` lookup table: `run.ended`, `run.waiting`, `team.paused`,
  `question.opened`. Account and project come from the `projects` row inside the INSERT. A row keeps its identity
  (only `payload` and `updated_at` change) and goes only with its account.
- **Where each is written.** `run.ended`: last in `OrchestrationRepo.end`, for `done` and `cap` only — only the owner's
  graceful stop ends a run `stopped`, and the hard Stop never reaches `end`. `run.waiting`: a statement of its own after
  a wake judged `wait-owner`, keyed by run and step, so a repeated wake writes nothing and the next wait of the run is a
  second line; a failure is logged as `chat notice not written` by error name and the wake's result stands.
  `team.paused`: last in the batch that paused the team by `system:failure-streak` (`recordOutcome`, naming the job
  when the finish knows it) or `system:budget` (`finish`, `reportStopped`). `question.opened`: last in an ask's batch,
  outside a run only (a run's wait tells its questions); asks within `CHAT_NOTICE_GROUP_MINUTES` (10) of a group's
  first share its row, which lists at most 20 and counts the rest, and at most `CHAT_NOTICES_PER_HOUR` (12) groups a
  project an hour.
- **It never changes its host.** Each notice is one `INSERT … SELECT` or `UPDATE` after every statement of its host's
  `changes()` chains, judged on the rows its host wrote (the run's end columns, the pause instant, the ask's
  `created_at`), and restates in its `WHERE` what 0089 would refuse, so it writes nothing rather than raise. Specs run
  each host with and without its notice and compare every statement's `changes` (`noticePlacementDb`). Nothing is
  added to the claim, admission, dispatch, children or wake statements.
- **Payloads** carry item numbers, ask ids, run and step ids, enums, instants and a job id; never a title, text,
  amount or runner name. The console words each line from them.
- **Reads.** `GET …/chat` gains `notices`, bounded by the page's own messages (the newest page takes the notices since
  its oldest message, an `after` tail those up to its last, at most 50), read by range so old notices cost no rows;
  `GET …/chat/status` gains `latestNoticeId`, `latestNoticeChangedAt` (a grown group moves only this) and `chatNotices`.
  The owner, a member and the `pm` job get the same rows. All members are optional: an older console ignores them, and
  a kind the console does not know passes the guard as a generic line (`isAnyChatNoticeDto`).
- **The switch.** `projects.chat_notices` `on` (default) | `quiet` | `off`; `PUT …/notifications/chat-notices {mode}`
  on the snooze's door (owner of the project's account), audited `project.updated {fields: ['chat_notices'], mode}`
  on a real change only. `off` writes nothing at all, `team.paused` included; `quiet` writes as `on` and only stops
  the push (5b).
- **A stopped account** writes no `run.ended`, `run.waiting` or `question.opened`; a budget pause in a stop may write its
  line (5b does not push it).

## References

- Architect note and PM grooming on #17 (2026-11-30); ADR 0001 d.11–12, ADR 0006 Phase 4, ADR 0008, ADR 0010.
- Architect note on #1553 (2026-12-23): chat actions, the `chat_actions` proposal model, slices 1–5.
