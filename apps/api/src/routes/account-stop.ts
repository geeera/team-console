import { Hono } from 'hono';
import {
  ACCOUNT_STOP_JOBS_MAX,
  checkAccountResumeInput,
  type AccountResumeDto,
  type AccountResumePreviewDto,
  type AccountStopDto,
  type AccountStopJobDto,
  type AccountStopPersonDto,
  type AccountStopStatusDto,
} from '@shared/contracts';
import { newUlid, problem, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import {
  AccountStopsRepo,
  AccountsRepo,
  OrchestrationRepo,
  RateLimitsRepo,
  TeamStateRepo,
  rateWindowOf,
  retryAfterOf,
  type AccountStopActor,
  type HeldProjectRecord,
  type StoppedJobDetailRecord,
} from '@worker/db';
import { noticeOwnersOfAccountStop } from '@worker/notices';
import { runContinuesOnResume, wakeAfter } from '@worker/orchestration';
import { auditActorOf, roleIn } from '../auth/scope';
import { wakeChatsAfterResume } from '../chat/chat-wake';
import type { ApiEnv } from '../env';
import { jsonBody } from '../json-body';
import { noticeDepsOf, type NoticePushOptions } from '../notices/notice-deps';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { isAccountStopOffered, ownedAccountOf } from './accounts';

type Context = WorkerContext<ApiEnv>;

/** Presses of one kind per account per minute: a repeat is safe and cheap, so this only bounds a script. */
export const ACCOUNT_STOPS_PER_WINDOW = 10;
const WINDOW_SECONDS = 60;
/** Runs one resume wakes itself; the recovery sweep, which judges a run the same way, wakes the rest. */
export const RESUME_WAKES_MAX = 25;
/** Runs one preview judges, a few reads each: keeps a very large account inside D1's queries per request. */
const PREVIEW_RUNS_MAX = 100;

async function rateRefusal(
  c: Context,
  accountId: string,
  kind: 'stop' | 'resume',
  now: Date,
): Promise<Response | null> {
  const hit = await new RateLimitsRepo(c.env.DB).hit(
    `account-${kind}:${accountId}`,
    rateWindowOf(now.getTime(), WINDOW_SECONDS),
    ACCOUNT_STOPS_PER_WINDOW,
  );
  return hit.allowed
    ? null
    : problem(c, {
        type: 'rate-limited',
        title: 'Too Many Requests',
        status: 429,
        detail: `At most ${String(ACCOUNT_STOPS_PER_WINDOW)} per minute`,
        retryAfter: retryAfterOf(now.getTime(), WINDOW_SECONDS),
      });
}

/** The person who pressed, or the sign-in door when no person is linked to it. */
function pressedBy(c: Context): { readonly by: string; readonly actor: AccountStopActor } {
  const actor = auditActorOf(c.get('identity'));
  return {
    by: actor.actor,
    actor: { actorKind: actor.kind, ipCountry: c.req.header('CF-IPCountry') ?? null },
  };
}

async function stopAccount(c: Context, push: NoticePushOptions): Promise<Response> {
  const account = await ownedAccountOf(c);
  if (account instanceof Response) {
    return account;
  }
  // The resume below never looks at the switch: whatever is stopped can always be resumed.
  if (!isAccountStopOffered(c.env)) {
    return problem(c, {
      type: 'account-stop-off',
      title: 'Conflict',
      status: 409,
      detail: 'Stopping all work is switched off in this console; nothing was stopped',
    });
  }
  const now = new Date();
  const limited = await rateRefusal(c, account.id, 'stop', now);
  if (limited !== null) {
    return limited;
  }
  const { by, actor } = pressedBy(c);
  const { stop, opened, cancelled } = await new AccountStopsRepo(c.env.DB).stop(
    { id: newUlid(now.getTime()), accountId: account.id, at: now.toISOString(), by },
    actor,
  );
  c.get('logger').info('account stopped', { stopId: stop.id, opened, cancelled });
  // Also on a repeat: it writes the notice only if the first press could not.
  await noticeOwnersOfAccountStop(noticeDepsOf(c, push), {
    accountId: account.id,
    stopId: stop.id,
    trigger: 'stopped',
    at: stop.stoppedAt,
  });
  const body: AccountStopDto = { id: stop.id, stoppedAt: stop.stoppedAt, cancelledJobs: cancelled };
  return c.json(body, opened ? 201 : 200);
}

async function resumeAccount(c: Context, push: NoticePushOptions): Promise<Response> {
  const account = await ownedAccountOf(c);
  if (account instanceof Response) {
    return account;
  }
  const input = checkAccountResumeInput(await jsonBody(c));
  if (!input.ok) {
    return problem(c, {
      type: 'account-resume-invalid',
      title: 'Invalid request',
      status: 422,
      detail: input.detail,
      extensions: { field: input.field },
    });
  }
  const now = new Date();
  const limited = await rateRefusal(c, account.id, 'resume', now);
  if (limited !== null) {
    return limited;
  }
  const { by, actor } = pressedBy(c);
  const at = now.toISOString();
  const outcome = await new AccountStopsRepo(c.env.DB).resume(
    { accountId: account.id, stopId: input.value.stopId, at, by },
    actor,
  );
  switch (outcome.kind) {
    case 'stop-not-found':
      return problem(c, { type: 'stop-not-found', title: 'Stop not found', status: 404 });
    case 'stop-superseded':
      return problem(c, {
        type: 'stop-superseded',
        title: 'Conflict',
        status: 409,
        detail: 'The work was stopped again since; read the new stop before resuming',
      });
    case 'already-resumed':
      // Writes the notice only if the resume that lifted the stop could not.
      await noticeOwnersOfAccountStop(noticeDepsOf(c, push), {
        accountId: account.id,
        stopId: input.value.stopId,
        trigger: 'resumed',
        at: outcome.resumedAt,
      });
      return problem(c, {
        type: 'already-resumed',
        title: 'Conflict',
        status: 409,
        detail: 'This stop was already lifted',
      });
    case 'resumed':
      break;
  }
  const logger = c.get('logger');
  logger.info('account resumed', { stopId: outcome.stop.id });
  await noticeOwnersOfAccountStop(noticeDepsOf(c, push), {
    accountId: account.id,
    stopId: outcome.stop.id,
    trigger: 'resumed',
    at,
  });
  // The resume is committed: a wake never fails it, and a stop pressed again meanwhile holds each step in its own write.
  for (const slug of await new OrchestrationRepo(c.env.DB).runProjectsOfAccount(
    account.id,
    RESUME_WAKES_MAX,
  )) {
    await wakeAfter(c.env.DB, logger, slug, 'account-resume', now);
  }
  await wakeChatsAfterResume(c.env.DB, logger, { accountId: account.id, stopId: outcome.stop.id }, now);
  const body: AccountResumeDto = { id: outcome.stop.id, stoppedAt: outcome.stop.stoppedAt, resumedAt: at };
  return c.json(body);
}

const ACTIONS_RUN_ID = /^[1-9]\d{0,19}$/;

function stoppedJobOf(job: StoppedJobDetailRecord): AccountStopJobDto {
  const heldSince = job.startedAt ?? job.claimedAt;
  const state =
    job.confirmedAt !== null
      ? 'ended'
      : job.runner === null
        ? 'not-started'
        : job.dispatch === 'actions'
          ? 'actions'
          : 'waiting';
  return {
    id: job.id,
    projectSlug: job.projectSlug,
    kind: job.kind,
    role: job.role,
    items: job.items,
    state,
    runner: job.runner,
    deadlineAt:
      job.runner === null || heldSince === null
        ? null
        : new Date(Date.parse(heldSince) + job.maxMinutes * 60_000).toISOString(),
    endedAt: job.confirmedAt,
    costUsd: job.costUsd,
    actionsRunUrl:
      job.dispatch === 'actions' && job.actionsRunId !== null && ACTIONS_RUN_ID.test(job.actionsRunId)
        ? `https://github.com/${job.repo}/actions/runs/${job.actionsRunId}`
        : null,
  };
}

async function previewOf(
  c: Context,
  accountId: string,
  held: readonly HeldProjectRecord[],
  now: string,
): Promise<AccountResumePreviewDto> {
  const slugs = held.map((project) => project.slug);
  const budgetStopped = new Set(
    (await new TeamStateRepo(c.env.DB).budgetStopsOf(slugs, now)).map((stop) => stop.projectSlug),
  );
  const free = held.filter((project) => !project.isPaused && !budgetStopped.has(project.slug));
  const withRun = new Set(
    await new OrchestrationRepo(c.env.DB).runProjectsOfAccount(accountId, PREVIEW_RUNS_MAX),
  );
  const continuing = await Promise.all(
    free
      .filter(({ slug }) => withRun.has(slug))
      .map(async ({ slug }) => ((await runContinuesOnResume(c.env.DB, slug, new Date(now))) ? [slug] : [])),
  );
  const slugsWhere = (test: (project: HeldProjectRecord) => boolean): string[] =>
    held.filter(test).map((project) => project.slug);
  return {
    queuedJobs: free.reduce((sum, project) => sum + project.queuedJobs, 0),
    runs: continuing.flat(),
    pmMessages: free.reduce((sum, project) => sum + project.pmMessages, 0),
    pausedProjects: slugsWhere((project) => project.isPaused && !budgetStopped.has(project.slug)),
    budgetStoppedProjects: slugsWhere((project) => budgetStopped.has(project.slug)),
    switchedOffSchedules: slugsWhere((project) => project.isScheduleOn === false),
  };
}

/** Whether and since when the account is stopped, for its people; the stop itself for its owners alone. */
async function readStop(c: Context): Promise<Response> {
  const accountId = c.req.param('id') ?? '';
  const repo = new AccountStopsRepo(c.env.DB);
  if (roleIn(c.get('identity'), c.env, accountId) === 'member') {
    const open = await repo.openOf(accountId);
    const body: AccountStopStatusDto = { stoppedAt: open?.stoppedAt ?? null, details: null };
    return c.json(body);
  }
  const account = await ownedAccountOf(c);
  if (account instanceof Response) {
    return account;
  }
  const stop = await repo.latestOf(account.id);
  if (stop === null) {
    const body: AccountStopStatusDto = { stoppedAt: null, details: null };
    return c.json(body);
  }
  const [cancelled, held, names] = await Promise.all([
    repo.jobsOf(account.id, stop.id, ACCOUNT_STOP_JOBS_MAX),
    repo.heldProjectsOf(account.id, stop.id),
    new AccountsRepo(c.env.DB).ownerDisplayNamesOf(account.id),
  ]);
  const reader = auditActorOf(c.get('identity')).actor;
  // Only a name leaves here: a user id or a sign-in door stays in the audit log.
  const personOf = (by: string): AccountStopPersonDto => ({
    you: by === reader,
    name: names.get(by) ?? null,
  });
  const body: AccountStopStatusDto = {
    stoppedAt: stop.resumedAt === null ? stop.stoppedAt : null,
    details: {
      id: stop.id,
      stoppedAt: stop.stoppedAt,
      stoppedBy: personOf(stop.stoppedBy),
      resumedAt: stop.resumedAt,
      resumedBy: stop.resumedBy === null ? null : personOf(stop.resumedBy),
      jobCount: cancelled.count,
      jobs: cancelled.jobs.map(stoppedJobOf),
      outside: held
        .filter((project) => project.tracker === 'github' || project.lastRoutineAt !== null)
        .map((project) => ({ projectSlug: project.slug, startedAt: project.lastRoutineAt })),
      preview:
        stop.resumedAt === null ? await previewOf(c, account.id, held, new Date().toISOString()) : null,
    },
  };
  return c.json(body);
}

/**
 * `GET` and `POST /api/v1/accounts/:id/stop` and `…/resume {stopId}` (#1559, docs/security/1559-stop-everything.md): an owner of
 * the account cancels all its work under way and holds the rest, reads what became of it, and lifts exactly the stop
 * they saw; a member reads only since when. Every owner gets a notice of a stop and of a resume.
 */
export function createAccountStopRoutes(push: NoticePushOptions): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:id/stop', readStop)
    .post('/:id/stop', writeLimit(SMALL_WRITE_MAX_BYTES), (c) => stopAccount(c, push))
    .post('/:id/resume', writeLimit(SMALL_WRITE_MAX_BYTES), (c) => resumeAccount(c, push));
}
