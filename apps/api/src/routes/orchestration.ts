import { Hono } from 'hono';
import {
  ORCHESTRATE_RUN_CHILDREN_MAX,
  branchNamesItem,
  checkCreateChildJobInput,
  checkOrchestrationCommandInput,
  checkOrchestrationStopInput,
  childBaseFits,
  isJobKindBeforeCutover,
  isJobState,
  isUlid,
  type ChildJobListDto,
  type CreateChildJobInput,
  type JobState,
  type StopMode,
} from '@shared/contracts';
import {
  newUlid,
  problem,
  type ProblemExtensionValue,
  type WorkerContext,
  type WorkerHonoEnv,
} from '@worker/core';
import {
  JobsRepo,
  OrchestrationRepo,
  PullRequestsRepo,
  RunnerRefusedKindsRepo,
  TeamStateRepo,
  currentResolvedViewOf,
  roleEnqueueLimitsOf,
  type BatchWrap,
  type ChildItemRefused,
  type ChildItemsCheck,
  type JobRecord,
  type NewAuditEvent,
  type NewJob,
} from '@worker/db';
import { dispatchActionsJobs } from '../actions/dispatch';
import { withJobTokenHold } from '../auth/job-auth';
import {
  policyActorOfContext,
  trackerAccess,
  trackerProjectOfContext,
} from '../auth/tracker-access.middleware';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { startOrchestrationRun } from '../jobs/orchestration-start';
import { ORCHESTRATION_REQUESTER, wakeAfter } from '@worker/orchestration';
import { liveOrchestratorParentOf } from '../jobs/parent-job';
import { jsonBody } from '../json-body';
import { trackerProjectOf } from '../projects/lookup';
import { readsRows } from '../read-models/tracker-reads';
import { trackerWriteRefusal } from '../tracker/context';
import { PAGE_MAX, SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { accountStopRefusal, accountStopped } from './accounts';
import { actionsOnSubscription, kindNotRun } from './dispatch-problems';
import { jobAuditOf, jobDtoOf, jobDtoViewOf } from './jobs';
import {
  orchestrationDtoOf,
  orchestrationRunDtoOf,
  pastRunDtoOf,
  runHistoryDtoOf,
  type RunReader,
} from './orchestration-run';
import { runPaused } from './team-commands';

type Context = WorkerContext<ApiEnv>;

const P = '/api/v1/projects/:slug';
const LIVE_STATES: ReadonlySet<JobState> = new Set(['queued', 'claimed', 'running']);

function invalid(c: Context, type: string, field: string, detail: string): Response {
  const extensions: Record<string, ProblemExtensionValue> = { field };
  return problem(c, { type, title: 'Invalid request', status: 422, detail, extensions });
}

const jobNotFound = (c: Context): Response =>
  problem(c, { type: 'job-not-found', title: 'Job not found', status: 404 });

/** A malformed id is as unknown as a made-up one, and another project's run as either (#1242). */
const runNotFound = (c: Context): Response =>
  problem(c, { type: 'run-not-found', title: 'Run not found', status: 404 });

const runStopping = (c: Context): Response =>
  problem(c, {
    type: 'orchestration-stopping',
    title: 'Conflict',
    status: 409,
    detail: 'The team run is stopping: it finishes its current jobs and starts nothing new',
  });

const jobExists = (c: Context, detail: string): Response =>
  problem(c, { type: 'job-exists', title: 'Conflict', status: 409, detail });

/**
 * A child is accepted only for an item approved for work (#1567): the item named by its number, never by its text.
 * An unknown item is the body's mistake (422); an item in another state, or a `pr` that is not the item's open pull
 * request, conflicts (409).
 */
function childItemRefusal(c: Context, refused: ChildItemRefused, pr: number | null): Response {
  const item = refused.item;
  c.get('logger').warn('child jobs refused', { type: 'child-item', reason: refused.reason, item });
  switch (refused.reason) {
    case 'unknown':
      return problem(c, {
        type: 'child-item-unknown',
        title: 'Invalid request',
        status: 422,
        detail: `Item ${String(item)} is not an item of this project`,
        extensions: { field: 'items', item },
      });
    case 'pr-not-linked':
      return problem(c, {
        type: 'child-pr-not-linked',
        title: 'Conflict',
        status: 409,
        detail: `Pull request ${String(pr)} is not linked to item ${String(item)}`,
        extensions: { item, pr },
      });
    case 'pr-not-open':
      return problem(c, {
        type: 'child-pr-not-open',
        title: 'Conflict',
        status: 409,
        detail: `Pull request ${String(pr)} of item ${String(item)} is not an open pull request of this project’s repository`,
        extensions: { item, pr },
      });
    case 'pr-not-item':
      return problem(c, {
        type: 'child-pr-not-item',
        title: 'Conflict',
        status: 409,
        detail: `The head branch of pull request ${String(pr)} does not name item ${String(item)}`,
        extensions: { item, pr },
      });
    case 'closed':
    case 'status':
    case 'needs-owner':
    case 'rework-without-pr':
      return problem(c, {
        type: 'child-item-not-approved',
        title: 'Conflict',
        status: 409,
        detail: `Item ${String(item)} is not approved for work: a child takes an open approved item, or an item in progress with its linked pull request`,
        extensions: { item, reason: refused.reason, itemStatus: refused.status },
      });
  }
}

/**
 * What the children insert judges of the items (#1567), where items are console rows; `undefined` on a project still
 * on GitHub Issues, which has none. A `pr` is judged by the console's `pull_requests` row, which a webhook delivery or
 * a sync keeps (no provider read here): as fresh as the last of them.
 */
async function childItemsCheckOf(
  c: Context,
  items: readonly number[],
  pr: number | null,
): Promise<ChildItemsCheck | undefined> {
  const project = trackerProjectOf(trackerProjectOfContext(c));
  if (!readsRows(project)) {
    return undefined;
  }
  if (pr === null) {
    return { items, pr: null };
  }
  const headRef = (await new PullRequestsRepo(c.env.DB).find(project.slug, pr))?.headRef ?? null;
  const keyPrefix = project.keyPrefix ?? '';
  const namedItems =
    headRef === null ? [] : items.filter((item) => branchNamesItem(headRef, keyPrefix, item));
  return { items, pr: { number: pr, headRef, namedItems } };
}

/** `main` takes the hotfix prefix only and `stage` the freeze's `fix` only (`childBaseFits`). */
function childBaseRefusal(c: Context, input: CreateChildJobInput): Response | null {
  if (childBaseFits(input.base, input.branchPrefix)) {
    return null;
  }
  return problem(c, {
    type: 'child-base-prefix',
    title: 'Invalid request',
    status: 422,
    detail: 'base main takes branchPrefix hotfix only, and base stage takes branchPrefix fix only',
    extensions: { field: 'base', base: input.base, branchPrefix: input.branchPrefix },
  });
}

/**
 * The body of a run command (Start, Stop, Continue): `undefined` when there is none, `null` when it is not JSON, which
 * every command's check refuses as a validation problem. Not `jsonBody`: there "no body" and "not JSON" are one, and
 * an empty Stop is the hard cancel, so a broken body must never read as one.
 */
async function commandBodyOf(c: Context): Promise<unknown> {
  const text = await c.req.text();
  if (text.trim() === '') {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // Malformed JSON is the client's input; the parser's message is dropped.
    return null;
  }
}

/** The member-less body of Start and Continue: none at all, or JSON that `checkOrchestrationCommandInput` judges. */
async function commandRefusal(c: Context): Promise<Response | null> {
  const input = checkOrchestrationCommandInput(await commandBodyOf(c));
  return input.ok ? null : invalid(c, 'orchestration-invalid', input.field, input.detail);
}

/**
 * #775: a job is not a tracker write, so a project still on GitHub Issues takes the kinds of
 * `JOB_KINDS_BEFORE_CUTOVER` (team-console runs its console runs there until #437); any other kind waits for the cut-over.
 */
function cutOverRefusal(c: Context, kind: 'orchestrate' | 'task'): Response | null {
  const refusal = trackerWriteRefusal(c, trackerProjectOf(trackerProjectOfContext(c)));
  return refusal !== null && !isJobKindBeforeCutover(kind) ? refusal : null;
}

/**
 * Console-driven orchestration (#1039, #633 slice 1a, ADR 0010), behind the route matrix:
 * - `POST …/orchestration/start|stop` (owner): the run lock and its first step in one batch; Stop is a hard cancel of
 *   every live job of the run in the batch that clears it (owner decision 2026-11-26), or with `{mode: 'graceful'}`
 *   lets the running jobs finish and starts nothing new (#1035).
 * - `POST …/orchestration/continue` (owner, #1035): ends a wait for the owner of any reason with the next step.
 * - `GET …/orchestration` (read): the run as an `OrchestrationDto`.
 * - `GET …/orchestration/run` (the account, #1036): the run view's story, `OrchestrationRunDto`.
 * - `GET …/orchestration/runs` and `…/runs/:run` (the account, #1242): the run history, and one run's story read-only.
 * - `POST …/jobs/:id/children` (the orchestrator job, of itself): `task` jobs for `TASK_ROLES`, one per item.
 * - `GET …/jobs/:id/children` (read).
 * - `POST …/jobs/:id/cancel` (owner): the job and its queued children; the token dies in the same statement.
 * Every write has an `audit_events` row with ids and enums only.
 */
export function createOrchestrationRoutes(github: ApiGitHub): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .post(
      '/:slug/orchestration/start',
      trackerAccess(`POST ${P}/orchestration/start`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => startRun(c, github),
    )
    .post(
      '/:slug/orchestration/stop',
      trackerAccess(`POST ${P}/orchestration/stop`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => stopRun(c),
    )
    .post(
      '/:slug/orchestration/continue',
      trackerAccess(`POST ${P}/orchestration/continue`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => continueRun(c),
    )
    .get('/:slug/orchestration', trackerAccess(`GET ${P}/orchestration`), async (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(await orchestrationDtoOf(c.env.DB, trackerProjectOfContext(c).slug));
    })
    .get('/:slug/orchestration/run', trackerAccess(`GET ${P}/orchestration/run`), async (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(await orchestrationRunDtoOf(c.env.DB, trackerProjectOfContext(c).slug, runReaderOf(c)));
    })
    .get('/:slug/orchestration/runs', trackerAccess(`GET ${P}/orchestration/runs`), async (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(await runHistoryDtoOf(c.env.DB, trackerProjectOfContext(c).slug));
    })
    .get('/:slug/orchestration/runs/:run', trackerAccess(`GET ${P}/orchestration/runs/:run`), async (c) => {
      const runId = c.req.param('run');
      const story = isUlid(runId)
        ? await pastRunDtoOf(c.env.DB, trackerProjectOfContext(c).slug, runId, runReaderOf(c))
        : null;
      if (story === null) {
        return runNotFound(c);
      }
      c.header('Cache-Control', 'no-store');
      return c.json(story);
    })
    .post(
      '/:slug/jobs/:id/children',
      trackerAccess(`POST ${P}/jobs/:id/children`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => createChildren(c, github),
    )
    .get('/:slug/jobs/:id/children', trackerAccess(`GET ${P}/jobs/:id/children`), async (c) =>
      listChildren(c),
    )
    .post(
      '/:slug/jobs/:id/cancel',
      trackerAccess(`POST ${P}/jobs/:id/cancel`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => cancelJob(c),
    );
}

/** #1326: a hold's runner and policy number are the account owner's; #1407: so is what a job cost. */
function runReaderOf(c: Context): RunReader {
  return {
    isOwner: policyActorOfContext(c).kind === 'owner',
    costVisible: jobDtoViewOf(c, trackerProjectOfContext(c)).costVisible,
  };
}

async function startRun(c: Context, github: ApiGitHub): Promise<Response> {
  const row = trackerProjectOfContext(c);
  const refused = await commandRefusal(c);
  if (refused !== null) {
    return refused;
  }
  const notCutOver = cutOverRefusal(c, 'orchestrate');
  if (notCutOver !== null) {
    return notCutOver;
  }
  // The claim holds every job of a paused team anyway; refusing here tells the owner at once, as Run now's panel does.
  if ((await new TeamStateRepo(c.env.DB).get(row.slug)).pausedAt !== null) {
    return runPaused(c);
  }
  const { outcome } = await startOrchestrationRun({
    deps: { env: c.env, github, logger: c.get('logger') },
    project: { slug: row.slug, accountId: row.account_id },
    requestedBy: ORCHESTRATION_REQUESTER,
    now: new Date(),
    auditOf: (at, kind, target, details) => jobAuditOf(c, row.account_id, at, kind, target, details),
    via: 'owner',
  });
  switch (outcome) {
    case 'orchestration-active':
      return problem(c, {
        type: 'orchestration-active',
        title: 'Conflict',
        status: 409,
        detail: 'A team run is already on for this project; stop it first',
      });
    case 'team-paused':
      return runPaused(c);
    case 'account-stopped':
      return accountStopped(c);
    case 'job-exists':
      return jobExists(c, 'An orchestrator job is already queued or running for the project');
    case 'access-source-hosted':
      return actionsOnSubscription(c);
    case 'kind-not-run':
      return kindNotRun(c, 'orchestrate');
    case 'started':
      break;
  }
  return c.json(await orchestrationDtoOf(c.env.DB, row.slug), 201);
}

async function stopRun(c: Context): Promise<Response> {
  const row = trackerProjectOfContext(c);
  const mode = await stopModeOf(c);
  if (mode instanceof Response) {
    return mode;
  }
  const idle = (): Response =>
    problem(c, {
      type: 'orchestration-idle',
      title: 'Conflict',
      status: 409,
      detail: 'No team run is on for this project',
    });
  const run = await new TeamStateRepo(c.env.DB).orchestrationOf(row.slug);
  if (run.runId === null) {
    return idle();
  }
  if (mode === 'graceful') {
    return stopGracefully(c, run.runId, run.steps);
  }
  const at = new Date().toISOString();
  const stopped = await new OrchestrationRepo(c.env.DB).stop(
    row.slug,
    run.runId,
    at,
    jobAuditOf(c, row.account_id, at, 'orchestration.stopped', row.slug, {
      run: run.runId,
      reason: 'owner',
      steps: run.steps,
    }),
  );
  if (!stopped.stopped) {
    // The run ended (or another Stop won) between the read and the batch.
    return idle();
  }
  c.get('logger').info('orchestration stopped', {
    slug: row.slug,
    runId: run.runId,
    cancelled: stopped.cancelled,
  });
  return c.json(await orchestrationDtoOf(c.env.DB, row.slug));
}

/**
 * Continue (#1035): the owner's hand on a run that waits — for an answer given where no wake reaches (on GitHub
 * itself), a step lost twice, a step the owner cancelled or one that ended without a plan. The wake judges the run as
 * D1 holds it, so a second tap finds the new step live and enqueues nothing. The `orchestration.continued` row is
 * written in the batch of what the wake did — the step it took, or the end of the run (the cap, a graceful stop) —
 * and not at all when it did neither (#1131).
 */
async function continueRun(c: Context): Promise<Response> {
  const row = trackerProjectOfContext(c);
  const refused = await commandRefusal(c);
  if (refused !== null) {
    return refused;
  }
  const teamState = new TeamStateRepo(c.env.DB);
  const run = await teamState.orchestrationOf(row.slug);
  if (run.runId === null) {
    return problem(c, {
      type: 'orchestration-idle',
      title: 'Conflict',
      status: 409,
      detail: 'No team run is on for this project',
    });
  }
  if ((await teamState.get(row.slug)).pausedAt !== null) {
    return runPaused(c);
  }
  const stopped = await accountStopRefusal(c, row.account_id);
  if (stopped !== null) {
    return stopped;
  }
  const now = new Date();
  const at = now.toISOString();
  if (await new RunnerRefusedKindsRepo(c.env.DB).isBlocked(row.slug, 'orchestrate', at)) {
    return kindNotRun(c, 'orchestrate');
  }
  await wakeAfter(c.env.DB, c.get('logger'), row.slug, 'continue', now, {
    causeAudit: jobAuditOf(c, row.account_id, at, 'orchestration.continued', row.slug, {
      run: run.runId,
      steps: run.steps,
    }),
  });
  return c.json(await orchestrationDtoOf(c.env.DB, row.slug));
}

/** Stop's body: none or `{}` is the hard cancel, `{mode: 'graceful'}` the graceful stop (#1035). */
async function stopModeOf(c: Context): Promise<StopMode | Response> {
  const input = checkOrchestrationStopInput(await commandBodyOf(c));
  return input.ok ? input.value.mode : invalid(c, 'orchestration-invalid', input.field, input.detail);
}

/**
 * The graceful stop (#1035, owner decision 2026-11-30): the run is marked stopping and its queued jobs cancelled in one
 * batch; the claimed and running ones finish, and the wake ends the run once nothing of it is live — at once here
 * when nothing is. A second press while stopping writes nothing and answers the run as it is. The Stop button and the
 * chat's «стоп» (#1553 slice 3, `wrap` holding its message and receipt) both stop through here.
 */
export async function stopRunGracefully(
  c: Context,
  project: { readonly slug: string; readonly accountId: string },
  run: { readonly runId: string; readonly steps: number },
  now: Date,
  wrap?: BatchWrap,
): Promise<boolean> {
  const at = now.toISOString();
  const outcome = await new OrchestrationRepo(c.env.DB).stopGracefully(
    project.slug,
    run.runId,
    at,
    jobAuditOf(c, project.accountId, at, 'orchestration.stopping', project.slug, {
      run: run.runId,
      steps: run.steps,
    }),
    wrap,
  );
  if (outcome.stopping) {
    c.get('logger').info('orchestration stopping', {
      slug: project.slug,
      runId: run.runId,
      cancelled: outcome.cancelled,
    });
    await wakeAfter(c.env.DB, c.get('logger'), project.slug, 'stop', now);
  }
  return outcome.stopping;
}

async function stopGracefully(c: Context, runId: string, steps: number): Promise<Response> {
  const row = trackerProjectOfContext(c);
  await stopRunGracefully(c, { slug: row.slug, accountId: row.account_id }, { runId, steps }, new Date());
  return c.json(await orchestrationDtoOf(c.env.DB, row.slug));
}

async function createChildren(c: Context, github: ApiGitHub): Promise<Response> {
  const actor = policyActorOfContext(c);
  if (actor.kind !== 'job') {
    // The matrix row admits the orchestrator job only; anything else reaching here is a bug, never an open door.
    throw new Error('a child job request reached the handler without a job actor');
  }
  const row = trackerProjectOfContext(c);
  if (c.req.param('id') !== actor.jobId) {
    return problem(c, {
      type: 'child-not-own-job',
      title: 'Not Found',
      status: 404,
      detail: 'A job mints children of itself only',
    });
  }
  const notCutOver = cutOverRefusal(c, 'task');
  if (notCutOver !== null) {
    return notCutOver;
  }
  const input = checkCreateChildJobInput(await jsonBody(c));
  if (!input.ok) {
    return invalid(c, 'child-job-invalid', input.field, input.detail);
  }
  const baseRefused = childBaseRefusal(c, input.value);
  if (baseRefused !== null) {
    return baseRefused;
  }
  const { role, items, base, branchPrefix, pr } = input.value;
  const parent = await liveOrchestratorParentOf(c.env.DB, actor, row.slug);
  if (parent !== null && parent.kind !== 'orchestrate') {
    // Gap 1 of ADR 0010 (#1035): a slot, burn or kickoff job is an orchestrator too, but its children would carry no
    // run, so Stop could not reach them. Reviews (#612) keep the role-only check.
    c.get('logger').warn('child jobs refused', { type: 'child-parent-kind' });
    return problem(c, {
      type: 'child-parent-kind',
      title: 'Forbidden',
      status: 403,
      detail: 'Children are minted by a console run step (an orchestrate job) only',
    });
  }
  if (parent !== null && (await new TeamStateRepo(c.env.DB).orchestrationOf(row.slug)).stoppingAt !== null) {
    // A graceful stop starts nothing new; a child that races past this check is refused in its insert (#1131).
    return runStopping(c);
  }
  if (parent === null) {
    c.get('logger').warn('child jobs refused', { type: 'child-parent-not-live' });
    return problem(c, {
      type: 'child-parent-not-live',
      title: 'Forbidden',
      status: 403,
      detail: 'Children are minted by a claimed or running orchestrator job of the project',
    });
  }
  // #684: a child takes its role's limits as configured now; the claim stamps the role's model from the same view.
  const limits = roleEnqueueLimitsOf(await currentResolvedViewOf(c.env.DB, row.slug), role, null);
  if (!limits.enabled) {
    return problem(c, {
      type: 'role-disabled',
      title: 'Conflict',
      status: 409,
      detail: 'The team configuration has this role switched off',
      extensions: { role },
    });
  }
  const run = parent.payload['run'];
  if (!isUlid(run)) {
    // Start and the wake give every step its run; a step without one would mint children past the run-wide cap and
    // out of Stop's reach (#1127, #1131).
    c.get('logger').warn('child jobs refused', { type: 'child-parent-no-run' });
    return problem(c, {
      type: 'child-parent-no-run',
      title: 'Forbidden',
      status: 403,
      detail: 'Children are minted by a step of a console run; this step carries no run',
    });
  }
  const now = new Date();
  const at = now.toISOString();
  const entries = items.map((item, index): { readonly job: NewJob; readonly audit: NewAuditEvent } => {
    // One millisecond apart, so the children list (by id) in the order the step asked for them.
    const id = newUlid(now.getTime() + index);
    return {
      job: {
        id,
        // The parent row's, never the request's: a child stays in its parent's account and project.
        accountId: parent.accountId,
        projectSlug: parent.projectSlug,
        kind: 'task',
        role,
        payload: { items: [item], role, base, branchPrefix, pr, run },
        priority: 2,
        requestedBy: `job:${parent.id}`,
        // One live child per item (the 0022 overlap guard), across steps and runs.
        dedupeKey: `${row.slug}:task:${String(item)}`,
        needsLocal: parent.needsLocal,
        maxMinutes: limits.maxMinutes,
        at,
        parentJobId: parent.id,
      },
      audit: jobAuditOf(c, parent.accountId, at, 'job.dispatched', id, {
        kind: 'task',
        role,
        items: [item],
        parent: parent.id,
        run,
        slug: row.slug,
      }),
    };
  });
  const jobs = new JobsRepo(c.env.DB);
  // The parent is judged again inside the batch (#580): a cancel or Stop since authentication wins. So are the run
  // (not stopping, #1131), its run-wide cap (#1127) and, where items are console rows, every item (#1567), so a
  // racing call or status change cannot slip past any of them. A project still on GitHub Issues has no item rows.
  const itemsCheck = await childItemsCheckOf(c, items, pr);
  const enqueued = await withJobTokenHold(c, now, (hold) =>
    new OrchestrationRepo(c.env.DB).enqueueChildren(
      entries,
      { runId: run, max: ORCHESTRATE_RUN_CHILDREN_MAX },
      hold,
      itemsCheck,
    ),
  );
  if (enqueued instanceof Response) {
    return enqueued;
  }
  if (typeof enqueued === 'object' && enqueued.kind === 'run-stopping') {
    return runStopping(c);
  }
  if (typeof enqueued === 'object' && enqueued.kind === 'child-item') {
    return childItemRefusal(c, enqueued, pr);
  }
  if (typeof enqueued === 'object') {
    c.get('logger').warn('child jobs refused', { type: 'run-children-cap', used: enqueued.used });
    return problem(c, {
      type: 'run-children-cap',
      title: 'Conflict',
      status: 409,
      detail: `The team run has minted ${String(enqueued.used)} of its ${String(ORCHESTRATE_RUN_CHILDREN_MAX)} task jobs; this request would pass the cap`,
      extensions: { cap: ORCHESTRATE_RUN_CHILDREN_MAX, used: enqueued.used },
    });
  }
  if (enqueued === 'job-exists') {
    return jobExists(c, 'An item of the request already has a live task job');
  }
  if (enqueued === 'access-source-hosted') {
    return actionsOnSubscription(c);
  }
  const created: JobRecord[] = [];
  for (const { job } of entries) {
    const stored = await jobs.findById(job.id);
    if (stored !== null) {
      created.push(stored);
    }
  }
  // #670: the children are dispatched now when the project runs on GitHub Actions.
  await dispatchActionsJobs({ env: c.env, github, logger: c.get('logger') }, created);
  const answered: JobRecord[] = [];
  for (const job of created) {
    answered.push((await jobs.findById(job.id)) ?? job);
  }
  c.get('logger').info('child jobs created', { slug: row.slug, jobId: parent.id, created: answered.length });
  const view = jobDtoViewOf(c, row);
  const body: ChildJobListDto = { jobs: answered.map((job) => jobDtoOf(job, view)), nextCursor: null };
  c.header('Cache-Control', 'no-store');
  return c.json(body, 201);
}

async function listChildren(c: Context): Promise<Response> {
  const row = trackerProjectOfContext(c);
  const id = c.req.param('id') ?? '';
  const parent = isUlid(id) ? await new JobsRepo(c.env.DB).findInProject(row.slug, id) : null;
  if (parent === null) {
    return jobNotFound(c);
  }
  const state = c.req.query('state');
  const after = c.req.query('after');
  if ((state !== undefined && !isJobState(state)) || (after !== undefined && !isUlid(after))) {
    return problem(c, { type: 'query-invalid', title: 'Invalid request', status: 400 });
  }
  const rows = await new OrchestrationRepo(c.env.DB).childrenOf(row.slug, parent.id, {
    ...(state === undefined ? {} : { state }),
    after: after ?? null,
    limit: PAGE_MAX,
  });
  const page = rows.slice(0, PAGE_MAX);
  const view = jobDtoViewOf(c, row);
  const body: ChildJobListDto = {
    jobs: page.map((job) => jobDtoOf(job, view)),
    nextCursor: rows.length > PAGE_MAX ? (page.at(-1)?.id ?? null) : null,
  };
  c.header('Cache-Control', 'no-store');
  return c.json(body);
}

async function cancelJob(c: Context): Promise<Response> {
  const row = trackerProjectOfContext(c);
  const id = c.req.param('id') ?? '';
  const jobs = new JobsRepo(c.env.DB);
  const job = isUlid(id) ? await jobs.findInProject(row.slug, id) : null;
  if (job === null) {
    return jobNotFound(c);
  }
  const notCancellable = (): Response =>
    problem(c, {
      type: 'job-not-cancellable',
      title: 'Conflict',
      status: 409,
      detail: `The job is ${job.state}`,
    });
  if (!LIVE_STATES.has(job.state)) {
    return notCancellable();
  }
  const at = new Date().toISOString();
  const outcome = await new OrchestrationRepo(c.env.DB).cancel(
    row.slug,
    job.id,
    at,
    jobAuditOf(c, row.account_id, at, 'job.cancelled', job.id, {
      kind: job.kind,
      role: job.role,
      state: job.state,
      slug: row.slug,
    }),
  );
  if (!outcome.cancelled) {
    // It ended (finished, lost, or another cancel) between the read and the batch.
    return problem(c, {
      type: 'job-not-cancellable',
      title: 'Conflict',
      status: 409,
      detail: 'The job ended',
    });
  }
  c.get('logger').info('job cancelled', { slug: row.slug, jobId: job.id, children: outcome.children });
  // #1035: the last live job of a run cancelled wakes it now, not at the next sweep; a cancelled step waits instead.
  await wakeAfter(c.env.DB, c.get('logger'), row.slug, 'cancel', new Date());
  const cancelled = await jobs.findInProject(row.slug, job.id);
  return c.json(cancelled === null ? null : jobDtoOf(cancelled, jobDtoViewOf(c, row)));
}
