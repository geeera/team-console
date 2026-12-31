# 0014 — Parallel jobs on one runner (3–4 jobs at once on the owner's Mac)

Status: proposed (owner request on #1554, 2026-12-23: 3–4 team jobs at the same time on the Mac, chat and parallel
tasks together; a team decision under `reference/decision-policy.md`. Design only; reviewed by SECURITY as component
**C14** of `docs/security/309-threat-model.md` with residuals RR24–RR29, whose findings are worked in below). Date:
2026-12-23. Amends [ADR 0006](0006-console-source-of-truth.md) "Runner and job queue" (`max_concurrency = 1` on the
`user` backend), the one-slot reasoning in the context of [ADR 0010](0010-console-driven-orchestration.md) decision 1
and [ADR 0011](0011-pm-chat.md) decision 2, and the #1326 amendment of [ADR 0008](0008-multi-tenant-console.md) (the
limit policy gains a priority band and a forecast). Companion: [ADR 0015](0015-outbound-network-limits-for-jobs.md).

Marks: **Verified** = read in code on `dev` `2120fd31` (file:line) or shown by a command or experiment on the owner's
Mac on 2026-12-23 (throwaway, in a scratch directory, the installed runner untouched; "C14" names a check the security
review made); **Documented (source)** = a vendor page or man page read that day; **Assumed** = not checked, with how
and in which slice.

## Context

The runner takes one job at a time: `enrol` declares `capabilities.maxConcurrency: 1` (**Verified**
`apps/runner/src/cli/enrol.ts:208-210`), the loop claims, awaits the job, repeats (**Verified**
`apps/runner/src/jobs/loop.ts:154-250`), and the `user` backend assumes one job user: before and after every job it
runs `pkill -9 -u _tcjob` and refuses to start while any `_tcjob` process remains (**Verified**
`apps/runner/src/backends/user.ts:195-218`, `apps/runner/bin/job-exec:21`). The threat model says why:
"Concurrency above 1 needs a uid per slot or L4" (**Verified** `docs/security/309-threat-model.md`, C3 row 6).

The Mac: macOS 26.3, 10 cores, 32 GiB, ~264 GB free (**Verified** `sw_vers`, `sysctl hw.ncpu hw.memsize`).

Reused as it is on the server: the claim counts a runner's live jobs against `MIN(capabilities.maxConcurrency,
policy cap)` (**Verified** `libs/worker/db/src/lib/team-config/claim-admission.ts:57-61`), a role's `max_parallel`
(lines 17-48; bound 1..5, **Verified** `libs/shared/contracts/src/lib/team-config.ts:99-100`), the account's
entitled concurrency (`free` 1, `team` 3, override `entitlements.max_concurrency` 0..32 — **Verified**
`libs/shared/contracts/src/lib/account.ts:189-190, 239, 312`), the #1326 limit policy from the runner's own usage
readings (`DEFAULT_LIMIT_POLICY`: 4 sessions under 50 %, 2 under 75 %, 1 under 90 %, 0 above — **Verified**
`libs/shared/contracts/src/lib/runner-limits.ts:230-236`), and the order `priority DESC, created_at` (**Verified**
`libs/worker/db/src/lib/jobs/jobs.repo.ts:858`). Two kinds are enqueued at
priority 2 today: `chat` (**Verified** `libs/shared/contracts/src/lib/chat.ts:118-119`) and every `task` child an
orchestrator step mints (**Verified** `apps/api/src/routes/orchestration.ts:435`); every other enqueue site passes 1.
So priority 2 cannot mean "the owner is waiting" (section 3). The claim already joins the
project's team config (`LEFT JOIN team_configs tc`, **Verified** `jobs.repo.ts:839`).

## Decisions

### 1. Isolation: one macOS user and group per slot, everything a job reads inside its own root

**Verified** by experiment: a process reads the environment of another process **of the same uid** (`ps -E`,
`KERN_PROCARGS2`), can signal it and can read its 0700 directory; across uids `KERN_PROCARGS2` fails with EINVAL,
while arguments stay visible to every uid (C14), so no secret is ever in argv. "Chat beside a dev job on the one
`_tcjob` uid" would hand the chat job's `TC_JOB_TOKEN` and the subscription token to the repository code the dev job
runs; that configuration is never offered.

| Option | Isolation between live jobs | Cost for a customer | Credential kinds (`CREDENTIAL_BACKENDS`, **Verified** `apps/runner/src/env/credential.ts:36-40`) |
| ------ | --------------------------- | ------------------- | ------------------------------------------------------------------------------------------------ |
| A. All slots as `_tcjob` | none (above) | — | `setup-token`, `api-key` |
| **B. One uid + group per slot** | kernel: env, signals and files closed across slots; shared: loopback, DNS, system services, the one runner process | the existing `sudo … install --yes`, no new software | `setup-token`, `api-key` |
| C. Containers (Docker Desktop, OrbStack, Apple `container`) | kernel plus network namespaces (loopback closed too), real memory and pid limits (**Verified** `apps/runner/src/backends/container.ts:139-142`) | a second product: OrbStack is free for personal use only (**Documented** docs.orbstack.dev/licensing); Docker Desktop is paid above 250 staff / $10M (**Documented** docs.docker.com); Apple `container` needs Apple silicon and macOS 26 and is **not installed** here (**Verified** `which container`); a daemon must be up when the LaunchDaemon starts (OrbStack's was not); Linux toolchain, no macOS-only work | `api-key`, `claude-config-dir` (a `setup-token` is refused) |
| D. Seatbelt on one uid | **Verified**: file denies work, `(deny signal)` works, but no tried profile hides another process's environment without a flat `(deny sysctl-read)` that stops Node; `sandbox-exec` is deprecated (**Documented** man page) and a nested one fails (exit 71), so it collides with Claude Code's own sandbox | settings only | as A |
| E. Several enrolled runners on one Mac | as B per runner | N enrolments, credentials, mirrors, cards, updates | as B |
| F. A throwaway uid per job | as B | root (`dscl`) in the job path at every launch | as B |

**Recommendation: B.** It separates environments, signals and private files; it does not separate loopback, DNS,
shared temp directories or system services — only L4 does (RR24, RR25). C stays the later L4 for the Mac and the path
for Linux (owner question 5).

**Design of B.**

- *Names.* `_tcjob` stays slot 1 (an installed Mac is not rebuilt); slots 2..N are users `_tcjob2`…`_tcjobN`, each
  with its own primary group of the same name; a group `_tcjobs` holds every slot user and `_tcrunner` and is used
  for **traversal only**. Ids from the installer's range 400–499 (**Verified**
  `apps/runner/src/install/install.ts:104, 372-382`); hidden, shell `/usr/bin/false`, home `/var/empty`, no password
  (**Verified** lines 339-353, 397-402). An account that already carries a slot's name is accepted only with the
  installer's id range, shell, home and group and no unexpected group member; anything else stops the install (C14).
- *How many slot users.* **Proposal: five**, created once at install (`RUNNER_SLOTS_MAX = 5`): a user needs root, so
  creating every slot a project can ever use (`maxParallel.max` is 5) at the one admin step means the setting never
  needs an admin again; an unused user costs a `dscl` record. The owner asked for 3–4 jobs; the number of *used*
  slots is the console setting (default 1) under a host ceiling `install --slots N` (default 5) that the runner
  clamps to, so a second owner or a stolen session cannot raise a host past what its admin allowed (C14). Owner
  question 4.
- *Nothing shared but traversal.* Every file a job reads is inside `jobs/<id>`, owned `_tcrunner:_tcjobN`: the
  clone, a **copy of its own project's mirror** (`cp -c`: an APFS clone at no cost, **Verified** C14) and its own
  plugin copy, the job's `managed-settings.json`, `sock/`. The shared `work/<slug>/mirror` becomes `_tcrunner` 0700,
  so a slot no longer reads other projects' source (built in S1a: until then every mirror was 0750 to the job group). Modes: home `_tcrunner:_tcjobs 0710`, `jobs/` 0710, `work/` and `plugin/` 0700, each `jobs/<id>`
  1770 with that slot's group, `sock/` 0750, the socket 0660. `_tcjobs` therefore grants only the `x` on `home` and
  `jobs/`; `_tcrunner`'s primary group **changes** from `_tcjob` (today's LaunchDaemon `GroupName` and account gid,
  **Verified** `apps/runner/src/install/templates.ts:120-126`, `install.ts:385-403`) to `_tcjobs`, and the home's
  gid check follows (**Verified** `user.ts:200`); a shared *primary* group for the slot users would have let every
  slot into every sticky root, hence the per-slot group.
- *chown without root.* A non-root owner can `chgrp` only to a group it belongs to (**Verified**: `chgrp admin f1`
  succeeds, `chgrp _www f1` fails "not a member"). So `_tcrunner` is a supplementary member of the five slot groups
  and `_tcjobs`: 7 groups under `kern.ngroups` 16 (**Verified**). The `chgrp -R` of a fresh mirror copy runs as
  `_tcrunner` on a tree no job has touched yet — never as root, and never into a tree a job wrote (C14: a job can
  hard-link files it does not own into its root).
- *The runner must not become the bridge between slots (C14).* `_tcrunner` is in every slot group, so it can read
  any group-readable file of any slot. Every runner-side read, write, chmod or delete under a job root resolves
  **each path component** inside that root (`O_NOFOLLOW` guards only the last one). `removeTree` today chmods every
  file left in the tree (**Verified** `apps/runner/src/git/workspace.ts:176-199`), a hard link to a runner file
  included: in a tree a job could write it chmods directories only and never a file.
- *Does launchd hand the daemon its supplementary groups?* `InitGroups` is documented (**Documented** `man
  launchd.plist`); **Assumed** (S1b) that `process.getgroups()` holds the six job gids; `preflight` checks it at
  start and refuses to claim otherwise, naming the fix.
- *sudoers.* `_tcrunner ALL=(_tcjob, _tcjob2, _tcjob3, _tcjob4, _tcjob5) NOPASSWD:
  /usr/local/lib/team-console-runner/bin/job-exec` with `Defaults:_tcrunner !use_pty, !lecture` (today's one-user
  rule: **Verified** `templates.ts:65-74`), `visudo -c` before the write (**Verified** `install.ts:434-437`);
  `%group` rejected (authority would move to `dseditgroup`).
- *job-exec's own check.* It refuses uid 0 (**Verified** `apps/runner/src/backends/job-exec.ts:96-98`). **On macOS
  only** it additionally refuses to run unless `id -un` is one of the five fixed names compiled into the release —
  the same script is the container image's entrypoint, where the user is `job` (**Verified** C14, `Dockerfile`). It
  is root-owned under the root-owned prefix and reads nothing from the runner's home (0710, `config.json` 0600).
- *Reap, sweep, preflight per slot.* `job-exec reap` is `pkill -9` of the user it runs as, by the real and by the effective user id; `sweep` removes
  that user's files from `/tmp`, `/private/var/tmp`, `/Users/Shared`, `/dev/shm` and its `/var/folders` directories
  (**Verified** `bin/job-exec:21-31`): run as `_tcjobN` they act on slot N. `UserBackend` becomes
  `SlotBackend(slot)`: `preflight(slot)` reaps, requires no `_tcjobN` process (`pgrep -U` as well as `-u`, so a
  setuid child is seen), sweeps, and wipes the `jobs/<id>` roots whose gid is slot N's. The sweep also takes
  `DARWIN_USER_DIR` (`/var/folders/<..>/0`), which today's list misses. **Wipe order:** reap; then, as the slot
  user, clear flags and ACLs and remove its own entries; then the runner sets the root to 0700; checks that no
  slot-owned entry is left; and only then deletes the rest (0700 first would lock the slot user out of its own
  pass). **Undeletable files:** `chflags uchg` or a deny-delete ACL makes `rm -rf` fail and `find -delete` hide it
  (**Verified** C14), which would quarantine slots one by one; the wipe and sweep first clear flags (`chflags -R
  nouchg,noschg`) and ACLs (`chmod -RN`) as the slot user, and anything left is a failure. **As built (S1a):** both
  commands `stat` a file first, so an ACL that denies `readattr` on an immutable file stops them (**Verified**);
  `job-exec wipe <root>` and `sweep` clear both with one `setattrlist` call instead, through macOS's own
  `/usr/bin/perl`; without it a locked file is a failure. `sweep` takes the whole per-user folder, since a job can
  write beside `0`, `C` and `T`, and does not count what macOS refuses to its owner too (`com.apple.LaunchServices.dv`
  under `0`, **Verified** present for `_tcjob`): counting it would stop every runner, and making one takes an Apple
  entitlement (**Assumed**). The same holds for a link to another user's file that nobody but that user may delete. Of
  the folders macOS makes undeletable for their owner (`sunlnk`, set by root only), the one named in `job-exec`,
  `T/com.apple.trustd`, stays, emptied and with what macOS gave it and nothing else; any other one fails the sweep
  (`kept-folders.spec.ts` on CI's Mac, which runs without System Integrity Protection, so root holds the others there). `preflight` and `cleanup` leave out one process: the `distnoted` that launchd runs
  for every user and starts again after each reap. The kernel and launchd tell it apart (`backends/system-helpers.ts`); what
  cannot be judged counts as a job's. A
  job can also mount a file system over a directory of its own (**Verified** `mount_devfs`), so both modes first unmount
  that user's mounts under the directory, fail if one stays, and never delete on another device; `removeTree` refuses
  one too. `sweep` also covers `/Library/Caches`. A failed check or a crash leaves the root closed, so each wipe
  opens it again first; the slot's processes were killed before that, and `preflight` also checks that none is left. *Start-up recovery* runs
  it for every installed slot before the first claim (sudo's children outlive the runner; launchd restarts it within
  30 s, **Verified** `templates.ts:108-110`); roots whose group is no slot's (a crash between `mkdir` and `chown`)
  and plugin or mirror copies of no known job are wiped **there only**. **As built (S1a):** each slot is a backend
  instance of its own (`jobs/slots.ts`), so a kill and the job user's git go through the
  slot's own; `user` slots share one job user until S1b, so the loop refuses more than one of them; `preflight(keep)`
  wipes every root but those of jobs in other slots, live or quarantined. Sorting left roots by their slot's group comes
  with the groups (S1b): until then the start-up pass of one slot would try the roots of all. `sweep` and `wipe` end
  after 10 minutes, by a reap, and count as failed.
- *Registrations the uid kill does not reach (C14, High until proven closed).* `launchctl submit`, `launchctl
  bootstrap user/<uid>`, `crontab` and `at` outlive `pkill` and start inside the next job of the same slot — if that
  is a review, a forged verdict. `crontab` and `at` are setuid root and `cron.deny` does not name the job users
  (**Verified** C14). The installer adds every slot user to `/usr/lib/cron/cron.deny` and `at.deny`; S1b runs each
  registration as a slot user on a real Mac, twice in one slot; whatever works is listed and cleared before and
  after each job (`launchctl print user/<uid>`, `bootout`), or the slot refuses to run. **There is no fallback:**
  while any registration kind is neither denied nor proven cleared for each job, S1c stays shut. Slot uids kept for
  the verdict roles would not be enough: `qa` runs the pull request's own code, so one review could plant a
  registration for the next review on that uid. If launchd cannot be cleared without root, parallel jobs on the Mac
  need another option (F or C) and this ADR comes back for a decision. Since #1567 the installer names `_tcjob` in both
  lists, and the runner starts no job while `crontab` or `at` accepts it. **This exists today at concurrency 1** and
  deserves its own issue regardless of this ADR.
- *A failing slot quarantines itself.* A `BackendError` from slot N marks it `quarantined` in memory; the loop stops
  polling for it, others go on, the next start-up recovery retries it, and the claim body reports `slots:
  {installed, healthy}`. Today a preflight throw ends the whole loop (**Verified** `loop.ts:180` is not caught).
- *Temp directories.* `/private/tmp` is `root:wheel 1777` (**Verified**) and a new file takes the directory's group,
  so a job's file there is `_tcjobN:wheel` 640 under umask 027 (**Verified** `bin/job-exec:10`): not readable by
  another slot unless the job widens it (RR10's class, now between live jobs). Squatting on predictable names
  (Claude Code uses `/tmp/claude-<uid>`, **Verified** C14): `TMPDIR` is the job's own `tmp/` (**Verified**
  `env-builder.ts:99`) and `CLAUDE_CODE_TMPDIR` is set to it too: the CLI then keeps `claude-<uid>/` there, and its
  permission rules open nothing else in `tmp/` (**Verified** S1a, CLI 2.1.322). Other
  world-writable directories are outside the sweep list; the runbook names them (RR10).
- *Loopback is shared (RR24, Medium).* Slot A can listen first on the port a `qa` or `reviewer` job in slot B
  expects, or answer its test run; two jobs may pick one port. No credential travels over loopback (the console is a
  Unix socket in the per-slot `sock/`, **Verified** `apps/runner/src/proxy/socket-server.ts:13-21`,
  `env-builder.ts:88-91`). Controls: a per-slot port range in the job env (`TC_PORT_RANGE`, 1000 ports per slot),
  told to the review roles, and reviews never reuse a server they did not start (S1c); pf's `user` qualifier *does*
  know the listener for incoming packets to the host itself (**Documented** `man pf.conf`), so N2 tries a tag by the
  sending slot and a block on `lo0` for another slot's listener (**Assumed** the tag survives loopback). Fully
  closed only by L4.
- *The shared subscription token.* Every slot gets the same `CLAUDE_CODE_OAUTH_TOKEN` (**Verified**
  `credential.ts:95-99`); RR6/RR11: more holders, no new power for any of them.
- *Role keys.* Keys stay in `_tcrunner`'s store (**Verified** `apps/runner/src/config/role-key.ts:20-27`); a review
  job signs only with the key on its own registry entry (**Verified** `apps/runner/src/proxy/job-registry.ts:55-70`).
  New: `RoleKeyring.keyFor` races when two review jobs of one role start together (**Verified**
  `apps/runner/src/jobs/role-keyring.ts:61-81, 99-109`) → one in-process lock per role.
- *The runner process is the common point (RR27).* One `_tcrunner` process holds N token digests (**Verified**
  `job-registry.ts:41-50`), N sockets, N heartbeats, N egress proxies; a job reaches it only through its own socket.
  A job that never returns from `git` while holding the project's mirror lock would stall every job of that project:
  a timeout on `git` under the lock. A crash ends N jobs instead of one; launchd restarts, start-up recovery reaps.

### 2. Every one-job-at-a-time assumption and what it becomes

| Where (**Verified**) | Assumes | Becomes |
| -------------------- | ------- | ------- |
| `loop.ts:154-250` `runLoop` | claim → awaited `runJob` → next | a slot table; `runJob` starts into a free healthy slot without `await`; the loop polls again while a slot is free |
| `loop.ts:180` `preflight()` per claim | one job user | `preflight(slot)` for the slot about to be filled; start-up recovery for all once |
| `loop.ts:177-179` `beforeClaim` (auto-update) | idle before a claim | only with zero live jobs; a found update sets `draining` |
| `loop.ts:199-214` `runCheck`, T14 | one slot | a check only with zero live jobs, holding the loop ≤ 30 s (`run-check.ts:69`) |
| `loop.ts:82-93` `stateAfter`, `limitStreak`; `loop.ts:235-237` `announcePause` | one report per turn | one pause per limit event (section 4) |
| `run-job.ts:343` `syncMirror`; `workspace.ts:98-117` | one fetch per mirror at a time | one lock per project slug around fetch, plugin and file clone of the mirror into `jobs/<id>/mirror`, with a timeout on `git`; the job's user then clones from its copy outside the lock, and a backend whose job is the runner's own user (`none`, `container`) makes no copy and clones under the lock; a second job of the project waits for the fetch in flight (two `git fetch --prune` on one bare mirror race on `packed-refs.lock` and `HEAD`) |
| `run-job.ts:346`, `workspace.ts:216-246` `vendorPlugin` (`removeTree` at 235) | re-extracts `plugin/<tree>` per job | would delete a running job's plugin → extracted per job into `jobs/<id>/plugin/<tree>` (0555, that slot's group), gone with the root |
| `run-job.ts:347`, `managed-settings.ts:44-64` one `<home>/managed-settings.json` per job | one job | a later job overwrites it and a session restart re-reads the wrong one → `jobs/<id>/managed-settings.json`, created `O_EXCL \| O_NOFOLLOW` while the root is still 0700, **before** it is opened to the slot, 0444; the root goes back to 0700 before the runner deletes anything in it (no link a slot planted is followed); `assertManagedSettings` keeps checking the root-owned system copy |
| `user.ts:31, 109-121`, `195-218`, `220-238`, `267-288` | one user and gid | a `Slot {user, uid, gid}` per instance; per-slot reap/wipe; chown `_tcrunner:_tcjobN`; `mkdir` as `_tcjobN` |
| `templates.ts:65-74, 120-126`; `install.ts:385-419`; `user.ts:200` | one Runas, one group, two users | the Runas list; five users and groups; `_tcrunner`'s primary group and the home's gid from `_tcjob` to `_tcjobs`; `cron.deny`/`at.deny`; `work/` and `plugin/` to 0700; the daemon stopped and `jobs/` wiped before any mode change; **no recursion as root** into `jobs/` or `work/` (today's installer sets named directories through handles and never recurses, **Verified** C14 `settleDirectory`); mirrors carrying the old group are re-cloned by the runner, not re-owned |
| `run-job.ts:146-153, 218-220` heartbeat refusal; `JobsRepo.heartbeat`/`appendEvents`/`finish` match job id and runner id only (**Verified** C14) | one attempt per runner at a time | section 3: attempt 1 ended completely before attempt 2 registers, still needed with the runner's own lease fence (#1668: a job stops at 90 % of its lease), since ending may outlast the 30 s left; the late `finish` of a cancelled job stays, only an attempt replaced by a newer one on the same runner goes silent; `attempt` compared inside the server write |
| `budget/state.ts` | one pause | unchanged: the pause is the runner's |
| `run-check.ts:267-268` | the one user | the check runs in slot 1 after its own preflight |
| `run-job.ts:204-205`, `cli.ts:63, 536` shutdown | one job gets `runner-shutdown` | every live job's `stop('runner-shutdown')` |
| `role-keyring.ts:61-81` | one review job | the per-role lock |
| `setup/toolchain.ts:87-100` `runsAsJobUser` | `_tcjob` stands for every job | runs for every installed slot user (S1b) |
| `event-queue.ts`, heartbeat, `JobLimits`, `socket-server.ts` | — | already per job |
| `enrol.ts:208-210` `maxConcurrency: 1` | fixed at enrol | declared on every claim body (section 6) |
| `backends/none.ts` | the runner's own uid | stays at one slot, and the claim counts at most 1 for `isolation = 'none'` whatever is declared; a test-only two-slot `none` under `ENVIRONMENT=local` is decided in S1a if e2e needs it |

### 3. Claims: N slots, a reserve judged in the claim, priority 3 for work the owner waits for

- *Poll loop.* The runner polls when it has a free healthy slot and no pause; on a claim it starts the job and polls
  again at once; on 204 it sleeps `Retry-After` (**Verified** `loop.ts:192-197`). Leases (300 s, **Verified**
  `job.ts:122`) and heartbeats (60 s, `run-job.ts:132`) stay per job.
- *Priority alone is not enough.* With four long dev jobs on four slots a chat waits until one ends. And the binding
  cap is often below the slot count (plan 3 with 4 slots, a limits cap of 2), so a reserve decided on *free slots* in
  the runner would leave the reserved slot idle while normal jobs fill the cap. **Decision: the reserve is judged
  inside the claim.** `held` is the runner's live jobs, `inflight` the account's; both count jobs of every priority.
  The reserve needs a level of its own, because task children already use 2: **`chat` and urgent work move to
  priority 3 (`OWNER_WAITING_PRIORITY`)**, children stay at 2 (ahead of new steps, as today), everything else at 1.
  Children are normal work. Rows already queued need no migration: a chat queued at 2 during the deploy counts as
  normal work once.

  | Candidate | Admitted while |
  | --------- | -------------- |
  | normal, `priority < 3` | `held < sessions` (the limits band of section 4), `held + 1 < declared`, `inflight + 1 < entitlement` |
  | `priority ≥ 3` | `held < MIN(declared, prioritySessions)`, `inflight < entitlement` |

  Where `declared` or `entitlement` is 1, the `+ 1` falls away: it reserves nothing (a runner that does only
  priority work is worse), so chat waits for at most one job, as today. Both `+ 1` terms apply only to a claim whose
  runner declares `slots` (section 6), so for normal work S2 changes nothing on today's runners, an account with several one-slot
  runners included. The limits band carries its own reserve (`prioritySessions` above `sessions`), so the `+ 1`
  never applies to it a second time. A role's `max_parallel` reserves nothing either: a role set to 2 runs 2. **What
  the owner sees:** 4 slots run three normal jobs and keep one place for chat or an urgent fix; four normal jobs
  plus the kept place need 5 slots and an entitlement of 5. Several runners with slots on one account: each keeps
  one of its own places and the account keeps one of its entitled places; with entitlement 3 and two such runners,
  normal work runs on two places in total (a runner without `slots` on the same account does not keep the account's
  place). It is one SQL term beside `needs_local` and `runnerCapAdmittedSql` (`reserveAdmittedSql(alias)`), judged
  inside the UPDATE (**Verified** shape `jobs.repo.ts:845-857`). **`runnerCapAdmittedSql` then binds
  `prioritySessions` as its cap**, the outer bound for every candidate, and `reserveAdmittedSql` narrows normal work
  to `sessions`; binding `sessions` there would block chat before the new term is read. The rule "never touch the
  claim for orchestration" protects the one-orchestrator dedupe and the wake logic, both untouched. The claim body
  does **not** carry a `minPriority`: the runner decides nothing about priority.
- *How an urgent fix gets priority 3.* Only an enqueue sets `jobs.priority`, and only the owner's `POST
  …/projects/:slug/jobs` (Run now) accepts `urgent: true` → priority 3 (the Run-now sheet's «Срочно» switch, owner
  only, audited `job.dispatched {priority}`). `chat` keeps a constant (`CHAT_JOB_PRIORITY`, 2 → 3). The children
  route keeps its constant 2; no job-reachable route enqueues above 2 or takes a priority from a body; no route
  changes a stored priority, so a job cannot raise itself or a sibling. **`urgent` changes the order and the reserve
  only**: the team pause, an account suspension, the budget stop, a switched-off role, `max_parallel`, the
  entitlement and #1559's stop apply to it exactly as to any job (a spec each, S2).
- *Steps and review rounds.* A step never waits for a child (**Verified** ADR 0010 decision 1); reviews are
  top-level jobs enqueued before the step ends (`routes/pull-requests.ts:360-374`), so N slots cannot deadlock.
- *Never the same files or branch.* Holds: a clone per job (**Verified** `run-job.ts:311, 344`); one live `task` per
  item (`<slug>:task:<item>`); one orchestrator-class job per project (**Verified** `routes/jobs.ts:185-190`); reviews
  read-only; held items judged by the matrix. Missing: the branch name `feature/<n>-…` is a plugin convention, so two
  tasks on different items may touch the same files — a merge conflict, not corruption; and the Stage A shared push
  credential (ADR 0010 residual).
- *Requeue after a lost lease (C14).* `requeueLapsed` requeues once, then `lost` (**Verified**
  `jobs.repo.ts:750-792`). Today the server's `heartbeat`, `appendEvents` and `finish` match job id and runner id
  only, and `run-job.ts` sends `finish` after a lost lease too (**Verified** C14): with two slots, attempt 1 could
  beat, post events and finish for attempt 2 — impossible with one slot. Decisions: (a) a claim that hands this
  runner a job id it still holds ends attempt 1 **completely** — killed, its event queue dropped, its root wiped,
  its registry entry removed — before attempt 2 is registered; (b) the runner's heartbeat, events and finish carry
  `attempt`, which the server compares with `jobs.attempt` inside the write (a mismatch is 409 `job-attempt-stale`,
  logged by ids). **`attempt` is the runner's word, never the job's:** a job may post `events` and `heartbeat` for
  its own id (**Verified** `proxy/router.ts`), so the proxy sets `attempt` from the job's registry entry and refuses
  one in the job's body. The runner sends it only once `/runner/self` advertises it (an older server would refuse
  the unknown member). The server accepts a missing one only from a runner that declares at most one slot, where the
  overlap cannot happen; across two runners the runner id already differs (404). Verdicts are unaffected: the INSERT
  checks the token hash.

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
  `prioritySessions ≥ sessions` (all work, i.e. what priority ≥ 3 may still use). Proposed default:

  | window used | normal (`sessions`) | priority ≥ 3 (`prioritySessions`) |
  | ----------- | ------------------- | --------------------------------- |
  | < 50 % | 4 | 5 |
  | 50–75 % | 2 | 3 |
  | 75–90 % | 0 | 1 |
  | ≥ 90 % | 0 | 0 — the owner's own reserve, «Резерв для меня» |

  Worked example, 4 used slots, plan override 4: at 30 % three normal jobs and a fourth place for chat or an urgent
  fix; at 60 % two normal jobs and a third place for priority work; at 80 % no normal work starts, running normal
  jobs finish, and chat starts once fewer than one job is live; at 92 % nothing starts. With 5 slots and entitlement
  5, at 30 %: four normal jobs and a fifth place for chat.

  *Who this changes, and when.* A **saved** policy without `prioritySessions` reads it as equal to `sessions`, so it
  behaves as today until its owner saves again. An account with **no saved policy** reads the `DEFAULT_LIMIT_POLICY`
  constant (**Verified** `runner-limits.ts:409`), so a change of the constant reaches it at once. Therefore S2 ships
  the constant with today's `sessions` (4 / 2 / 1 / 0) and `prioritySessions` 5 / 3 / 1 / 0, and the 75–90 % step
  from 1 normal job to 0 is its own change, made in S4 (decision 2 below) and named in the
  release note. It affects one-slot runners too: above 75 % only chat and urgent work would start. `statusOnly` caps
  both numbers. With plan 3 the plan binds first at 30 %. The server computes two caps per runner in `capsOf` and
  the claim picks by the candidate's priority; the Limits page shows both columns. One policy, one place.
- *Forecast.* Data that exists: `runner_limit_readings` (window, status, rounded utilization, `resets_at`,
  `observed_at`, 8 days); `jobs.result.metrics` (`total_cost_usd`, `contextTokensMax`, `sessions`, `restarts`…
  **Verified** `watch/session-loop.ts:176-201`); `jobs.role`, `kind`, timings, the model by revision. No per-job
  token count or percentage exists; `tier:` is a tracker label (**Assumed** joinable via `payload.items`; S4
  decides). Estimate: per account a conversion `k` = window percentage points per dollar, from intervals between two
  readings of one window with a rising percentage, Δpercent over the summed cost of **all** jobs live in the interval
  (overlap is not attributed; the owner's own use inflates `k`, which errs safe); per role×model the median cost and
  duration of finished jobs (30 days, ≥ 5 samples). Projected = measured + Σ live jobs' remaining (median cost ×
  max(0, 1 − elapsed/median duration) × k) + the candidate's (median cost × k); the tier lookup uses the projection.
  **The inputs come from inside jobs** (the CLI's cost figure), so a false cost of 0 or 10 000 could hold every
  project at one job (C14). Therefore: the forecast lowers **`sessions` only, never `prioritySessions`**; `k` is a
  clamped median over intervals, medians and `k` are per account, and one project contributes at most a capped share
  of the samples; a spec runs costs 0 and 10 000 (S4). Enforced in `capsOf`, so the claim's `MIN` can only lower.
  Floor: where the tier of the *measured*
  percent gives `sessions` ≥ 1, the forecast lowers it to 1 at the least; 0 comes only from the measured percent or
  `rejected`. Missing data → forecast 0, today's behaviour. Error sources shown
  on the Limits page: cold start, 1-point rounding, the owner's own use, Opus vs Sonnet dollars. Owner switch
  `forecast: false`; the measured tiers are never switchable.
- *What the owner sees before a start.* The Run-now sheet and the team's Start show «обычно это ~N % окна» for the
  role and model, a range from the lower to the upper quartile, and «пока мало данных» under 5 samples; a run of the
  team shows it per task, not for a whole run (its length is unknown).
- *How wrong it may be.* **Not measured yet.** S4 replays the 8 days of stored readings against finished jobs and
  records the median error in the runbook. Target: within 5 percentage points per job. If it is worse than 10, the
  forecast ships switched off and only the measured tiers act.
- *Lowering and raising.* Recomputed at every claim from readings and `resets_at`; nothing stored.

### 5. CPU, memory, disk, power (RR27)

- macOS cannot cap a process's memory: `ulimit -v` fails (**Verified**); no cgroups, no APFS user quotas. It can:
  `taskpolicy -c utility` / `-b` (**Documented** `man taskpolicy`; **Assumed** it preserves env and signals, S5 spec
  on `none`); `ulimit -u 512` per slot uid in `job-exec` (a fork bomb bounded to one slot); `maxMinutes`. Real limits
  exist on `container` only (**Verified** `container.ts:139-142`). S5 changes `job-exec`, the command the sudoers rule
  names, so it needs SECURITY.
- Admission in the runner before a poll: no claim under memory pressure (**Assumed** `memory_pressure` or
  `kern.memorystatus_level` without root, S5) or under `RUNNER_MIN_FREE_DISK_GB` (10); numbers reach the console only
  as a `heldLocally` count. S5 samples RSS per job (`metrics.peakRssMb`). Admission is judged before a claim, not
  during a job: one job can still slow the others (RR27; #1560's territory).
- Disk: a clone with `node_modules` ~1–2 GB (**Assumed**, S5 measures); the per-job mirror copy is an APFS clone and
  costs nothing until written. No shared cache between slots (owner question 6).
- Sleep: leases lapse after 5 min and the old processes get 409 on wake; the runner holds `caffeinate -i` while a job
  is live (**Assumed**, S5). Battery: one slot, nothing under 20 % (**Assumed** `pmset -g batt`; owner question 3).

### 6. The console setting and the upgrade

- *Storage.* `runners.slots_wanted` (1..5, default 1; one migration), written only by `RunnersRepo.setSlotsWanted`
  through `PUT /api/v1/accounts/:id/runners/:runner/slots {slots}` — owner of the account (the scope `PATCH` keeps
  its exact two keys, **Verified** `libs/shared/contracts/src/lib/runner.ts:529`); member 403 `account-owner-only`;
  another account's runner 404; 422 `runner-slots-invalid` for a hosted, Actions or `none` identity or out of
  bounds; a no-op writes and audits nothing; audit `runner.slots-changed {from, to}`.
- *To the runner.* `RunnerSelfDto.slots.wanted` and the claim answer (the #775 pattern, **Verified**
  `loop.ts:216-218`). The runner declares on every claim body `maxConcurrency = min(wanted, ceiling, installed,
  healthy)` and `slots: {installed, healthy}`; the server stores the declaration before the claim reads it, as
  `setAccessSources` (**Verified** `runner-jobs.ts:239-256`). Effective: `MIN(declared, policy cap)`, then role
  `max_parallel`, then entitlement, then section 3's reserve.
- *Bounds.* `RUNNER_SLOTS_MAX = 5`; `RUNNER_MAX_CONCURRENCY_MAX` stays 32 for other backends (**Verified**
  `runner.ts:106`). `team` entitles 3 (**Verified** `account.ts:190`): more needs `entitlements.max_concurrency`
  (owner question 1); a job held for it shows `plan-cap` (**Verified** `job.ts:442`). The card shows wanted /
  installed / healthy and the binding cap in words; a member sees none of the controls.
- *Upgrade: one admin step.* The `user` backend is updated by hand by an admin anyway (root-owned prefix,
  **Verified** runbook "Update"); the slot step rides on it: `sudo … install --backend user --yes [--slots N]` plans
  only what is missing (idempotent, **Verified** `install.ts:30-35`) — users, groups, memberships, deny files, modes,
  sudoers, plist — with the daemon stopped and `jobs/` wiped first, then `bootout`/`bootstrap`. ADR 0015's pf step
  joins the same run. A new release on an old install sees `_tcjobs` missing, runs with one slot and reports
  `installed: 1`; the card shows the fix line (#1059 pattern).
- *Old runner, new console*: no `slots` declared → `installed: 1`, «нужен раннер ≥ v…». *New runner, old console*:
  `checkClaimRunnerInput` takes exactly `accessSources` and `checks` (**Verified** `runner.ts:536`), so the runner
  sends the new members only when `/runner/self` advertised `slots`.

### 7. What #1559 and #1560 need (left open)

#1559 (stop everything, revoke tokens): a per-slot kill and an all-slots kill (`SlotBackend.kill`/`cleanup`, the
start-up recovery loop callable on demand). A runner with no free slot does not poll, so a stop reaches it through
each job's refused heartbeat — up to 60 s — and it must cover quarantined slots too; it cannot revoke the shared
subscription token. #1560 (runaway guard): a running cost total on the heartbeat's `watch` DTO (cost reaches the
console only at `finish` today), section 4's per-account medians as "usual spend", and a per-slot pause at a safe
point from the stall watcher's resume hook — a job paused for the owner must **give its slot back** (killed, the
handoff kept), or a few looping jobs hold every slot. Nothing here blocks either; both stay with their issues.

## Slices

Each shippable alone. Acceptance rows point at C14 (`docs/security/309-threat-model.md`, "Mitigations by phase")
rather than repeating it. **S1c is the gate for two live jobs**: it stays shut until every "before S1c" criterion in
C14 holds.

| # | Slice | Size | SECURITY | Safe alone because | Acceptance |
| - | ----- | ---- | -------- | ------------------ | ---------- |
| S1a | **Remove the one-job assumptions; still one slot; no root change.** `SlotBackend` with one slot; per-job mirror copy, plugin copy and managed settings inside `jobs/<id>`; mirror lock with a `git` timeout; role-key lock; the wipe in section 1's order, clearing flags and ACLs, never chmodding a file; `DARWIN_USER_DIR` in the sweep; every path component resolved inside the job root; start-up recovery (unknown roots and copies wiped there only); drain; checks only when idle; shutdown of all; quarantine; attempt 1 ended completely before attempt 2; `attempt` on heartbeat/events/finish, set by the proxy and sent only when advertised; `CLAUDE_CODE_TMPDIR`. | **L** | yes | behaviour with one slot is unchanged; every change is a path, a mode or an ordering | C14 "ADR 0014 S1a" row in full; plus: specs for `uchg`, a deny-delete ACL and a mode-000 directory; a spec with two `none` jobs in one process proving no shared file; a job that hard-links `<home>/config.json` leaves its mode unchanged after the wipe; a job's own `attempt` is refused |
| S1b | **Slot users and installer.** Five users and groups, `_tcjobs` (traversal only), memberships, `work/`/`plugin/` 0700, `jobs/` 0710, Runas list, `cron.deny`/`at.deny`, `job-exec` name check (macOS only), group-vector check, `--slots` ceiling, existing accounts verified in full, no recursion as root; the runner still uses **one** slot. | **L** | yes | root changes add accounts, deny files and narrower modes; one job still runs | C14 "ADR 0014 S1b" row in full: the registration test (`launchctl submit`, `bootstrap user/<uid>`, `crontab`, `at`, a setuid child) on a real Mac as a slot user, twice in one slot, each result written down; `install --dry-run` lists exactly the new steps; the toolchain probe passes for every slot user; the container entrypoint spec stays green |
| S2 | **Server: setting, claim terms, priority 3, attempt.** `slots_wanted`, `PUT …/slots`, audit; `RunnerSelfDto.slots`; claim body `maxConcurrency`/`slots`; `reserveAdmittedSql`; `urgent`; `chat` at 3; `prioritySessions` as the cap `runnerCapAdmittedSql` binds; `isolation = 'none'` counted as 1; `attempt` compared in heartbeat, events and finish. | M | yes (claim code) | no runner declares `slots` until S1c, so neither reserve term applies and normal work keeps today's caps; only a chat may use a free place the band adds | C14 "ADR 0014 S2" row; `runner-jobs.spec.ts`: a runner declaring 3 holds ≤ 3; a priority-1 job **and a `task` child at 2** never take the last declared or entitled place when there are two or more, a chat job does; with `sessions` held full a chat job still starts up to `prioritySessions`; two one-slot runners without `slots` run as before; the default `sessions` are unchanged; a role with `max_parallel` 2 runs two; the limits band is not reduced twice; cap 1 admits in priority order; two runners with `slots` on entitlement 3 run ≤ 2 normal jobs; a job cannot set or change a priority; `urgent` is stopped by pause, budget, role switch, `max_parallel` and entitlement (one spec each); a stale `attempt` is 409, a missing one is refused from a runner declaring two; a repeat `PUT` writes nothing; a second account's runner is 404 |
| **S1c** | **The gate: allow more than one.** `min(wanted, ceiling, installed, healthy)`; the loop fills slots; `TC_PORT_RANGE` per slot and the review roles' "never a server you did not start". | S | yes | opens only when C14's S1c conditions hold; the owner first gets two jobs at once **after S1a, S1b, S2 and this slice, when they set ≥ 2** (S3 gives it a screen) | C14 "ADR 0014 S1c" row in full: two live jobs of two projects read nothing of each other (environment, `jobs/<id>`, socket, mirror or plugin copy); a review beside a hostile dev job on the same port does not pass; a quarantined slot never takes a job; a restart clears every slot first; **every registration kind is denied or proven cleared before and after each job, with no other way to open the gate**; the port test covers a port taken first and a specific address bound over a wildcard with `SO_REUSEADDR` |
| S3 | **Console: Settings › Runners.** Slots control, wanted / installed / healthy, binding cap in words, fix line, «нужен раннер ≥ v…»; Run now's «Срочно». | S | no | UI over S2 | the owner's controls absent for a member (C14); e2e `runners.e2e.ts`; i18n; design-lint |
| S4 | **Limits with several jobs.** Pause once per event; the forecast (normal work only, clamped, per account, per-project cap) with its floor and the switch; the estimate before a start; the 75–90 % default (decision 2); the Limits page's two columns. | M | yes | only lowers `sessions` | C14 "S4": a spec with costs 0 and 10 000; four jobs failing inside one pause → streak 1; no `k` → measured cap; the switch removes the forecast term; the replay's median error is recorded |
| S5 | **Resources and power.** Admission; `taskpolicy`, `ulimit -u` in `job-exec`; `caffeinate`; battery; `peakRssMb`. | S | **yes** (changes `job-exec`, the sudoers command) | local admission only | specs on `none`; `job-exec` keeps env, cwd, signals through the wrapper |
| S6 | **Runbook and rendered fixtures.** | S | no | docs | the runbook states RR24–RR28 in plain words (C14) |

S1a as built differs from its row in one part: `attempt` on heartbeat, events and finish is **not** in it. It does
nothing until the server compares it, so it comes as a change of its own with S2, and S1c does not open without it: it
tells an earlier attempt's calls apart from the new one's. The runner's half that needs no server
is built: a job handed out again ends its older attempt completely, without a finish, before the new one starts
(`superseded`), and the new one's lease counts from its claim. Also built ahead of S4, because two slots would lose a
pause without it: a pause outlives the end of the jobs beside the one that met the limit, and counts once.

Order with ADR 0015's slices: **S1a → S1b → S2 → S1c → S3 → N1 → N2 → S4 → N3 → S5 → S6 → N4** (N2's root step
joins S1b's `install --yes` when both land in one release).

## Rejected alternatives

| Alternative | Why not |
| ----------- | ------- |
| Concurrency on one uid, "only chat beside a dev job" | the dev job reads the chat job's token (**Verified** experiment); forbidden by the threat model in advance |
| Seatbelt on one uid | cannot hide the environment without breaking Node; deprecated; collides with Claude Code's sandbox |
| Containers now | license and daemon questions, no `setup-token`, no macOS-only work; kept as L4 |
| Several enrolled runners | five of everything for the same isolation |
| A throwaway uid per job | root in the job path |
| Shared read-only mirrors and plugin for all slots (the first draft) | every slot could read every project's source (C14, Medium); the APFS clone per job costs nothing |
| A reserve decided on free slots in the runner | the binding cap is often lower than the slot count; the server knows declared capacity and health |
| A reserved *kind* (the chat slot) | the reserve is by priority, so an urgent fix shares it |
| A second policy for the forecast or the band | one cap source (`capsOf`), only lowering |
| Slot uids only for the verdict roles, instead of clearing registrations | `qa` runs the pull request's code: one review reaches the next (C14) |
| Task children moved to priority 1 | they would queue behind new steps, and rows already queued would need a migration; a level of its own for the owner's work needs neither |
| A shared npm/Playwright cache | a writable shared directory between slot users is a channel |
| A recursive `chgrp` at upgrade | root re-owning inside a tree a job wrote, where it can hard-link (C14, High) |

## Decisions on the questions below (2026-12-27)

The owner handed the command of this work to the coordinating session on 2026-12-27. Decisions 1–6 are **that
session's, under the delegation**, not the owner's own words; the owner can change any of them.

1. Aim for **four** jobs at once: three and a chat. Five only if the Mac stays responsive. The account's entitlement is
   not changed yet.
2. Normal work stops at **75 %** of the window, chat and urgent work at **90 %**; both editable.
3. On battery **one** slot, and nothing starts under 20 %.
4. **Five** slot users at install; the setting starts at 1.
5. No spike on containers before the slots have run a sprint.
6. No persistent cache per slot; the install time is measured first.

Question 7 is **open and the owner's own**. It holds back S1c only.

## Questions for the owner

1. **Plan override.** `team` allows 3 jobs at once, which with the kept place means two normal jobs plus chat. 4 gives
   three plus chat, 5 gives four plus chat; both need `entitlements.max_concurrency` on your account. Recommendation:
   set it to 4 now, go to 5 only if the Mac stays responsive, leave pricing to #1332.
2. **Where normal work stops and where you keep the window for yourself.** Today one normal job may still start
   between 75 and 90 %. Recommendation: normal work stops at 75 %, chat and urgent fixes at 90 %, the rest is yours;
   both numbers editable on the Limits page. A yes changes it for every account that never saved a policy, one-slot
   runners included.
3. **On battery.** Recommendation: one slot, nothing under 20 %.
4. **Five slot users at install, or four?** Recommendation: five, with the `--slots` ceiling left at 5 on your own
   Mac; the setting starts at 1 — raise it to 3 after a day, 4 if the Mac stays responsive.
5. **Containers later.** Recommendation: no spike on Apple `container` before the slots ran a sprint.
6. **A persistent per-slot cache** for npm and Playwright browsers. Recommendation: no; measure install time first.
7. **What the Mac cannot separate** (C14 open question 9: shared loopback, DNS, ICMP and some system services between
   jobs side by side). Recommendation: acceptable for your own projects; work you do not trust goes to the `container`
   backend or a second runner.

## Consequences

- ADR 0006/0010/0011 no longer hold `max_concurrency = 1` on the Mac; ADR 0011's priority 2 for chat becomes 3, with
  the reserve judged in the claim.
- The threat model's C14 rows become the acceptance criteria of S1a–S6; RR24 (loopback), RR27 (the common process),
  RR28 (cooperating slots) and RR10's launchd/cron finding are recorded residuals, the last one an issue of its own.
- Every job costs its own clone, mirror clone and plugin copy; nothing is shared between slots but traversal.
