# Stop everything (#1559): technical design and threat model

Status: approved by the owner on #1559 (2026-12-25; Q1 A, Q2 A, Q3 A). The screens and wording are in
[the design comment](https://github.com/geeera/team-console/issues/1559#issuecomment-8063656634).
Everything here is server and console work; no runner change is needed.

## What is reused

| Need | Exists today |
| --- | --- |
| Cancel a job and refuse its token | the cancel used by the job cancel, the run Stop and a runner's revoke: state, token hash and lease change in one statement |
| Hand out no work | three writes hand out jobs (the pull claim, the GitHub Actions dispatch, the Actions exchange); each judges its terms in its own SQL |
| Tell the runner | its next heartbeat (every 60 s) is refused, and it ends the job |
| Audit | `auditedWrite`, in the batch of the change |
| Rights | ADR 0013: starting, stopping and pausing are the account owner's |

A project pause, a runner's own pause and `accounts.suspended_at` are not reused: each means something else, and a resume
must not lift them.

## Data

- `account_stops (id, account_id, stopped_at, stopped_by, resumed_at, resumed_by)`; a partial unique index allows one open
  row per account.
- `jobs.stop_id` (which stop cancelled it) and `jobs.stop_confirmed_at` (when its runner reported the end).
- A schedule outcome `account-stopped` (migration 0078).

## Stop

`POST /api/v1/accounts/:id/stop`, one D1 batch:
1. open the stop, with the audit row `account.stopped`;
2. cancel every claimed or running job of the account, every Actions job dispatched but not started, and the queued
   children of those jobs: `result.reason = 'account-stopped'`, token hash and lease cleared, `stop_id` set.

A repeat finds the open stop, runs step 2 again (it is idempotent) and answers the same stop; it writes an audit row only
if it cancelled something. Two first presses at once both get the one open stop.

**No new work.** One shared SQL term, "the account has no open stop", sits inside the three writes that hand out jobs, and
inside the statements that start a run, take a run's next step and look for stalled runs. A claim at the same moment lands
either before the stop (which then cancels it) or after it (and is refused). A workspace check fails when a statement that
hands out a job or takes a run's step lacks the term, so later work (parallel jobs, members' computers) inherits it.

**Held, not cancelled.** Other queued jobs stay queued. Runs keep their place. Scheduled slots are recorded as skipped and
the schedule itself is not switched off. Run now, starting a run and the older routine runs answer 409 `account-stopped`. A
message to the PM is stored and answered after the resume.

## What the page may say

| State of a cancelled job | Source |
| --- | --- |
| waiting | default; shown with the computer's last contact and the job's time limit |
| ended | that job's own runner called `finish` (still refused with 409, but recorded once) |
| had not started | no runner held the job when the stop landed (`runner_id IS NULL`, judged in the stop's batch); counted apart, never as ended. A job a runner had claimed but not begun stays waiting |
| outside the console's view | a job running in GitHub Actions, until slice 5 reads GitHub's own run state |

Never from a heartbeat, a later claim or time. The report is the runner's word: a computer that is itself suspect has to be
switched off or disconnected, and the page offers that.

The report has its own audit row, `job.stop-reported`. Of its body only the time and the cost are kept.
It is taken only from a runner that is still connected and still serves the project, judged in the write itself.

If the runner reports a cost with that `finish`, it is added to the month's spend once. Otherwise the cost is unknown,
shown as such, and the month's spend reads "at least".

## Resume

`POST /api/v1/accounts/:id/resume { stopId }`: closes exactly the stop the owner saw (compare-and-set) with the audit row
`account.resumed`. A newer open stop answers 409 `stop-superseded`; a closed one 409 `already-resumed`, which first writes
the owners' notice of that resume if the resume itself could not.

- It lifts nothing else: project pauses, budget stops, runner pauses and switched-off schedules stay.
- Each held run is woken by its own cause, `account-resume`, which releases only what the stop cancelled. A run that was
  waiting for the owner's answer keeps waiting, unless the owner answered while work was stopped: then it takes one step.
  `account-stopped` is its own step outcome, never a failure.
- The resume of a project's own pause follows the same rule from slice 2: a run waiting for the owner's answer keeps waiting
  and goes on once the owner answers. Today that resume makes the run take a step anyway (ADR 0010 is amended).
- Cancelled jobs do not return to the queue. A PM turn the stop cut off while messages waited gets a new `chat` job
  instead, requested by `system:chat` and audited `chat.woken` with the cause `account-resume`. A turn that failed before
  the stop still waits for the owner's Retry, so its messages are neither promised nor answered by the resume.
- A step the stop cancelled still counts towards the run's 20 steps, a safety limit: a run stopped on its last step ends
  there and is started again by the owner.
- `GET /api/v1/accounts/:id/stop` lists beforehand what will start: queued jobs, runs, waiting PM messages.
  A run is judged as the resume's own wake judges it. The same read lists each cancelled job with what is known of it, and
  the projects whose claude.ai sessions the console cannot stop, with the newest one it started: one started just as the
  stop landed shows there too.

## Rights

| Who | Stop | Resume | Read |
| --- | --- | --- | --- |
| Owner of the account | yes, one confirmation | yes, own confirmation; a fresh sign-in as soon as the console has one (ADR 0013) | yes |
| Member, approver | 403 | 403 | only "stopped, since when" |
| Another account | 404 | 404 | 404 |
| CI identity, job, runner | refused | refused | refused |

The button shows only where `ACCOUNT_STOP_OFFERED` is `true`, and that is `false` in every environment until a reviewed
change turns one on. While it is off the
server refuses a new stop as well (409 `account-stop-off`, nothing is written). The resume does not look at the switch, so
a stopped account can always be resumed.

The PM chat gets no action for either. Every owner of the account gets a notice of both (`account.stop`, one per stop and
per resume, under the account's cap of pushes an hour; past it the push waits for the digest, the notice does not). The audit row names the person, or
the sign-in door when no person is linked, never a substitute. Both routes have their own rate limit.

## Threats

| Threat | Answer |
| --- | --- |
| A write already in flight when the stop lands | job writes judge the job again inside their batch; a test covers each one |
| A job claimed, dispatched or exchanged at that moment | the shared term, above |
| An offline runner | its token is already refused; it ends the job when it reconnects, or by itself after about 4.5 minutes without the console (releases before that change: at the job's time limit). The page shows it as waiting |
| The stop itself fails | nothing is half done (one batch). The console shows "stopped" only after the server says so; on a lost answer it reads the state again, and a retry is safe |
| A stale tab resumes a newer stop | compare-and-set on `stopId` |
| Someone in the owner's open session presses resume | accepted by the owner on #1559 (question 3): a notice to every owner and the audit row; a fresh sign-in once the console has one |
| A step after the batch fails (a notice, a GitHub call) | the stop holds; a failed notice is logged and a repeated stop writes it |

**What a stop cannot do.** It closes the console to a job at once; the job's process ends when the runner hears of it. It
does not undo what was already pushed. It does not end claude.ai sessions of projects on the older GitHub tracker. No push
token is issued while work is stopped (ADR 0008); the console never stores one, so ending an issued one is the runner's part (#1567).

## Slices

| # | Slice | Waits for |
| --- | --- | --- |
| 1 | Server: the stop route, the shared term in every statement above, tokens refused, audit. No resume route yet | approval |
| 2 | Server: the resume route with its own wake cause and step outcome, schedules, 409s, "ended" reports, the resume preview, notices | 1 |
| 3 | Console: the control, the confirmation, the stop page, resume | 2 |
| 4 | Console: the banner and every start button, queue and chat wording | 3 |
| 5 | GitHub Actions: ask GitHub to cancel the run and show its state | 2 |

The three routes answer since the end of slice 2. The console's button waits for slice 3.

## Acceptance tests for the server

1. Rights: the table above, on all three routes; a cross-site request is refused.
2. After a stop, a cancelled job's token gets 401 on every kind of job write; its runner gets 409.
3. For each kind of job write: a stop committed between authentication and the batch makes it write nothing.
4. With an open stop the claim, the dispatch and the exchange take nothing; a claim committed just before is cancelled.
5. With an open stop no run starts and no step is taken, by a wake, the recovery sweep or a schedule.
6. A second press cancels a job that became live meanwhile; two first presses at once answer the same stop.
7. A run that waited for the owner still waits after the resume; one answered while work was stopped takes one step; a run whose step the stop cancelled takes one next step.
8. A stale or repeated resume writes nothing but the owners' notice the first one could not (never past the notices'
   retention); a resume lifts no pause, budget stop or schedule switch and requeues no
   cancelled job.
9. Only the job's own runner's `finish` marks it ended, once; its cost is counted once.
10. A failing batch leaves neither a stop nor an audit row.
11. The audit row names the person, or the sign-in door when no person is linked, never another owner.
12. Once the console has a fresh sign-in, a resume without one is refused.
