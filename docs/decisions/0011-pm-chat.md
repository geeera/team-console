# 0011 — PM chat on the console

Status: accepted (team decision under `reference/decision-policy.md`, 2026-11-30, on the architect note of #17; the
owner approved #17's scope and its Paper Desk design and asked to start it on 2026-11-30). Supersedes [ADR
0001](0001-stack-and-architecture.md) decisions 11 and 12 (a `team:pm-chat` GitHub issue, `pt-chat` markers and a
routine `/fire`). Fills in [ADR 0006](0006-console-source-of-truth.md)'s Phase 4 row (`chat_messages`, the `GET|POST
…/projects/:slug/chat` matrix row with `pm` as the `chat` job's writer). Threat model: `docs/security/309-threat-model.md`,
the #17 rows of C1, C2, C8, C9 and RR15.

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
| 3 | **An owner message wakes the job; text never does.** The send writes the row first, then enqueues the `chat` job (or finds the live one); the job's payload carries no text and no cursor. The skill reads `GET …/chat/unanswered` (owner messages after the PM's last reply) with its job token and posts `POST …/chat/replies`. A message that lands while a job is already running is answered by three layers: the skill re-reads `unanswered` before it finishes (at most `CHAT_REPLIES_PER_JOB` = 5 replies per job, judged inside the INSERT); the console asks for a wake when the status reads `stale` (pending messages, nothing live, the last job finished); and the runner's `finish` re-wakes the PM after a `chat` job that *finished* when an owner message sent after that job was claimed is unanswered (`wakeChatAfterFinish`, requested by `system:chat`, audited `chat.woken`). | Text in a prompt reopens the injection surface ADR 0010 decision 6 closes; every layer is bounded so an injected PM cannot loop. | Interpolating the message into the prompt; re-waking after a failed job (a failing PM would loop — the owner's Retry is the re-wake then). |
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

## References

- Architect note and PM grooming on #17 (2026-11-30); ADR 0001 d.11–12, ADR 0006 Phase 4, ADR 0008, ADR 0010.
