# Team Console — guidance for coding agents

A control panel for the product team (the product-team plugin): questions, PM chat, sprint board, designs — as a
PWA on iPhone and Mac. Read first: `docs/product-brief.md`, `docs/decisions/` (0001 stack and architecture, 0017
visual direction «Разбор» (supersedes 0002 §1 and 0012), 0006 the console as the source of truth — the #309 target architecture), `.product-team/project.yml`. Deploy and rollback: `docs/runbooks/deploy-and-rollback.md`.

## Rules
- The team works through `.claude/product-team/` (vendored plugin) — backlog in GitHub Issues, every change a PR to
  `dev`, the review gate before merge. Nobody pushes to `dev`, `stage` or `main`.
- Frontend follows Feature-Sliced Design as Nx libraries with `enforce-module-boundaries`; strict TypeScript; shared
  code only with 2+ consumers.
- Every user-facing string goes through i18n (ru is the reference copy, en second). No hard-coded UI text.
- The GitHub token lives only in the Worker; the client never sees it. Secrets only in GitHub Environments /
  `wrangler secret`; this repository is public.
- Owner answers written by the app use the plugin's grammar exactly (`libs/shared/owner-grammar`).
- A tracker route change bumps the plugin's lock in the same sprint (`apps/api/fixtures/tracker/` is the contract,
  replayed by `routes/tracker/contract-fixtures.spec.ts`).
- Team configuration is `team-config/v1` in D1 (ADR 0009, `@shared/contracts` `team-config.ts`, migration 0032,
  `TeamConfigRepo` the only writer of `team_configs`, `team_config_revisions` and `projects.access_source`);
  `project.yml`'s `review`, `caps`, `sprint`, `owner.language` are import-only on a console-tracker project; a preset
  or allow-list change is a fixture change under `apps/api/fixtures/team-config/` (replayed by
  `routes/team-config/contract-fixtures.spec.ts`) and bumps the plugin's lock like the tracker's. The runner (#685,
  `apps/runner/src/claude/job-team-config.ts`) re-checks the claim's `teamConfig` with `isResolvedTeamConfig`
  (`team-config-invalid` refusal otherwise; no view at all → `ROLE_MODELS`), launches with the role's `--model` and
  `--max-turns` as argv and `effortLevel` from the enum in the job's settings file, refuses a credential kind that does
  not match `access.source` (`credential-source-mismatch`; `api_key` needs an `api-key` credential, `subscription` a
  Claude login or none) and strips the other source's variables, gives every job the full clone (`reviewer_context`
  only tells the reviewer how much to read, #1567), applies `cost.*` under `api_key` only and reports each lever in a
  per-job `notice`; `config.json` `roles` is refused; `run-job.spec.ts` replays `claim.with-config.json`.
- Budget stop and role limits (#684, migration 0033): `finish` adds `metrics.total_cost_usd` (else the legacy
  `costUsd`; finite, `[0, 10000]`, else 422) to `project_spend` for the UTC month in its own batch, and pauses the
  team by `system:budget` once the month reaches `budget.monthly_usd`. One admission (`claim-admission.ts`: role on,
  `max_parallel`, `budgetAdmittedSql`, and the account's entitled concurrency `entitledConcurrencyAdmittedSql`, #746)
  is judged inside the pull claim, the OIDC exchange and the Actions dispatch's `markDispatched`; a held-back Actions
  job waits undispatched and is dispatched at a finish of any job of its account or by the Cron sweep, and its no-show
  clock starts at the dispatch. Placement applies to pull jobs alone, so `pinned`/`failover` coexist with `dispatch =
  'actions'` and pick the runner of its `needs_local` jobs (#728). Only `POST …/team/resume {waiveBudget: true}` (the
  Needs-you row's "Resume this month", after its confirm) waives a month (`project_spend.waived_at`), and only the
  current month once it has reached its budget; a plain resume never waives. A finish or a save never replaces or
  lifts an owner's pause, only a `system:budget` one; a save that changes `budget.monthly_usd` ends the month's waiver
  (#737). On a console-tracker project `GET …/team/status` (state, and the month's `budget` with its waiver) and Run
  now read `team_state` (#738, #731). The month's spend (`budget.spentUsd`, Needs-you `budgetStop.spentUsd`) is the
  account owner's alone (`canManageProject`, ADR 0013, #1419): a member's DTO has no `spentUsd` key and the console
  words the row without it. So is the budget amount (#1428): `team/status` `budget.budgetUsd`, Needs-you
  `budgetStop.budgetUsd`, `team-config` `budget` and `config.budget`, and `revisions/:n` `config.budget` (a budget diff
  entry comes as `{ path, ownerOnly: true }`) are absent for a member — absent is hidden, `budgetUsd: null` stays the
  owner's "no budget"; one helper, `ownerMoneyOf` in `apps/api/src/projects/owner-money.ts`. Enqueue refuses a switched-off role (409 `role-disabled`) and sets
  `jobs.max_minutes = min(role.max_minutes, requested)`.
- Design tokens only («Разбор», ADR 0017); no raw colours, spacing, durations or z-index in components —
  `tools/design-lint` (part of `nx run-many -t lint`) fails on one in any `libs/console/**` or `apps/console` css.
- Accounts are the tenant (ADR 0008, #466): every account-level table carries `account_id`; every route registered on
  the api Worker declares a scope rule in `apps/api/src/auth/route-scope.ts` and `route-scope.spec.ts` fails on one
  that does not; every project is reached through `projects/lookup.ts` with the request's scope (404
  `project-not-found` outside it, the same as a missing slug); listings use `scopedProjectsOf`; repos never take a
  `project_slug` or `account_id` from a body; the hooks Worker matches repositories by id and requires
  `installations.account_id = projects.account_id`; `audit_events.details` holds ids and enums only.
- Enrolment intents (#634 PR 3, migration 0037, `EnrolmentIntentsRepo`, `routes/enrolment-intents.ts`): the runner's
  second door beside the one-time code. An intent's id is an identifier, never a credential; `GET`/`approve`/
  `withdraw` answer only the owner who made it (404 otherwise); `POST /runner/enrol/start` binds a key (first bind
  wins) and returns the `tcep_` poll token once; `approve {fingerprint}` is compare-and-set and writes the runner from
  the intent row alone through `runnerInsertStatement` (the code enrolment's own INSERT); unknown, expired and
  withdrawn are one 404 with one body on `start` and `poll`. No intent DTO carries a credential, its kind or length.
- Actions setup write (#759, ADR 0008 "Amendment (#759)", migration 0040): `POST …/actions-setup/workflow-pr` is the
  console's only write to a customer repository, in `apps/api/src/actions/workflow-pr.ts` (the one caller of the
  `workflow-pr` scoped mint) through `libs/worker/github/src/lib/actions-setup-writes.ts`: a branch it has just
  created, the one workflow file, a pull request; never the default branch, never a `PATCH`/`DELETE` of a ref, never a
  merge, nothing from the request. It runs only while `ALLOW_ACTIONS_SETUP_WRITE` is `true` in `wrangler.jsonc` (never
  `--var`, a secret or a dashboard edit) and no `operator_stops` row stops it; no Worker code writes that table.
- Job push tokens (#1371, ADR 0008 "Amendment (#1371)", migrations 0076 and 0079): `POST /api/v1/runner/jobs/:id/vcs-token`
  and its settle are the runner JWT's only; `apps/api/src/jobs/push-token.ts` is the one caller of the `job-push`
  scoped mint (exactly `contents: write`, one repository id). The branch is the console's, never the request's; the
  token is never cached, stored, logged or audited; `JobPushTokensRepo` is the only writer of `job_push_tokens` and
  `job_push_branches`. It runs only while `ALLOW_JOB_PUSH_TOKENS` is `true` in `wrangler.jsonc` (never `--var`, a
  secret or a dashboard edit) and no `job-push-token` row of `operator_stops` stops it; `accountNotStoppedSql` holds the request and the hand-over
  (#1559). The runner's side: a job asks `/ops/push` with no member and never sees a token; `JobPusher`
  (`apps/runner/src/jobs/job-pusher.ts`) takes the commits in as data (`git/job-pack.ts`), pushes with config from
  `git/token-git-env.ts` alone, and `OneUseToken` (`jobs/one-use-token.ts`) revokes and settles on every path. `run-job.ts` gives a pusher to a `task` job on the `user`
  backend only, and closes it at every stop and end of the job.
- Read tokens for a runner's own fetch (#1695, ADR 0008 "Amendment (#1695)", migration 0084): `POST
  /runner/jobs/:id/read-token` gives the runner holding a live job a token that reads the project's one repository.
  `apps/api/src/jobs/read-token.ts` is the only caller of the `job-read` mint, `JobReadTokensRepo` the only writer of
  `job_read_tokens`. Its switch `ALLOW_JOB_READ_TOKENS` and stop `job-read-token` are apart from the push's; off everywhere.
  In the runner `jobs/repository-reader.ts` holds the token for the mirror's fetch only (`tokenFetchEnv`) and ends it before
  anything is copied for the job; a job never gets one, and never fetches.
- Console-driven orchestration (#1039, ADR 0010, migration 0045): a run is a chain of short `orchestrate` step jobs,
  never one long one; the run lock is `team_state.orchestrate_run_id`, cleared by a hard-cancel Stop. A step mints
  `task` children only through `POST …/jobs/:id/children`, for `TASK_ROLES` (`dev`/`dev-light`/`dev-heavy`) only —
  never a verdict role. Never touch the claim code (`JobsRepo.claim`, `claim-admission.ts`, `access-source.ts`) for
  this: the one-orchestrator-per-project rule is the existing dedupe index, not a claim term. `ORCHESTRATE_MAX_STEPS`
  (20) ends a run that would loop; `ORCHESTRATE_RUN_CHILDREN_MAX` (100, #1127) caps the `task` children a run mints,
  judged inside the children insert batch (409 `run-children-cap`; the count seeks `jobs_project_payload_run`,
  migration 0061, so keep the expression `json_extract(payload, '$.run')` exactly). On a console-tracker project a child
  is accepted only for an open `approved` item, or an open `in-progress` one with the request's `pr` linked to it, judged
  in the same batch (409 `child-item-not-approved`/`child-pr-not-linked`, 422 `child-item-unknown`; ADR 0010 amendment
  #1567); a `pr` must also be open with its head in the project's repository as the console's `pull_requests` row holds
  it (409 `child-pr-not-open`, no provider read) and its head branch must name the item (409 `child-pr-not-item`); `base: main` takes `hotfix` only and `stage` `fix` only (422 `child-base-prefix`). A run is woken only through `wakeAfter` (`@worker/orchestration`; #1035: a finish, an owner answer, resume,
  the owner's Continue or cancel, the Cron's recovery sweep, a graceful stop; #1128: the hooks Worker on a new
  GitHub comment whose author id is the connected owner's, on an owner-account project; #1131: that comment is also
  kept as `team_state.owner_commented_at`, migration 0061, so one written while a step ran counts at its finish),
  never failing the write
  that triggered it; a waiting run's reason is `waitReasonOf`, shared by GET, Needs you and the wake. A graceful stop is
  `team_state.orchestrate_stopping_at` (migration 0054): no step or child while it is set, cleared with the lock.
  The run view (#1036) reads `GET …/orchestration/run` (`OrchestrationRunDto`, the account only: no job needs it): the
  run, its steps newest first with their `task`/`review` children (`RUN_STEP_CHILDREN_MAX` each, one read for the run)
  and each child's pull request (a review's or rework's `pr`, else the task's own `pr-linked` event by `job_id`), and
  `lastRun` from `team_state.orchestrate_last_*` (migration 0056), written only by `endStatements` in the statement
  that clears the lock (`done` | `cap` | `stopped`); while idle the steps shown are the last run's. Console:
  `/p/:slug/run` (`RunSectionPage`, a pane beside the board on a Mac like `t/:n`, a page on the phone) over
  `@console/widgets/run-view` (`RunView`: `OrchestrationRunStore` polled while visible, keeping the last story on a
  failed refresh; its own `JobsStore` for availability, `canRunNow` and the held jobs' event tails; the pure
  `runPhaseOf`/`nowLineOf` of `@console/entities/orchestration` decide S0–S13 of the UX spec; one polite live region
  says phase changes only; runner names are never shown, PR links are built from numbers only). Start/Stop there are
  `OrchestrationControls` `headless` with `startKey`; the board card links to the page (`RunBoardLine`), a member's
  board shows the link alone and never reads the run.
- Analytics read model (#783 S2, #1162): `GET /api/v1/analytics?project=&range=7d|30d|90d|sprint&tz=` and
  `GET /api/v1/analytics/items?…&metric=merged|lead-time|rework|first-pass-qa|cost&bucket=&after=&limit≤50`
  (`routes/analytics.ts`, route-scope rule `projects`: every project of `scopedProjectsOf`, or one through
  `findProject`, so another account's slug is 404 `project-not-found`; 422 `analytics-invalid` with `field`, an unknown
  `tz` refused). Facts come from D1 in one batch of `ANALYTICS_QUERY_BUDGET` (9) parameterised statements
  (`AnalyticsRepo.factsOf` in `@worker/db`: jobs with cost and the model `jobModelOf` gives their revision, merged PRs
  with their `pr-linked` item, verdicts, done items, sprints, runner names); the finished DTO (never the facts) is cached 5 min in `ReadCache` under a hash
  of every slug@epoch, range, tz and the period's start, and the drill-down reads fresh. `@worker/analytics` is pure: `analyticsPeriodOf` (local-midnight
  buckets, days for 7d/sprint, six days for 30d/90d), `deriveAnalytics`, `analyticsOf`, `analyticsRowsOf`; fixtures
  `libs/worker/analytics/fixtures/analytics.*.json` for the console (`UPDATE_FIXTURES=1` rewrites them). Money and
  runner names only when the caller manages every project of the scope (`canManageProject`); otherwise
  `memberViewOf`/`memberRowsOf` null them after the cache and `metric=cost` is 403 `account-owner-only`.
- Team graph read model (#781 S1, #1153): `GET …/team/graph[?tz=<IANA>]` (`routes/team-graph.ts`, matrix
  `ACCOUNT_READ`: the owner and members get the same body, no job reads it) answers `TeamGraphDto` from D1 alone in at
  most `TEAM_GRAPH_QUERY_BUDGET` (6) queries: the run (`window` `run` from the run id's ULID time while one is on, else
  `today` from `startOfLocalDayOf(tz)`, default UTC; `tz` shape-checked by `isTimezone`, 400 `query-invalid`), the
  per-role job tally (`JobsRepo.roleTallyOf`: live jobs whenever enqueued, `failed`/`lost` ended in the window, up to 3
  live item numbers), the pull requests open or changed in the window with each role's verdict in force in one read
  (`VerdictsRepo.inForcePerRoleOfProject`; enums and instants only), `availabilityOf`, and on the console tracker the
  open questions (`TrackerReads.questions`) and approved queue (`ItemsRepo.countApprovedOpen`), `null` on GitHub
  Issues. `merge` is the D1-only approximation documented on `TeamGraphMergeDto`; `GET …/prs/:n/gate` stays the
  authority. Never a runner, verdict text, title or other free text. Fixture `apps/api/fixtures/team-graph.json`.
- «До цели» read model (#1324 slice 1): `GET …/goal` (`routes/goal.ts`, matrix `ACCOUNT_READ`, scope `project`) answers
  `GoalDto` (`@shared/contracts` `goal.ts`). Every rule is the pure `goalOf` + `nextItemsOf` (a port of the plugin's
  `picker.pick` eligibility and order: a picker change is a change there) in `@worker/read-models` `lib/goal/`, fed by
  `githubGoalFactsOf` or `trackerGoalFactsOf` (`read-models/goal-facts.ts`). Links are structured only: GitHub's
  `sub_issues_summary` / `issue_dependencies_summary` from the list rows and one `dependencies/blocked_by` read per
  blocked item (`GOAL_BLOCKER_READS`, cached `blocked-by-<n>`), never a body; on GitHub Issues an open PR reaches its
  item by the picker's branch name (`feature|fix|hotfix/<n>-…`). Each source says `ok|truncated|failed` and a part it
  fed says `complete: false` instead of a lower number; `GOAL_GITHUB_BUDGET` (30) bounds the request.
  On the console tracker (slice 3, migration 0064) links are `item_links` rows (`ItemLinksRepo`, the only writer):
  `PUT|DELETE …/items/:key/links/{parent|blocked-by}/:target` (the item-write row, `Idempotency-Key`, one `edited`
  event, each change touches only its own row so concurrent changes both survive, 422 `item-link-cycle` for a loop of the same kind, a no-op writes nothing), read for «До цели» in one batch
  by `goalLinksOf`; an epic is the `epic` flag or any item with children. No read follows links more than one step.
- Refused kinds (#1734, migration 0086, `RunnerRefusedKindsRepo` the only writer of `runner_refused_kinds`): a runner
  says which kinds it does not run only by a `kind-not-run` finish; the row lasts until its next `GET /runner/self` or
  its revoke. Such a finish never reaches `recordOutcome` (no streak, no reset, no budget). `blockedOf` names the kinds no connected runner may
  run: a new route or sweep that starts a job asks it first (409 `kind-not-run`, `dispatch-problems.ts`), the claim skips
  a kind this runner refused, and `stepTailOf` (never `steps.map(stepOutcomeOf)`) reads a run's newest steps.
- Scheduled start (#1037, ADR 0010 amendment, migration 0057, `SchedulesRepo` the only reader and writer of
  `schedules`): one row per project, and it only ever starts a console run. A fire goes through
  `startOrchestrationRun`, shared with the owner's Start; never a second start path. `sweepSchedules` (the Cron) claims
  each due slot once by moving `last_slot_at` forward, then starts the run or records a skip
  (`late|paused|run-active|no-runner|access-source-hosted`, `error` if the tick threw). A fire never queues, never
  catches up and never lifts a pause. Switching it on under `subscription` needs `acceptUnattendedRisk`, judged inside
  the write. The Team settings save switches off an unconsented schedule when the project moves to `subscription`
  (`SchedulesRepo.accessSourceStatements` in its batch). `GET …/schedule` is the account's; `PUT` is the owner's.
- Stop everything (#1559, migrations 0075 and 0078, `docs/security/1559-stop-everything.md`; `AccountStopsRepo` the only writer
  of `account_stops`): `GET`/`POST /api/v1/accounts/:id/stop` and `…/resume {stopId}` (account owner; a member reads only since when; every
  owner gets an `account.stop` notice of both, migration 0078). `GET /accounts` says since when each account is stopped
  and whether owners are offered the button (`ACCOUNT_STOP_OFFERED`, `false` everywhere; off, a new stop is 409
  `account-stop-off`, a resume always works). The stop
  cancels the account's work under way in one batch and holds the rest; the resume closes exactly the stop named, lifts nothing else and wakes the held runs (`account-resume`). Run
  now, Continue, a routine and a runner check answer 409 `account-stopped` (`accountStopRefusal`). Every statement
  that hands out a job, starts a run, takes a step or looks for stalled runs carries `accountNotStoppedSql`
  (`claim-admission.ts`); `account-stop-term.spec.ts` fails without it. A new job write takes the job's hold
  (`withJobTokenHold`) and gets a case in `account-stop.spec.ts`.
  Console: `@console/entities/account-stop` (`AccountStopsStore`: which owned accounts are stopped, loaded lazily by the
  eager shell; `AccountStopReader` polls one stop), `@console/features/stop-account` (`StopEverything`, `ResumeWork`: one
  `Sheet.confirm` each), `@console/widgets/stop-panel`, `@console/pages/stop` (`/stop`). No answer (`no-answer`) is never
  told as "not stopped", and a job counts as ended only when its computer said so. While work is stopped the shell's
  `StoppedBanner` says so, and every control that starts work takes its `offReason` from `ProjectStops`: focusable, off,
  with the reason; a new one does the same. The confirm's lists, progress line and
  next step after a failure are the kit's `ConfirmItem`, `ConfirmProgress` and `ConfirmFailureNext`.
- Runner checks (#1059, migration 0049, `RunnerChecksRepo` the only reader and writer of `runner_checks`): a check is
  never a job. It is delivered in the claim handler before `jobs.claim`, only to a poll whose body declares the kind
  (`capabilities.checks` stored by `json_set` gates the enqueue alone), as exactly `{check: {id, kind,
  deadlineSeconds}}`; `finish` takes runner and account from the JWT and accepts only its own `running` check inside
  90 s (one 404 otherwise), a version matching `RUNNER_CHECK_VERSION_PATTERN` and a `RUNNER_REPORTED_CHECK_REASONS`
  code. The claim declares before it records the sighting (N8). Never read a check in the claim SQL, placement,
  `jobs`, the streak or a budget (`runner-checks-advisory.spec.ts`); a pass authorises nothing.
- Plan-limit readings (#1326 S1, ADR 0008 "Amendment (#1326)", migration 0066, `RunnerLimitsRepo` the only reader
  and writer of `runner_limit_readings`): numbers and enums from the CLI's `rate_limit_event` (`runner-limits.ts` of
  `@shared/contracts`), reported only on the runner-JWT heartbeat as `HeartbeatInput.limits` and stored under the
  JWT's runner and account, never the body's; a bad report refuses the whole beat (422); the socket proxy refuses a
  job's own beat that carries `limits`. Never forward or read a credential, header, prompt, output, Claude config
  file or usage endpoint for it; the runner's `limits/` imports the contracts alone. Dedupe is inside the INSERT,
  `sweepLimitReadings` keeps 8 days, a revoke deletes the runner's readings (0066 trigger). `accounts.limit_policy`
  is written only by `AccountsRepo.setLimitPolicy` (compare-and-set on `limit_policy_revision`, audited
  `limit-policy.changed`); the policy only ever lowers a cap and never touches a running job.
- Cost of a result (#1562): `GET …/projects/:slug/cost?item=|sprint=|run=` is the account owner's alone; `TaskCostRepo`
  reads a task's jobs (its own and the checks of every linked pull request), `taskCostOf` of `@worker/analytics` puts
  each into exactly one `COST_STAGES` stage. Stages and models each add up to `usd` to the cent (`centsAddingUp`). An
  unreported cost, split or token count is counted (`missing`, `unsplit`, `tokensMissing`), never read as zero. A job's
  split by model is `metrics.modelUsage`, read only through `jobModelUsageOf` and stripped with the other cost metrics.
  `jobs.limit_share` (migration 0074) is the job's estimated part of its runner's weekly limit, written once by `finish`
  from `RunnerLimitsRepo.weeklyShareOf`; NULL is unknown (no start reading within the hour, a reset), and only the cost route sends it.
  The console words it in one place, `@console/features/cost-breakdown` (`CostLoader` provided by the widget, `costViewOf`
  the pure copy rules); two runners' shares are never added, and a share under 1 % is only «меньше 1 %».
  Analytics sums the same stages over the period (`byStage`, `costStagesOf`), counts unreported jobs (`missingJobs`,
  `partialPrs`, a row's `costMissing`), and names a task once in `topItems`, at its cost over all its merged PRs.
- Files (#1555 slice 1, ADR 0016, threat model `docs/security/1555-file-attachments.md`, migration 0071;
  `AttachmentsRepo` the only reader and writer of `attachments`, `attachment_links`, `attachment_purges`,
  `attachment_usage`, `attachment_job_usage`, `attachment_sweeps`; `attachment_account_bytes` written by 0071's triggers alone): bytes in a private R2 bucket (`FILES?: R2Bucket`, absent → limits
  `enabled: false`, every other route 503 `attachments-off`; bound on dev alone until the owner
  picks where stage and production files are stored, runbook «Switching on files»), key `a/<account>/<id>` built by `attachmentObjectKeyOf`, never sent. Routes
  (`routes/attachments.ts`, matrix rows): upload is create (the size reserved in one INSERT against the file, account,
  environment and hourly caps) → `PUT parts/:n` (`application/octet-stream`, exact `Content-Length`, streamed through
  `FixedLengthStream`, never buffered; the one CSRF exception, F10) → complete (R2 complete, 4 KiB `get`, `sniffFile` of
  `@worker/read-models` decides the type by content; anything else, an SVG/HTML/XML, an image over 50 MP or of unknown
  size is `application/octet-stream` served as a download), all the owner's; reads (`GET attachments/:id[/content]`,
  `GET items/:key/attachments`) pass the comments' read row and then the one reader rule in SQL (a refusal is always 404
  `attachment-not-found`): the account's people, an unsent file only its uploader, a live job only on a runner of the
  project's own account and never `actions-ephemeral`, by kind: a `chat` job reads chat files alone, any other job item and comment files alone (slice 6). Links: the owner via
  `attachments: [ids]` on `POST items`/`POST items/:key/comments`/`POST chat` (in the write's batch; `[files]` is an attachment-only
  body; in the chat never beside `confirms`, a word with files is no command, and a file never authorises an action), the `pm` job only via `POST items/:key/attachments`, any other job 403 `attachment-link-role`. Every R2 call
  first takes one from the account's UTC-day counter (`attachments-budget` 503); `DELETE` never does and only moves the
  row to `deleted`; triggers fill `attachment_purges` and `sweepAttachments` (Cron) aborts/deletes in R2, then the purge
  row, and retires abandoned (24 h, hourly) and expired (daily) files from cursors in `attachment_sweeps` (migration 0073, #1584: six
  expiry passes, each from its place inside a task, at most 200 links a pass and 300 files a run; one that ends full is
  `behind` and goes on hourly; triggers move a cursor back for a reused link id and a task closed with an earlier time, and
  a pass stores its place only while `moved` is unchanged). No statement may
  read rows that grow with the files ever written (#1577): stored bytes are the per-account counter row (added at the
  reservation, taken off when the purge row goes), the budget is judged first, lists start from links. A job without
  `X-Runner-Proxy: stream` gets at most 8 MiB per file (409 `runner-too-old`). The runner (slice 3) streams exactly `GET
  …/attachments/<ulid>/content` (route kind `file`, `RunnerClient.forwardFile`: the runner path and its one retry of
  `forwardForProject`, never after a file has begun; idle timeout, 200 MB cap, at most `JOB_FILE_STREAMS_MAX` (4) open per job, else 429 `proxy-file-streams-limit`, cut off midway rather than ended short) and sends that header there alone, since every other answer is buffered beside the keys. `rows-written.spec.ts` holds the D1 cost
  (≤ 5 rows written per counted write, ≤ 2 per read, and rows read equal with and without thousands of old rows).
  Console (slice 2): `@console/entities/attachment` — `AttachmentsApi` (never throws, one mapper `attachmentFailureOf`),
  `AttachmentLimits` (read once per project; off or a failed read shows no trace of files), `AttachField` inside a form
  with `tc-attach-button` (paperclip, paste, drop; the host waits for `settled()`, calls `markSending()`, then `clear()`,
  and hands a refusal to `tookRefusal()`), `AttachmentFiles` (grid, rows, deleted lines) — and
  `@console/features/attachment-viewer` (its dialog is a lazy chunk). `attachmentContentUrl` is the only address of a
  file's bytes, never a `blob:` or `data:` URL; thumbnails load lazily, a video only on play, nothing is prefetched
  (F20). `withoutJpegMetadata` cuts a JPEG's metadata before the upload and refuses one it cannot follow to its end
  marker or over `JPEG_CLEAN_MAX_BYTES` (F16 says what stays). A file any send without a clear answer carried is never
  deleted by the client (`AttachmentUploads.maybeSent`, per id). Announcements go through `PoliteQueue`; the viewer and
  the delete confirm return the focus by name (`returnFocus`, `opener`), since Safari focuses no pressed button. `limits`
  carries `accountUsedBytes` for the account's owner alone; an item's list is in link order. `[files]` is never drawn. In the chat (slice 4b)
  `SendMessage` holds the strip and the paperclip in its box and never sends without a file it shows (Send waits for an
  upload, a refused file holds it), a send with files never carries `confirms`, and `ChatThread` puts `ChatFiles` under
  the owner's words, with one line where a command word came beside a file and so ran nothing. E2e: `seed(stack, repos, { files: true })` gives the api a local bucket; without it files are off.
- Account notices (#793, migrations 0050 and 0051, `AccountNoticesRepo` the only reader and writer of
  `account_notices`): the durable record that every owner of an account must be told of something; push is a nudge
  towards it, never the record. A trigger (`project.created` with `all` runners serving, a hosted → subscription save
  with the same) calls `noticeOwnersOfRunnerScope` of `@worker/notices` and nothing else: one row per
  `(account_id, dedupe_key)`, the push only when a row was inserted, in `ctx.waitUntil`, to the owners the list would
  show it to (`recipientsOf`), each device in its own language, `Topic` = the notice id, title plus project name only.
  At most `ACCOUNT_NOTICE_PUSH_PER_WINDOW` (5) pushes per account per hour (`AccountPushSendsRepo`, one statement);
  the overflow is one digest from the Cron (`sweepNoticeDigests`). A notice or push failure is logged by error name and
  never fails the request; the audit row is the compliance record. The push tap opens `/notices` (slice 5:
  `@console/pages/notices` over `@console/widgets/notice-list` and `NoticesStore`; the shell's Notices row and phone bell
  appear only once the Worker answered, so a member's 403 shows nothing).
- PM chat (#17, ADR 0011, migration 0053, `ChatMessagesRepo` the only reader and writer of `chat_messages`): a message
  is a row written by the identity that owns it — an owner row from an owner identity, a `pm` row only from the
  project's own live `chat` job (route and the 0053 trigger). Message text never enters a prompt: the `pm-chat` skill
  reads `…/chat/unanswered` with its job token. One live `chat` job per project (dedupe `<slug>:chat`); at most
  `CHAT_REPLIES_PER_JOB` (5) replies per job, judged inside the INSERT; a send's `clientKey` is the replay guard.
  Rows are append-only but for the `[scrubbed]` marker, and audit rows carry ids only.
  Routes (`routes/chat.ts`, matrix rows): `GET …/chat[?before|after&limit]` (account + `pm` job), `GET …/chat/status`
  (account; `ChatStatusDto.wake` derived by the pure `chatStatusOf`, never stored; `failure` names a cause from the
  closed `CHAT_FAILURES`, matched against the job's `metrics.reason`, whose text is never shown, #1616), `GET …/chat/messages/:id` (one message with its files, for `chat files`, #1555), `GET …/chat/unanswered` (owner +
  `pm` job; `tracker` is `console` exactly when the project takes tracker writes, else `github`; on `console` alone a
  lone decision word answers `decision-needs-card`), `POST …/chat {body, clientKey}` (owner; stores the row, then `enqueueChatJob`; 20/min and 100/hour per
  project), `POST …/chat/wake` (owner; Retry and a `stale` status; a `stalled` job — queued over `CHAT_QUEUE_STALL_MINUTES` with a runner ready — is cancelled and replaced), `POST …/chat/replies` (the `pm` job whose row is
  `kind = 'chat'`; `body-secret` judged; the push to the account's owners in `waitUntil`, 30/account/hour, tap
  `/p/<slug>/chat`). Contract fixtures `chat.*.json` are what the plugin's `pm-chat` skill is coded against.
  The runner's `finish` calls `wakeChatAfterFinish` after the orchestration wake: only a `chat` job that *finished*,
  and only for an unanswered owner message sent after it was claimed, so a PM that never replies cannot loop.
  A `chat` job is narrower than its `pm` role (#1553, ADR 0011 d.12): the job identity carries `jobKind` from the job
  row, and `jobScopeMiddleware` refuses it every write but `POST …/chat/replies` (403 `chat-kind`;
  `isRefusedToJobKind` in `auth/tracker-matrix.ts`, an allow-list, so a new write row stays closed to it). `orchestrate`,
  `task` and `review` have such lists too (#1567, 403 `job-kind`, or the row's own slug where the role is refused too):
  what their skills' commands write, a `review` its verdict only; none writes a team `decision`; a step changes the
  status and labels of an open item, and finishes or closes one only when its newest linked pull request is merged in
  `pull_requests` (403 `transition-role`, reason `not-merged`). The runner
  launches it with `--permission-mode dontAsk` and Bash allowed for exactly the skill's own commands
  (`CHAT_COMMANDS` in `apps/runner/src/claude/prompts.ts`; a skill change that needs another command changes that list;
  the CLI judges each part of a pipe on its own, so text from a read-only command in the clone or a here-document under
  any quoted word reaches them, but never a here-document whose body has a `{` then a quote, so `chat act` reads the
  plugin's plain `name: value` form (0.15.0); since 0.16.0 the `chat` script makes each here-document's marker
  (`TC_END_` + 20, template `TC_END_XXXXXXXXXXXXXXXXXXXX`), and the owner's words are stored as sent:
  `launch-argv.spec.ts` replays the vendored skill's examples and the attack with an old and a fresh marker on the real
  CLI where one is installed, `prompts.spec.ts` against its model; `chat act` alone is withheld unless the copied
  commit's `MANIFEST.json` says 0.16.0+ and the clone holds that commit's plugin and skill unchanged,
  `git/plugin-version.ts`, one `chatAct` notice — a version proves nothing, it keeps out an old plugin only),
  no setting source (a user-settings rule would add to the list) and `--tools Bash,Read` as the whole tool set (`dontAsk`
  never refuses a tool that asks for no permission, such as `SendMessage`), and names the skill's file
  in the prompt, since the session loads no project skill. `KindLaunch.commands` is required, so a new kind decides it;
  a kind without a command list is refused at launch (`kind-not-run`, #1567).
  Attached files (#1555): `chat files` and the read rule for the job's own `tmp/tc-files` come together, only with a
  plugin 0.19.0+ judged as for `chat act` (`withoutChatFiles` otherwise, one `chatFiles` notice), and `keepsTextPrivate`
  keeps the session's words out of the job's events and summary, since they may tell what a file shows.
  Chat actions (#1553 slice 2a, ADR 0011 d.8–11 and "As built", migration `chat_actions`, `ChatActionsRepo` the only
  reader and writer of `chat_actions`): the `chat` job's one write beside replies is `POST …/chat/actions {kind, target,
  binding, text?, change?, authorisedBy, clientKey, reply}` (`routes/chat-actions.ts`; kinds `item.create|item.edit|
  item.plan|comment.note`, the `chat_action_kinds` lookup table, an unclassified kind console-confirm-only). It cites an
  `owner` message of the project ≤ 30 min old (3 actions per message, 5 per job, counted inside the INSERT by triggers)
  and writes the card's `reply` in the same batch. A Tier-A kind runs at once as the job actor through the item routes'
  planning and transition code only when the whole cited message is one order of exactly that kind
  (`workWordOf`: one line and one clause, so a self-correction («в спринт 2, точнее в 3», «в спринт 2.5») is a card,
  slice 2c; verb + object, for edit and plan the item's own key, then only a closed list of followers, and nothing after
  a plan's place but closing punctuation; never a question, a retraction or delay («не сейчас»), or a second order —
  after a full stop or comma, or joined by «и»/"and" with an order verb or a Russian imperative ending; and the action's
  own `change`/`text` must be exactly what the order names — a plan's sprint number, out of the sprint or queue move,
  an edit's named text field with no `kind`/`severity`, PR #1590; a new verb or follower needs negative cases in
  `chat-actions.spec.ts`), on an item without `approved_at`;
  otherwise it is a `proposed` card. The owner confirms one by `POST …/chat {body, clientKey, confirms}` (the whole body a `CHAT_CONFIRM_WORDS` word; judged before
  anything is stored, so a refusal stores nothing) or by `POST …/chat/actions/:id/confirm|dismiss`; the binding (the
  item's `version`) is re-judged inside the `proposed → executed` compare-and-set, and a confirmed note is the job's
  `note` headed with the authorising message id. Message, transition, effect and audit rows are one batch; a replayed
  `clientKey` answers the stored outcome. Cards reach the console on their reply (`ChatMessageDto.action`) and, once
  `ChatStatusDto.actionsChangedAt` moves, through `GET …/chat/actions?changedSince=`. Audit rows and logs carry ids only.
  Files (#1555 slice 6, migration 0088): when the cited message has files or the job has read any (`hasJobRead`), every kind is
  a card, stored `from_files` for good, `confirmWith: 'tap'` alone (a word is 422 `confirm: tap`; a trigger refuses it too).
  The card says it in one line and folds none of the PM's text.
  Console (slice 2b): `ChatStore` reads the changed cards once `actionsChangedAt` passes the last change it read (paged,
  inclusive bound; the cursor moves only with what that read returned) and patches them onto their messages, turns an open proposal `expired` at `expiresAt` by one timer, and
  taps through `tap(id, confirm|dismiss)`; `ChatActionCard` (projected under the PM reply) words every field from kind,
  target and enums (`chatActionFieldsOf`), shows the PM's text by `textContent` with `dir="auto"`, folds a long one with
  its length, offers a yes naming the action only for `confirmWith: 'word'` and the owner, and moves focus to its state
  line after an answer; its 600 ms tap guard holds back every click whose pointer went down while the card was unsettled,
  unless the button had focus before the card last moved, and never a click with `detail` 0 (Enter, Space, a screen
  reader's click; slice 2c);
  `SendMessage` attaches the «Подтверждаю: … «title»» chip by itself only over an empty field to
  the newest open word card it understands and only until a chip has gone (then only `attachChip` from the card's own
  «Ответить «да» в поле сообщения», PR #1590), never retargets it, re-checks it at send, and sends `confirms` only when
  `isChatConfirmBody` holds; a refused confirmation keeps the text and leaves no "not sent" row. The problem slugs are mapped once in `chatFailureOf`. `ChatThread` follows a
  composer that grows while the reader is at the thread's end (a `ResizeObserver`), so the sticky composer never covers
  the newest card's buttons; a reader who scrolled up is not moved.
  Console (slice 3, `CHAT_TAB_ENABLED = true`): `@console/entities/chat` (`ChatApi` — every answer through the
  contract guards; `chatFailureOf` maps the problem slugs once; `ChatStore`, provided by the thread: messages
  ascending by id, `older()` by `nextCursor`, the status polled with `pollWhileVisible` at the jobs cadence, the
  `?after=` tail only when `latestMessageId` moved, pending sends keyed by `clientKey`, one `wake()` per `stale`
  status, `writeRefused` on a 403; `ChatMessageRow` — a `pm` body through `<tc-markdown>`, an owner body as text
  with `dir="auto"`; `newChatClientKey` mints the per-send ULID), `@console/features/send-message` (`SendMessage`:
  the persisted `chatDraft`, cleared only on a 2xx; one key per text, kept across Retry; a 429 is never retried by
  itself), `@console/widgets/chat-thread` (`ChatThread`: older pages on an `IntersectionObserver` at the top with the
  place kept, newest at the bottom on open, the composer sticky over the thread and lifted by `--bottom-bar-lift`
  on the phone; `ChatWakeLine`/`chatWakeViewOf`: the one line under the last message, a spinner for `running` only;
  a member reads and never writes — `ChatSectionPage` hides the composer by `projectAccountRoleOf`, the store on the
  Worker's 403). `pushTargetOf` accepts exactly `/p/<slug>/chat`. The e2e `chat.e2e.ts` replies as a real runner.
  Decision cards (#1553 slice 4, ADR 0011 "As built (slice 4)"): `ChatActionCard` draws `ChatActionDto.decision` alone,
  text by `textContent`, and offers a yes only where `isChatActionUnderstood` finds everything it decides on the card (a
  new member of `ChatDecisionCardDto` needs its field and its line there); `confirmsChatAction` is the one check of a
  confirming text, a decision's own word (`chat.action.decision.word.*`, each a `CHAT_DECISION_WORDS` word in every
  locale, `chat-decision-words.spec.ts`), never «да». Decision states and refusals have their own copy
  (`chat.action.decision.*`): declining a card must never read as rejecting the task. A tapped decision goes through
  `ChatStore.answer`, never `tap`: it is held `UNDO_DURATION_MS` with «Отменить», and sent at once (`keepalive`) when the
  page is hidden or closed or the thread is left.
  Run control (#1553 slice 3, ADR 0011 "As built (slice 3)", migration 0077): kinds `run.start|run.stop|team.pause|
  team.resume` (tier `owner`) run only in the owner's request — a whole-message command word (`chatCommandOf`), a tap,
  or `confirms` — through `startOrchestrationRun`, `stopRunGracefully` and `writeTeamState`, with the receipt row in the
  effect's batch (`batchWrapped`, `ChatActionsRepo.commandStatements`); refusals are 409 `chat-command-refused`
  `reason` from `CHAT_COMMAND_REFUSALS` (`chatRunRefusalOf`), worded by the console under the message. A chat start
  ships off: `CHAT_RUN_START_ENABLED` (`chat-run-switch.ts`, `false`, judged first on every path, `start-off`; specs
  only override it); no hard-stop, waiver or account kind. A chat resume lifts only the pause it judged
  (`TeamStateRepo.resume` with `ExpectedPause`, never `system:budget`; else `pause-changed` or a `stale` card), and the
  receipt row keeps which pause it lifted (`lifted_pause`, `lifted_while_account_stopped`; `chatResumeLinesOf` words
  it); the paused line offers «продолжай» only per `chatResumeHintOf`. A resume card binds `OrchestrationDto.pausedAt`
  (`GET …/orchestration`, with `pausedBy` from `CHAT_TEAM_PAUSERS`, both read with the run's row; the guard takes an
  answer without them). `ChatStatusDto.pluginUpdate` and the PR refresh
  on a queueing send (`chat-pr-refresh.ts`, `waitUntil`, 12 subrequests, its own cache key) sit beside it.
  The console writes first (#1553 slice 5a, ADR 0011 "As built (slice 5a)", threat model N1–N9, migration 0089,
  `ChatNoticesRepo` the only reader and writer of `chat_notices`): `run.ended` (`done`/`cap`), `run.waiting`, `team.paused`
  (streak, budget) and `question.opened` (outside a run, grouped 10 min, ≤ 12 groups an hour) are notices, never
  `chat_messages` rows, so never unanswered, woken on or cited. Each is one statement after every `changes()` chain of
  its host, judged on the rows the host wrote, that writes nothing rather than raise (`noticePlacementDb` compares the
  host's `changes` with and without it); the claim path gets nothing. Payloads are ids and enums only. `GET …/chat`
  `notices` and the status' `latestNoticeId`/`latestNoticeChangedAt`/`chatNotices` are optional members;
  `projects.chat_notices` `on|quiet|off` is the owner's `PUT …/notifications/chat-notices {mode}`, and `off` writes none.
  Decisions (#1553 slice 4, ADR 0011 "As built (slice 4)", migration 0082; the server only, no screen and no plugin yet):
  kinds `decision.approve|reject|done` (tier `owner`), proposed by the PM as `{version, askId, revision}` and run only by
  the owner's tap or that kind's own word (`CHAT_DECISION_WORDS`, the item key once two cards are open) through
  `tracker/decision-judge.ts`, the one judge and batch, shared with `routes/tracker/decisions.ts`. Release, design,
  sensitive categories and options the owner did not write are `decision-console-only` (`chat/chat-decisions.ts`), judged
  twice. The text is the owner's only if they made the item and no event by another carries a `title` or `body`
  (`hasTextByOthers`); else, for options, and for an approve answering a `security`/`release-blocker` item, only a tap
  confirms. A card binds files, links both ways and the newest decision (`extras`). `via` stays `web`;
  `chat_actions.decision_id` alone says a decision came from the chat (`channel: 'chat'` on the DTOs). A reject's
  reason is the owner's cited message, never a text of the PM; one naming another item's key is refused.
- Verdicts and role keys (#1102, Phase 2-C S1, ADR 0006 "Amendment (#1102)" and "(#1567)", migrations 0055 and 0080; `VerdictsRepo` the only
  reader and writer of `verdicts`, `RoleKeysRepo` the only writer of `role_keys`): a verdict is a row only a
  console-enqueued `review` job could write. `POST /runner/keys` (runner JWT alone, `routes/runner-keys.ts`) registers
  a role key, idempotent on the RFC 7638 thumbprint (`x` must re-encode to itself), 409 `role-key-exists` unless
  `rotate: true` (one batch), never a revoked or foreign key again; `GET /runner/self` lists `roleKeys`; the owner
  revokes one with `POST /accounts/:id/runners/:runner/keys/:key/revoke`. `POST …/prs/:number/verdicts`
  (`routes/pr-verdicts.ts`, matrix row: `qa|reviewer|security` jobs only, 403 `verdict-role` before the body is read)
  takes `{payload, signature, roleKeyId, body}` — the payload the exact text `canonicalVerdictPayload` produced — and
  judges in the order its doc comment lists, one slug each, nothing written on a refusal; replay, head, base, job and key are
  judged again inside the INSERT's batch. One verdict per review job (0080's trigger): the same submission again is
  answered 200 with the stored row before its age and key are judged, another one is 409 `verdict-given`. The row's
  `base_ref` is the job payload's, never sent by the job; `isVerdictCurrent` is the one test of
  "current": an approval counts for its head and base (never without a base, before 0080), changes requested for its head. Lineage is kind-based until 3b (any ancestor but `orchestrate` → 403
  `verdict-lineage`). `JobDto.review` comes from the job's payload only; a review's `requested_by` is `job:<id>`. The
  verdict text is data: never parse a verdict out of `body`. `verdict-kit.ts` runs the real flow in specs; fixtures
  `verdicts.*.json` (stand-in refusals in `contract-fixtures.spec.ts`, the signed ones in `pr-verdicts.spec.ts`).
  The runner's side (#1104, S3; runbook › Role keys): `RoleKeyring` (`apps/runner/src/jobs/role-keyring.ts`) makes a
  role's key at the first `review` claim, registers it unless `GET /runner/self` lists its thumbprint live, replaces an
  owner-revoked one, and never takes over another live key (`role-key-mismatch`; `role-keys rotate <role>` is the
  operator's). Stores in `config/role-key.ts`: the runner key's keychain/file choice (`role-key:<role>:<home>`,
  `keys/role-<role>.key` 0600), memory on `actions-ephemeral`. `JobRegistry` holds each job's `kind`/`role`/`review`
  and its one `SigningKey`; `/ops/sign-verdict` is `proxy/key-agent.ts` (`signVerdict`: the five request members only,
  the local `verdict-binding`, identity members filled by the runner, `canonicalVerdictPayload`). The key, signature and
  token never reach a log or an event (`{keyAgent: signed, role, roleKeyId}` only).
- Design renderer (#780 S3, threat model `docs/security/780-design-renderer.md`): live design frames render only in
  `apps/design-renderer`, framed by `DesignRendererFrame` (`@console/entities/design`) with static isolation — the
  constant `src` `/design-renderer/`, `sandbox="allow-scripts"` alone, `allow=""`, no referrer; never another iframe
  to that path, never `allow-same-origin`. The page is one self-contained document (`scripts/inline-page.mjs`:
  script, styles and fonts inline, because an opaque origin sends no Access cookie), answered by the api Worker
  (`routes/design-renderer.ts`, `run_worker_first`) with its own CSP: the script by its build hash, `connect-src
  'none'`, `frame-ancestors 'self'`, `sandbox allow-scripts`. Messages only through `@shared/contracts`
  `design-renderer-protocol.ts` (`parseHostMessage`/`parseRendererMessage`, `isFromConsole`/`isFromRenderer`): the
  document, frame, theme, motion, language and mode in; ready, boxes, a failure (with `checkDesignDoc`'s reason code)
  and edit-mode gestures out, about ids of the document sent only; a dropped message is logged once by name; never app
  data or credentials. The renderer re-checks every document with `checkDesignDoc` and maps every `DESIGN_COMPONENTS`
  entry (its fixture uses each one, and every golden document must draw). Blocks map to presentational kit components through a static
  switch, text by interpolation only; the kit's copy comes from `KIT_COPY` (`scripts/generate-kit-copy.mjs`).
- Design revisions and the `design-revision` job kind (#1171, #1172, #1263; migrations 0060 and 0062,
  `DesignRevisionsRepo` the only reader and writer of `design_revisions`): the owner's edit of a design round is a
  revision, stored after its ops are checked against the round's document at the head the console read, then asked for
  with one comment on the issue on the owner's token (`routes/design-revisions.ts`). The save then queues one
  `design-revision` job (role `ui-designer`, `requestedBy: 'owner'`, payload ids only: `{items: [issue], revision,
  round}`, dedupe `design-revision:<slug>:<revision>`); it is in `QUEUED_BY_CONSOLE_KINDS`, so Run now never starts one.
  Queueing never fails the save: a switched-off role or a throw is logged as `design revision not queued` and the save
  is still 201. Withdrawing cancels the revision's still-queued job (audited `job.cancelled`, cause
  `revision-withdrawn`); a claimed or running one keeps its lease and its answer meets 409 `design-revision-closed`.
  A job reads (`GET …/revisions[/:id]`) and answers (`POST …/outcome`) only an issue its payload holds (403
  `design-revision-role`, `item-not-held`); the answer is judged again in the UPDATE against the running job and its
  token. Revision text never reaches a job payload, a log or an audit row. The runner maps the kind to the plugin's
  `design-revision` skill (`apps/runner/src/claude/prompts.ts`).
- Member read-only Правка (#1173): a member of the project's account sees the board and the live frame and may select
  layers, but gets no inspector edits, comment field or save, and the editor never reads revisions (a member's read is
  403). `canWrite` comes from `injectCanWriteProject` (`@console/entities/runner`, shared with the PM chat):
  `ArtifactsSectionPage` → `DesignCanvas` → `DesignEditor`. Only a role known to be `member` hides the writes; the
  Worker's 403 is the backstop.
- Runner context watcher (#1320 S1, #1336, migration 0063): a job is a loop of `claude -p` sessions
  (`apps/runner/src/watch/session-loop.ts`). Context fill comes from stream-json only (hooks stay off); over
  `watch.contextTokens` (`config.json`, default 300k, capped at 75 % of a known model window) the session is killed by
  `backend.kill` right after a main-loop tool result, resumed for one `HANDOFF_PROMPT` turn (`--max-turns 3`), and
  replaced by a fresh session whose prompt is `promptOf` plus `RESTART_LINE`, at most `watch.maxRestarts` (default 3,
  bound 5) per job. Prompts are constants (`watch/prompts.ts`), never interpolated; every resume re-passes the launch
  controls through `claudeLaunchArgv`, the session id taken from the stream and UUID-checked. The handoff is redacted
  into `TC_HANDOFF_FILE` (the socket dir, 0640) and never leaves the sandbox. The console gets numbers and enums only:
  `jobs.watch` (`JobWatchDto`, written only by the holding runner's heartbeat, `JobsRepo.heartbeat`; a job's own beat
  through its socket is forwarded without its body) and `notice` payloads with a `watch` key. `container` only reports
  (owner decision D6). Runbook: `docs/runbooks/runner.md` «Context watcher». Stall watcher (#1320 S2, #1337, no
  migration): `watch/stall-watch.ts` judges each session; an `orchestrate` turn without its `next:` line
  (`FINAL_MARKERS`, the only row) is resumed with `STALL_PROMPT` after 2 then 5 minutes, a session silent for
  `watch.stallMinutes` (default 20) is killed and resumed with `SILENT_PROMPT`, at most `watch.maxNudges` (default 2,
  bound 4) per job, then `finish.metrics.stall = 'escalated'`. Needs you reads that from `jobs.result` only: the step's
  `orchestrationWait.stall`, and `stalledJob` for a Run-now orchestrator job (`stalledJobsOf`, newest job on
  `<slug>:orchestrator`, 24 h), both for `canManage` callers only. Runbook «Stall watcher».

## Workspace
Node 22 (`.nvmrc`), npm, `npm ci` only — versions are pinned exactly, no `^`. Nx 24 / Angular 22 (`affected.legacy`
keeps `nx affected` selecting whole projects). Commands: `npx nx run-many -t lint`, `-t test`, `-t build`; a single project with
`npx nx test console-pages-settings`. Unit tests are Vitest through `@analogjs/vitest-angular`; the app is zoneless.
Specs of `src/` code stay co-located as `<name>.spec.ts`; a lib's `tests/` directory (e.g.
`libs/console/shared/ui/tests/`) holds specs for `.storybook` and other non-src config instead (#1513).
The CI scripts in `tools/ci/` are not an Nx project: their tests are plain Node files (`security.yml` runs each one
by name). Run them all with `node --test "tools/ci/*.test.mjs"`, the glob quoted, not `node --test tools/ci/`, which
Node 22 reads as one file to run and fails on.

The root `package.json` declares `sideEffects: ["*.css"]`, so the bundler drops any module none of whose exports is
used. This rules out bare side-effecting imports (`import './x'`) in any lib or app source, stylesheets aside: a
polyfill, guard or interceptor registered that way would vanish from the build silently. Register it from an export
the app calls (a provider, an initializer). The barrels the shell reaches eagerly (`@console/shared/ui`,
`@console/entities/project`, `@console/entities/push`, `@shared/contracts` since #1037) are `export * from './…'` lines only, never
`export { X } from`, because with code splitting esbuild puts a named re-export's whole file into the importer's
chunk (#123). When a file holds private parts too, its public names go into a `*.public.ts` sibling, and the barrel
re-exports that file. `tools/workspace-checks/src/initial-bundle.spec.ts` guards all of this (the `sideEffects`
value, no bare imports, the barrel shape) along with the 500 kB initial and 4 kB component-style budgets.

npm is pinned to `package.json#packageManager` (10.9.9; `engines.npm` allows 10.x only) — the lockfile must be
written by npm 10, npm 11 rewrites it.

CI on every PR into dev/stage/main (ADR 0001 decision 18): `ci.yml` job `lint-test-build` runs `nx affected -t
lint|test|build` with `NX_BASE`/`NX_HEAD` from `nrwl/nx-set-shas` (merge-base of the PR's base branch and the PR
merge commit), and `nx run-many` instead when the PR touches `.github/workflows/`, `package.json`, the lockfile,
`.nvmrc`, `nx.json`, `tsconfig.base.json`, `eslint.config.mjs` or `vitest.config.mts`, and on every PR into
stage/main; the job's "Nx scope" notice says which. `runner-darwin-sweep` (`macos-15-intel`, #651, moved off
`macos-latest`'s arm64 pool by #958) runs only when `runner-darwin-scope` says the change can reach it —
`apps/runner/**`, `libs/shared/contracts/**`, `ci.yml`, `.github/actions/**` or the toolchain pins — and on every
PR into stage/main (#947: a capacity-constrained macOS pool can cancel a queued job itself after ~20 min, outside
`timeout-minutes`); it is not one of dev's required status checks, so a skipped sweep never blocks a merge.
`tools/workspace-checks/src/ci-scope.spec.ts` admits only the commands it knows in the shard's Test step (an
allowlist of line shapes in `emptyShardProblems`), because its checks for an exit, `set +e` or a function standing
in for `npx` are heuristics that hold only on those lines. A new command in that step fails the spec until a shape
for it is added there, deliberately, with a rejected case showing it cannot end the step green on red tests.
`security.yml`: `secret-scan` (gitleaks; on a PR only the
PR's own commits, `git log <base>..HEAD` from the merge commit's first parent — every PR commit with its own diff,
so a secret added and removed inside the PR is still found, while another open PR's branch is never judged against
this PR's `.gitleaksignore` (#171); on a push to dev/stage/main, where it is the only job, the full `git log --all`
of the clone — every branch and tag; the "secret-scan scope" notice says which), `sast` (Semgrep),
`dependency-audit` (`node tools/ci/audit-gate.mjs`, wrapping `npm audit --json`). Every action in
`.github/workflows/` is pinned by full commit SHA; the PR workflows use no secrets. A leaked secret:
rotate/revoke it first (the public history keeps it), then delete the branch and push a clean one (no
force-push onto shared branches), or — if it already reached a long-lived branch — add its fingerprint (from
the red run's log) to `.gitleaksignore` in a reviewed PR.
A synthetic test value (a sentinel token, a generated test key, a published test vector — never a real
credential) that gitleaks still flags on a commit already on a long-lived branch gets the same treatment as a
leaked secret, minus the rotation: one `.gitleaksignore` entry per red finding, as the exact fingerprint
(`commit:file:rule:line`) from that run's log, never a path or rule alone (an entry never masks a different
finding, even on the same file). Prefer a line-level `gitleaks:allow` comment on the line itself when the value
is staying (e.g. a fixed test vector from a spec like RFC 8291 Appendix A) — then later commits need no entry.
Going forward, a spec builds a synthetic secret-shaped value at run time (string concatenation, a generated
key pair) instead of writing one as a literal, so gitleaks has nothing to flag on new commits and no new
`.gitleaksignore` entry is ever needed for it.
Dependabot (`.github/dependabot.yml`) proposes github-actions updates weekly, grouped into one PR into `dev`;
those PRs go through the same gate as any other (CI + QA/REVIEW/SECURITY). Minimum release age (#1511, owner
decision 2026-12-18): both ecosystem blocks set `cooldown.default-days: 7`, so a version update there never
proposes a release under a week old — a security update is never delayed by it. A manual version bump (by an
agent or by hand) must likewise pick a version published ≥ 7 days ago (`npm view <pkg> time --json`, check the
chosen version's timestamp); a fix for a published advisory may take the first patched version instead, but
only once the SECURITY reviewer verifies its provenance and the PR records the version's age — `audit-gate`
itself is unchanged. See `docs/dependency-notes.md` "Minimum release age (7 days)" for the full policy and why
npm 10.9.9's lack of a rolling `min-release-age` keeps it out of `.npmrc` for now. The plugin's own dev/SECURITY
agent guidance needs the same rule, carried there through the plugin repository, not this one.

`dependency-audit` fails on any high/critical `npm audit` advisory except one with a matching, unexpired entry
in `.audit-allowlist.json` (`tools/ci/audit-gate.mjs`, unit-tested by `tools/ci/audit-gate.test.mjs`, spawned
end to end from a path with a space by `tools/ci/audit-gate.e2e.test.mjs`) — a narrow, time-boxed exception for
an advisory with no fix yet (owner decision, never added unilaterally). A match requires both the entry's
`ghsaId` and `package` to equal the advisory's; one entry never masks a different advisory, even on the same
package. An allowlist entry's `expires` must be a real calendar date in strict `YYYY-MM-DD` form, at most 90
days from today — the gate fails closed on anything it cannot parse or validate (a missing/unknown advisory
severity, an `npm audit` exit that yields no parsed advisories, a malformed allowlist). The allowlist is empty today (#395 removed the
`GHSA-vfj7-8cjw-p6xm`/`braces` entry of #177 once `npm audit --json` stopped reporting it). An entry, when the
owner grants one, is removed in the PR that makes its advisory go away (bump the dependency, confirm with `npm
audit --json` locally) — never left to expire — with a comment on its issue saying so.
Transitive fixes the lockfile cannot reach inside a parent's range are exact `overrides` in `package.json` (#395:
`miniflare.undici`, `@cloudflare/vitest-plugin.zod`); the deprecated
`@angular-devkit/build-angular` and `@angular/platform-browser-dynamic` (Storybook peers) are pinned there to the
Angular release too, since npm otherwise resolves them to the last non-deprecated major and fails on the peers.

Layout, tags and aliases (architect note on #3 — binding; the boundary lint enforces the tags):

```
apps/console                 type:app  scope:console  layer:app        (Angular PWA)
apps/console-e2e             type:e2e  scope:console                   (#14)
apps/api, apps/hooks         type:app  scope:worker                    (#6)
apps/runner                  type:app  scope:runner                    (#568: the runner CLI, Node 22, one-file bundle)
libs/console/<layer>/<slice> type:lib  scope:console  layer:<layer>    @console/<layer>/<slice>
libs/worker/<name>           type:lib  scope:worker                    @worker/<name>
libs/shared/<name>           type:lib  scope:shared                    @shared/<name>
tools/<name>                 type:tool scope:tooling                   (workspace checks, no runtime code)
```

Layers import downward only (`app → pages → widgets → features → entities → shared`), never their own layer
(`shared → shared` is the one exception), so features never import features. Scopes: `console → console|shared`,
`worker → worker|shared`, `runner → runner|shared`, `shared → shared`. A project whose tags match no constraint cannot import any project.
Every lib exports through `src/index.ts`; there is no wildcard alias, so deep imports do not resolve.

Generate a lib with its tags and alias in one go, e.g.

```
npx nx g @nx/angular:library libs/console/features/answer --name=console-features-answer \
  --importPath=@console/features/answer --tags=type:lib,scope:console,layer:features \
  --prefix=tc --style=css --unitTestRunner=vitest-analog --standalone --skipModule --skipPackageJson
```

then delete the generated placeholder component, keep `src/index.ts` as the only public API, and set
`angular({ tsconfig: 'tsconfig.spec.json' })` in the lib's `vite.config.mts` (see an existing lib). Generators emit
an explicit `lint` target in `project.json`; remove it — `@nx/eslint/plugin` infers it.

Shared libs that exist: `@console/shared/ui` (the kit, one look «Разбор» in a light and a dark theme, IBM Plex Sans — tokens in `src/tokens/tokens.css` + `breakpoints.ts`,
global `src/styles/base.css` (the one page frame, #1423 S2: `.tc-page` is as wide as the main column up to `--page-w-full`,
`--wide`/`--read` cap it at `--page-w-wide`/`--page-w-read`; inside it text reads at `--measure`, a collection sits in a `.tc-grid`
of `--grid-min-tile`/`--grid-min-card` tracks, a form row in `.tc-form-row`; `--log-max`/`--cards-max` are deprecated aliases),
`motion.css` (the `m-*` enter/leave classes, #506) and `overlay.css`; primitives `Button`/`IconButton`, `Card` (with the stamp), `Chip`,
`Field`/`FieldControl`, `DatePicker` (#307: typed `ДД.ММ.ГГГГ` + a CDK-overlay calendar popover, a `Sheet` below 520 px; CVA with ISO `YYYY-MM-DD`; `ConfirmInput.type: 'date'` renders it; `tools/design-lint` fails on any native date/time input), `Icon`, `List`/`ListRow`, `Sheet` service (bottom sheet on the phone, dialog elsewhere, on the
CDK dialog; `confirm()`; `size: 'full'` fills the screen / `--sheet-full-w × --sheet-full-h` and hands the scrolling to
the content, #277; `size: 'tall'` has its full height from the first frame, so late rows lift nothing, #1693; footer actions are `tcSheetFooter="primary" | "secondary"` templates and the frame renders them
in reading order — primary on top on the phone, Cancel then primary in the dialog row — so DOM, Tab and visual
order agree, #282; a bare `tcSheetFooter` is free-form), `Spinner`, `StateBlock` (`start`, #1423 O5: an empty column's state sits top-left, says why, offers one
`[tc-state-action]` and carries `[tc-state-context]`; never centred in an empty canvas; `headingLevel` makes the title a
heading when the block heads a region), `Tooltip` (non-interactive, `aria-hidden`), `TopBar`; Storybook in `.storybook/` with theme, motion and language
toolbars: `npx nx storybook console-shared-ui` on :4400, `npx nx build-storybook console-shared-ui` into
`dist/storybook/console-shared-ui` — the `storybook` contract command), `@console/shared/i18n` (Transloco,
`ru.json`/`en.json`; the app calls `provideConsoleAppI18n()` — every catalogue a lazy chunk, #433 — and specs and
Storybook `provideConsoleI18n()`, Russian inline and synchronous), `@console/shared/config` (`APP_CONFIG`), `@console/shared/api`
(`provideConsoleApi()` with the interceptor chain; `accessSessionInterceptor` sends every `/api` call with `redirect:
'manual'` and the `ngsw-bypass` header, and when `isAccessSessionExpired` says Access wants a new login — a redirect,
a `*.cloudflareaccess.com` URL, 401/403 with a non-JSON body, 401 `access-missing|access-unverified`, a 2xx HTML page —
sets `AccessSession.expired`; the app root then shows «Сессия истекла — войдите снова», whose button is a full-page
navigation to the same URL with `?ngsw-bypass=1` (stripped again in `main.ts`), #284). `/cdn-cgi/**` stays out of
`ngsw-config.json`: Access sets its cookie on `/cdn-cgi/access/authorized`, and an app shell served there locks the
owner out. Build time reaches the app through the build `define`
`__TC_BUILT_AT__` (defaults to `local`); the version comes from `package.json`.

On-device state is kept per person: `DeviceReader` (`@console/shared/platform`) keeps the state of the last reader only,
under `tc.person.<reader>.` (`storageOf(name)`: use it for anything that belongs to a person; a key outside the
prefix is the device's own). `readerInterceptor` hands it `X-Console-Reader` of each fresh 2xx `/api` answer. Only a
different, present id is another person: `ReaderHandover` (`apps/console/src/app/`) then ends the browser's
push subscription (`EarlierPush`; while one may remain, `PushHold` keeps push off with one line in Settings and later
starts retry), names the new reader, deletes every other reader's keys and reloads once. A tab that learns of the change
from another tab only reloads; each start also removes other readers' leftovers (`ReaderUpkeep`). After an expired session nothing stored is read until an answer names
its reader. The id is a storage label: never branch on it for access, never log it. Each start and a write from an
older tab also remove the keys that name no person (`UNOWNED_KEYS`: `tc.state.v1` and the other pre-#1720 keys, and
the retired look's `tc.skin.v1`).

Spaces shell (#23): `@console/shared/persisted-state` (`PersistedStateStore` over the person's `state.v1`,
guarded by `isPersistedStateV1`, debounced writes, immediate for the chat draft, flushed on `visibilitychange`/`pagehide`;
never sent to the Worker), `@console/entities/project` (`ProjectsStore` — `ready()` gates the `p/:slug` `canMatch`
guard; `NeedsYouCounts` polls `GET /api/v1/needs-you` per minute while visible; `spaceUrlOf`/`spaceLocationOf`),
`@console/features/project-switcher` (pinned first, the rest collapsible, badge), `@console/widgets/app-shell` (sidebar
≥ 900 px, top bar + `Sheet` below; owns the scrolling `<main>` and restores its position per project screen; a sidebar row that waits for a read has its place kept, as this device last knew the reader, #1689), pages
`project-space` (tabs; every section maps to its page in `SECTION_PAGES`; chat since #17), `project-not-found`,
`needs-you`, `overview`, `settings` (language switch). Routes and the two guards live in `apps/console/src/app/`.

Questions (#16): `@console/entities/question` (read-model guards, `QuestionsApi`, `QuestionCard` — issue text only by
interpolation, untrusted items marked), `@console/features/answer-question` (`AnswerQuestion`: exactly
`allowedCommands`; confirm for go, a reason sheet for reject/no-go/override, a warning before any answer on an untrusted
item; failures branch on the problem `type`; Retry repeats the same body so the endpoint replays),
`@console/widgets/question-list` (Needs you and `/p/:slug/questions`; stamp, then a receipt). `AnsweredItems` in
`@console/entities/project` (`localStorage` `tc.answered.v1`, 6 h) keeps answered items out of the badges while GitHub
still lists them. Kit: `Recommendation`, `Receipt`.
Question context (#276): `InboxItemDto.context` (`QuestionContextDto`, so on inbox, questions and Needs you) is
`questionContextOf` in `@worker/read-models` — the body's `## Кратко|Вопрос|Почему|Если одобрить|Если отклонить|Цена и риск`
(or `Summary|Question|Why|If approved|If rejected|Cost and risk`) as bounded plain text for interpolation only (markup,
tag-like runs, the answer line and invisible characters removed — never tc-markdown or innerHTML; fences close only on
the same marker, #288; GitHub's 65,536 cut first), read only for trusted authors, `structured: false` + the first
paragraph when no heading is there. `markdownToPlainText` and `withoutInvisibles` (controls, zero-width, bidi, fillers,
tag characters; applied to every title DTO, #287, and shown with `dir="auto"` + the shared `unicode-bidi: isolate` rule
in `base.css`) live in `@shared/plain-text` (worker and console). The card
(`QuestionCard`) shows summary title + «На GitHub:», question, verb + why, `[tc-question-previews]` (design only, team items
only; `question-list`'s `QuestionDesignPreviews` fills it, #290: three screens via `previewScreensOf` + `DesignPreview [screen]`,
«+N», «Все экраны (N)», opening the viewer on that screen with the card's `AnswerQuestion` as its `actions`), outcomes (from the sections, else the answer line's options via `askOutcomesOf`), cost, actions,
details; the raw answer line is never rendered on any surface.

Sprint board (#18, read-only): `@console/entities/sprint` (`isSprintDto`, `SprintApi`, `statusColumnsOf` — lanes counted as
`backlog list` counts them, `SprintItemList`), `@console/widgets/sprint-board` (`/p/:slug/board`; loading, no sprint,
empty, error and 429 with an automatic retry at `Retry-After`). Kit: `Lanes`/`Lane` (a tab list of lanes on the phone, `[(selected)]` by `key`),
`Stats`/`Stat`, `ListRow` `external`. CI per open PR (#131): `SprintPullRequestDto.ci` (`success|failure|pending|none|unknown`)
from one `commits/{sha}/check-runs?filter=latest` read per PR head (`ciStateOf` in `@worker/read-models`, the plugin's
`checks.summarise` for check runs; fixtures `fixtures/check-runs.json`), cached 60 s per sha, under the sprint route's
`SubrequestBudget` (`SPRINT_GITHUB_BUDGET` 44): a PR past it, or one GitHub refuses, is `unknown`. Console: `SprintCiChip`,
`ciSummaryOf` (the board's "CI" tile). Run state (#132): `SprintDto.team` (`TeamRunDto`: `running|paused|failing|unknown`,
`runLogUrl`, the last 5 runs `running|finished|failed|unknown`) from `ProjectReads.teamRun()` — the run log's latest 200
comments through `readRunLog`, `teamRunOf` (`overviewTeamStateOf` + `recentRunsOf` of `@worker/run-log`), cached 30 s as
`team-run`, one entry with the overview's team state; read with the lists, before CI, ≤ 4 subrequests. A run a team entry
was edited on is `unknown`, never `failed` (`shownStateOf`); a run log GitHub refuses or the budget stops is `unknown`.
Mock: `MockRepository.comments` (the run log #22 of geeera/team-console); fake GitHub `POST /_fake/comment`. Console:
`SprintRunList`, `TEAM_RUN_ICONS` (the "Run log" tile).

Sprint commands (#218, #29 slice 1): `POST /api/v1/projects/:slug/sprint/demo-date` and `…/sprint/next`
(`routes/sprint-commands.ts`, `owner-only`) PATCH/POST the milestone on the owner's token exactly as `backlog sprint
create` writes it (`due_on: <day>T12:00:00Z`, title `Sprint NN` = highest of all milestones + 1), deciding on a live
`state=all` milestones read in Kyiv days (`team/sprint-plan.ts`, `sprint.freeze_days` via `freezeDaysOf`; the freeze is
`calendar.freeze_window`: demo − N through demo day); 409 `sprint-none|changed|unchanged|exists`, 422
`sprint-date-past|after-next|early`, flat extensions. `TeamStatusDto` gains `sprint`, `progress`, `calendar` (`null` when
the milestones read failed). Console: `@console/features/sprint-controls` (`SprintControls`, a `Sheet.confirm` with a
checked date field: `ConfirmInput.type/value/min/max/check`, `ConfirmFailure.refill`), the panel's Sprint group and the
board's "Move demo"; the command failure model (`commandFailureOf`, `CommandOutcome`) lives in
`@console/entities/team-run`. Fake GitHub: `seedMilestones`, milestone writes, `/_fake/milestones` (`DELETE …?repo=` /
`clearFakeMilestones` drops a seed so the mock answers again). The mock's milestones carry `due_in_days` (served as
`due_on` relative to the day of the read, `milestoneAt`, #382) — never a fixed date a spec can outlive.

Requests to the PM (#219, ADR 0005, #29 slice 2): `POST|GET /api/v1/projects/:slug/issues/:number/request`
(`routes/owner-request.ts`; POST `owner-only`) posts one comment on the owner's token through `postOwnerAnswer` (`own_writes.kind
= 'request'`, 60 s replay) — `requestComment` of `@shared/owner-grammar` (first line `<!-- pt-owner-request {canonical json} -->`,
a human line in `owner.language`, the italic trailer; golden `fixtures/owner-requests.json` from the plugin's `ownerrequests.py`) —
and never a milestone, label or status; 409 `issue-changed` (`milestone`) / `issue-closed` / `sprint-none`, 422
`sprint-next-missing` / `request-not-issue`. D1 `owner_requests` (migration 0012, `OwnerRequestsRepo`) is a display cache only:
newest row per issue, never an input to a write or an authorisation decision. A request is handled by a
`pt-owner-request-handled` first-line marker from a `type: Bot` login in `TRUSTED_BOT_LOGINS` (`handledRequestOf` in
`@worker/read-models`): the hooks Worker on `issue_comment.created`, the GET on the newest comments — the last page
plus the one before a short last, at least 100 (unedited only; `requested_at` is GitHub's `created_at` of the request
comment, so both sides of the "after the request" check are on GitHub's clock, #269/#270).
`SprintIssueDto.request`, `TeamStatusDto.pendingRequests`, `GET …/requests` (the picker). Console:
`@console/features/request-change` (`RequestChange`: picker, then the one-request form), the panel's Issues group, the board's
"Ask the PM" and «ждёт PM» chip. `team.console_app_slugs` in `.product-team/project.yml` is the plugin's trust root for requests: `[team-console-dev]` only (owner, 2026-10-07); stage and production join after #152.

Own tracker, core (#410, ADR 0006 Phase 1a; no UI and no import yet): `routes/tracker/{items,comments,sprints,labels}.ts`
under `/api/v1/projects/:slug/` — `GET|POST items`, `GET|PATCH items/:key` (`TC-310` or `310`; `ETag`/`If-Match:
"<version>"`, 428 `item-version-required`, 412 `item-version`), `GET items/:key/events`, `GET|POST items/:key/comments`
(append-only, no edit route), `GET|POST sprints`, `GET|PATCH sprints/:number` (`Sprint NN`, or the optional one-line `title` of `POST`, ≤ `SPRINT_TITLE_MAX_LENGTH`, #457), `GET|POST labels`. D1 only,
behind the route matrix (#444, below), reads included; their freeze hints read project.yml's `sprint.freeze_days` from `GET
/projects/:slug/sprint-freeze` (`SprintFreezeDaysDto`, the shared cached project.yml read, #457) instead. Console (#457): `ItemsApi.decide|freezeDays|createSprint({dueOn,title})` in `@console/entities/item`; every tracker problem slug is mapped once, in `trackerFailureOf` (`KIND_BY_PROBLEM`), and `AnswerClient.decide` and the batch dialog read only its kinds; `TC-n` items in the batch dialog are approved one decision each (with the open `askId`, a key per item), GitHub items stay on `answers/batch`. Every write, in
this order: 404 project → 409 `tracker-not-cut-over` while `projects.tracker = 'github'` → `Idempotency-Key` (400
`idempotency-key`; `tracker/idempotency.ts` over `idempotency_keys`, completed inside the write's own batch, 24 h; per
identity (#462: the row key is a hash of the identity kind + owner login | job project, role and id, then the client key; the request hash
covers that scope too), so another identity's same key is a fresh request;
replay answers the resource with `Idempotent-Replayed: true`, 409 `idempotency-in-flight`, 422
`idempotency-key-reused`) → body checks from `@shared/contracts` (`checkCreateItemInput` …, 422 `*-invalid` with
`field`; titles through `withoutInvisibles`; 413 over 512 KB, labels 4 KB) → the transition table
`auth/policy.ts` (`transitionRefusal`: owner-semantic status/flags — approving, `design:approved`, `owner:*`, closing
`team:demo` — are 403 `transition-owner-only` for any job, `workflow-change` owner/`security` only, removing
`release-blocker`/`security` needs `security`/`pm`, `dev*`/`qa` only the status of a held item; once `approved_at` is
set, `title`/`body` are 403 `transition-owner-only` reason `edit-after-approval` for every job while `kind`, `severity`,
`tier`, `sprint` stay the editing roles' (#462, `changesText`/`changesPlanning`); the owner may make every change) → one D1 batch with its `item_events` rows, one per kind of change — the lifecycle (`status|closed|reopened`) apart from `labels|sprint|edited` (`tracker/item-change.ts` plans the columns and the before/after of the
changed fields). Lists: `?after=&limit≤100`, items also `status|kind|severity|tier|sprint(=N|none)|label|state`. DTOs
`ItemDto`, `TrackerSprintDto`, `CommentDto`, `ItemEventDto`, `LabelDto` (separate from the GitHub-backed board DTOs).
Specs seed a fresh project per case (`testing/tracker-kit.ts`; `send(…, { job })` sends as the local job stand-in).
Asks, owner decisions and requests (#434, Phase 1a′): `routes/tracker/{asks,decisions,requests}.ts` — `GET|POST
items/:key/asks` (job-only: any role but `dev*`, the owner 403 `ask-role`; replaces the open ask and sets
`owner:<category>` in its batch, `askEffectOf`), `GET|POST items/:key/decisions` (owner-only, `via: web|push`, no
`If-Match`; section by `sectionOf`, commands from the open console ask or `ANSWERS`, 409 `ask-not-open|ask-imported`,
effects by `decisionEffectOf` through `planItemUpdate` in one batch, a moved version re-read once then 409
`item-changed`), `GET|POST items/:key/requests` (owner-only, no sprint logic) and `POST requests/:id/handled` (`pm` job
only, 409 `request-handled`); the job-only writes refuse every deployed identity until Phase 2.
Decision log (#1327 slice 1, migration 0068, ADR 0006 amendment): `decision_log` is the owner's record of every
decision in both modes, **append-only and never deleted** (triggers; only the epic is set once from NULL; no sweep,
plan or retention trims it, #1332). One writer, `DecisionLogRepo.appendStatements` (`@worker/db`), fed by entries from
`@worker/decision-log` (`entryOfRecord|entryOfPlainAnswer|entryOfReading|entryOfTrackerDecision`, `storedTextOf`
masks secrets, `decisionSearchTextOf` fills `search_text` with Snowball-Russian stems for the FTS5 index
`decision_log_fts`; queries go through `ftsQueryOf`, the same normalisation). Writers: the tracker decision route in
its batch (`owner_decision_id`); the console's own answer and batch answer after the write (`logOwnerAnswer`, never
throws, the service identity never logged); the hooks Worker for an owner comment typed on GitHub
(`decision-log-capture.ts`): only the `created` delivery, author **numeric id** = the environment's owner connection,
the first command line an answer (`ownerAnswerReadingOf` in `@shared/owner-grammar`, so quotes, code and team notes
are no command), and a `decision`-form body there is a forgery candidate (#1402: logged `not-own-write` by ids, never
stored). First decision per revision is a UNIQUE index; a GitHub row also maps its comment in `import_map` for #437.
`via = 'import'` rows are history and never authorise anything. `sweepDecisionLog` (Cron) only backfills tracker
decisions written before 0068, ≤ 50 per tick. Specs that reset projects clear the log with `purgeDecisionLog`
(`@worker/db/testing`, test-only). «Заменено» (#1327 S5): `decision_log_links` is append-only too; the only writer
is `POST /api/v1/decisions/:id/supersede` (owner of the account only, `Idempotency-Key` stored in the link, the later
entry decided strictly later and in the same project, one replacement per entry by a conditional INSERT, duplicates
caught from the trigger message via `decisionLogLinkDuplicateOf`, audit `decision.superseded`). A replacement hidden
from the viewer is only `supersededByHidden: true` on the DTO, never its id or date.
Hardening (#1445, migration 0069): `decided_at` is one fixed-width UTC shape (`strftime('%Y-%m-%dT%H:%M:%fZ', x) IS x`,
older rows rewritten once by 0069; `decidedAtOf` refuses an instant without a zone); the links trigger holds same
project and strictly later too; the ownership check runs before an idempotent replay. «Изменено после решения» is
`decision_log_edits` (append-only, GitHub entries only, one row per body edit keyed by GitHub's `updated_at`; past
`DECISION_LOG_EDIT_MARKERS_MAX` rows an entry's newest marker alone moves, forward only, migration 0070, #1476), written
only by the hooks Worker's `markEditedDecision` on `issue_comment.edited` (before the own-write drop) through
`DecisionLogRepo.markEdited`; the entry DTO's `editedAfter` is the newest marker and the entry's words never change.
`GET /api/v1/decisions` also takes `kind=none` (owner only) and `before=<prev>` (the newer page above a focused one;
`prev` on the list); `?project=` reaches an archived project of the scope (owner decision: the log is history).
The import's start and stop are audited `decision-import.started {resumed}` / `decision-import.stopped` in the run's
own batch. Console (#1445 S2): the screen's owner flag is `accountWideRoleOf` over `GET /accounts` (never the notices
store; while unknown neither variant shows), a focused page pages upwards with «Показать новее» (`before=<prev>`) and a
refresh keeps the focus, an over-long search (422 `q`) offers no retry, entries link only through `safeGitHubUrl` (`@console/shared/utils`), and
`editedAfter` shows «Комментарий изменён после решения» (the editor is not recorded, so the copy never says who).
The epic filter reads `GET /api/v1/decisions/epics[?project=]` (`DecisionLogEpicsDto`, route-scope `projects`, the
list's visibility term, at most `DECISION_LOG_EPICS_MAX`): an epic's key and title come from the tracker item, else
from a log entry about the epic itself that the caller also sees, never a hidden one; without a project the picker
groups epics by project and a pick sets the project too (`epicChoicesOf`, `epicChoiceOf`). `EpicFacets` holds one
list per project and re-reads a `truncated` one for the picked project; a list still cut says so under «Все эпики».
The project filter lists archived projects in their own group (`ProjectsStore.registered()`), and each entry takes
its viewer's role from its own project (`projectAccountRoleOf`), never one role for the page (#1478, #1481).
Route matrix and the local job stand-in (#444, ADR 0006 decision 11; Phase 2 keeps the table and swaps the token):
`auth/tracker-matrix.ts` (`TRACKER_MATRIX`, one row per tracker route) enforced by `trackerAccess(route)` in
`auth/tracker-access.middleware.ts`, which replaces `ownerOnlyMiddleware` on every tracker route — an identity that
can act on no account (the service, a job off the bypass) 403 `owner-only` before anything is read; the project
through the scoped lookup (a job's other project, a user's other account and a missing slug are one 404
`project-not-found`, never 403); the policy actor in the project's account (`policyActorOf(identity, env, accountId)`:
an `owner` member → `owner`, a `member` → `member`, none → 403 `owner-only`); then the row's 403: reads owner +
member + any role; a member's writes are refused by the row (`member-role`) until the tracker tables know a `user`
actor kind (T-3) — the policy for them (`proposed` items, `comment`s) is already in `transitionRefusal`/
`commentKindRefusal`; `POST|PATCH items` any role, judged by `transitionRefusal` (holds = the item's
number in the job's `items`; R2: `qa`/`reviewer`/`security` never set or clear `qa:changes-requested|review-failed|tier-up`,
`verdict-flag`); comments any role, `kind: comment|note|decision` (`commentKindRefusal`: the owner `comment` only,
`decision` not as `dev-light`, 403 `comment-kind`); sprints owner + `pm` (403 `sprint-role`); labels, decisions, requests
owner only; asks any role but `dev*` (`ask-role`); handled `pm` only. `jobScopeMiddleware` (on `/api/*` after auth)
refuses a job on every non-matrix route (403 `owner-only`; `isTrackerMatrixRoute` matches `c.req.path` exactly, the
path the non-strict router already stripped of one trailing slash, #462); CSRF exempts the bearer `job` identity only (JSON still
required). The job identity's only minter is the local stand-in (`auth/local-job.ts`): under `isLocalBypass` alone,
`Authorization: Bearer local-job.<base64url({"role","project_slug","job_id","items"})>` (exact members, a role of
`auth/job-roles.ts`, ≤ 100 items) is that job; `JobRole` is typed through `Identity`, `PolicyActor` and the matrix
(`job: Record<JobRole, boolean>` per row), and the role groups (`EDITING_ROLES`, `STATUS_ONLY_ROLES`, `REVIEWER_ROLES`,
`DEVELOPER_ROLES`) are defined once there from a `Record<JobRole, traits>`, so a new role must be decided (#462); any other `Authorization` there is 401 `job-token-invalid` (never the
owner); a stand-in anywhere else is 401 `job-token-refused`; `policyActorOf` maps a `job` only under the bypass too.
`tracker-matrix.spec.ts` proves every row × owner, each role, another project's job and the service.
Secrets and the scrub (#462, ADR 0008 row 2-0): `@shared/redaction` (`findSecret`, `redactSecrets(text, mode)`, `JOB_TOKEN_PREFIX`, `ENROLMENT_CODE_PREFIX`; GitHub `gh[pousr]_`/`github_pat_`, `glpat-`, JWTs (judged run by run: the text is split into runs of the JWT alphabet, a run without two dots is skipped, and the shape is tested at each `eyJ` inside a run, so a JWT glued to a preceding character is still masked and a 64 KB `eyJ…` run costs one pass, #474/#488), PEM and PGP private keys, `tcj_` job tokens and `TC_JOB_TOKEN=`, `tce_` enrolment codes, `sk-ant-`, `npm_`, `AKIA`/`ASIA`; no word-boundary anchors, so a token glued to a word still matches) is the one pattern list for the API's 422 check (`strict`: the whole shape), the Worker logger and `AuditRepo` (`loose`: the prefix with any tail, so a cut-off credential is still masked — except where a short tail is a word: `npm_` keeps its full shape and `gh[pousr]_` needs 12+ base62 characters, so `ghs_foo` stays readable, #492; `@worker/core`'s `redact` is `redactSecrets(…, 'loose')` plus its own header-name and URL-query rules, #467) and the runner's event redactor. A job's free text — item `title`/`body`, comment `body`, ask `ask`, sprint `title`/`description`, the PM's `reason` — matching one (after `withoutInvisibles` and every `Default_Ignorable_Code_Point` removed) is 422 `body-secret` with `field` and `kind`, never the value (`tracker/body-secret.ts`), checked after the route's authorisation (comment kind, transition table: their 403 first); encoded or split tokens are out of reach, so this is not the boundary (RR11); the owner's text is not judged. `POST items/:key/events/scrub` (owner only, matrix row; `{}` or no body, `Idempotency-Key`) masks `title`/`body` in the item's `created`/`edited`/`imported` events (`ItemEventsRepo.scrub`) and answers 201 with the `scrubbed` event (`after: {events, fields}`); the console hides that event in the history.
The scrub's scope (#477, migration 0043): the secret check is `findSecretInText` of `@shared/redaction` (the visible copy judged by `findSecret`), shared by `bodySecretRefusal` and the import (#437), which runs it on every imported text and refuses it or stores `maskSecretsInText(text).text` (never matches the check again). The same scrub route with members — `{events?: true, comments?: [ids], asks?: [ids], requests?: [ids]}` (`checkScrubItemInput`, ≤ `SCRUB_IDS_MAX` each) — masks exactly what it names: `comments.body`, `asks.ask`, `item_requests.reason` of the item's own rows (`scrubIdsMissing`: another item's id or an unanswered request is 422 `item-invalid`, nothing written), each through its repo's statement in the batch of `ItemEventsRepo.scrub`; `POST sprints/:number/scrub {fields: ['title'|'description']}` (owner only, never the PM) masks a sprint's text (`SprintsRepo.scrub`; a title becomes `[scrubbed] <number>`). Every scrub writes a `tracker.scrubbed` audit row (`tracker/scrub-audit.ts`: numbers, ids and field names only) in its batch. 0043 recreates four triggers so the marker `[scrubbed]` in the text column is the only update `comments`, `asks`, answered `item_requests` and `created`/`edited`/`imported` events admit; `scrub-guards.spec.ts` reads each table's columns from the schema, so a new column fails there until it is decided. A new scrubbable text needs its trigger, its repo statement and a row in that spec. `owner_decisions` stays fully append-only. Incident procedure (rotate first, then scrub; D1 Time Travel keeps pre-scrub rows 7/30 days and a restore past a scrub undoes it): `docs/runbooks/deploy-and-rollback.md`, "A secret in tracker text".
Plugin feeds, pr links and job read models (#445, #529): `GET decisions` (`routes/tracker/decisions.ts`, matrix `READ`) is the
project-wide decisions feed (`backlog reversals`). `GET requests` has two handlers on one path: with `?state=` it is the
tracker's project-wide list (`guardedProjectRequests` in `routes/tracker/requests.ts`, behind its matrix row), without it
the owner's GitHub list (#219, `project-read-models.ts`); a job reaches only the `?state=` form — `jobScopeMiddleware`
refuses the bare path (403 `owner-only`) through `isJobRoute(method, path, hasQuery)` and the matrix's
`JOB_QUERY_REQUIRED`, so the handler holds no refusal of its own. `POST items/:key/pr-links` (`routes/tracker/pr-links.ts`,
`backlog link-pr`; the developer holding the item or the orchestrator, `pr-link-role`/`item-not-held`) writes a
`pr-linked` event `{number, url, headRef}` with the URL the server built; a repeat of the same PR answers the first link
(200 same branch, 409 `pr-link-conflict` other branch) without asking GitHub. Only a new link is checked on the provider
after the body/URL checks and before any write (`findPullRequest` in `read-models/pull-request-sync.ts`: the registered
repository by id, then the adapter's `pullRequests.get`, budget 5, never the read cache; `repoIdOf` in
`read-models/repo-id.ts`, 409 `repo-id-unknown`): no such PR is 422 `pr-link-invalid` `field: number`, another head
branch `field: headRef`; #1567: a new link is accepted only for an open PR (`reason: not-open`) whose head is in the
project's own repository (`reason: fork`, `isForkHead`), and whose head branch names the item in the plugin's form
(`branchNamesItem` in `@shared/contracts`: `<type>/<key or number>` then a separator or the end, the key with this
project's prefix; `reason: branch-item`) and is not a self-update `chore/product-team-*` branch (`reason:
automation-branch`), the branch judged before GitHub is asked; a GitHub rate limit (429 `Retry-After`) or outage (502) throws, so nothing is written and the
idempotency key is released for the retry. Migration 0025's partial UNIQUE index `item_events_pr_link` (`item_id`,
`after.number`, `kind = 'pr-linked'`) keeps two concurrent links to one event: `ItemEventsRepo.linkPr` answers `false`
on it and the loser answers like a repeat. `JOB_READ_MODEL_ROUTES` (`auth/tracker-matrix.ts`: `GET inbox|questions|sprint`)
are the read models a job reads besides the matrix, through the scoped `findProject` (another project 404); every other
read model refuses a job in `jobScopeMiddleware`.
Review requests (#612, `pr request-reviews` of `slot-qa`): `POST prs/:number/reviews {roles}` (`routes/pull-requests.ts`)
is the orchestrator job's and the owner's (matrix row, 403 `review-request-role` to every other role). A job's request has as
its parent the requester's own job, from the identity, never the body: a claimed or running `orchestrator` job of the project, else
403 `review-lineage`. It enqueues one `review` job per role (`qa|reviewer|security`, `REVIEW_JOB_ROLES`) with `parent_job_id`
and payload `{pr, head_sha, base_ref, role}`, head and base from `pull_requests` (404 `pull-request-not-found`, 409
`pull-request-not-open`; a fork: `pull-request-fork`), in one batch (`JobsRepo.enqueueAll`); the dedupe key
`slug:review:N:head:role` answers a repeat with the live jobs (200). The request carries no text (#1567): a member
besides `roles` is 422 `review-request-invalid`. The audit row carries ids and enums only. `cancelMovedReviews`
(`@worker/orchestration`) cancels a project's live reviews whose pull request has another head or base
(`review-target-moved`) and wakes the run: call it after every `PullRequestsRepo.upsert`; the hooks delivery, both
provider syncs and the review request do. A run is refused a repeat (#1636): 409 `review-repeated` naming the roles,
nothing enqueued, once the role's verdict on this head and base is recorded or its changes requested holds on the head,
on any pull request of the project (`verdictGiven`) or `REVIEW_TRIES_MAX` (3) of its reviews ended without one
(`triesUsed`; a cancelled one is no try). Across commits (#1567) the run stops once the role asked for changes on
`REVIEW_REFUSED_COMMITS_MAX` (3) of them (`roundsUsed`) or `REVIEW_TRIES_PER_PULL_REQUEST_MAX` (6) reviews ended without
a verdict (`triesUsed`); every unmerged pull request of the same head branch counts along, forks aside. A verdict of a
review the owner asked for after that starts both counts over (`askedByOwnerSinceSql`, which also decides what lifts
changes requested). All but the tries per commit are judged again inside the insert (`reviewsAskable`). The owner's
request skips the rule: no parent, `requested_by` `owner`, no page sends it yet.
Review input (#1567): `GET prs/:number/review-input` (`routes/pr-review-input.ts`, matrix: the review roles) answers a
running `review` job, on its own pull request only (`runningReviewOf`, `gate/review-job.ts`, shared with `POST verdicts`),
`ReviewInputDto`: title, body, `merge_base` (GitHub's compare, not the clone's), checks, why SECURITY is needed
(`securityReadsOf`, shared with the gate), linked keys and its own role's earlier verdicts. Read live, not cached; 20 reads per job and hour. It never answers another role's
verdict, GitHub's comments or the *For the owner* section, and answers no text once the head or the base moved. Every
other caller gets one and the same 403 `review-input-refused`.

Linked items (#627, the merge gate; #628 item 1): `GET prs/:number/items` (`routes/pull-requests.ts`, matrix `READ`)
answers `PullRequestItemsDto` — the items whose `pr-linked` events name that number (`ItemFilter.pullRequest` in
`ItemsRepo.list`, over migration 0025's index), closed ones included, as `ItemSummaryDto`s with their labels, paged
`?after=&limit=` in queue order — plus the project's `provider` and `repo` (`owner/name`), so the plugin checks the
PR's repository against `TC_PROJECT`. D1 only, never the provider: a PR linked to nothing (or unknown to the mirror) is
an empty page, not a 404. Fixtures `pr-items.linked|none.json`.
Console merge gate (#1103, 2-C S2): `@worker/gate` is a port of the plugin's `ptlib/review.py` (`securityReasons`,
`globRegex`, `requiredVerdicts`, `gate`, `ciOnlyAllowed`, item refs) plus `policyFromGates`, `securityPathsFromText`
and `composeGate` (`pr gate`'s assembly). It is golden-tested against `fixtures/{review,pr-gate}.json`, which
`fixtures/generate.py --plugin <checkout>` writes from a plugin commit; that commit and the source SHA-256s are
recorded in the fixtures. Regenerate from a fresh plugin clone, never from `.claude/product-team`.
`GET prs/:number/gate` (`routes/pr-gate.ts`, matrix `READ`) answers `GateDto`, with `pr gate`'s snake_case keys plus
`source: 'console'` and `gate_source`. Its inputs:
- policy: `gates` of the current team config in D1, never project.yml;
- `security_paths`: project.yml on the PR's base branch, which can only add;
- one page of changed files: an old path counts, and a longer list is taken for code with SECURITY required;
- linked items: no item, or a `security` one, requires SECURITY;
- CI: `pull_requests.ci_state`, re-read with `ci.status` only when stale or `unknown`;
- names of failing and pending checks (`headChecksOf`, #1567): read live only when CI has not passed; they explain the
  state and never decide it;
- `mergeable`: read live for an open PR, `unknown` when GitHub has another head or base than the one judged; a conflict
  does not make `passed` false;
- verdicts: `VerdictsRepo.inForcePerRole` (`verdictInForceSql`), `current` by `isVerdictCurrent`. Changes requested stays
  in force on its commit, whatever the base, until a later verdict of a review the owner asked for (#1567); never read a
  role's newest verdict instead.
A fork head (`head_fork`, set by `isForkHead` of `@worker/vcs` in the hooks delivery and the sync; a deleted fork
counts), a head never judged and a head branch naming no linked item are in `missing` and never pass. Budget: 4 D1
queries, and 4 provider reads of an open PR (3 more when CI has not passed, 1 more with stale CI) plus the token mint.
`PUT gate-source {gateSource}` is owner-only, audits `project.gate-source-changed {from, to}` on a change only
(`GateSourceRepo`), and is 422 `gate-source-invalid` otherwise. Fixtures: `gate.not-found|not-cut-over.json`.
GitHub-tracker judgement (#1556 slice 1): on a project still on GitHub Issues the same route answers account people
with `source: 'github'` (`gate/github-judgement.ts`), the plugin's `pr gate` outside a job ported in `@worker/gate`
(`githubGatePolicy`, `judgeGitHubGate`, `githubLinkedItems`, `summariseChecks`), golden-tested against
`fixtures/pr-gate-github.json` from `fixtures/generate_github.py` with a listed set of stricter-only divergences. Read
live by repository id: the PR, project.yml at the base branch's commit, reviews and CI up to 3 pages, the team app's
link records REST-only, trusted only from the `LINK_RECORDERS` var (repo id → bot login; else SECURITY always). A
verdict counts only as it was posted: after the reviews (only when a counted login submitted one) their edit history
is read through GraphQL (`reviewEdits` of `@worker/vcs`, `GitHubClient.graphql`, up to 3 pages); a counted review
edited, without a record or with another author voids every verdict submitted up to it (`screenReviews`,
`{qa,review,security}-unchecked`), and an unreadable history counts none (`…-history-unread`, never cached). Page
cache 60 s per project, PR, head and base; `?fresh=1` skips it; a judgement on a failed read is never cached. Budget
`GITHUB_GATE_BUDGET`. A job keeps the 409 `tracker-not-cut-over` the plugin relies on. Both trackers add `mergeable`,
`draft`, `judged_at`, `base_sha`, `missing_codes`/`security_codes` (index for index with the texts) and
`merge_blockers` (`['off']` until the console merges).
Since plugin 0.16.0 the GitHub-era `pr gate` counts a review only after reading its edit history through GraphQL; a
console job has no GitHub credential, so on `gate_source: github` it counts no verdict and merges nothing, and since
0.17.0 its run step ends with `next: owner` instead of asking for the reviews again (runbook › "The GitHub-era gate in
a console job"; never fixed by giving a job a token).

Console gate UI (#1106, 2-C S5; UX spec and owner decisions Q1–Q3 (a) on the issue): two reads beside S2's routes in
`routes/pr-gate.ts`. `GET prs/:number/verdicts` (matrix `ACCOUNT_READ`: no job reads another role's text) answers
`VerdictListDto` — every row newest first with the gate's `current`, the PR's head now, and `shadow`, the newest `gate-shadow` notice of an
`orchestrate` step about that PR. `GET gate-source` (owner only) answers `GateSourceStatusDto`: the value, readiness
(`GateReadinessRepo.placementOf` — the unrevoked non-Actions runners serving the project by scope and access source,
narrowed by the effective placement; each with the review roles it has no live key for; an `actions` dispatch is one
always-ready entry, D3) and the D1 window (`shadowWindowOf`: from the first agreement after the latest mismatch,
merged PRs compared and whole days, `met` at `SHADOW_WINDOW_MIN_*`). Shadow evidence is read only from `orchestrate`
jobs' notices, so a dev or review job cannot fill the window; it is the plugin's report, not re-judged. The switch's
hold is `gateSwitchBlockersOf` of `@shared/contracts`, shared by the console and the Worker: since #1137 `PUT
gate-source {console}` on a `github` project answers 409 `gate-source-held` with `blockers` (`no-runner` |
`role-keys` | `shadow-window`), `mergedPrs` and `days`, writing and auditing nothing; back to `github`, and a repeat
of `console`, are never held. The owner's evidence (#1567, `routes/gate-evidence.ts`, `GateEvidenceRepo`) lifts
`shadow-window` on its own, never added to the window: `evidence` in the status counts merges whose verdicts the owner
confirmed reading, 10 of them, one that needed SECURITY and one sent back before, each confirmed in the last 30 days and
after the first `POST gate-rehearsals {projectSlug}` (another project of the account whose rows show both a review that
asked for changes and an approved merge). `POST prs/:number/gate-confirmations {headSha, verdictIds}` judges the gate
afresh and is 409 `gate-not-passed` or `gate-verdicts-changed` unless it passes and the ids are exactly the counted
verdicts of that head. Both are owner only, audited, 30 an hour per project (429), append-only (migration 0085), and merge
or switch nothing. What still counts is judged when read: merged after the confirmation at that head and base with no
later verdict and no later changes requested on its commit elsewhere, the same `gates`, and no signing key or
runner of the project's verdicts revoked since.
The console shows the hold copy in the confirm (`GateFailure.held`). Console: `@console/entities/gate` (`GateApi`,
`gateFailureOf`, `GateCard`, `VerdictList` — a verdict body bound with `[textContent]`, never markup),
`@console/features/gate-source` (`GateSourceSwitch` under Settings › Team, drawn only after the owner-only read
answered, Back to GitHub always open, refusals in the confirm), page `/p/:slug/prs/:number` (`PrSectionPage`; the GitHub
link built by `githubPullRequestUrlOf` from the registry's repo). A console-tracker board's PR rows and a task's
`pr-linked` line lead there.

VCS adapter, reads (#463, ADR 0006 decision 7 / "VCS adapter", ADR 0008 row 3a): `@worker/vcs` (provider-neutral types,
`VcsAdapter`, `VcsWebhooks`, `VcsError` with `kind` and the provider's problem, `mapVcsError` in `createApiApp`'s
`mapError`) and `@worker/vcs-github` (`GitHubVcsAdapter` over `GitHubClient` + `GitHubAppAuth.tokenSourceFor`, the
read-only per-repository token; one list page per call from our own `page`/`per_page`, never a followed `Link`;
`repository`, `branches.get|list`, `files.read` (`githubContentsPath(repo, path, ref)`), `pullRequests.get|list|files`,
`ci.status` (`ciStateOf`); every write and `credentials.gitToken` throw 403 `vcs-write-forbidden` before any request
until 3b; `githubWebhooks.verify|parse` — the HMAC check moved here from `apps/hooks`, which imports no credential).
The hooks Worker upserts `pull_requests` from `pull_request` deliveries and marks a head's CI stale on
`workflow_run.completed`; `GET /api/v1/projects/:slug/prs[?state=open|closed|merged|all&after=&limit=&fresh=1]` and
`GET …/prs/:number[?fresh=1]` (`routes/pull-requests.ts`, matrix READ rows) read D1, `fresh=1` (or a number D1 lacks)
first syncs through the adapter (`read-models/pull-request-sync.ts`, `SubrequestBudget` 40/6, 30 s per epoch). Mock
GitHub: `pulls/{n}`, `pulls/{n}/files` (`pullFiles`), `branches`, paged pull lists with `base`; `MOCK_FIXTURES`.

Artifacts (#19, read-only): `GET /api/v1/projects/:slug/artifacts[?fresh=1]` (`routes/artifacts.ts`, `read-models/artifact-reads.ts`)
reads decisions (`decisions_dir` listing + first `#` heading, ≤ 30 file reads), designs (`ux-spec`/`design:*` issues,
`docs/design` one level deep, `design.storybook_url` if on github.com) and `team:demo` issues through `ReadCache`
(60 s issues / 600 s contents, keyed by `cache_epoch`), each type on its own: a failed one is listed in `partial`. Pure
readers in `@worker/read-models` `lib/artifacts/` (snapshot `fixtures/artifacts_snapshot.py`). The console no longer
lists them: `ArtifactsSectionPage` is the design canvas (#780 S5, below), and the list view was removed (owner, 2026-12-03).

Design canvas (#780 S5): `/p/:slug/artifacts[?f=&s=]` hosts `@console/widgets/design-canvas` (`DesignCanvas`) over
`@console/entities/design-board` (`DesignBoardStore`/`DesignBoardApi` on `GET …/designs/board` and a feature's live
`doc` from its manifest; pure `boardLayoutOf`). Frames are HTML in one `transform`ed layer on `tc-night`; level of
detail by zoom (`lodOf`), screens draw only for frames in view, and at most `LIVE_FRAME_BUDGET` (12) live frames render
through the sandboxed `DesignRendererFrame` at once (the rest show their snapshot). Frame headings and screens are one
roving tab stop in board order; `?f=&s=` is written by `Location.replaceState`.

Designs and demo (#20): `/p/:slug/demo` (`DemoSectionPage`) lists the `design` and `release` sections of
`GET /projects/:slug/questions` through `QuestionList` (`sections`, `embedOrigins`) and answers them with the same
`AnswerQuestion` and answer route. With `embedOrigins`, a team-authored item's `QuestionCard` renders its body through
`<tc-markdown>` (`@console/shared/markdown`; it lazy-loads `renderMarkdown` — `marked` + DOMPurify, allow-listed
tags/attributes, https/mailto/# links only, images become links labelled through i18n, every link `target=_blank
rel="noopener noreferrer"`; never bypass Angular's sanitiser; the barrel must not import the renderer statically, so
Questions and Needs you never download it) and previews the body's first link (`previewTargetOf`) in the kit `Frame`.
Items from outside the team stay plain text with no preview. `Frame` is the only place a frame `src` is built:
`frameSrcOf` (kit `frame/frame-src.ts`) requires https, no credentials, a DNS host outside IP/loopback inside the
`_headers` `frame-src` families (no `'self'` there), never the console's own origin, and `new URL(src).origin` exactly
in `GET /projects/:slug/embed-origins` (`EmbedOriginsApi`: `design.storybook_url` only — stage is link-only because it
sits behind Cloudflare Access, owner decision 2026-10-05 on #188 — and never the request's own origin); the
sandbox never has `allow-top-navigation`, `referrerpolicy="no-referrer"`, no `allow`. Anything else is a "can't be
shown here" note with an Open link.

Design viewer (#277, spec §R shared with #276): `GET /api/v1/projects/:slug/designs/:issue` (`routes/designs.ts`,
`read-models/design-reads.ts`) lists the png/jpeg/webp/gif files (never SVG) under `docs/design/**` whose path has a
segment starting with `N-`, from one `git/trees/{sha}?recursive=1` read at the head of the open pull request that
links #N (`linkingPullRequestOf`: `#N` in body/title or a `N-…` branch segment), else the default branch head —
`DesignManifestDto` in `@shared/contracts`, captions from an optional `screens.json`, ≤ 40 files, images over 5 MB
listed as `tooLarge`. `…/designs/:issue/:sha/file?path=` serves one listed screen's bytes (`GitHubClient.getBytes`
on `git/blobs/{sha}` with the installation token, so private repositories work) only after the magic bytes agree
with the type its name claims, with `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `inline` and
`private, max-age=86400`; 404 for any other path, 413 over the cap (manifest or stream), 415 on a
mismatch. Pure parts in `@worker/read-models` `lib/designs/` (`designFilesOf`, `designManifestOf`,
`imageTypeOfBytes`). Mock: `MockRepository.binaryFiles` (base64; `fixtures/design-images.mjs` regenerates them),
`git/trees`, `git/blobs`, `branches/{name}`. Console: `@console/entities/design` (`DesignManifests` store shared by
every reader, `DesignPreview` — the first screen as a decorative `<img>` for rows and the #276 cards —,
`DesignSummary`), `@console/features/design-viewer` (`DesignViewer.open({ slug, issue, title, actions?, screen?, mode? })` on the
kit `Sheet` with `size: 'full'`: «Картинки» / «Все экраны» / «Интерактивно», the iPhone/Mac switch, ←/→ and a swipe,
a zoom toggle; the HTML wireframe is framed only through the embed-origins gate in the kit `Frame`'s `profile="design"`
— `sandbox="allow-scripts"` alone, never `srcdoc` — else the «нельзя показать» state). Artifacts' design rows
(`ArtifactDto.number` / `awaitingApproval`) are button rows with the preview and summary projected by the page.

Live design documents (#780 S1, #1166): `tc-design/v1` is a design round as a tree of live kit blocks
(`docs/design/<N-slug>/<round>/design.json`, written by the designer agent): frames (device `mac|phone|{w,h}`, themes,
`variant`, `picked`), layout blocks `stack`/`grid`, `text`, `slot` and `component` nodes naming `DESIGN_COMPONENTS`
(the presentational kit plus registered domain pieces: typed props, default `children` and named `slots`, the tokens
each reads) — token names only (`DESIGN_TOKENS`), never CSS, HTML, scripts, non-https URLs, raw colours or lengths.
Types, registry and the one check (`checkDesignDoc`, `parseDesignDoc`: ≤ 512 KB, ≤ 4,000 nodes, depth ≤ 32, unknown
members refused, one `DesignDocReason`) live in `@shared/contracts` (`design-doc.ts`, `design-registry.ts`,
`design-check.ts`); golden fixtures in `libs/shared/contracts/fixtures/design/`. `tools/tc-design` bundles `check
<files|globs>` into one file for CI (its `lint` target) and the plugin; its `tokens.spec.ts` fails when the token
names or `DESIGN_ICONS` and the kit (`tokens.css`, `icon.ts`) disagree. A new kit component joins the registry and
the renderer's map in one change.

Design board and live documents, reads (#780 S4, #1169): `GET …/designs/:issue` gains `doc`/`docInvalid` — the
newest round's `docs/design/<N-slug>/vN/design.json` at the manifest's commit, refused over 512 KB by the tree's size
before a byte is read, then `parseDesignDoc` and the folder's issue and round (`designDocReadOf`), cached by blob sha.
`GET …/designs/board` (`DesignBoardDto`, route-scope `project`; a job is refused by `jobScopeMiddleware` as on every
design read) answers every feature from one `git/trees` read at the default branch plus the design PR heads of the
features awaiting approval (≤ `DESIGN_BOARD_PR_HEADS`): features from the design labels (the Artifacts list's
`artifacts-designs` cache) and `N-slug` folders, rounds (`vN/`, the rest the unnamed round `null`) with screens whose
device/theme/state/variant/picked come from `screens.json` keys or the file name, the live rounds' frames, the stamp,
links (the console tracker's `pr-linked` pull requests in one D1 query, `ItemEventsRepo.linkedPullRequestsOf`) and the
ADRs with the features their `#N` mentions name. `screens.json`/`design.json` are read for ≤ 20 features, ADR bodies
≤ 20, all under `DESIGN_BOARD_GITHUB_BUDGET` (44) and cached by object name; whatever is not read falls back and is
named in `partial`. The file route accepts the board's default-branch commit as well as the manifest's. Pure parts in
`@worker/read-models` `lib/designs/design-board.ts` and `design-doc-read.ts`. Mock: `geeera/design-board`
(`fixtures/design-board.mjs` splices it into `mock-github.json`).

All projects (#27, read-only): `GET /api/v1/overview` (`routes/overview.ts`) builds one row per active project from the
same cached reads (`buildOverviewRow` in `@worker/read-models`; team state by `team/team-health.ts` from the run log's
latest 200 comments, cached 30 s) under a per-request `SubrequestBudget` (44 GitHub subrequests; a project it cannot
finish is its own `github-request-budget` row). Console: `OverviewApi` in `@console/entities/project`, page
`console-pages-overview` (tiles link to `/p/:slug/board`); kit `Meter`. Commands from All projects (#222): every card's
"Commands for {name}" button (the tile's `[tc-tile-actions]` slot) opens the same `@console/widgets/commands-panel` —
`CommandsPane` beside the page on a wide screen (also the space's pane), `CommandsSheet` on the phone; K on a focused
card (`isCommandsShortcut`, shared with the space) opens it for that card, closing returns focus to the card's button.
`OverviewProjectReadDto.snooze` (D1, `snoozeOf`) feeds the card's struck-bell line and is pushed into
`ProjectsStore.applySnooze`, which the cards then read, so a snooze changed from the panel shows at once.

One state per console-tracker project (#1545, UX audit S10): on `tracker = 'console'` the overview row is
`consoleTrackerRowOf` → `buildTrackerOverviewRow`, D1 only and no GitHub subrequest (the tracker's current sprint with
`SprintsRepo.workCountsOf`, the D1 inbox, `team_state`), and `team/status` takes the tracker sprint
(`trackerSprintPlanOf`; `sprint.freeze_days` from project.yml, `DEFAULT_FREEZE_DAYS` when that read fails; the overview
shows no freeze and uses the default) instead of milestones. Both carry `consoleTeam {activity, runnerAvailability}`
(`console-team.ts` of `@shared/contracts`: `working` while `team_state.orchestrate_run_id` is set; absent on a GitHub or
cutover project, so old payloads pass), and every screen words the team through `teamShownStateOf` — exhaustive over
`RunnerAvailability`, so only a ready runner with a run on is «В работе»: the overview card and hero
(`overviewTeamOf`), the commands pane's line and dot, and Questions' empty state (`teamHoldOf`). A cutover project keeps
the run log's team state. The GitHub sprint commands answer 409 `sprint-on-console-tracker` there; Move demo is
`PATCH …/sprints/:number {dueOn}` (`ItemsApi.updateSprintDueOn`). The commands pane shows no routine setup or rows on
the console tracker, only the board's Runs and Settings › Team › Schedule; Needs-you setup rows always open
`projectSetupRouteOf`.

Repositories from GitHub (#194, ADR 0003 decisions 2(a)/6 as amended): `GET /api/v1/github/installation/repositories[?fresh=1]`
(`routes/installation-repositories.ts`, a read mounted before the owner-only connection routes) → 403 `github-owner-not-connected`
before any JWT when no owner is connected; the installation by `account.id` = the pinned `user_id` (`installationIdForAccount`,
`GET /app/installations`, never a login; none → 409 `github-app-not-installed` + `installUrl`); the installation-wide token
(`listTokenSourceFor`, mint body exactly `{permissions:{metadata:'read'}}`, cache key `installation:<id>`, `kind:
'installation-list'`) is accepted only by `GitHubClient.listInstallationRepositories` (fixed path, `Link` only to
`/installation/repositories`); every generic client method refuses it before any fetch. ≤ 10 pages under
`SubrequestBudget(20)` (`listConnectionFor`), `partial` when the cap or the budget stops it; GitHub's part cached 60 s, the
registry merged per request from D1. Console: `@console/entities/installation-repository` (store, guard, `repositoryGroupsOf`),
`AddProject`/`AddJob`/`AddRepositorySheet` in `@console/features/add-project`, `@console/widgets/github-repositories`
(`GitHubRepositoriesBlock` + presenter `RepositoryListView`, stories in the kit Storybook) inside the «Добавить проект»
sheet (`AddProjectSheet`, `Sheet.open({ width: 'wide' })` through `AddProjectLauncher`; a row's Add opens its
`AddRepositorySheet` over it; projects already in the console are not listed again; any navigation away from
All projects closes it and every sheet over it, so the setup checklist never lands under a dialog). All projects holds projects only
(#1423 O2): one line under the cards, `GitHubRepositoriesLine` («Доступны на GitHub: N ›», the addable count once the
list is read), opens that sheet; every "Add project" entry point is `ADD_PROJECT_URL` (`/overview#add-project`), which
opens it there; Settings holds settings only. Kit: `SheetFooter`,
`Sheet.open({ width: 'wide' })` (`--sheet-dialog-w`), `ListRow` `link`/`label`/`muted`/`tc-row-trailing-text`/`tc-row-detail`.

Team commands (#114): `routes/team-commands.ts` (`GET /projects/:slug/team/status`, `POST …/team/pause|resume` on the
owner's token, byte-for-byte `runlog pause`/`resume`, 60 s replay from `own_writes`; `POST …/runs {slot}` fires the
slot's routine once, never retried, behind the run log (paused, 3-hour overlap) and the 15-minute `slot_requests` lock
of migration 0008). `readRunLog` (`team/run-log-reader.ts`) reads the newest ≤ 10 pages of comments from the issue's comment count
and fails closed (`RunLogIncompleteError` → 503 `run-log-incomplete`; `unknown` on the board/overview) when it did not
reach the list's end or a paused log's pause record lies before that window (#143). `@worker/run-log` ports `ptlib/runstate.py` (fixtures from `libs/worker/run-log/fixtures/generate.py`
— rerun after every `vendor` update); `@worker/routines` is the only client of the routines API (`ROUTINES_FAKE_ORIGIN`
+ `nx run api:fake-routines` locally, never the real one). Secrets `SLOT_TOKEN_<SLUG>_<SLOT>` / `SLOT_ROUTINE_<SLUG>_<SLOT>`
(`slotSecretNames`). Console: `@console/entities/team-run` (`TeamStatusStore`), `@console/features/team-commands`
(`TeamCommands`: one `Sheet.confirm` per command), `@console/widgets/commands-panel` (pane, phone sheet, paused banner);
kit `Banner`, `Button[off]`, `Receipt` tone `warning`, `Sheet.confirm` with `items`/`input`/`ConfirmFailure`, `--dur-pulse`.
Console pause guard (#141): the plugin's `runlog start` does not count the owner's own pause in a run log the team's
bot opened, so `POST …/team/pause` answers 409 `pause-unreliable` there, `TeamStatusDto.pauseHolds` turns Pause off with
the reason, and `pauseLiftsAtNextRun` replaces "paused by you" when the next run would lift the label. The one switch is
`PLUGIN_COUNTS_OWNER_PAUSE` in `@worker/run-log` (`owner-pause.ts`); `fixtures/owner-pause.json` (the real `cmd_start`
over the issue's reproduction) fails the golden spec until the switch agrees with the vendored plugin.

Web push, server (#11; the client follows below): `@worker/push` — `checkPushSubscription` (endpoint allow-list: `https:`, push-service
hosts only, no IP literal or port; `p256dh` 65 bytes `0x04`, `auth` 16 bytes), `checkVapidConfig`, `questionNotification` /
`testNotification` (ngsw `notification` payloads; the tap URL is built only here, `/p/{slug}/questions#{n}` or `/needs-you`; text
cleaned and cut to 120), the `ru|en` copy in `copy.ts` («вы»), and `PushSender.sendToAll(store, message)` (sequential; 404/410
delete, 5 failures in a row delete, success resets; never follows redirects) with `sendToUsers(store, userIds, message)` (#793:
`sendToAll` over `pushStoreOver(store, () => store.listForUsers(userIds))`, so one user's push never touches another's devices;
the hooks webhook path keeps `sendToAll`). Payload encryption and the VAPID JWT come from
`@block65/webcrypto-web-push` (WebCrypto only; RFC 8291 Appendix A pinned in `encryption.spec.ts`). Routes in `routes/push.ts`
(`GET /api/v1/push/config`, `GET|PUT|DELETE …/subscriptions`, `POST …/test` once per 30 s), for account owners (#793:
`userOrOwnerMiddleware` + an `owner` membership, a member gets 403 `account-owner-only`; the `own-devices` scope rule), each over
their own devices (`DeviceOwner` of `@worker/db`: `user_id` from the identity, user-less 0050 rows seen, removed and adopted by
the environment's owner alone; another user's endpoint is 409 `push-endpoint-owned`, never re-assigned; `language` in the PUT
body from the console, default `ru`); `POST …/release` (`held-device`, any signed-in user) removes the row of the browser that
sends its whole subscription, keys included; `PushSubscriptionsRepo` (`listOf`, `listForUsers`, `removeOf`, `removeHeld`, `upsert`) /
`PushTestSendsRepo` in `@worker/db`. Vars `VAPID_PUBLIC_KEY` (empty in the repo, from deploy.yml) and `VAPID_SUBJECT` (an https URL),
secret `VAPID_PRIVATE_KEY`; any of them unusable → 503 `push-misconfigured`. Locally `nx run api:fake-push` (127.0.0.1:9997,
`@worker/push/testing`'s `FakePushService`: hands out subscriptions, decrypts every delivery, verifies the JWT) + `--var
PUSH_FAKE_ORIGIN:http://127.0.0.1:9997` and a throwaway pair from `node tools/owner-setup/vapid-keygen.js` as `--var`s; never a
real push service.
Web push, client (#36): three libs, no custom service worker (Angular's `SwPush`/ngsw). `@console/entities/push`: `PushApi`
(`publicKey`, `devices`, `save(subscription, language)`, `remove`, `sendTest` over `/api/v1/push/*`; answers checked by `isPushConfigDto` and its
siblings, else `UnexpectedPushResponse`; `subscriptionRequestOf`, `deviceIdOf` = SHA-256 of the endpoint, so a device finds itself
in `devices()`), `PushDevice` (this browser's permission and subscription through `SwPush`; reading never asks, only `subscribe()`
can show the prompt), `PushStore` (`phase` `checking|off|asking|saving|on|denied`, `view` = the phase or why push cannot work
here, `failure` `server|offline|device`; `refresh()` only reads; `enable(language)` is the one way to the permission prompt and is
called from a click only, with `ConsoleLanguage.active()` stored on the device (#793); a subscription the Worker refused is kept
and re-saved without a second prompt; `turnOff()`,
`sendTest(language)`), and the tap side: `pushTargetOf(url)` accepts only `/needs-you`, `/notices` or `/p/{slug}/questions#{n}` (digits
only, same origin) and nothing else, `PushTaps` / `providePushTaps()` (started in `app.config.ts`) routes a tap inside an app
that is already open, rebuilding the route from the checked parts, and `injectQuestionArrival()` gives the questions screen
the item to show per navigation (a repeat tap is a new arrival). Its `index.ts` re-exports whole files only (`export *`), so
the eager `providePushTaps` does not pull the store into the initial bundle (`tools/workspace-checks`, #123).
`@console/features/push-subscribe`: `PushSettingsCard` (`tc-push-settings-card`, the Notifications block of Settings: every
state of the store, enable, re-check, test send, turn off), `PushNudge` (`tc-push-nudge`, one quiet line on Needs you while
push is off on this device; its Turn on asks from that tap; on iPhone Safari it leads to Settings › App and the Home Screen
steps via `FOCUS_APP_SETTINGS_STATE`; Close hides it) and `PushNudgeMemory` (`PUSH_NUDGE_KEY` = `tc.push-nudge.v1`, kept on
the device only). `@console/shared/platform` (domain-free): `Platform` / `platformOf(signals)` / `platformSignalsOf(window)`
with `WebPushSupport` `ok|install|old-ios|in-app|no-push` (iOS pushes to installed web apps only, from 16.4) and
`SettingsHost`; `AppBadge` / `setAppBadge(navigator, count)` (the app icon's number is Needs you: `app-shell` sets it after
each refresh and clears it at 0; result `set|cleared|unsupported|refused`; a push itself does not change it in v1, ADR 0001);
`deviceStorageOf` (device-local `localStorage` with an in-memory fallback); the install pieces are under "Install prompt".
Webhooks (#12): `apps/hooks` `POST /hooks/github` — 405 → 503 `webhook-misconfigured` (empty `WEBHOOK_SECRET`) → 413 (1 MB read) →
401 (strict `sha256=` HMAC, `WEBHOOK_SECRET` + `WEBHOOK_SECRET_PREVIOUS`) → dedupe (`WebhookDeliveriesRepo`, delivery id and body
SHA-256) → registry row + `installation_id` → `cache_epoch` bump → `own_writes` (by comment id, or while the write is in flight by an unexpired `own_write_claims` row on the comment's issue and body, #1131) → author gate (`isTrustedAuthor`) → pure `mapEvent`
(`questionNotification` / `linkNotification`) sent in `waitUntil` by `webPushSenders` (the same `PushSender`, VAPID vars and
`PUSH_FAKE_ORIGIN` as the api; `pushFetch` in `@worker/push`, `localFakeOriginOf` in `@worker/core`). Logs carry `{deliveryId, event,
repo, status}` only. Locally `nx serve hooks -- --var WEBHOOK_SECRET:<throwaway>` plus the push `--var`s above.
Environment identity (#237): one console build for every environment. The api Worker answers `/manifest.webmanifest`
(name «Team Console Dev|Stage|Local», short «TC …»; production unchanged) and `/brand/favicon.ico|apple-touch-icon.png`
from `ENVIRONMENT` (`routes/app-identity.ts`, `run_worker_first`); the icon sets are static files in
`apps/console/public/icons/<env>/`, generated with a bottom band by `tools/env-icons/generate.py` (Pillow, rerun when the
production icon changes). None of those Worker paths may enter `ngsw-config.json` (a hash mismatch breaks the SW
install). Names live in `@shared/contracts` (`appNameOf`, `environmentLabelOf`); the app sets `<title>` and
`apple-mobile-web-app-title` from `DeploymentStore`, the shell shows `EnvironmentMark` (`@console/entities/app-info`), and
`PushSender` takes the `environment` and prefixes titles «[Dev] …» (`forEnvironment` in `@worker/push`).
Environment setup (#104): `.product-team/environment-manifest.yml` (#102) reaches code as
`@shared/environment`'s `manifest.generated.ts` (`node libs/shared/environment/scripts/generate-manifest.mjs` after
every manifest change; `manifest.spec.ts` fails until the two agree). `environmentRowsOf(env, slugs)` expands it into
rows by place (`api`, `github-vars`, `projects`, `hooks`, `github-secrets`, `repo`, `local`; the row id is the guide's
URL); a row's `binding` is what that environment's own api Worker can read, null for what it cannot see.
`GET /api/v1/environment/status` (`routes/environment.ts`, owner-only — the service identity gets 403) answers
`{ environment, items: [{ id, status: set|missing, optional }] }` from `environmentStatusOf` — presence only (an empty
string is missing), never a value, length, prefix or hash; optional items never count as missing (`countedMissingOf`).
The DTO, its guard and `setupCommandOf` live in `status-dto.ts`, which imports no manifest, so the Settings chunk never
carries the guide prose (the barrel is `export *` only). Console:
`@console/entities/environment` (`EnvironmentStatusStore`, in memory only; `environmentViewOf`, `entryChipOf`), the
Settings "Environment" row, and `/settings/environment/:env[/:place/:name | /project/:slug/:name]` in
`console-pages-settings` (lazy chunks; list-detail from a 900 px page). Its `env.*` copy is
`entities/environment/src/lib/copy/{ru,en}.json`, merged into Transloco by the `environmentCopyReady` guard — never in
the inline `ru.json` (#337); a chunk that cannot load is reported to `ErrorHandler` and both screens show
`settings.common.envFailed` with Try again instead of raw keys (`ENVIRONMENT_COPY_LOADER` is the specs' seam). Kit: `CopyCode`, `Tabs [dense]`, `TabPanel [note]`. The fix command is
`setupCommandOf` (`setup --env <env>[ --rotate| --check]`) until #103 fixes the invocation.
PWA updates (#306): `AppUpdates` (`apps/console/src/app/app-updates.ts`, started by `provideAppUpdates()`) asks `SwUpdate`
on start, on `visibilitychange` to visible and every 5 min while visible. A version found by a start/resume check is
activated and reloaded at once when the page is quiet (no `Sheet.hasOpen()`, no `hasUnsavedField`, app stable within
3 s); otherwise `UpdateBanner` shows «Доступна новая версия · Обновить», and a pending update is taken on the next quiet
resume. `unrecoverable` (at once) or a `Hash mismatch` install failure (like an update: at once when quiet, else on the
next quiet start/resume, #311): delete the `ngsw:` caches, unregister, one navigation with `ngsw-bypass` (`localStorage` `tc.sw-recovery.v1` allows one heal per 10 min). `_headers` serves `/`, `/index.html`, every
client-side route (one rule each, `pwa.spec.ts` checks them against `app.routes.ts`), `ngsw.json`, `ngsw-worker.js` and
`safety-worker.js` with `Cache-Control: no-cache` (the assets layer answers them, never the Worker code). E2e
`pwa-updates.e2e.ts` serves a derived build B (`writeNextBuild`/`routeDeploys` in `support/service-worker.ts`).
Install prompt (#761): `main.ts` calls `captureInstallPrompt(window)` (`@console/shared/platform`) before bootstrap, so
Chromium's `beforeinstallprompt` is `preventDefault()`ed and kept; `InstallPrompt` exposes it with `appinstalled` and
the pure `installPathOf(signals, state)` (`standalone|installed|native|menu|ios|ios-other|in-app|mac|mac-old|none`).
`@console/features/install-app`: `InstallOffer` (started by `provideInstallOffer()`) allows one offer per launch on
the landing screen once it is ready, or for a late event on the next screen opened, and the push nudge waits while
the card has the launch (`holdsPushNudgeOn`); `InstallMemoryStore` keeps `localStorage` `tc.install-prompt.v1`
(`{ignored:n}` | `{choice:'snoozed',until[,auto]}` | `{choice:'never'}`; 14-day snooze; 3 shown launches without an
answer snooze it by themselves) over `deviceStorageOf`, the shared storage fallback; `InstallCard` (Needs you, the
project space, in the page flow) and `InstallSettings` (Settings › App, between GitHub and Notifications). The Home
Screen steps are the kit's `HomeScreenGuide`, shown once per page: Notifications and the iPhone push nudge point to
App (`FOCUS_APP_SETTINGS_STATE`). E2e specs answer the card with `never` before the app starts (the `installPrompt`
option in `support/fixtures.ts`); `install-prompt.e2e.ts` uses `fresh` and a synthetic `beforeinstallprompt`.

## Workers (#6)

`apps/api` (Hono; serves the SPA from `dist/apps/console/browser` as static assets with `run_worker_first:
["/api", "/api/*"]`, owns `/api/v1/*`; CSP, anti-framing, `nosniff` and Referrer-Policy for every asset response come
from `apps/console/public/_headers` (#118) — a new origin, iframe or inline script needs a change there) and `apps/hooks` (public, `/healthz` and later `/hooks/*`). Both are built by
`createWorkerApp()` from `@worker/core`: `X-Request-Id` in/out, a per-request redacting logger (`c.get('logger')`),
RFC 9457 bodies via `problem(c, { type, title, status, detail?, retryAfter? })` for every error, including 404/500.
DTOs and `ProblemDetails` live in `@shared/contracts`; D1 access in `@worker/db` (`ProjectsRepo`, parameterised
queries only). GitHub (#9, ADR 0003 decision 6) only through `@worker/github`: `GitHubAppAuth` (app JWT via Web
Crypto, PKCS#8 key only, per-repo installation tokens downscoped to read-only, cached per isolate) →
`GitHubClient(fetch, tokenSource)` with paths built by `` githubPath`/repos/${parseRepoName(row.repo)}` `` (never a raw
string, never a client-chosen repo); throw `GitHubError` and `createApiApp`'s `mapError` answers its problem; reads go
through `ReadCache` keyed `readCacheKey({ environment, slug, epoch, type })`. The api Worker's per-isolate GitHub state
is `ApiGitHub` (`apps/api/src/github.ts`); `GITHUB_MOCK=true` (local only) swaps api.github.com for the fixture GitHub
in `libs/worker/github/fixtures`. Migrations live only in `apps/api/migrations` (`0001_init` = `projects`;
`0005_owner_connections` #59; `0006_project_installation` #15 adds `projects.installation_id`; `0007_own_writes` #10 =
`own_writes` + `own_write_claims`, which #12 reuses; `0008_slot_requests` #114; `0009_push_subscriptions` #11 (`push_subscriptions` +
`push_test_sends`); `0010_webhooks` #12 = `webhook_deliveries` + `projects.access_lost_at`; `0011_project_snooze` #221; `0012_owner_requests` #219; `0013_tracker` #410 (ADR 0006 tracker core: `projects` + `provider|tracker|key_prefix|next_item_number|cutover_at|default_branch`, `labels`, `sprints`, `items`, `item_labels`, `comments`, `item_events`, `idempotency_keys`; enumerations as CHECKs, comments/events append-only and items never deleted by triggers; repos `TrackerProjectsRepo`/`LabelsRepo`/`SprintsRepo`/`ItemsRepo`/`CommentsRepo`/`ItemEventsRepo`/`IdempotencyKeysRepo` in `@worker/db`, each write one batch with its event; `LABELS_SEED` from `libs/worker/db/scripts/generate-labels-seed.py` — rerun after every `vendor` update); `0014_decisions` #434 (`asks`, `owner_decisions`, `item_requests` — the ADR's recreated `owner_requests`, named apart from 0012's live table — and the `import_map` stub, append-only by triggers incl. the `*_never_replaced` guards; `idempotency_keys` rebuilt by copy for `ask|decision|request`; repos `AsksRepo`/`OwnerDecisionsRepo`/`ItemRequestsRepo`/`InboxRepo`); `0015_decision_guards` #443 (triggers: an ask is answered, and a team decision reversed, only by a decision on the same item that names it; R7 in the schema — a web/push decision never answers an imported ask; `import_map` append-only, an identical re-insert skipped, a re-point refused; their messages never say "are append-only", which `isAppendOnlyConflict` keeps for lost races); `0016_item_approval` #452 (`items.approved_at`, set once as an item first enters a workable status, never changed); `0017_item_approval_guards` #457 (triggers: `approved_at` is a `toISOString` UTC timestamp and is set only while the status is workable); `0018_accounts` #465 (ADR 0008 T-1: `accounts`, `users`, `sessions`, `account_members`, `invites`, `installations`, `user_connections` (empty until T-4 moves `owner_connections`), `audit_events` (append-only by triggers incl. `audit_events_never_replaced`), `projects.account_id` (NOT NULL, default the owner account `OWNER_ACCOUNT_ID` of `@shared/contracts`; existence, "never changes account" and "keeps its projects" by triggers) and `projects.repo_id`; the last owner kept, `users.access_subject` written once, an unlinked installation never revived; `*_never_replaced` guards on `accounts`, `users`, `projects`, `account_members`, `installations` and `audit_events`, so REPLACE cannot bypass the UPDATE triggers and `ON CONFLICT` aborts there (writers select, then insert or update); session and invite times are CHECKed UTC timestamps; audit `details` ≤ 4096 bytes; repos `AccountsRepo`/`UsersRepo`/`InstallationsRepo`/`AuditRepo` (+ `auditEventStatement` for the action's own batch; no UPDATE/DELETE of `audit_events` in `@worker/db`, a source scan tests it) in `@worker/db`, #473; backfill: the `owner` account always, its user and owner membership only from exactly one GitHub user in `owner_connections` (fail closed; `email` stays NULL, OWNER_EMAIL is not visible to SQL), an `installations` row per project installation, `system` audit rows. No route reads them before T-2 #466); `0019_event_scrub` #462 (`item_events` rebuilt by copy for the `scrubbed` kind, its append-only update trigger now admitting exactly the scrub — `title`/`body` of a `created`/`edited` event set to `[scrubbed]`, every other column and member unchanged; `idempotency_keys` rebuilt by copy for `event`); `0020_pull_requests` #463 (ADR 0008 row 3a: `pull_requests`, a rebuildable mirror of the VCS, UNIQUE (`project_slug`, `number`), CI per `head_sha` with `ci_stale`; `PullRequestsRepo` in `@worker/db` — an upsert that keeps the later provider `updated_at`, resets CI on a moved head and writes nothing when the delivery's repository id is not `projects.repo_id`); `0021_runners` #467 (ADR 0008 row 2-A: `runners`, `runner_enrolments`, `runner_nonces`, `role_keys`, `rate_limits` — see "Runners" below; `RunnersRepo`/`RateLimitsRepo` in `@worker/db`); `0022_jobs` #467 (`jobs`, `job_events`, `team_state`, `projects.runner_policy`, `accounts.default_runner_policy` — see "Jobs and job tokens" below; `JobsRepo`/`TeamStateRepo`); `0023_role_key_guards` #492 (triggers only, see Runners); `0024_role_key_delete_guard` #522 (trigger only: a role key is never deleted); `0025_pr_link_unique` #529 (`item_events.duplicate_of`, set only by the migration on links an earlier race duplicated — a new row carrying it is refused, the append-only trigger freezes it — and the partial UNIQUE index `item_events_pr_link` over unmarked `pr-linked` rows). No number is reserved — a new
migration takes the highest number on `dev` + 1 when its PR opens and is renumbered on rebase if that number was taken,
so 0002–0004 stay unused). The answer route (#10) is `routes/answer.ts`
(`POST /api/v1/projects/:slug/issues/:number/answer`, owner-only): section re-derived from the live issue with
`@shared/owner-grammar` (a byte-for-byte port of the plugin's `backlog answer` and `commands.command_lines`, proven by
fixtures that `libs/shared/owner-grammar/fixtures/generate.py` writes from the vendored plugin — rerun it after every
`vendor` update, a spec fails until you do), owner check, then the comment on the owner's token through
`GitHubClient.postJson` (one refresh on 401, never retried after a timeout or 5xx), 60 s replay from `own_writes` (`ANSWER_REPLAY_WINDOW_MS`); a Retry later than that after the first attempt (counted from the first, however many Retries came between) first re-reads the item through `POST …/answer/lookup` (#120: same live issue read and problems, then the console's own write of exactly that answer since it was first sent, or `null` — nothing written), so `AnswerQuestion` shows the receipt instead of posting twice. The owner connection (#59, ADR 0003 decisions 3–4) is
`apps/api/src/owner/`: `ApiGitHub.ownerConnection(env, logger)` is the `OwnerTokenSource` for owner writes (refresh
under the D1 lease; an unusable row → 403 `github-owner-not-connected` with `connectUrl`), routes in
`routes/github-connection.ts` (refused for the service identity), AES-GCM helpers (`importMasterKey`,
`sealText`/`openText`) in `@worker/core`; `assertRepoOwnedBy` (409 `github-owner-mismatch`) in `@worker/github`. Locally,
`npx nx run api:fake-github` (`apps/api/fake-github`, the fake from `@worker/github/testing`) + `--var
GITHUB_FAKE_ORIGIN:http://127.0.0.1:9999` (honoured only with `ENVIRONMENT=local`) runs the flow without GitHub. To
stand in for a job's push (#1173), `POST /_fake/commit {repo, sha, files: {path: text}}` gives the fake only the files
that commit changed; the local api (`localIssueThreads`, `apps/api/src/github.ts`) lays them over the mock's
`git/trees/{sha}` and takes a blob the mock does not know from the fake, so every other file and a refused token keep
the mock's answer. Move the pull request's head with `/_fake/pulls` and bump the project's `cache_epoch` (what the push
webhook would do). The
registry (#15) is `routes/project-registry.ts` + `src/projects/`: adding validates repo format → app installed → repo
owner (the connected account's login and pinned id, through `OwnerConnectionSource` over the #59 connection) →
`project.yml` before the one D1 write; refusals are problems with a `step` extension member (`problem(c, { …,
extensions })`); `ROUTINE_TOKEN_<SLUG>` is checked for presence only. The read models (#35) are `@worker/read-models` (pure ports of the plugin's `inbox`/`brief.needs`/`metrics`, golden-tested against `fixtures/*.expected.json` written by `fixtures/golden.py` from the vendored plugin; `parseProjectConfig` = safe YAML through `yaml`, 64 KB cap, no tags or aliases) over #10's `@shared/owner-grammar` (`sectionOf`, `kindOf`, `ANSWERS`, plus `askOf`/`INBOX_ORDER`/`sectionRank` from `lib/inbox.ts`), served by `routes/project-read-models.ts` (`/projects/:slug/{inbox,questions,sprint}`) and `routes/needs-you.ts` through `read-models/project-reads.ts` (subrequest budget per endpoint documented there). `wrangler.jsonc` has `env.dev|stage|production`
with non-secret vars only; secrets (`WEBHOOK_SECRET`, `VAPID_PRIVATE_KEY`, `ROUTINE_TOKEN_*`, `OWNER_EMAIL`, and per
ADR 0003 `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY` — `GITHUB_TOKEN` is gone with
the PAT) are declared in each app's `src/env.ts` and set with `wrangler secret put`. `AUTH_MODE:local` + `ENVIRONMENT:local`
are passed only as `--var` flags by `nx serve api` and the Dockerfile — `tools/workspace-checks` fails if either
appears in an `env.*` block. Auth (#8, ADR 0001 decision 7) is one seam in `apps/api/src/auth/`, mounted once on `/api/*`
before every router: `authMiddleware` verifies `Cf-Access-Jwt-Assertion` with `jose` against
`https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs` (RS256 only; `iss`, `aud`, `exp`/`iat` required, `nbf`; owner
email or, on dev/stage with `ALLOW_SERVICE_TOKEN=true`, the service token pinned by `ACCESS_SERVICE_TOKEN_ID`) and
sets `c.get('identity')`; every failure is a 401 problem (`access-missing|unverified|forbidden|misconfigured`), and
empty or malformed Access vars fail closed. `csrfMiddleware` then requires `Sec-Fetch-Site: same-origin` (or an own
`Origin`) and JSON bodies on writes (403 `csrf`, 415). Only `ENVIRONMENT=local` + `AUTH_MODE=local` together skip
the JWT check (the api vitest config binds both so route specs run; `auth.middleware.spec.ts` uses
`src/testing/access-kit.ts` to sign tokens and stub the JWKS). Log `identity.kind` only, never the email or token
(nor a job stand-in's token or payload). `readerIdMiddleware` runs after them and puts `X-Console-Reader` on `no-store` answers
to a signed-in person; it grants nothing and is never read from a request.
Account scope (#466, ADR 0008 decision 2, T-2): before the Access check, a live `__Host-tc_session` cookie
(`auth/session.ts`: 43 base64url characters, SHA-256 looked up in `sessions`, unrevoked and unexpired; T-3 creates
them) mints `{kind: 'user', door: 'session', userId, memberships}` with the memberships read from `account_members`
per request; a cookie that is not a live session grants nothing and the request goes on to Access. The Access owner
is `{door: 'access'}` and owns the `owner` account by construction (`ACCESS_OWNER_MEMBERSHIPS`, the door — never an
email comparison), plus the memberships of the user row whose `access_subject` equals the JWT `sub` (the explicit
link of decision 3, T-3). `isOwnerIdentity` (push, the owner connection, environment, team/sprint commands, snooze,
batch answers, `POST /projects` and `GET /github/installation/repositories` — the last two judge repositories
against the environment owner's connection and list its installation, #482 review) is the Access door and the local
bypass only: those routes act on the environment-wide owner connection and devices until T-4 binds them per user,
so a session user gets 403 `owner-only` there whatever it owns. On top of it, every owner-grade write on a project
(`PATCH`/archive in the registry, answers and the batch, team pause/resume/run, sprint commands, snooze, owner
requests) calls `projectOwnerRefusal` after `findProject`: the identity must be an `owner` of the project's account
(403 `account-owner-only` for a member, and for the Access owner on an account its linked user is merely a member
of); the service identity keeps its own gates. `scopeOf(identity, env)` (`auth/scope.ts`): a user its account ids, the local bypass and the service identity
the owner account, a job its own slug, anything else nothing. `routeScopeMiddleware` (after `jobScopeMiddleware`)
answers 404 `not-found` for a path `ROUTE_SCOPES` does not list and refuses an identity whose scope cannot hold the
rule (`project` | `projects` | `account` | `own-user` | `operator` | `runner` | `public`); `route-scope.spec.ts`
walks `app.routes`, fails on an unlisted route, and proves for every `project` route that a user of another account
is answered exactly as for a slug that does not exist. `GET /api/v1/accounts/:id/{settings,members,audit}`
(`routes/accounts.ts`): owner-of-account; a non-member (the service identity included) 404 `account-not-found`, a
member 403 `account-owner-only`. `POST /api/v1/projects` creates in the caller's one owner membership (several:
`accountId` in the body, which must be one of them; else 403 `account-owner-only`), links the installation to that
account first (`InstallationsRepo.link`; another account's → 409 `installation-other-account`), records
`projects.repo_id` from `GET /repos/{repo}` and audits `project.created` (`details`: ids only); a lost race answers
409 `slug-taken` | `repo-taken` (the 0018 trigger mapped in `ProjectsRepo.create`, never a 500); `GET …/setup`
backfills `repo_id` once for rows registered before 0018; update and archive audit `project.updated` (field names)
and `project.archived`. Hooks (`routes/github.ts`): a repository delivery is routed by `repository.id`
(`findActiveByRepoId`; a row with `repo_id IS NULL` is matched by name and its registered installation once, which
records the id — after the account invariant below passed, since the id is permanent), then refused unless the
row's installation is the delivery's and `installations.findLinked` names the row's account (`ignored:
installation-mismatch`); installation events touch the linked account's rows only and match a repository by the id
the payload carries (`RepositoryMatch`: by name only for a row whose `repo_id` is still unset).
Runners (#467, ADR 0008 row 2-A, migration `0021_runners`: `runners` with `account_id`, `name`, an Ed25519 public
JWK only, `host`, `capabilities`, `hosted`, `isolation` (`container|user|actions-ephemeral|none`), `allowed_projects`,
`version`, `pinned_version`, presence and detection columns; `runner_enrolments` (code hashes, single use by trigger);
`runner_nonces` (`jti` replay); `role_keys` (empty until 2-C; migration `0023_role_key_guards` #492: identity kept,
revoked once, never replaced — also not by `INSERT OR REPLACE` on the live runner+role —, no live key for a revoked
runner, and revoking a runner revokes its live role keys by trigger; never deleted, `0024_role_key_delete_guard` #522); `rate_limits` (fixed-window D1 counters)). The runner's
door is `auth/runner-auth.ts`, taken by `authMiddleware` for every `/api/v1/runner/*` path before anything else: an
EdDSA runner JWT in `Authorization` alone mints `{kind: 'runner', runnerId, accountId, allowedProjects, isolation,
capabilities}` — signed by the enrolled key, `sub` the runner id, `aud` `team-console:<ENVIRONMENT>`
(`runnerAudienceOf`), `exp` ≤ 5 min after `iat`, `jti` consumed into `runner_nonces` (401 `runner-jwt-missing|invalid|
expired|replayed`, `runner-revoked`; 429 `rate-limited` past 120 calls per runner per minute); no Access header,
cookie or local bypass is read there (Access in front of dev/stage is the edge's perimeter, optional for customers).
A job's project calls have a path there too (#1616): `/api/v1/runner/jobs/:job/project/<rest>`, `auth/job-project-door.ts`,
mounted before the seam: a live job token plus its runner's JWT and nothing else, then the canonical
`/api/v1/projects/<the job's slug>/<rest>` through the same app, so a new project route needs nothing for it. The identity
travels by the `Request` object (`admittedJobOf`); no middleware before the seam may replace `c.req.raw`. Every answer
carries `X-Console-Door`; without it a 401 `runner-jwt-invalid` is an older console's, the one answer after which the
runner (`RunnerClient.forwardForProject`) sends the call again, once, on `/projects/…`. A 3xx but 304 never reaches the job:
it is a 502 `proxy-console-redirected`, and a job whose last project call ended so fails with `CONSOLE_BLOCKED_REASON`.
Every accepted call is a sighting (`RunnersRepo.sight`: `last_seen_*`, `seen_countries`; a call from a new
`CF-IPCountry` or a second source-address hash inside five minutes marks the runner suspect once with a `runner.suspect`
audit row — threat model C4 detection; the push follows when subscriptions are per account, T-4). `POST
/api/v1/runner/enrol` (`routes/runner.ts`, rule `enrolment`: no identity, CSRF-exempt like the bearer kinds) takes the
one-time code (`tce_` + 43 base64url characters, SHA-256 in D1, compared in constant time, 10 minutes, used once by the
0021 trigger; one 401 `enrolment-code-invalid` for malformed, unknown, expired and used; 10 attempts per source
address and 300 per environment per minute from `rate_limits`, since a WAF rule cannot apply on workers.dev) plus the
runner's public JWK, host, capabilities, backend and version — the name and `allowed_projects` are the owner's from the
code; `none` is 422 `runner-isolation-none` on production. `GET /api/v1/runner/release` names `RUNNER_RELEASE_VERSION`/
`RUNNER_MINIMUM_VERSION` (vars). Owner-of-account routes (`routes/account-runners.ts`, rule `account`): `POST
/api/v1/accounts/:id/runners/enrolment-code` (`{name, projectScope?, allowedProjects?}`, #775: `projectScope` defaults to
`all` with an empty list, `selected` takes the list; 422 `allowed-projects-invalid` for a slug that is not an active
project of this account, 422 `enrolment-code-invalid-input` for a list beside `all`), `GET …/runners` (`RunnerDto`: no
key material; `projectScope`, `servedProjects` = the active projects the claim would serve now with each one's
credential `fit`), `PATCH …/runners/:runner` (`{projectScope, allowedProjects}`, both keys exactly, same slug check;
422 `runner-scope-fixed` for a hosted or `actions-ephemeral` identity; a no-op writes and audits nothing; audit
`runner.scope-changed {from, to}`; `all → selected` cancels the live jobs outside the list in the same batch), `POST …/runners/:runner/revoke` (409 `runner-revoked` twice), `POST
…/runners/:runner/clear-suspect` (#492; 409 `runner-not-suspect` | `runner-revoked`; audit `runner.suspect-cleared`),
`RunnerListDto.pendingEnrolments` (unused, unexpired codes: `id` is the code's SHA-256, never the code) and `POST
…/runners/enrolment-codes/:enrolment/withdraw` (#492; deletes the pending row, 204; one 404 `enrolment-not-found` for
malformed, foreign, used, expired or gone; audit `enrolment-code.withdrawn`) — both writes conditional, the audit row
on `changes()` (`auditedWrite` in `audit.repo.ts`, #522: the write and its audit row as one adjacent pair, the only way to the `changes()` condition, which `enrol` uses too); another account's runner id is 404 `runner-not-found`. A runner's scope (`scopeOf`) is its projects inside its own account: `runners.project_scope` (#775, migration 0036) is `all` — every active project of the account, present and future; owner decision D3 (2026-11-17): with more than one owner a subscription-capable runner (`capabilities.accessSources` names `subscription` or declares nothing) serves under `all` only the projects whose `projects.created_by` equals its `runners.enrolled_by` — or `selected` with `allowed_projects` (`'[]'` under `all`, the 0036 CHECK). One shared SQL term, `runnerServesSql(runner, slug)` in `@worker/db` `team-config/access-source.ts`, is the only reader of `json_each(allowed_projects)`; every caller (the claim, `RUNNER_STILL_ALLOWS_SQL`, `servedProjectsOf`) ANDs it with the account equality, and `hostedRunnerAdmittedSql` stays blind to scope and list (`access-source.spec.ts` pins all three). `capabilities.accessSources` (a subset of `ACCESS_SOURCES`, sent at enrol and in the claim body `{accessSources}`, stored by `setAccessSources` for self-hosted runners only, `['api_key']` server-set for hosted and Actions identities) only narrows the claim (`p.access_source IN …`); the host's `credential-source-mismatch` stays the binding control. The runner holds itself to the scope the console answers — `GET /api/v1/runner/self` (`RunnerSelfDto`, R-SELF: the exact key set) at the loop's start and `ClaimResponse.scope` with every claim (`apps/runner/src/jobs/runner-scope.ts`) — never to the enrol-time `config.json` copy, so a change on Settings › Runners applies without a restart.
`newUlid`/`sha256Hex` live in `@worker/core`. The redactor masks `tce_` codes and the JWT; `runner.spec.ts` proves no
code, key or JWT reaches a log line.
Settings › Runners (#464, ADR 0008 row 2-E part A): `GET /api/v1/accounts` (rule `projects`: the caller's own
memberships with the role, from `membershipsOf` alone; none for the service identity) tells the console which account
to address; `RunnerListDto.release` (`runnerReleaseOf(env)`, shared with `GET /runner/release`) and
`RunnerDto.belowMinimum` (`isRunnerVersionBelow`: SemVer precedence, a non-SemVer label counts as below) flag a runner
under `RUNNER_MINIMUM_VERSION`. Console: `@console/entities/runner` (`RunnersApi` — every answer through its guard
in `@shared/contracts`, failures through `runnerFailureOf`/`runnerFailureKeyOf`; `RunnersStore`, in memory only, the
first owned account, `forbidden` for a member or no account; `RunnerCard`, `RunnerProjectsPicker`, `runnerFixture`;
`EnrolmentWatch` and `RunnerCheckWatch` (#1059 PR 3, a failure code it does not know folded into `unknown` by
`isRunnerCheckReadDto`/`runnerCheckOf`) on one `PollTimer`, whose timers are the shared `startVisiblePoll` of
`@console/shared/utils` (#1261), never a copy; the runner check's `RunnerCheckFlow`, `RunnerCheckPanel`, `CheckView`
and the machine commands (`runner-host.ts`, `runnerPlatformOf`) live here too, so the add-runner wizard's step 4b and
the runner card's «Проверить» (#1062, `offersRunnerCheck`) share them without importing each other),
`@console/features/enrol-runner` (the code lives in the dialog only; the command is `enrolCommandOf`, `null` for
anything that could carry a shell metacharacter; #582: the code rides in `TC_ENROL_CODE`, never in argv),
`@console/features/manage-runner` (allowed projects, revoke behind a danger confirm; #492: clear a suspect mark behind a confirm, withdraw a pending code from the page's pending list; #1062: `check()` opens `RunnerCheckDialog`, the check panel in a sheet that starts as it opens), `@console/features/runner-policy` (`RunnerPolicyEditor` per account or project scope; `PUT null`
returns a project to the account default; a saved account default bumps the project editor's `revision`, which
refreshes its summary and keeps unsaved edits); page `/settings/runners` in `console-pages-settings` (lazy). The e2e
stack sets `RUNNER_RELEASE_VERSION`/`RUNNER_MINIMUM_VERSION` (0.3.0/0.2.0) for `runners.e2e.ts`. The runner's own
paused/usage-limit state is not shown yet: the runner reports none until 2-B.
Runner help (#1552, UX note on the issue): when no runner takes the account's work, the console says why once per
state and session. `runnerHelpOf` (`@console/entities/runner`) picks the state in a fixed order over the machines
(not revoked, not `actions-ephemeral`; any hosted or paused one is healthy): `no-runner` → `outdated` (none on the
minimum) → `offline` → `sign-in` (online, newest `lastCheck` a `credential-*` failure) → `no-projects`; the subject is
the most recently seen of the filtered runners. The API adds `RunnerDto.lastCheck` (newest finished check,
`RunnerChecksRepo.latestFinishedOf`, one query) and `RunnerListDto.pullProjects`; `effectiveRunnerVersionOf` raises a
stored version below 0.2.0 that declares the smoke check to 0.2.0 on the runner list, `/runner/self` and the limits
read, for display and advice only, never to authorise or enforce a minimum (the runner reporting its own version is a
follow-up). The commands are pure strings in
`runner-help-commands.ts` from contract constants, release and arch checked before they enter one; every block that
runs `sudo tar` starts with the attestation and checksum (`macVerifyCommandsOf`), and a spec holds it. The shell reads
only `RunnerHelpEntry` (sidebar row above «Добавить проект», the phone top bar's first action, marked
`tcActionLate`, so its arrival moves neither the bell nor Settings; in a full bar it is in «Ещё» with a dot, #1693); the controller, dialog
and `RunnerSetupFlow` (the add-runner composition, shared with Settings › Runners) are `@console/widgets/runner-help`,
started lazily by `provideRunnerHelp()`. It opens by itself only for an owner, after a successful read, on a quiet page
(no sheet, no draft, no install card, not `/settings/runners`, `/settings/projects/:slug` or `#add-project`), and
records the state in `sessionStorage` `tc.runner-help.v1`; the entry records nothing. Sign-in opens `RunnerCheckDialog`
on the stored check (`flow.review`, starts nothing). E2e specs get `runnerHelp: 'answered'` (every state marked shown)
unless they opt into `fresh`.

Settings › Team (#688, UX spec on #630): `@console/features/team-config`, page `/settings/projects/:slug/team` in
`console-pages-settings` (its own lazy chunk, `canDeactivate` "Leave without saving?"). The form edits a complete
`TeamDraft` (`team-draft.ts`) and turns it into a document only at save (`documentOf`): one `PUT` with `If-Match`,
nothing saved on change; 422 marks the named field, 412 shows the conflict banner (keep mine on top / discard mine,
never an overwrite), 403 keeps the edits read-only. Ownership is the Worker's `TeamConfigDto.canManage`, never
decided in the client; a member sees values as text and the history, never a control or the import. History
(`HistorySheet`, a full sheet): `GET …/revisions` read whole and shown newest first, each revision a diff in words
(`revisionChangesOf`) with the raw JSON behind "Show raw"; there is no restore — "Use as draft" puts the revision's
`config` in the form (`draftOfDocument`) for an ordinary review and save; a failed list is the sheet's own error
(the partial state). Import (`ImportSheet`): `POST …/import` answers a draft that is never saved; `withImported`
puts only the rules the file names (gates, caps, sprint, language) over the form, and the notes and ignored keys are
shown as text. Authors are logins only (`updatedByName`, `createdByName`, never an email) and `reason`, author and
every diff value are interpolated, never HTML (T4). The budget callout and the waived-month line read `GET
…/team/status` `budget` (#737); "Resume this month" is `BudgetResume` in `@console/entities/team-run`, shared with
the Needs-you row (`@console/features/budget-stop`), and "Raise budget" / the Needs-you "Open limits" link
(`teamLimitsLinkOf`, `?focus=budget`) focus the budget field. Other screens link here through `teamSettingsUrlOf`
(the Runners `access-source-hosted` refusal).
Run now and the job view (#464 part B): on a console-tracker project (`isOnConsoleTracker` in `@console/entities/project`:
`cutover|console`) the board's "Run log" tile and runs section read `GET …/jobs` instead of the GitHub run log
(`SprintBoardProject.isOnConsoleTracker`; a GitHub project's board is unchanged and reads no jobs). `@console/entities/job`
(`JobsApi` — answers through `isJobDto|isJobListDto|isJobEventListDto` in `@shared/contracts`, failures through
`jobFailureOf`/`jobFailureKeyOf`, 409 `job-exists`/`tracker-not-cut-over` worded apart; `JobsStore`, provided by the
board, polls every 10 s with a job live and every 60 s otherwise, only while the page is visible, events incrementally
for held jobs; `jobsTileOf`; `JobCard`, runner text interpolated as one plain line via `withoutInvisibles`),
`@console/features/run-now` (`RunNow`: `RUN_NOW_KINDS`, the kinds the API runs from the kind alone). Runner names come
from `RunnersStore` (a member sees a short id). The team's Start/Stop (#1042, ADR 0010): `@console/entities/orchestration`
(`OrchestrationApi` over `GET|POST …/orchestration[/start|/stop]`, answers through the contract's `isOrchestrationDto`,
failures by slug in `orchestrationFailureOf`; `OrchestrationStore`, polling at the jobs cadence through the shared
`pollWhileVisible` of `@console/shared/utils`, which `JobsStore` uses too) and `@console/features/orchestration`
(`OrchestrationControls`: one button, Start or Stop by the run's state, Stop through `Sheet.confirm()`, Start held back
with its reason when `runnerAvailability` is `none`), hosted by `BoardJobs` under Run now for `canRunNow` only.
Jobs and job tokens (#467, ADR 0008 row 2-A part 3, migration `0022_jobs`: `jobs` (ULID id, `account_id` copied from the
project and kept equal by trigger, `kind` (migration 0045, #1039: a reference to the `job_kinds` lookup table, not a
CHECK — a new kind is one `INSERT`, not a rebuild), `role`, `payload` (`items`), `state` with final states kept by trigger,
`dedupe_key` unique while live, `dispatch`, `runner_id`, `token_hash`, `attempt`, lease and timing columns, the hosted
and Actions columns for H-2/2-B), `job_events` (append-only, `seq` per job, ≤ 16 KB payloads, 5000 per job),
`team_state`, `projects.runner_policy`, `accounts.default_runner_policy`). Owner routes behind the matrix (`routes/jobs.ts`):
`POST /projects/:slug/jobs` (Run now; `{kind, items?, needsLocal?, maxMinutes?, role?}`; 409 `tracker-not-cut-over` on a
GitHub project for a kind off `JOB_KINDS_BEFORE_CUTOVER` (extension `kind` and a jobs detail, #811), 409 `job-exists` while a slot job of that kind is live — no `Idempotency-Key`, the dedupe key is the
replay guard; audit `job.dispatched`), `GET …/jobs[?state=&after=&limit=]`, `GET …/jobs/:id`, `GET …/jobs/:id/events`
(reads for the owner, a member and the project's own job; every job DTO goes through `jobDtoOf` with a
`JobDtoView`, and `result.metrics`' `JOB_COST_METRIC_KEYS` reach an owner of the account alone, `canManageProject`, #1407), `GET|PUT …/runner-policy` and `GET|PUT /accounts/:id/runner-policy`
(ADR 0008 decision 12: `{mode: any}` | `{mode: pinned, runner}` | `{mode: failover, preferred, fallback, offline_after_seconds}`,
`checkRunnerPolicy`; a policy naming a runner that is not an unrevoked runner of the account is 422 `runner-policy-invalid`;
audit `runner.policy-changed`). `POST …/team/pause|resume` on a console-tracker project writes `team_state` (`TeamStateDto`,
409 `team-already-paused|team-not-paused`, audit `team.paused|resumed`; the write is conditional on the state and the
audit row on `changes()`, so of two racing requests one wins and the other is 409, #492) instead of the GitHub run log. Runner routes
(`routes/runner-jobs.ts`, rule `runner`): `POST /runner/jobs/claim` first requeues lapsed leases (`JobsRepo.requeueLapsed`:
once back to `queued` with a `notice`, the second lapse `lost` with a `failed` event and a streak count), then
`JobsRepo.claim` — one UPDATE whose subquery holds `jobs.account_id = runner.account_id`, the runner's `allowed_projects`,
no suspended account or archived project, `team_state.paused_at IS NULL`, `needs_local` vs `capabilities.local`, and the
policy (`COALESCE(projects.runner_policy, accounts.default_runner_policy)`: `any`, `pinned` to this runner, `failover`
as the preferred or as a fallback while the preferred is revoked or silent past `offline_after_seconds`) — 200
`{job, jobToken (tcj_ + 43 base64url, SHA-256 in jobs.token_hash), leaseSeconds: 300}` or 204 `Retry-After: 60` (10 within 15 min of `enrolled_at`, #1059; a declaring poll may get a check instead, see Rules); a `none`
runner is 403 `runner-isolation-none` on production; audit `job.claimed` with the country. `POST …/jobs/:id/heartbeat`
(extends the lease), `…/events` (`{events: [{level, kind, payload}]}`, ≤ 50 per batch, every string through the shared
redactor in loose mode, `started` marks the job running), `…/finish` (`{result: finished|failed, summary, metrics?, acted?}`;
the token dies; audit `job.finished`; `TeamStateRepo.recordOutcome` counts the streak and the third failure in a row
pauses the project as `system:failure-streak`, resume clears it) — another runner's job is 404 `job-not-found`, a done one
409 `job-finished`, a lapsed lease 409 `job-lease-expired`. The job identity (`auth/job-auth.ts`, R4): `Authorization:
Bearer tcj_…` only together with the claiming runner's JWT in `X-Runner-Jwt` (401 `job-runner-missing`, the runner door's
401/429, 401 `job-token-invalid`, 403 `job-runner-mismatch`, 401 `job-lease-expired`); it mints `{kind: 'job', source:
'token', role, projectSlug, jobId, items}` from the job row, valid in every environment, while the local stand-in
(`source: 'stand-in'`) stays bypass-only; its scope is the job's project (`jobScopeMiddleware` confines it to the matrix).
Revoking a runner cancels its live jobs in the revoke batch (`JobsRepo.cancelForRunnerStatements`). `runner-jobs.spec.ts`
proves the two-account claim, the allow-list, the pause, every policy mode, the lapse and streak, and that no job token
reaches a log line. Deferred from the row: the orchestrator's pause (plugin 0.12).
GitHub Actions identity (#668, #573 sub-issue 1; migration `0031_actions_dispatch`: `projects.dispatch` `pull|actions`,
`jobs.dispatched_at`, unique `jobs_actions_run` on `actions_run_id`, kept once set by trigger): `POST
/runner/oidc-exchange` (`routes/runner-oidc.ts`, rule `enrolment`) takes `{idToken, jobId, publicKey, version, host}`;
`auth/actions-oidc.ts` verifies the token with `jose` against GitHub's JWKS (`ACTIONS_OIDC_JWKS` replaces it on
ENVIRONMENT=local only, `--var` only), RS256, fixed `iss`, `aud = runnerAudienceOf(env)`, 30 s, then `repository_id`,
`ref`/`ref_type` (default branch), `workflow_ref`/`job_workflow_ref` (`team-console-runner.yml`), `event_name =
workflow_dispatch`, `environment = team-console`, `runner_environment = github-hosted`, a never-seen `run_id`; every
refusal is 401/403/409 `oidc-exchange-refused` with `extensions.claim`, the token never logged. `JobsRepo.exchangeForActions`
writes the `actions-ephemeral` runner (`actions:<run_id>`, its project only, `maxConcurrency 1`) and claims the job in
one batch, only for an `access_source = 'api_key'` project (else 403, `claim: access_source`; #687/#682), stamping
`team_config_revision` and answering `teamConfig`/`teamConfigRevision` like the pull claim; `finish` and the lease sweep revoke it (a lapsed Actions job is `lost`, never requeued), sightings never
mark it suspect, the pull claim refuses it (403 `runner-isolation-ephemeral`), no enrolment code grants it
(`ENROLMENT_ISOLATIONS`), and Settings › Runners lists it as «GitHub Actions, запуск N» only while live. Rate limits:
per address, per repository, per environment. The dispatch itself and the project toggle are #670.
`pull_requests` (#463) under the same scope: `PullRequestsRepo.upsert`/`markCiStale` write only when the write's
repository id equals the project's recorded `repo_id` (a row without one takes nothing — fail closed; the hooks
Worker backfills it from a matching delivery, the api Worker through `ensureRepoId` before a sync, 409
`repo-id-unknown` when the provider's id is another project's); `refOf` passes `repo_id` as the `RepoRef.externalId`,
so the adapter refuses a name that now points elsewhere; `?fresh=1` (and the first read of a number the console does
not hold) is the account's — a job gets 403 `fresh-role` and the rows D1 holds.

Runner (`apps/runner`, ADR 0008 row 2-B, #568–#572; operator guide `docs/runbooks/runner.md`, which owns the details):
a Node 22 CLI bundled to one dependency-free file (`bundle.spec.ts`); state in `TC_RUNNER_HOME`, 0600 under a home only
its user may write; backends `user` (macOS, sudoers rule to `bin/job-exec`), `container` (image by digest) and `none`
(fixtures). Releases come only from `.github/workflows/release-runner.yml` on an owner-only `v*` tag, every job in the
`release` environment (`release-workflow.spec.ts`). The identity a release must carry is compiled in
(`@shared/contracts` `lib/runner-release.ts`, shared with the console's install command and deploy.yml's guard;
changing it is a security change, `runner-release-identity.spec.ts`); `update` verifies with `gh attestation verify`
and switches releases by one rename of `current` (`update/install-layout.ts`, `update.spec.ts`). Each tarball ships a
pinned, signature-checked Node.js (`apps/runner/node/`, `tools/release/node-runtime.mjs`, #634 PR 5): the
LaunchDaemon and the launcher as root run only that root-owned `<prefix>/node`. deploy.yml refuses a
`RUNNER_RELEASE_SHA256SUMS` that is not the attested `SHA256SUMS` of `RUNNER_RELEASE_VERSION`, and a
`RUNNER_RELEASE_IMAGE_DIGEST` whose image attestation is not that release's (`tools/deploy-guard/check-runner-release.js`).
The Linux one command (#634 PR 7, `@shared/contracts` `lib/runner-linux.ts`, `runner-install-command.ts`) runs the image
by that digest as `tcrunner` under rootless podman, with hardened systemd units and no `docker.sock`; `TC_ENROLMENT`
carries the intent id only. No agent pushes a `v*` tag or runs that workflow.

Commands: `npx nx serve api` (builds the console, applies migrations, `wrangler dev` on :8787), `npx nx run
api:migrate` (fresh local D1), `npx nx build api` (`tsc --noEmit` + `wrangler deploy --dry-run`), `docker build -t
team-console . && docker run --rm -p 127.0.0.1:8787:8787 team-console` (the e2e target: same bundle, local D1, `:8787`).
`npx nx serve hooks` (:8788, depends on `api:migrate`) runs against the *same* local D1 as `nx serve api`: both
targets' `wrangler dev`/`migrate` commands pass `--persist-to .wrangler/state`, a workspace-root directory shared by
both apps instead of wrangler's per-app default (`apps/<app>/.wrangler`) — so a row the api Worker writes locally is
immediately visible to the hooks Worker (#50; needed by #12). Deploys are unaffected: `--persist-to` is a local
wrangler dev/CLI flag, never a `wrangler.jsonc` setting.

E2e (#14): `npx nx e2e console-e2e` (builds first; browsers once with `npx playwright install chromium webkit`).
Projects `iphone` (Chromium, 390 px), `desktop` (1440 px), `iphone-webkit` (the demo path only). Each Playwright
worker starts its own stack in `apps/console-e2e/src/stack/local-stack.ts` — the fake GitHub plus what the Docker image
runs (the `dist/apps/api/main.js` bundle with `apps/api/wrangler.jsonc --env dev`, fresh local D1, mock mode) wired to
it — and specs call `stack.reset()` / `seed()` for a fresh database. One deliberate divergence from the image's command
(#957): every stack server runs on Miniflare directly (`stack/serve-worker.mts`, Node type stripping; wrangler's own
Miniflare, its bindings, D1, assets and vars read from the wrangler config by `unstable_getMiniflareWorkerOptions`; the
fakes bundled by `wrangler deploy --dry-run`), not through `wrangler dev`, whose ProxyWorker answered a non-GET request
on a keep-alive connection closed at 5 s idle with a 500 «Error: Network connection lost.» the Worker never saw — browser
requests included (#947). Logs in `tmp/console-e2e/worker-<workerIndex>/` (one directory per Playwright worker process,
cleared once per run; each server lifetime is appended between `===` marker lines, and a test fails with the reason when
a stack server crashed or exited while it ran, #230). workerd itself still closes an idle keep-alive connection at 5 s,
and Node's clients (not browsers) do not resend a request written to such a socket (`socket hang up`/`ECONNRESET`), so
`apiClient`, the `request` fixture and the fake GitHub's `/_fake/*` helpers (`fetchResendingIdleResets`) resend it once
after 250 ms (`support/idle-reset.ts`): the Worker never read it. Ports (#982, `stack/stack-ports.ts`): a run owns the
100 ports from its base, 18700 unless `E2E_PORT_BASE=<base>` names another (a multiple of 100 from 1100 to 65400,
anything else throws), so runs with different bases never share a port; inside it each worker slot owns ten (api, fake
GitHub, api inspector, fake GitHub inspector, fake push, fake push inspector at offsets 0–5, four spare). Such a run
also keeps its own state, logs and Playwright output (`tmp/console-e2e-<base>/`, `test-output-<base>`), so runs side by
side in one checkout do not clear each other's. The stack's processes get an allowlisted environment
(`stack/stack-env.ts`), never the host's, and a throwaway `HOME` (`tmp/console-e2e[-<base>]/home`, mode 0700, cleared at
the start of each run, #997) instead of the developer's, so nothing they run reads or writes the real one. A server
stops by itself when the worker that started it is gone
(`stack/orphan-watch.mts`), and the next start stops whatever a killed run still left on its ports
(`stack/stale-servers.ts`). Each server leaves a record there (`tmp/console-e2e[-<base>]/servers/<port>.json`, mode
0600 in a directory of mode 0700, #1006, #1013) with its pid, a random token from its command line and `startedAt`,
the moment the system started it: a live process is taken for that server, and its group killed, only when all
three still fit, so a process that took the pid later is left alone. A group with a member the process table
could not be read for is left alone as well (`stack/process-group.ts`), and the home and the records are only ever
made in real directories of this user, never behind a symbolic link (`stack/private-directory.ts`).
Several owners (#793 slice 6, `support/session-owners.ts`): `seedSessionOwners` writes owner users and live sessions
into the fresh database before the api starts (`stack.reset({sql})`, no route creates them before T-3), and under the
local bypass a live session cookie is its user (`auth.middleware.ts`), so `ownerApiClient`/`signIn` act as that owner
while a request without it stays the bypass owner. `runCron(stack, at)` runs the api's Cron as if fired at `at`
(Miniflare's `/cdn-cgi/local/scheduled`), e.g. the notice digest of a closed hour.
Specs live in `src/*.e2e.ts`, find
controls through `ru()` (the ru.json copy) and `data-testid`, wait on conditions only, and fail on any request off the
app origin, any uncaught page error and any serious/critical axe violation (`expectAccessible`). `BASE_URL` (+
`CF_ACCESS_CLIENT_ID/SECRET` for stage) runs the suite against a running target; specs that reset data or need the
fake GitHub skip themselves there, `smoke.e2e.ts` is the read-only part. The Access token (#142,
`support/access-headers.ts`) reaches the target's origin only — never `extraHTTPHeaders`: a context route fetches each
target request itself with no redirect followed, and the `request` fixture adds it per call (`page.request` carries
none, so a spec for such a target uses `request`); with the token set the run keeps no trace and no HTML report, and
`tools/workspace-checks` fails on any workflow job with the token or a `BASE_URL` that uploads an artifact.
Worker tests run in workerd through `@cloudflare/vitest-plugin` (the renamed, no longer updated
`@cloudflare/vitest-pool-workers`; `SELF.fetch`, an isolated in-memory D1 migrated in `src/test-setup.ts`);
`apps/api/test-assets` stands in for the Angular build. `wrangler`, `@cloudflare/vitest-plugin` and every
`wranglerVersion` in `.github/workflows/` move together: one wrangler and one
miniflare/workerd for dev, Docker, the e2e stack, the Worker tests and the deploy (#264). Today wrangler 4.172.0 with
`@cloudflare/vitest-plugin` 1.11.0, the release built on it (the first line whose miniflare ships a patched `ws`,
#1130; wrangler 4.130.0 or later is required, where a dropped dev-proxy connection no longer kills the dev server,
#230). A bump takes the plugin release whose miniflare equals the new wrangler's (from 1.9.0 the plugin ships no
wrangler of its own); `tools/workspace-checks` `wrangler-alignment.spec.ts` fails on a second wrangler, miniflare or
workerd in the lockfile and on a workflow pin that differs from the root devDependency. `compatibility_date` changes
runtime behaviour and is raised on its own, never as a side effect of a bump. `miniflare` is hoisted to the root
`node_modules` (`tsconfig.base.json` maps the import there); the Docker runtime tree is pruned with
`--legacy-peer-deps` so wrangler's optional `vitest` peer stays out of the image.
