# 0010 — Console-driven orchestration

Status: accepted (owner decisions recorded 2026-11-26 on #1039: `ORCHESTRATE_MAX_STEPS = 20`, not the 40 the
architect note asked about, because every step is an orchestrator-model turn on the owner's own subscription;
Stop is a **hard cancel** — a graceful "finish the current job, start nothing new" mode is slice 2; and the owner
approved proceeding on team-console's own GitHub-tracker Stage A gate with the `PT_*` credential residual
recorded, answering question 4 of the #633 architect note. Everything else below that is not one of those three
decisions is a team decision under `reference/decision-policy.md`, reversible with `/reject why`). Date:
2026-11-26. Implementation note: the architect note on #633 (§1, decisions 1–7). Slice 1a of #633 (`api + db +
contracts`, shipped as migration #1046 and routes/contracts/wake #1047, both merged to `dev`; part of #1039).
Amends [ADR 0006](0006-console-source-of-truth.md) "Data model" (the `jobs.kind` row now references `job_kinds`,
migration 0045) and "Runner and job queue" (the `…/jobs/:id/children` route row now exists; `team_state` gains
`orchestrate_run_id`/`orchestrate_steps`). Threat model: `docs/security/309-threat-model.md`, rows C2 and C8
below.

## Context

ADR 0006 gives the team a headless orchestrator (`slot-*`/`burn`/`kickoff` jobs, role `orchestrator`) and a job
queue, but the orchestrator still runs as one long process that dispatches developers and reviewers as **local
subagents** inside its own session — sharing its token, environment and clone — because `POST
…/jobs/:id/children` did not exist. The Mac runner also runs one job at a time (`max_concurrency = 1`, ADR 0006):
a long-lived orchestrator that *waits* for a child would deadlock its own children on that runner. #633 asks the
console itself to drive a run: the owner starts it from the API, a step enqueues real child jobs, a child's
`finish` wakes the next step, and Stop cancels the run. This ADR records the decisions that make that possible
without a waiting process and without widening the trust boundaries ADR 0006 (R1–R9) and ADR 0008 (decisions 1–9)
already set.

## Decisions

| # | Decision | Why | Rejected |
| - | -------- | --- | -------- |
| 1 | **Orchestration is a chain of short `orchestrate` step jobs, not one long job.** A step does one pass: read the run's state, enqueue child jobs, (slice 1c) request reviews and merge what passed, write a summary, finish. It never waits for a child. The console **wakes** the next step when the run has work and nothing is live: on a child's `finish` (any outcome) in slice 1a, and (slice 2) on an owner answer or resume. | A waiting orchestrator deadlocks its own children on a one-slot runner; steps also give "ends on a chunk boundary" for free. | A waiting orchestrator with `maxConcurrency ≥ 2` on the Mac (ADR 0006 forbids it on the `user` backend); a Durable Object or Worker loop driving the agent (the Worker is not where a model runs). |
| 2 | **A run is a server-side record, not a process.** `team_state.orchestrate_run_id` (NULL = idle) is the lock; every step and child carries `payload.run`; `parent_job_id` stays the lineage (ADR 0006 R2). **Stop clears the run and cancels its live jobs in one batch — a hard cancel** (owner decision 2026-11-26; a graceful stop that finishes the current job first is slice 2). A step that finds nothing to do finishes with `result.metrics.next ∈ 'owner' \| 'done'` and the run waits or ends; **`ORCHESTRATE_MAX_STEPS = 20`** (owner decision 2026-11-26, not the architect note's 40) ends a run that would loop (threat model C8). | The lock the owner sees must be a row a wake and a Stop can both act on atomically; a one-day step budget the owner can reason about in subscription turns. | Reusing `requested_by` for lineage (ADR 0006 follows it to the root; this needs child-token parentage); an unbounded run (threat model C8). |
| 3 | **One live orchestrator per project, the existing partial unique index.** `dedupeKeyOf` (`routes/jobs.ts`) returns `<slug>:orchestrator` for every kind whose role is `orchestrator` — `slot-*`, `burn`, `kickoff` **and** `orchestrate` — so Run now of a slot and a console run cannot overlap, the same rule as `runlog start` → `overlap` for a human orchestrator. **The claim SQL is not touched**: `JobsRepo.claim`, `claim-admission.ts` and `access-source.ts` are unchanged; the lock is the dedupe index, not a claim term. | Reuses a control that already exists and is tested; a claim-side change would touch the hottest, riskiest query in the queue for no new guarantee. | A second dedupe key per orchestrator kind (would let a slot and a console run overlap — the opposite of the point). |
| 4 | **Role work is a `task` child job; reviewer roles stay top-level `review` jobs.** `POST …/jobs/:id/children` mints `task` jobs for **`TASK_ROLES` = `dev` \| `dev-light` \| `dev-heavy` only** (never `qa`, `reviewer`, `security` — structural, R2); the child gets its own token, config revision, `max_minutes` and model (from the role's resolved team config) and an `audit_events` row. Reviews stay slice 1c's `…/prs/:number/reviews`. The runner launching `orchestrate`/`task`/`review` jobs with the Agent tool disallowed is the runner PR (out of scope here; see "Out of scope"). | "Never a reviewer child" is enforced the same way #612 already enforces "never a reviewer sub-job": a route that cannot mint that role, not a convention. | Letting a step mint any role as a child (would let an `orchestrate` step mint its own reviewer, defeating R2). |
| 5 | **`job_kinds` lookup table replaces the `jobs.kind` CHECK.** Migration 0045 rebuilds `jobs` once more (the last rebuild for a kind) with `kind TEXT NOT NULL REFERENCES job_kinds (kind)`; every later kind is one `INSERT`. The ten existing kinds plus `orchestrate` and `task` are seeded. Consequence (#1059): `job_kinds` stays the vocabulary of `jobs`; a probe that needs no project (the runner's `smoke` check) lives in `runner_checks`, never as a kind. | SQLite cannot `ALTER` a `CHECK`; the next kind after this one costs one row, not a rebuild of the hottest table. | Extending the CHECK again (the same rebuild cost at the next kind); dropping schema-level validation (defence in depth stays, as `labels` has it). |
| 6 | **Prompt stays byte-stable; the step reads its payload from the console.** The runner's `promptOf` keeps interpolating item numbers only (threat model C8, ADR 0009 decision 5's caching); the runner adds `TC_JOB_ID` to the job env (an identifier, not a credential); the skill reads `GET …/jobs/:id` and `GET …/jobs/:id/children` for everything else. Plugin and runner work are out of scope here. | Keeps the one injection-bounded prompt shape ADR 0009 already protects for caching; nothing from item text, a comment or a PR body reaches a child's prompt as free text — `CreateChildJobInput` is enums and numbers only (decision 4). | A payload interpolated into the prompt text (reopens the injection surface the fixed template closes). |
| 7 | **Stage A gate stays GitHub-era** for a project on the GitHub tracker — team-console itself, until #437. A step runs `pr gate`/`pr merge` under `merge-authority` exactly as a slot job does today; review children (slice 1c) post GitHub verdicts with `pr review`. Verdict rows, role keys and the console merge are Stage B/2-C and are not pulled in by this slice. **Owner decision 2026-11-26**: proceed on this basis before #437, with the `PT_*` credential residual recorded (Consequences, and threat model C2). | Nothing in slice 1 needs the console-side gate; building it now would be ahead of #437 for no slice-1 requirement. | Blocking slice 1 on #437 (the console-side gate is Stage B/2-C work, unrelated to whether a run is a chain of jobs). |

## Data model (amends ADR 0006 "Data model")

The `jobs.kind` row of ADR 0006's table is superseded: `kind` is no longer a `CHECK (kind IN (…))`, it is
`REFERENCES job_kinds (kind)` (migration `0045_job_kinds_orchestration.sql`). `job_kinds (kind TEXT PRIMARY KEY)`
is seeded with the ten kinds the CHECK named plus `orchestrate` and `task`. The migration rebuilds `jobs` with
`PRAGMA defer_foreign_keys = true` (the self-reference `parent_job_id` and `job_events.job_id` both point at it)
and recreates its seven indexes and its triggers under the same names, never a rename (a renamed table would not
settle the deferred foreign-key count and the transaction would fail to commit). `team_state` gains
`orchestrate_run_id TEXT` (NULL = idle, a 26-character ULID CHECK) and `orchestrate_steps INTEGER NOT NULL DEFAULT
0`. `apps/api/migrations/0045_job_kinds_orchestration.sql` is the migration; its own spec compares
`sqlite_master` of a fresh local D1 against the expected index and trigger list.

ADR 0006's "Runner and job queue" row for `…/jobs/:id/children` ("presented with the claiming runner's identity")
is no longer a future row: the route exists (below), minting `task` jobs for non-verdict roles only, exactly as
that row already described.

## API (shipped in slice 1a)

Six routes, behind the route-scope and tracker-matrix rows (`apps/api/src/auth/route-scope.ts`,
`apps/api/src/auth/tracker-matrix.ts`), every write with its own `audit_events` row holding ids and enums only:

- `POST …/orchestration/start` (owner only): takes the run lock and enqueues **its first step in the same batch
  as the lock** (`OrchestrationRepo.start`) — Start does not go through the wake at all; 409
  `orchestration-active` on a second start, the existing `run-paused` shape while the team is paused.
- `POST …/orchestration/stop` (owner only): clears the lock and, in the same batch, hard-cancels every queued,
  claimed or running job the run holds (`result.reason = 'orchestration-stopped'`, token cleared); 409
  `orchestration-idle` when there is no run.
- `GET …/orchestration` (read): an `OrchestrationDto` — `runId`, `steps`, `state` (`idle` \| `running` \|
  `waiting-owner` \| `stopping`), `liveStepId`, `children` counts. **`state` has no `paused` value**: pause is
  `team_state.paused_at`, a separate axis the console UI combines with `OrchestrationDto.state` itself (slice
  1d), not something this DTO encodes.
- `POST …/jobs/:id/children` (the orchestrator job, of itself only — `child-not-own-job` otherwise): mints `task`
  jobs for `TASK_ROLES`, one per item, `dedupeKey = <slug>:task:<item>` (one live child per item, across steps
  and runs), `requestedBy = job:<parent>`, inheriting `accountId`/`projectSlug`/`needsLocal` from the **parent
  job row**, never the request. Up to `JOB_ITEMS_MAX` (100) items per call.
- `GET …/jobs/:id/children` (read, cursor-paged).
- `POST …/jobs/:id/cancel` (owner only): a hard cancel of one live job (any kind, any role) with its token
  cleared in the statement and its queued children cancelled with it; 409 `job-not-cancellable` once it has
  ended.

**The wake is server code with no model input** (`@worker/orchestration`, moved from `apps/api` by #1128): `wakeDecisionOf` is
a pure function over `{runId, steps, liveStep, liveChildren, lastStepResult, paused}`; it reads `jobs` and
`team_state` rows only, and an unknown or missing `result.metrics.next` reads as `children` rather than stalling
the run. **Its only call site in slice 1a is the runner's `finish` route** (`routes/runner-jobs.ts`, after the
finish batch): `wakeAfterFinish` wraps it so a wake failure is logged, not turned into an error the runner would
retry — the run then waits for the next finish or for Stop. Two children finishing at once meet at the step's
dedupe key (`<slug>:orchestrator`): one wake enqueues the next step, the other's batch fails whole and answers
"no step" (`WakeOutcome = 'run-moved'`).

**The claim is untouched.** `JobsRepo.claim`, `claim-admission.ts` and `access-source.ts` carry no orchestration
term; a step and a child are ordinary jobs claimed by the existing query, and the one-orchestrator-per-project
rule is the dedupe index (decision 3), never a claim predicate.

**Cutover gating.** `orchestrate` and `task` are in `JOB_KINDS_BEFORE_CUTOVER` (#775): team-console runs its own
console runs on the GitHub tracker, as every other job kind does, until #437.

## Consequences

- **Recovery (closed by #1035, see the amendment).** A run whose last live job was lost or cancelled, or whose
  wake failed, is woken by the recovery sweep on the Cron tick (≤ 5 minutes) or at once by the owner's cancel;
  nothing leaves a run idle-but-locked without a Needs-you row or a sweep candidate.
- **Two known gaps**, both accepted for slice 1a and left as follow-ups, plus one missing check the architect
  note planned but this slice does not implement:
  1. **Closed by #1035:** the children route now refuses an orchestrator-role parent whose kind is not
     `orchestrate` (403 `child-parent-kind`); the reviews route (#612) keeps the role-only check. As shipped in
     slice 1a: `liveOrchestratorParentOf` and the `…/jobs/:id/children` matrix row both check the caller's **role**
     (`orchestrator`), not its **kind**. Any live orchestrator-role job — `slot-pm`/`slot-dev`/`slot-qa`, `burn`,
     `kickoff`, not only `orchestrate` — can mint `task` children through this route today, exactly as a console
     step can. Those children's `payload.run` is `null` (a slot job carries no run), so **Stop does not cancel
     them** — the owner cancels each by its own id through `POST …/jobs/:id/cancel` (that cancel does cancel the
     parent's own queued children in the same statement, the same as cancelling an `orchestrate` step does).
     Narrowing the route to `kind = 'orchestrate'` only is an open follow-up, filed against #633 slice 2.
  - **Beside gap 1, closed by #1567:** a child is accepted only for an item approved for work; see the amendment
    below.
  2. **Closed by #1127:** a run mints at most `ORCHESTRATE_RUN_CHILDREN_MAX` (100, owner decision 2026-12-03)
     `task` children across all its steps, every state counted; the children route judges the count inside the
     insert batch and answers 409 `run-children-cap` (`cap`, `used`) for a request that would pass it, writing none
     of it. As shipped in slice 1a: **no cap on total children per run.** The per-item dedupe (`<slug>:task:<item>`) refuses a duplicate only
     while that item's `task` job is still live (queued, claimed or running); once it finishes, the next step is
     free to mint it again, and `wakeDecisionOf` enqueues the next step as soon as `liveChildren === 0`, with
     nothing re-checking what the previous step already asked for. The run-wide bound is therefore
     `ORCHESTRATE_MAX_STEPS` (20) steps, each able to call `…/children` more than once with up to `JOB_ITEMS_MAX`
     (100) distinct items — a large ceiling on `task` jobs per run, not a cap. What actually stops a run that
     keeps minting work is the failed-streak pause, the monthly budget stop (ADR 0009 decision 6) and the
     owner's Stop — cost and operator attention, not a structural cap.
- **Stage A credential residual, more visible.** Every job of a GitHub-tracker project — a `task` child
  included — still receives its runner's configured `env.passthrough` `PT_*` keys (needed for `pr
  push|merge|review`), so a `task` child could in principle call `pr merge`. This is unchanged in *kind* from
  today's `slot-dev` subagents (the #446 note's residual); it is only more *visible* because children are now a
  named console concept rather than in-process subagents. It is removed at Stage B/3b, when the console itself
  holds the merge. The CLI credential residual stays RR6/RR11 (`docs/security/309-threat-model.md`), unchanged by
  this slice.
- ADR 0006's "Runner and job queue" row for `…/jobs/:id/children` is no longer a forward reference; this ADR is
  what fills it in.
- `CLAUDE.md`'s "Jobs and job tokens" section is amended in the same PR: `jobs.kind` is described as the
  `job_kinds` lookup, not a CHECK, and a Rules bullet names the orchestration lock, the children route and
  `ORCHESTRATE_MAX_STEPS`.

## Rejected alternatives

- A waiting orchestrator process with `maxConcurrency ≥ 2` on the Mac runner (ADR 0006 forbids it on the `user`
  backend: same-user processes can read each other's environment).
- A Durable Object or a Worker Cron loop driving the agent directly (the Worker is not where a model runs; it can
  only enqueue and read rows, which is exactly what the wake does).
- Letting a step mint a child of any role, trusting the route's caller to never ask for a verdict role (rejected
  the same way #612 rejected reviewer sub-jobs: a route that cannot do it beats a convention that says not to).
- Extending the `jobs.kind` CHECK again instead of a lookup table (pays the same rebuild cost at the very next
  kind).
- A second dedupe key for `orchestrate` instead of folding it into the existing `<slug>:orchestrator` key (would
  let Run now of a slot and a console run overlap on one project).
- `ORCHESTRATE_MAX_STEPS = 40` as the architect note first asked the owner about; the owner set it to 20
  (2026-11-26), closer to a day's orchestrator-model turns on his own subscription.
- A graceful Stop ("finish the current job, start nothing new") in slice 1; the owner accepted a hard cancel for
  1a and asked for graceful stop as slice 2 (question 3 of the #633 architect note) — shipped in #1035 (amendment,
  item 6).

## Out of scope (follow-ups, not this PR)

- The runner PR: `SKILLS`/`ROLE_MODELS` for `orchestrate`/`task`, `--disallowedTools` (no local subagents) for
  `orchestrate`/`task`/`review`, `TC_JOB_ID` in the job env, `kind-unknown` refusal, `MIN_RUNNER_VERSION` — waits
  on #801 and lands in Sprint 06.
- Plugin skills `orchestrate` and `task` (1b), `review` and `pr request-reviews` (1c) — product-team-plugin,
  owner merge.
- Start/Stop buttons in the console UI (1d).
- ~~Slice 2: wake on an owner answer or on resume, the recovery sweep, a "Needs you" row for `waiting-owner`.~~
  Done in #1035 (amendment below).
- Slice 3: a live run view (steps, children, events). Slice 4: scheduled start.
- ~~Narrowing `…/jobs/:id/children` to `kind = 'orchestrate'` (gap 1 above)~~ (done in #1035); ~~an
  item status check in the children route (beside gap 1 above)~~ (done in #1567); ~~a run-wide child cap (gap 2 above)~~ (done in #1127); ~~a wake on an owner's comment
  made on GitHub itself~~ (done in #1128).

## Amendment (#1035, #633 slice 2) — wake, waits and recovery

Owner decisions 2026-11-30 on #1035: a «Продолжить» button on the Needs-you row for every wait reason, backed by an
owner-only route; the row copy as proposed in the architect addendum; graceful stop in this slice as its own PR. The
rest is the architect addendum on #1035, a team decision.

1. **What wakes a run.** `WakeCause = finish | answer | resume | continue | cancel | sweep`, recorded on the
   `job.dispatched` audit row of the step a wake enqueues. Every wake runs after the write that decided its response
   (`wakeAfter`): it never throws and never changes that response; a failure is logged with the slug, the cause and
   the error's name, and the next sweep judges the same rows again.
   - `answer`: an owner answer written by `routes/answer.ts` or `routes/batch-answer.ts` (never a replay), and every
     console-tracker owner decision (`/approve` included). A request to the PM, a snooze or a pause is not an answer.
     **#1128:** also a new comment the owner writes on GitHub itself — `issue_comment.created` whose author's numeric
     id is the environment's connected owner (`owner_connections.user_id`, never a login or `author_association`), on
     any issue or pull request of a project of the owner account, and not the console's own write. The hooks Worker
     calls `wakeAfter(…, 'answer')` (`apps/hooks/src/routes/owner-comment-wake.ts`); the wake lives in
     `@worker/orchestration` and the resolved team-config view in `@worker/db` so both Workers run the same code.
     Residual: such a comment is not recorded, so one written while a step runs does not count as `answeredSinceStep`
     for that step's `next: owner`; the run then waits, and the owner's next comment, answer or Continue releases it.
   - `resume`: `POST …/team/resume` on either tracker.
   - `continue`: `POST …/orchestration/continue` (owner only, no members): one `orchestration.continued` audit row,
     then the wake; 409 `orchestration-idle` without a run, 409 `run-paused` while paused; a second tap is a no-op.
   - `cancel`: the owner's cancel of one job (`POST …/jobs/:id/cancel`).
   - `sweep`: the recovery sweep on the existing `*/5` Cron (`sweepOrchestration` in `sweepQueue`, after the lease
     sweep and before the Actions dispatch): up to `SWEEP_WAKE_MAX = 3` runs a tick that hold the lock with nothing
     live on an unpaused team, in random order so runs that wait for the owner cannot keep a stalled one out.
2. **How a step ended** (`stepOutcomeOf`) and **why a run waits** (`waitReasonOf`, over its two newest steps):
   `owner` (the step said `next: owner`), `next-missing` (a finished step with no valid `metrics.next` — this
   **supersedes** decision 2's "an unknown value reads as `children`": such a step now waits for the owner instead
   of re-stepping to the cap), `step-cancelled` (the owner cancelled the step), `step-lost` (the two newest steps
   were both lost), `item-not-workable` (the step said `next: blocked`: an item it was asked to work on is blocked
   or out of scope, #1126). A lost step is **retried once**: one loss is simply "a step is due"; the second loss in a row
   waits, and the run stays **locked** (its children and step count kept for the owner, Stop one tap away). A failed
   step goes on as before, bounded by the failure streak and the cap; a cancelled child is ordinary (the next step
   sees it).
3. **Decision order** (`wakeDecisionOf`): no run → end; anything live → wait; paused → hold; newest step `done` →
   end; the step cap → end; a wait reason → wait unless the cause releases it; otherwise a step. An answer releases
   `owner` and `item-not-workable` only (it is about an item, not a broken step); Continue releases every reason (resume did too until the #1559 amendment). A `finish` whose
   step said `owner` or `blocked` also steps once when the owner answered after that step was queued (`ownerAnsweredSince`, #1211), so
   an answer given while the step waited or ran is not lost.
4. **What the owner sees.** `OrchestrationDto.waitReason` (set exactly while `state = 'waiting-owner'`) and
   `NeedsYouProjectDto.orchestrationWait {runId, steps, reason, since}` — D1 only, absent while paused (the pause
   has its own row) and for a caller without `canManage`; GET, Needs you and the wake share `waitReasonOf`. The
   console's Needs-you row (`OrchestrationWait`, `@console/features/orchestration`) words each reason and offers
   Continue; the board's controls word the wait the same way.
5. **Gap 1 closed.** See Consequences.
6. **Graceful stop** (migration 0054, owner decision 2026-11-30): `POST …/orchestration/stop {mode: 'graceful'}`
   sets `team_state.orchestrate_stopping_at` and cancels the run's **queued** jobs in one batch (audit
   `orchestration.stopping`); claimed and running jobs finish. While it is set no step is inserted (the step insert's
   own guard, so a stop that commits mid-wake still wins), the children route answers 409 `orchestration-stopping`,
   a wake cancels any job of the run that is still queued, and once nothing of the run is live the wake ends it
   (`orchestration.stopped`, reason `graceful`). Every end of the run clears the column with the lock; a hard Stop
   (no body, or `{mode: 'now'}`) works at any time, a stopping run included. The DTO reads `stopping`; the console's
   Stop asks «Завершить текущую задачу» (primary) or «Остановить сейчас», and while stopping offers the hard cancel.
   Residual: a child minted between the stop's commit and the children route's check is queued and cancelled by the
   next wake; a runner with a free slot could claim it first, so at worst one child of the current step runs.

The runner reads a step's final `next: <value>` line into `metrics.next` for `orchestrate` jobs only (#1107); an
older runner reports none, so its steps wait as `next-missing` — visible, never a loop. A runner older than #1126 drops
`next: blocked` the same way, so such a step waits as `next-missing` until the runner is updated.

## Amendment (#1036, #633 slice 3) — the run view's read model

`GET …/orchestration/run` answers `OrchestrationRunDto`: the run as `GET …/orchestration` reads it, its steps newest
first (`payload.step`, `metrics.next` of a finished step), each step's `task` and `review` children oldest first (at
most `RUN_STEP_CHILDREN_MAX`, with `moreChildren`) with the pull request each works on, the run's start (its first
step's enqueue) and its newest move, and `lastRun`. It is one read per concern for the whole run, never one per step.
The route is the account's (owner and members, `ACCOUNT_READ`): no job needs the whole story, so a step reads
`GET …/orchestration` as before. A child's pull request is a review's or a rework task's payload `pr`, else the newest
unmarked `pr-linked` event the task wrote with its own token (`item_events.job_id`), so nothing a model wrote becomes
a link. `lastRun` is migration 0056's `team_state.orchestrate_last_run_id|reason|ended_at|steps`, written by
`OrchestrationRepo.endStatements` in the statement that clears the lock (reasons `done`, `cap`, `stopped` — a hard or
a graceful Stop); the audit row stays the compliance record. A pause holds a run and never ends it, so no end reason
names it. While idle the steps shown are the last run's, so a stopped run's cancelled jobs stay listed until the next
end replaces the record. Runs that ended before 0056 have no record.

## Amendment (#1037, #633 slice 4) — scheduled start

Owner decisions Q1–Q7 (2026-12-03, on #1037) narrow ADR 0006's per-kind `schedules` row:
- **One row per project** (migration 0057, `SchedulesRepo` its only reader and writer). A schedule only ever starts a
  console run, through `startOrchestrationRun` (`apps/api/src/jobs/orchestration-start.ts`). The owner's Start uses the
  same function, so a fire takes the same lock, first step, admission and Actions dispatch. `requested_by` is
  `schedule:<slug>`, and `orchestration.started` carries `via: 'schedule'`.
- **Shape.** Up to `SCHEDULE_ENTRIES_MAX` (7) entries, each a set of weekdays and a local `HH:MM`, in one IANA
  timezone (default `Europe/Kyiv`). The slot maths is `dueSlotOf`/`nextSlotOf` of `@shared/contracts`, on `Intl` only:
  - an ambiguous wall time fires at its first occurrence;
  - a skipped one fires shifted forward by the gap.
- **When it fires.** The existing `*/5` Cron runs `sweepSchedules`. A slot is due once it is past, after the last slot
  acted on, and after the schedule's last save, so a save never fires a past slot. The tick claims the slot by moving
  `last_slot_at` forward (compare-and-set; a trigger keeps it forward-only). Then it starts the run or records a skip.
  The tick is bounded: `SCHEDULE_SCAN_MAX` rows, `SCHEDULE_FIRES_PER_TICK` fires.
- **Skip reasons.** A fire never queues, never catches up and never lifts a pause:
  - `late`: more than `SCHEDULE_LATE_MINUTES` (30) after the slot;
  - `paused`: the team is paused;
  - `run-active`: a run or an orchestrator job is live;
  - `no-runner`: `RunnersRepo.availabilityOf` is not `ready`;
  - `access-source-hosted`: Start's own refusal.

  Each skip is `last_outcome` plus a `schedule.fired` audit row. A tick that throws leaves the slot `error` and never
  retries it.
  - There is no `not-cut-over` skip because Start never refuses `orchestrate`: it is in `JOB_KINDS_BEFORE_CUTOVER`.
    Whoever takes `orchestrate` out of that list adds the skip here.
- **Bounds.** A tick reads at most `SCHEDULE_SCAN_MAX` (500) enabled schedules, the longest unacted first. It acts
  on at most `SCHEDULE_SLOTS_PER_TICK` (25) slots and starts at most `SCHEDULE_FIRES_PER_TICK` (5) runs. Skips do not
  count towards the starts, so a pile-up at a shared slot does not make another account's schedule late.
- **Consent (Q4).** Switching a schedule on under `subscription` needs `acceptUnattendedRisk` in that save. The write
  judges it against `projects.access_source` as it stands then, and `accepted_risk_at` records it. Editing a schedule
  that is on and consented does not ask again.
  - The slot claim judges the consent again, so a schedule on under `subscription` without consent claims nothing.
  - A Team settings save that lands between the claim and the start batch (milliseconds) is the residual.
  - A Team settings save that moves the project to `subscription` switches off a schedule on without consent, in its
    own batch (audit `schedule.disabled {reason: access-source}`).
  - A move to `api_key` drops the consent.
- **Routes.** `GET …/schedule` is `ACCOUNT_READ`; `PUT …/schedule` is `OWNER_ONLY`. No job reaches either.

## Amendment (#1567) — what a child is accepted for

`POST …/jobs/:id/children` accepts a child only for an item approved for work, as the plugin's `orchestrate` skill and
picker dispatch it:

| The item | `pr` | Answer |
| --- | --- | --- |
| open, `approved` | none, or one linked to the item | 201 |
| open, `in-progress` (rework) | linked to the item (`pr-linked`) | 201 |
| open, `in-progress` | none | 409 `child-item-not-approved`, `reason: rework-without-pr` |
| `proposed`, `qa`, `blocked`, `done`, or without a recorded approval | any | 409 `child-item-not-approved`, `reason: status` (`closed` for a closed item) |
| labelled `needs:owner` | any | 409 `child-item-not-approved`, `reason: needs-owner` |
| open, `approved` or `in-progress`, `pr` not linked to it | given | 409 `child-pr-not-linked` |
| open, `approved` or `in-progress`, `pr` linked but not open, or its head not in the project's repository, or no row of it | given | 409 `child-pr-not-open` |
| open, `approved` or `in-progress`, `pr` linked and open, its head branch not naming the item | given | 409 `child-pr-not-item` |
| not an item of the project | any | 422 `child-item-unknown` |

- One refused item refuses the whole request; nothing is enqueued. The problem names the first refused item in
  request order by its number (`item`) and the item's status (`itemStatus`), never its text. With `pr` every item of
  the request must be linked to it, and its head branch must name every item, so a request with `pr` takes one item
  (the plugin's `B dispatch N --pr <pr>` sends one).
- The items are judged by the batch's first insert, with the run and its cap (`childItemsFit` in
  `OrchestrationRepo`), so a status change that commits before the batch refuses it. The refusal is read back with
  the same SQL expression.
- `pr` is judged by the console's `pull_requests` row, which the hooks Worker writes on each `pull_request` webhook
  and a sync refreshes; the children route asks the provider nothing. The row's head branch is read before the batch
  and judged with `branchNamesItem` (`@shared/contracts`, the plugin's branch form: `<type>/<key or number>` then a
  separator or the end; a self-update `chore/product-team-*` branch names no item). A pull request's head branch never
  changes, so that read cannot go stale; its state (`open`) and head repository (`head_fork = 0`) are judged inside the
  insert guard. They are as fresh as the last delivery or sync: a PR merged or closed seconds earlier whose webhook has
  not arrived still counts as open, and a row without a judged head repository (`head_fork` NULL) or no row at all
  refuses until the next delivery.
- `POST …/items/:key/pr-links` from a job accepts a new link only for the same kind of pull request, asked of the
  provider: open, its head in the project's repository, its head branch naming the item and not a self-update branch
  (422 `pr-link-invalid` with `reason` `not-open`, `fork`, `branch-item` or `automation-branch`). A repeat of an
  existing link keeps its answer.
- This applies where items are console rows (`tracker` not `github`, a key prefix set). A project still on GitHub
  Issues has no item rows in D1; its step keeps `backlog next`'s selection until #437.
- `base` and `branchPrefix` fit on every project: `main` takes `hotfix` only, `stage` takes `fix` only (the plugin's
  `reference/workflow.md`: after the cut only `fix/*` PRs target `stage`), `dev` takes any prefix. Otherwise 422
  `child-base-prefix` (`field: base`).

## Amendment (#1559) — a resume lifts a hold and answers nothing

Supersedes #1035's rule that a team's resume releases every wait (its acceptance criterion 11, a team decision).

- `resume` ends no wait: a run that waited for the owner before the pause still waits after it. Continue releases every
  reason, as before.
- An answer given while the run could take no step (its step live, the team paused, the account stopped) is not lost:
  `answeredSinceStep` is judged on every wake, the recovery sweep's included, not only on a `finish`. It ends `owner` and
  `item-not-workable` only.
- `account-resume` is the cause of the wakes after `POST /api/v1/accounts/:id/resume`, one per run of the account (at
  most `RESUME_WAKES_MAX`; the sweep takes the rest and decides the same). It follows the same rule.
- A step "Stop everything" cancelled ends as `account-stopped`: neither a failure nor a wait. After the resume one next
  step is due; the cancelled job itself never returns to the queue.

## Amendment (#1567) — what a step, a task and a review write

Each of the three kinds writes what its skill's commands write, below its role's rows (`JOB_KIND_WRITES`, 403 `job-kind`
for any other write its role would have, else the row's own refusal; a write row added to the matrix later is refused
until it is listed). Reads stay the role's.

| Kind | Writes |
| --- | --- |
| `orchestrate` | the status and labels of an open item, a link of an item, a comment, a review request, its children |
| `task` | a change of the item it holds, a comment, a pull request link |
| `review` | its verdict |

- None writes a team `decision` (403 `comment-kind`); a `note` is what gives a status change its reason.
- A step changes no text and no planning field, and reopens nothing (403 `transition-role`).
- A step finishes or closes an item only when the newest pull request linked to it is `merged` in `pull_requests` (403
  `transition-role`, reason `not-merged`). An item without a linked pull request is the owner's to finish. The owner
  and jobs of other kinds finish items as before.

## Amendment (#1734) — a runner that runs no steps

A runner names the kinds its release runs nowhere but in a `kind-not-run` refusal. The console keeps each refusal
(`runner_refused_kinds`) until that runner starts again (`GET /runner/self`) or is revoked.

- With no sign that the job ran, the refusal is no outcome: it neither adds to the failure streak nor resets it, and it
  spends nothing of the hourly budget of setup refusals (#1612), so a runner restarted often cannot bring the pause back.
- A kind is held back while a runner that may take the project's jobs refused it and no connected one is left that did
  not. Start, Continue and Run now answer 409 `kind-not-run`, a scheduled slot is skipped with that outcome, and a
  design revision is saved without its job. A project with no refusal starts as before, so the first start on such a
  runner is still tried, once.
- The claim leaves a kind to the runners that did not refuse it.
- A run whose newest step was refused waits with `kind-not-run`. The wait ends by itself: once a connected runner may
  run steps the refused one reads as `failed`, and the next wake (the recovery sweep at the latest) takes the next step.
- `kind-not-run` after a job that ran, and every other failure, counts as before.

## References

- Architect note on #633 (implementation note; §1 decisions 1–7, §3, §4, §5, §7, §9 questions 3 and 4).
- #1039 (this slice's tracking issue), #1046 (migration PR), #1047 (api/contracts/wake PR).
- [ADR 0006](0006-console-source-of-truth.md) "Data model", "Runner and job queue"; [ADR 0008](0008-multi-tenant-console.md); [ADR 0009](0009-team-config-contract.md) decision 5 (prompt caching).
- `docs/security/309-threat-model.md`, rows C2 and C8.
