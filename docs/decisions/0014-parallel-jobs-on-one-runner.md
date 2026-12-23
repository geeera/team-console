# 0014 — Parallel jobs on one runner (3–4 jobs at once on the owner's Mac)

Status: proposed (owner request on #1554, 2026-12-23: 3–4 team jobs at the same time on the Mac, chat and parallel
tasks together; a team decision under `reference/decision-policy.md`. Design only, reviewed by SECURITY together
with the threat model update the security agent writes next). Date: 2026-12-23. Amends [ADR 0006](0006-console-source-of-truth.md)
"Runner and job queue" (`max_concurrency = 1` on the `user` backend), the one-slot reasoning in the context of
[ADR 0010](0010-console-driven-orchestration.md) decision 1 and [ADR 0011](0011-pm-chat.md) decision 2, and the
#1326 amendment of [ADR 0008](0008-multi-tenant-console.md) (the limit policy gains a priority band and a forecast).
Threat model rows touched (updated by the security agent, not here): C3 "a job on a concurrent slot reads another
job's token", C4, "Dedicated macOS user for jobs", RR6, RR10, RR11. Companion: [ADR 0015](0015-outbound-network-limits-for-jobs.md).

Marks: **Verified** = read in code on `dev` `2120fd31` (file:line) or shown by a command or experiment on the owner's
Mac on 2026-12-23 (throwaway, in a scratch directory, the installed runner untouched); **Documented (source)** = a
vendor page or man page read that day; **Assumed** = not checked, with how and in which slice.

## Context

The runner takes one job at a time: `enrol` declares `capabilities.maxConcurrency: 1` (**Verified**
`apps/runner/src/cli/enrol.ts:208-210`), the loop claims, awaits the job, repeats (**Verified**
`apps/runner/src/jobs/loop.ts:154-250`), and the `user` backend assumes one job user: before and after every job it
runs `pkill -9 -u _tcjob` and refuses to start while any `_tcjob` process remains (**Verified**
`apps/runner/src/backends/user.ts:195-218`, `apps/runner/bin/job-exec:21`). The threat model says why:
"Concurrency above 1 needs a uid per slot or L4" (**Verified** `docs/security/309-threat-model.md:134, 406`).

The Mac: macOS 26.3, 10 cores, 32 GiB, ~264 GB free (**Verified** `sw_vers`, `sysctl hw.ncpu hw.memsize`).

Reused as it is on the server: the claim counts a runner's live jobs against `MIN(capabilities.maxConcurrency,
policy cap)` (**Verified** `libs/worker/db/src/lib/team-config/claim-admission.ts:57-61`), a role's `max_parallel`
(lines 17-48; bound 1..5, **Verified** `libs/shared/contracts/src/lib/team-config.ts:99-100`), the account's
entitled concurrency (`free` 1, `team` 3, override `entitlements.max_concurrency` 0..32 — **Verified**
`libs/shared/contracts/src/lib/account.ts:189-190, 239, 312`), the #1326 limit policy from the runner's own usage
readings (`DEFAULT_LIMIT_POLICY`: 4 sessions under 50 %, 2 under 75 %, 1 under 90 %, 0 above — **Verified**
`libs/shared/contracts/src/lib/runner-limits.ts:230-236`), and the order `priority DESC, created_at` (**Verified**
`libs/worker/db/src/lib/jobs/jobs.repo.ts:858`). `chat` is the one kind with priority 2 (**Verified**
`libs/shared/contracts/src/lib/chat.ts:118-119`; every other enqueue passes 1: `apps/api/src/routes/jobs.ts:282`,
`jobs/orchestration-start.ts:55`, `routes/pull-requests.ts:363`, `routes/design-revisions.ts:427`). The claim already
joins the project's team config (`LEFT JOIN team_configs tc`, **Verified** `jobs.repo.ts:839`).

## Decisions

### 1. Isolation: one macOS user and group per slot, a shared read group

**Verified** by experiment: a process reads the environment of another process **of the same uid** (`ps -E`,
`KERN_PROCARGS2`), can signal it and can read its 0700 directory; across uids `KERN_PROCARGS2` fails with EINVAL.
So "chat beside a dev job on the one `_tcjob` uid" hands the chat job's `TC_JOB_TOKEN` and the subscription token
to the repository code the dev job runs. That configuration is never offered.

| Option | Isolation between live jobs | Cost for a customer | Credential kinds (`CREDENTIAL_BACKENDS`, **Verified** `apps/runner/src/env/credential.ts:36-40`) |
| ------ | --------------------------- | ------------------- | ------------------------------------------------------------------------------------------------ |
| A. All slots as `_tcjob` | none (above) | — | `setup-token`, `api-key` |
| **B. One uid + group per slot** | kernel: env, signals and files closed across slots; shared: loopback TCP, the resolver, the one runner process | the existing `sudo … install --yes`, no new software | `setup-token`, `api-key` |
| C. Containers (Docker Desktop, OrbStack, Apple `container`) | kernel plus network namespaces (loopback closed too), real memory and pid limits (**Verified** `apps/runner/src/backends/container.ts:139-142`) | a second product: OrbStack is free for personal use only (**Documented** docs.orbstack.dev/licensing); Docker Desktop is paid above 250 staff / $10M (**Documented** docs.docker.com); Apple `container` needs Apple silicon and macOS 26 and is **not installed** here (**Verified** `which container`); a daemon must be up when the LaunchDaemon starts (OrbStack's was not); Linux toolchain, no macOS-only work | `api-key`, `claude-config-dir` (a `setup-token` is refused) |
| D. Seatbelt on one uid | **Verified**: file denies work, `(deny signal)` works, but no tried profile hides another process's environment without a flat `(deny sysctl-read)` that stops Node; `sandbox-exec` is deprecated (**Documented** man page) and a nested one fails (exit 71), so it collides with Claude Code's own sandbox | settings only | as A |
| E. Several enrolled runners on one Mac | as B per runner | N enrolments, credentials, mirrors, cards, updates | as B |
| F. A throwaway uid per job | as B | root (`dscl`) in the job path at every launch | as B |

**Recommendation: B.** C stays the later L4 for the Mac and the path for Linux (owner question 5).

**Design of B.**

- *Names.* `_tcjob` stays slot 1 (an installed Mac is not rebuilt); slots 2..N are users `_tcjob2`…`_tcjobN`, each
  with its own primary group of the same name; a new group `_tcjobs` holds every slot user and `_tcrunner`. Ids from
  the installer's range 400–499 (**Verified** `apps/runner/src/install/install.ts:104, 372-382`); hidden, shell
  `/usr/bin/false`, home `/var/empty`, no password (**Verified** lines 339-353, 397-402).
- *How many slot users.* **Proposal: five**, created once at install (`RUNNER_SLOTS_MAX = 5`). The engineering reason:
  a user needs root, so creating all the slots a project can ever use (`maxParallel.max` is 5) at the one admin step
  means the console setting (section 6) never needs an admin again; a user that is never used costs a `dscl` record
  and nothing else. The owner asked for 3–4 jobs; the number of *used* slots is the setting, default 1. Owner
  question 4 asks whether five users is acceptable or four is preferred.
- *Groups and modes.* `_tcrunner`'s primary group becomes `_tcjobs` (LaunchDaemon `GroupName`, **Verified**
  `apps/runner/src/install/templates.ts:120-126`), so with umask 027 the mirror it fetches and the plugin it
  extracts are readable by every slot and nobody else: home `_tcrunner:_tcjobs 0710`; `work/`, `plugin/`, `jobs/`
  `0750`. A slot user has primary group `_tcjobN` and supplementary `_tcjobs`. Each `jobs/<id>` is
  `_tcrunner:_tcjobN 1770`, its `sock/` `_tcrunner:_tcjobN 0750`, the socket 0660: slot 2 cannot enter slot 3's
  root. A shared *primary* group would have let every slot into every sticky group-writable root; this is what the
  per-slot group avoids.
- *chown without root.* A non-root owner can `chgrp` only to a group it belongs to (**Verified**: `chgrp admin f1`
  succeeds, `chgrp _www f1` → "you are not a member of group _www"). So `_tcrunner` is a supplementary member of
  the five slot groups and `_tcjobs`: 7 groups under `kern.ngroups` 16 (**Verified**). Letting the slot user create
  its own root would make it the owner of a sticky directory and able to delete `sock/`; rejected.
- *Does launchd hand the daemon its supplementary groups?* `launchd.plist` documents `UserName`, `GroupName` and
  `InitGroups` (**Documented** `man launchd.plist`); one forum report disputes the vector under some settings.
  **Assumed** (slice S1b): `process.getgroups()` in the daemon holds the six job gids. `preflight` checks it at start
  and refuses to claim otherwise, naming the fix (`install --yes`, then `bootout`/`bootstrap`).
- *sudoers.* Today `_tcrunner ALL=(_tcjob) NOPASSWD: <prefix>/bin/job-exec` (**Verified** `templates.ts:65-74`).
  It becomes one rule with an explicit Runas list, `_tcrunner ALL=(_tcjob, _tcjob2, _tcjob3, _tcjob4, _tcjob5)
  NOPASSWD: /usr/local/lib/team-console-runner/bin/job-exec`, `Defaults:_tcrunner !use_pty, !lecture` kept,
  `visudo -c` before the write kept (**Verified** `install.ts:434-437`). `%group` is legal there (**Documented**
  `man sudoers`) but moves the authority to `dseditgroup`; rejected.
- *job-exec's own check.* It already refuses uid 0 (**Verified** `apps/runner/src/backends/job-exec.ts:96-98`).
  It additionally refuses to run unless `id -un` is one of the five fixed names compiled into the release
  (`_tcjob`, `_tcjob2`…`_tcjob5`); `job-exec` is root-owned under the root-owned prefix, so the list cannot be edited
  by `_tcrunner`, and it reads nothing from the runner's home (which, at 0710 with `config.json` 0600, it could not).
- *Reap, sweep, preflight per slot.* `job-exec reap` is `pkill -9 -u "$uid"` of the user it runs as and `sweep`
  removes that user's files from `/tmp`, `/private/var/tmp`, `/Users/Shared`, `/dev/shm` and its `/var/folders`
  directories (**Verified** `bin/job-exec:21-31`): both act on one uid, so run as `_tcjobN` they act on slot N.
  `UserBackend` becomes `SlotBackend(slot)`: `preflight(slot)` reaps slot N, requires no `_tcjobN` process, sweeps,
  and wipes only the `jobs/<id>` roots whose gid is slot N's (the group is the slot marker). *Start-up recovery* runs
  it for every installed slot before the first claim: sudo's children outlive the runner process, and launchd
  restarts it within 30 s (**Verified** `templates.ts:108-110`).
- *A failing slot quarantines itself.* A `BackendError` from slot N marks it `quarantined` in memory; the loop stops
  polling for it, others go on, the next start-up recovery retries it, and the claim body reports `slots:
  {installed, healthy}` so the card says «4 из 5 слотов». Today a preflight throw ends the whole loop (**Verified**
  `loop.ts:180` is not caught).
- */tmp and /var/folders.* `/private/tmp` is `root:wheel 1777` (**Verified** `ls -ld`) and on BSD a new file takes
  the directory's group, so a job's file there is `_tcjobN:wheel` with umask 027 (**Verified** `bin/job-exec:10`)
  → mode 640: readable by its owner and by `wheel` (root), not by another slot. Only a job that explicitly widens a
  mode exposes a file until its sweep — RR10's class, now between live jobs. `TMPDIR` is the job's own `tmp/`
  (**Verified** `apps/runner/src/env/env-builder.ts:93`); `/var/folders` per-user directories are 0700 per uid.
- *Loopback TCP is shared.* Slot 2 can connect to a dev server slot 3 started on `127.0.0.1:3000` and two jobs may
  pick one port. No credential travels over loopback: the console is a Unix socket in the per-slot `sock/`
  (**Verified** `apps/runner/src/proxy/socket-server.ts:13-21`, `env-builder.ts:88-91`). pf cannot close it: a pf
  `user` rule knows the sender's uid, never the listener's (**Documented** `man pf.conf`). Residual (Low–Medium:
  a job steering another job's local test run) until L4; port collisions are flakiness, met by a per-job port base
  as the e2e stack does (`E2E_PORT_BASE`).
- *The shared subscription token.* Every slot gets the same `CLAUDE_CODE_OAUTH_TOKEN` (**Verified**
  `credential.ts:77-80, 95-99`); RR11 already says any job reads it while it runs. N slots multiply the holders, not
  what one holder can do. Limits are shared across the account (**Documented** support.claude.com).
- *Role keys and the key agent.* Keys stay in `_tcrunner`'s store (`keys/role-<role>.key` 0600, **Verified**
  `apps/runner/src/config/role-key.ts:20-27`); a review job signs only with the key on its own registry entry
  (**Verified** `apps/runner/src/proxy/job-registry.ts:55-70`). New: `RoleKeyring.keyFor` races when two review
  jobs of one role start together (both `load()` null, both `create()`, the second meets `role-key-exists` →
  `role-key-mismatch`; **Verified** `apps/runner/src/jobs/role-keyring.ts:61-81, 99-109`) → one in-process lock per role.
- *The runner process is the shared thing.* One `_tcrunner` process holds N token digests (**Verified**
  `job-registry.ts:41-50`), N sockets, N heartbeats; a job reaches it only through its own socket. If it dies,
  launchd restarts it and start-up recovery reaps every slot; the jobs end `lost` after their lease — today's
  behaviour times N.

### 2. Every one-job-at-a-time assumption and what it becomes

| Where (**Verified**) | Assumes | Becomes |
| -------------------- | ------- | ------- |
| `loop.ts:154-250` `runLoop` | claim → awaited `runJob` → next | a slot table; `runJob` starts into a free healthy slot without `await`; the loop polls again at once while a slot is free |
| `loop.ts:180` `preflight()` per claim | one job user | `preflight(slot)` for the slot about to be filled; start-up recovery for all once |
| `loop.ts:177-179` `beforeClaim` (auto-update) | idle before a claim | only with zero live jobs; a found update sets `draining` (no claims, exit after the last job) |
| `loop.ts:199-214` `runCheck`, T14 "never beside a job" | one slot | a check only with zero live jobs, holding the loop for its ≤ 30 s (`run-check.ts:69`) |
| `loop.ts:82-93` `stateAfter`, `limitStreak`; `loop.ts:235-237` `announcePause` | one report per turn | section 4: one pause per limit event; later reports inside it change nothing |
| `run-job.ts:343` `syncMirror`; `workspace.ts:98-117` | one fetch per mirror at a time | one lock per project slug around `syncMirror` + `cloneForJob`; a second job of the project waits for the fetch in flight (two `git fetch --prune` + `symbolic-ref HEAD` on one bare mirror race on `packed-refs.lock` and `HEAD`) |
| `run-job.ts:346`, `workspace.ts:216-246` `vendorPlugin` (`removeTree` at 235) | re-extracts `plugin/<tree>` per job | would delete a running job's plugin → extracted **per job** into `plugin/<jobId>/<tree>` (0555, `_tcrunner:_tcjobs`), removed at that job's cleanup |
| `run-job.ts:347`, `managed-settings.ts:44-64` one `<home>/managed-settings.json` per job (per-role `effortLevel`) | one job | a later job overwrites it and a session restart of the earlier job re-reads the wrong one → `jobs/<id>/managed-settings.json`, `_tcrunner` 0444 inside the sticky root; `assertManagedSettings` keeps checking the root-owned system copy |
| `user.ts:31, 109-121` `JOB_USER`, `jobGid()`; `195-218` preflight; `220-238` prepare; `267-288` kill/settle/cleanup | one user and gid | a `Slot {user, uid, gid}` per instance; per-slot reap/wipe; chown `_tcrunner:_tcjobN`; `mkdir` as `_tcjobN` |
| `templates.ts:65-74, 120-126`; `install.ts:385-419` | one Runas, `GroupName _tcjob`, one group, two users | the Runas list; `GroupName _tcjobs`; five users and groups, memberships, regrouped `work/`/`plugin/`/`jobs/` (through directory handles, #598) |
| `budget/state.ts` `state.json` | one pause | unchanged: the pause is the runner's |
| `run-check.ts:267-268` | the one user | the check runs in slot 1 after its own preflight |
| `run-job.ts:204-205`, `cli.ts:63, 536` shutdown | one job gets `runner-shutdown` | every live job's `stop('runner-shutdown')`; start-up recovery reaps what stayed |
| `role-keyring.ts:61-81` | one review job | the per-role lock |
| `event-queue.ts`, heartbeat `run-job.ts:237-239`, `JobLimits` `run-job.ts:209`, `socket-server.ts` | — | already per job; the socket path stays under `SOCKET_PATH_MAX_BYTES` |
| `enrol.ts:208-210` `maxConcurrency: 1` | fixed at enrol | declared on every claim body (section 6) |
| `backends/none.ts` (fixtures, e2e) | the runner's own uid | stays at one slot (two would be option A); a test-only two-slot `none` under `ENVIRONMENT=local` is decided in S1a if e2e needs it |

### 3. Claims: N slots, a reserve judged in the claim, priority 2 for urgent work

- *Poll loop.* The runner polls when it has a free healthy slot and no pause; on a claim it starts the job and polls
  again at once; on 204 it sleeps `Retry-After` (**Verified** `loop.ts:192-197`). Leases (300 s, **Verified**
  `job.ts:122`) and heartbeats (60 s, `run-job.ts:132`) stay per job.
- *Priority alone is not enough.* With four long dev jobs on four slots a chat waits until one ends. And the binding
  cap is often below the slot count (plan 3 with 4 slots, a limits cap of 2), so a reserve decided on *free slots* in
  the runner would leave the reserved slot idle while normal jobs fill the cap. **Decision: the reserve is judged
  inside the claim.** `held` is the runner's live jobs, `inflight` the account's; both count jobs of every priority:

  | Candidate | Admitted while |
  | --------- | -------------- |
  | normal, `priority < 2` | `held < sessions` (the limits band of section 4), `held + 1 < declared`, `inflight + 1 < entitlement` |
  | `priority ≥ 2` | `held < MIN(declared, prioritySessions)`, `inflight < entitlement` |

  Where `declared` or `entitlement` is 1, the `+ 1` falls away: it reserves nothing (a runner that does only priority
  work is worse), so chat waits for at most one job, as today. The limits band carries its own reserve
  (`prioritySessions` above `sessions`), so the `+ 1` never applies to it a second time. A role's `max_parallel`
  reserves nothing either: a role set to 2 runs 2. **What the owner sees:** 4 slots run three normal jobs and keep one
  place for chat or an urgent fix; four normal jobs need 5 slots and an entitlement of 5. Several runners on one
  account: each keeps one of its own places and the account keeps one of its entitled places; with entitlement 3 and
  two runners, normal work runs on two places in total. It is one SQL term beside `needs_local` and
  `runnerCapAdmittedSql` (`reserveAdmittedSql(alias)`), judged inside the UPDATE (**Verified** shape
  `jobs.repo.ts:845-857`). The rule "never touch the claim for orchestration" protects the one-orchestrator dedupe
  and the wake logic, both untouched. The claim body does **not** carry a `minPriority`: the runner decides nothing
  about priority.
- *How an urgent fix gets priority 2.* Only an enqueue sets `jobs.priority`, and only the owner's `POST
  …/projects/:slug/jobs` (Run now) accepts `urgent: true` → priority 2 (the Run-now sheet's «Срочно» switch, owner
  only, audited `job.dispatched {priority}`). `chat` keeps its constant. The children route and every job-reachable
  route enqueue at 1 and never take a priority from a body; there is no route that changes a stored priority, so a
  job cannot raise itself or a sibling. A member's Run now has no switch (the route is owner-only anyway).
- *Steps and review rounds.* A step never waits for a child (**Verified** ADR 0010 decision 1); reviews are
  top-level jobs enqueued before the step ends (`routes/pull-requests.ts:360-374`). No parent waits on children, so
  N slots cannot deadlock.
- *Never the same files or branch.* Holds: a clone per job (`cloneForJob` into `jobs/<id>/clone`, **Verified**
  `run-job.ts:311, 344`); one live `task` per item (`<slug>:task:<item>`); one orchestrator-class job per project
  (`<slug>:orchestrator`, **Verified** `routes/jobs.ts:185-190`); reviews read-only; held items judged by the
  matrix. Missing: the branch name `feature/<n>-…` is a plugin convention, so two tasks on different items may touch
  the same files — a merge conflict, not corruption; and the Stage A shared push credential (ADR 0010 residual).
- *Requeue after a lost lease.* `requeueLapsed` requeues once, then `lost` (**Verified** `jobs.repo.ts:750-792`).
  The old attempt may still run on the Mac until its next beat is refused (`lease-lost`, **Verified**
  `run-job.ts:146-153, 218-220`). New: a claim that hands this runner a job id it still holds in `JobRegistry` first
  kills and cleans that slot, then launches attempt 2. Across two runners the heartbeat refusal stays the bound.

### 4. Subscription limits: pause once, a priority band, a forecast

Existing: the runner pauses after a limit (**Verified** `loop.ts:82-93`), mirrors it so the claim skips it
(`paused_until`, `jobs.repo.ts:851`); the #1326 policy lowers the cap from readings (`capsOf` → `runnerCap`,
**Verified** `apps/api/src/routes/runner-jobs.ts:291-305`); readings are numbers and enums from the CLI's
`rate_limit_event`, deduplicated in the INSERT (**Verified** `runner-limits.repo.ts:115-125`).

- *Pause per runner, once.* The window is the account's: on the first `limit` report from any slot the runner pauses
  claiming at once and mirrors it; running jobs are not killed (their requests fail anyway; a kill loses a finished
  push). `limitStreak` grows once per pause, not per job inside it (four jobs would otherwise jump the back-off to
  60 min, `BACKOFF_MINUTES`, **Verified** `budget/detect.ts:41`). Several jobs' heartbeat readings are observations
  of one quantity; latest wins; no change.
- *A priority band from the same policy.* Each tier gets two numbers: `sessions` (normal work) and
  `prioritySessions ≥ sessions` (all work, i.e. what priority ≥ 2 may still use). Proposed default:

  | window used | normal (`sessions`) | priority ≥ 2 (`prioritySessions`) |
  | ----------- | ------------------- | --------------------------------- |
  | < 50 % | 4 | 4 |
  | 50–75 % | 2 | 3 |
  | 75–90 % | 0 | 1 |
  | ≥ 90 % | 0 | 0 — the owner's own reserve, «Резерв для меня» |

  Worked example, 4 used slots, plan override 4: at 30 % three normal jobs and a fourth place for chat or an urgent
  fix; at 60 % two normal jobs and a third place for priority work; at 80 % no normal work starts, running normal jobs
  finish, and chat starts once fewer than one job is live; at 92 % nothing starts. A stored policy without
  `prioritySessions` reads it as equal to `sessions`, so nobody's policy changes until they save it. With plan 3 the plan
  binds first at 30 %. The server computes two caps per runner in `capsOf` and the claim picks by the candidate's
  priority; the Limits page shows both columns. One policy, one place.
- *Forecast.* Data that exists: `runner_limit_readings` (window, status, rounded
  utilization, `resets_at`, `observed_at`, 8 days); `jobs.result.metrics` (`total_cost_usd`, `contextTokensMax`,
  `sessions`, `restarts`… **Verified** `watch/session-loop.ts:176-201`); `jobs.role`, `kind`, timings, the model by
  revision. No per-job token count or percentage exists; `tier:` is a tracker label (**Assumed** joinable via
  `payload.items`; S4 decides whether it adds to role×model). Estimate: per account a conversion `k` = window
  percentage points per dollar, from intervals between two readings of one window with a rising percentage,
  Δpercent over the summed cost of **all** jobs live in the interval (overlap is not attributed to one job; the
  owner's own use inflates `k`, which errs safe); per role×model the median cost and duration of finished jobs (30
  days, ≥ 5 samples). Projected = measured + Σ live jobs' remaining (median cost × max(0, 1 − elapsed/median
  duration) × k) + the candidate's (median cost × k); the tier lookup uses the projection. Enforced in `capsOf`, so
  the claim's `MIN` can only lower. Floors: the forecast never takes a cap below 1 while the *measured* percent is
  under the tier that gives 1; only the measured percent or `rejected` reaches 0. Missing data (no `k`, no samples,
  stale readings, API-key sign-in) → forecast 0, today's behaviour. Error sources shown on the Limits page: cold
  start, 1-point rounding (short intervals skipped), the owner's own use, Opus vs Sonnet dollars (±2×, bounded by the
  floors). Owner switch `forecast: false`; the measured tiers are never switchable.
- *Lowering and raising.* Recomputed at every claim from readings and `resets_at`; nothing stored.

### 5. CPU, memory, disk, power

- macOS cannot cap a process's memory: `ulimit -v` fails (**Verified** "setrlimit failed: invalid argument"); no
  cgroups, no APFS user quotas. It can: `taskpolicy -c utility` / `-b` to keep the owner's own work responsive
  (**Documented** `man taskpolicy`; **Assumed** it preserves env and signals, S5 spec on `none`); `ulimit -u 512`
  per slot uid in `job-exec` (a fork bomb bounded to one slot — a gain of per-slot uids); `maxMinutes` (unchanged).
  Real memory and pid limits exist on `container` only (**Verified** `container.ts:139-142`).
- Admission in the runner before a poll: no claim under memory pressure (**Assumed** `memory_pressure` or
  `kern.memorystatus_level` readable without root, S5) or under `RUNNER_MIN_FREE_DISK_GB` (10) on the home volume;
  numbers reach the console only as a `heldLocally` count for the card. S5 samples RSS per job (`metrics.peakRssMb`).
- Disk: a clone with `node_modules` ~1–2 GB (**Assumed**, S5 measures), five slots ~10 GB plus one mirror per
  project, wiped at cleanup. No shared cache between slots (a writable shared directory is a channel); a per-slot
  persistent cache is owner question 6.
- Sleep: a LaunchDaemon runs while awake; asleep, leases lapse after 5 min and the old processes get 409 on wake.
  The runner holds `caffeinate -i` while a job is live (**Assumed** `/usr/bin/caffeinate`, S5), which stops idle
  sleep, not a closed lid. Restart: `KeepAlive` plus start-up recovery. Battery: one slot, nothing under 20 %
  (**Assumed** `pmset -g batt` parsing; owner question 3).

### 6. The console setting and the upgrade

- *Storage.* `runners.slots_wanted` (1..5, default 1; one migration), written only by `RunnersRepo.setSlotsWanted`
  through `PUT /api/v1/accounts/:id/runners/:runner/slots {slots}` — owner of the account (the scope `PATCH` keeps
  its exact two keys, **Verified** `routes/account-runners.ts:523-530`); member 403 `account-owner-only`; 422
  `runner-slots-invalid` for a hosted, Actions or `none` identity or out of bounds; a no-op writes and audits
  nothing; audit `runner.slots-changed {from, to}`.
- *To the runner.* `RunnerSelfDto.slots.wanted` and the claim answer (the #775 pattern, no restart; **Verified**
  `loop.ts:216-218`). The runner declares on every claim body `maxConcurrency = min(wanted, installed, healthy)` and
  `slots: {installed, healthy}`; the server stores the declaration before the claim reads it, as `setAccessSources`
  (**Verified** `runner-jobs.ts:239-256`). `capabilities.maxConcurrency` stays the claim's cap term; `slots_wanted`
  is the owner's wish. Effective: `MIN(declared, policy cap)`, then role `max_parallel`, then entitlement, then
  section 3's reserve.
- *Bounds.* `RUNNER_SLOTS_MAX = 5`; `RUNNER_MAX_CONCURRENCY_MAX` stays 32 for other backends (**Verified**
  `runner.ts:106`). `team` entitles 3 (**Verified** `account.ts:190`): 4 slots need `entitlements.max_concurrency`
  (owner question 1); a job held for it shows `plan-cap` (**Verified** `JOB_HELD_REASONS`, `job.ts:442`). The card
  shows wanted / installed / healthy and the binding cap in words.
- *Upgrade: one admin step.* The `user` backend is updated by hand by an admin anyway (root-owned prefix,
  **Verified** runbook "Update"); the slot step rides on it: `sudo … install --backend user --yes` plans only what is
  missing (idempotent, **Verified** `install.ts:30-35`) — users, groups, memberships, regrouped home, sudoers,
  plist — then `bootout`/`bootstrap` (`kickstart` does not reread a plist, runbook). ADR 0015's pf step joins the
  same run. A new release on an old install sees `_tcjobs` missing, runs with one slot and reports `installed: 1`;
  the card shows the fix line (#1059 pattern).
- *Old runner, new console*: no `slots` declared → treated as `installed: 1`, the card says «нужен раннер ≥ v…».
  *New runner, old console*: `checkClaimRunnerInput` takes exactly `accessSources` and `checks` (**Verified**
  `runner.ts:536`), so the runner sends the new members only when `/runner/self` advertised `slots`.

### 7. What #1559 and #1560 need (left open)

#1559 (stop everything, revoke tokens): a per-slot kill (`SlotBackend.kill`/`cleanup`) and an all-slots kill
(start-up recovery's loop, callable on demand), plus the existing one-job stop on a refused heartbeat. #1560
(runaway guard): a running cost total on the heartbeat's `watch` DTO (cost reaches the console only at `finish`
today) and section 4's role×model medians as "usual spend", plus a per-slot pause at a safe point from the stall
watcher's resume hook. Nothing here blocks either; both stay with their issues.

## Slices

Each shippable alone; "SECURITY" = the `security` label and reviewer.

| # | Slice | Size | SECURITY | Safe alone because | Acceptance |
| - | ----- | ---- | -------- | ------------------ | ---------- |
| S1a | **Remove the one-job assumptions, runner still one slot, no root change.** `SlotBackend` abstraction with one slot; per-job plugin dir; per-job managed-settings path; mirror lock; role-key lock; start-up recovery; drain for update; checks only when idle; shutdown of all; quarantine; the attempt-2 kill. | M | yes (managed settings path, plugin path) | behaviour with one slot is unchanged; every change is a path or an ordering, covered by `run-job.spec.ts`, `user.spec.ts`, `workspace.spec.ts` | the existing specs pass with the new paths; a spec with two `none` jobs in one process (test-only) proves no shared file; `assertManagedSettings` still refuses a writable system copy |
| S1b | **Slot users and installer.** Five users and groups, `_tcjobs`, memberships, regrouped home, Runas list, plist group, `job-exec` fixed-name check, `preflight` group-vector check; the runner detects `installed` and still uses **one** slot. | M | yes | root changes only add accounts and narrow `job-exec`; the runner still runs one job | `install --dry-run` on an installed Mac lists exactly the new steps; `self-check` passes; `job-exec` run as a sixth name is refused; the manual plant-then-verify check holds between `_tcjob` and `_tcjob2` |
| S2 | **Server: setting, claim terms, priority 2.** Migration `slots_wanted`, `PUT …/slots`, audit; `RunnerSelfDto.slots`; claim body `maxConcurrency` and `slots` stored and judged; `reserveAdmittedSql`; `urgent: true` on Run now; `prioritySessions` in the policy and `capsOf`. | M | yes (claim code) | the runner still declares 1 until S1c | `runner-jobs.spec.ts`: a runner declaring 3 holds ≤ 3; a priority-1 job never takes the last declared or entitled place when there are two or more, a chat job does; a role with `max_parallel` 2 runs two; the limits band is not reduced twice; cap 1 admits in priority order; two runners on entitlement 3 run ≤ 2 normal jobs; a job cannot set or change a priority; a repeat `PUT` writes nothing |
| S1c | **Allow more than one.** The runner uses `min(wanted, installed, healthy)`; the loop fills slots. | S | yes | first moment two jobs run at once: **after S1a, S1b, S2 and this slice, when the owner sets ≥ 2** (S3 gives it a screen; until then the `PUT` is the way) | two jobs run as two uids; neither reads the other's `sock/`, `home/`, environment; one quarantined slot leaves the other working; a restart reaps both before claiming |
| S3 | **Console: Settings › Runners.** Slots control (owner), wanted / installed / healthy, binding cap in words, fix line, «нужен раннер ≥ v…»; Run now's «Срочно». | S | no | UI over S2 | e2e `runners.e2e.ts`; member sees text; i18n; design-lint |
| S4 | **Limits with several jobs.** Pause once per event; the forecast with floors and the switch; the Limits page's two columns and basis. | M | yes | only lowers caps | four jobs failing inside one pause → streak 1; no `k` → measured cap; floors hold on replayed readings and costs; the switch removes the forecast term |
| S5 | **Resources and power.** Memory-pressure and disk admission; `taskpolicy`, `ulimit -u`; `caffeinate`; battery; `peakRssMb`. | S | no | local admission only | specs on `none` with fake readings; `job-exec` keeps env, cwd, signals through the wrapper |
| S6 | **Runbook and rendered fixtures.** | S | no | docs | QA reads them against the shipped behaviour |

Order with ADR 0015's slices: **S1a → S1b → S2 → S1c → S3 → N1 → N2 → S4 → N3 → S5 → S6 → N4** (N2's root
step joins S1b's `install --yes` when both land in one release).

## Rejected alternatives

| Alternative | Why not |
| ----------- | ------- |
| Concurrency on one uid, "only chat beside a dev job" | the dev job reads the chat job's token (**Verified** experiment); forbidden by the threat model in advance |
| Seatbelt on one uid | cannot hide the environment without breaking Node; deprecated; collides with Claude Code's sandbox |
| Containers now | license and daemon questions, no `setup-token`, no macOS-only work; kept as L4 |
| Several enrolled runners | five of everything for the same isolation |
| A throwaway uid per job | root in the job path |
| A reserve decided on free slots in the runner | the binding cap is often lower than the slot count, so the reserved slot idles while normal jobs fill the cap; the server knows declared capacity and health from the claim body, so the claim is the right judge |
| A reserved *kind* (the chat slot) | the reserve is by priority, so an urgent fix shares it |
| Killing other slots' jobs on a usage limit | their next request fails anyway; a kill loses a finished push |
| A second policy for the forecast or the band | one cap source (`capsOf`), only lowering |
| A shared npm/Playwright cache | a writable shared directory between slot users is a channel |
| Slot users created on demand from the setting | every slot needs root; create them once |
| `%_tcjobs` in sudoers | authority would move to group membership |

## Questions for the owner

1. **Plan override.** `team` allows 3 jobs at once, which with the kept place means two normal jobs plus chat. 4 gives
   three plus chat, 5 gives four plus chat; both need `entitlements.max_concurrency` on your account. Recommendation:
   set it to 4 now, go to 5 only if the Mac stays responsive, leave pricing to #1332.
2. **Where normal work stops and where you keep the window for yourself.** Recommendation: normal work stops at
   75 %, chat and urgent fixes at 90 %, the rest is yours; both numbers editable on the Limits page.
3. **On battery.** Recommendation: one slot, nothing under 20 %.
4. **Five slot users at install, or four?** Recommendation: five, so the installer never needs an admin again when
   you raise the setting; the setting itself starts at 1 — raise it to 3 after a day, 4 if the Mac stays responsive.
5. **Containers later.** Recommendation: no spike on Apple `container` before the slots ran a sprint.
6. **A persistent per-slot cache** for npm and Playwright browsers. Recommendation: no; measure install time first.

## Consequences

- ADR 0006/0010/0011 no longer hold `max_concurrency = 1` on the Mac; ADR 0011's priority 2 becomes "priority 2 and
  the reserve judged in the claim".
- The threat model gains rows for: the loopback residual, `/tmp` files a job widens, N holders of the shared token,
  `_tcrunner`'s group memberships, the forecast as a cap input that only lowers, the owner-only priority switch.
- Every job costs its own clone and plugin copy; nothing but the read-only mirror is shared.
