import { Hono } from 'hono';
import {
  JOB_LEASE_SECONDS,
  KIND_NOT_RUN,
  RUNNER_CHECK_DEADLINE_SECONDS,
  RUNNER_FRESH_POLL_SECONDS,
  RUNNER_FRESH_WINDOW_SECONDS,
  RUNNER_POLL_SECONDS,
  checkClaimRunnerInput,
  checkFinishJobInput,
  checkHeartbeatInput,
  checkJobEventsInput,
  finishCostOf,
  isRunnerRepositoryRefusedTrigger,
  isRunnerSetupReason,
  isUlid,
  type ClaimResponse,
  type HeartbeatResponse,
  type JobEventsResponse,
  type RunnerCheckClaimResponse,
  type RunnerScopeDto,
} from '@shared/contracts';
import { JOB_TOKEN_PREFIX } from '@shared/redaction';
import {
  errorFieldsOf,
  problem,
  randomOpaqueToken,
  sha256Hex,
  type ProblemExtensionValue,
  type WorkerContext,
  type WorkerHonoEnv,
} from '@worker/core';
import {
  AuditRepo,
  JobsRepo,
  ProjectsRepo,
  RunnerChecksRepo,
  RunnerLimitsRepo,
  RunnerRefusedKindsRepo,
  RunnersRepo,
  TeamStateRepo,
  claimTeamConfigOf,
  type HeldJobRecord,
  type JobRecord,
  type NewAuditEvent,
  type RunnerRecord,
} from '@worker/db';
import { dispatchAdmittedActionsJobs } from '../actions/dispatch';
import type { Identity } from '../auth/auth.types';
import { recordPendingSighting } from '../auth/runner-auth';
import type { ApiEnv } from '../env';
import type { NoticePushOptions } from '../notices/notice-deps';
import { noticeRefusedRepository } from '../notices/refused-repository';
import type { ApiGitHub } from '../github';
import { jsonBody } from '../json-body';
import { SMALL_WRITE_MAX_BYTES, TEXT_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { wakeAfter } from '@worker/orchestration';
import { wakeChatAfterFinish } from '../chat/chat-wake';
import { RUNNER_JOB_VIEW, jobDtoOf } from './jobs';

type Context = WorkerContext<ApiEnv>;
export type RunnerIdentity = Extract<Identity, { kind: 'runner' }>;

export function runnerOf(c: Context): RunnerIdentity {
  const identity = c.get('identity');
  if (identity.kind !== 'runner') {
    // The route scope admits `runner` alone; anything else here is a bug, never an open door.
    throw new Error('runner route reached without a runner identity');
  }
  return identity;
}

/** Runs a finish may start for the jobs it unblocked: one slot freed, and a little room for a role that was waiting. */
const FINISH_DISPATCH_MAX = 2;

/** A 256-bit opaque job token under the prefix the redactor knows (ADR 0006 decision 8, ADR 0008 decision 1). */
function newJobToken(): string {
  return randomOpaqueToken(JOB_TOKEN_PREFIX);
}

/** A body text as JSON, or `undefined` when it is not JSON (the input check then refuses it, naming the body). */
function parsedJsonOf(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    // Malformed JSON is the client's input, answered as a validation problem; the parser's message is dropped.
    return undefined;
  }
}

function invalid(c: Context, type: string, field: string, detail: string): Response {
  const extensions: Record<string, ProblemExtensionValue> = { field };
  return problem(c, { type, title: 'Invalid request', status: 422, detail, extensions });
}

/**
 * The idle claim's `Retry-After` (#1059, T9): `RUNNER_FRESH_POLL_SECONDS` for a self-hosted runner the server enrolled
 * less than `RUNNER_FRESH_WINDOW_SECONDS` ago, so the wizard's check is picked up within seconds; the idle interval for
 * every other. Judged on the stored `enrolled_at`, never on anything the runner sends. A revoked runner never gets
 * here (the door answers 401), nor does an `actions-ephemeral` one (403 above).
 */
function idlePollSecondsOf(stored: RunnerRecord | null, now: Date): number {
  const fresh =
    stored !== null &&
    !stored.hosted &&
    stored.isolation !== 'actions-ephemeral' &&
    stored.revokedAt === null &&
    now.getTime() - Date.parse(stored.enrolledAt) < RUNNER_FRESH_WINDOW_SECONDS * 1000;
  return fresh ? RUNNER_FRESH_POLL_SECONDS : RUNNER_POLL_SECONDS;
}

/**
 * The idle answer of a runner the limits policy holds at zero (#1326 §4.2): poll again at the reset when it is sooner
 * than the idle interval, else at the idle interval — never later, so presence (`RUNNER_ONLINE_WINDOW_SECONDS`), a
 * check and a policy change are still picked up. At least one second.
 */
export function heldPollSecondsOf(until: string | null, now: Date, idle: number): number {
  const untilMs = until === null ? Number.NaN : Date.parse(until);
  if (!Number.isFinite(untilMs)) {
    return idle;
  }
  return Math.max(1, Math.min(idle, Math.ceil((untilMs - now.getTime()) / 1000)));
}

/** `job` as the live job of the runner `runnerId` under its scope; another runner's or a finished one is 404/409. */
function judgeHeld(
  c: Context,
  job: HeldJobRecord | null,
  runnerId: string,
  now: string,
): JobRecord | Response {
  // The scope is judged again (#490 review, #775) by the claim's own term, read with the job (#794, D3 included): a
  // project the runner lost since the claim is no longer its.
  if (job === null || job.runnerId !== runnerId || !job.runnerServes) {
    return problem(c, { type: 'job-not-found', title: 'Job not found', status: 404 });
  }
  if (job.state !== 'claimed' && job.state !== 'running') {
    return problem(c, {
      type: 'job-finished',
      title: 'Conflict',
      status: 409,
      detail: `The job is ${job.state}`,
    });
  }
  if (job.leaseUntil === null || job.leaseUntil < now) {
    return problem(c, { type: 'job-lease-expired', title: 'Conflict', status: 409 });
  }
  return job;
}

/** The job behind `:id` as this runner's live job, judged on the stored runner row in the same read (#794). */
export async function heldJobOf(
  c: Context,
  runner: RunnerIdentity,
  now: string,
): Promise<JobRecord | Response> {
  const id = c.req.param('id') ?? '';
  const job = isUlid(id) ? await new JobsRepo(c.env.DB).findHeldById(id) : null;
  if (job !== null && job.runnerId === runner.runnerId && !job.runnerServes) {
    // The stored row no longer serves it: a revoke since authentication answers as the runner door does.
    return lostWriteRefusal(c, runner, job.id, now);
  }
  return judgeHeld(c, job, runner.runnerId, now);
}

/** #1562: read before the finish, which deletes an ephemeral runner's readings. An estimate never costs a job its finish. */
async function limitShareOf(
  c: Context,
  runner: RunnerIdentity,
  job: JobRecord,
  now: string,
): Promise<number | null> {
  if (job.claimedAt === null) {
    return null;
  }
  try {
    return await new RunnerLimitsRepo(c.env.DB).weeklyShareOf(runner.runnerId, job.claimedAt, now);
  } catch (error: unknown) {
    c.get('logger').error('job finished with an unknown limit share', {
      jobId: job.id,
      error: errorFieldsOf(error),
    });
    return null;
  }
}

/** The scope as the claim applied it (#775): the stored row plus the effective project list, D3 included. */
async function scopeOf(repo: RunnersRepo, runner: RunnerRecord): Promise<RunnerScopeDto> {
  const served = await repo.servedProjectsOf(runner.accountId, runner.id);
  return {
    projectScope: runner.projectScope,
    allowedProjects: runner.allowedProjects,
    projects: served.map((project) => project.slug),
  };
}

/**
 * The answer for a guarded write that took nothing (#553). The write judged the stored runner row, which can have
 * changed since authentication; this re-reads it so a revoke answers as the runner door does (401 `runner-revoked`)
 * and a narrowing as a job that is no longer this runner's (404). Read only on this refusal path, never per call.
 */
export async function lostWriteRefusal(
  c: Context,
  runner: RunnerIdentity,
  jobId: string,
  now: string,
): Promise<Response> {
  const [job, stored] = await Promise.all([
    new JobsRepo(c.env.DB).findHeldById(jobId),
    new RunnersRepo(c.env.DB).findById(runner.runnerId),
  ]);
  if (stored === null || stored.revokedAt !== null) {
    c.get('logger').warn('runner rejected', { reason: 'runner-revoked' });
    return problem(c, { type: 'runner-revoked', title: 'Unauthorized', status: 401 });
  }
  // `runnerServes` holds the account equality of the stored row; a row of another account (impossible past 0021's
  // identity trigger) serves nothing.
  const judged = judgeHeld(c, stored.accountId === runner.accountId ? job : null, runner.runnerId, now);
  return judged instanceof Response
    ? judged
    : problem(c, { type: 'job-lease-expired', title: 'Conflict', status: 409 });
}

/**
 * A finish refused because "Stop everything" (#1559) cancelled the job is still its runner's word that the job ended:
 * recorded once, with its cost, whatever the answer. Only that runner's own job; nothing else of the body is kept.
 */
async function recordStoppedEnd(c: Context, runner: RunnerIdentity, at: Date): Promise<void> {
  const id = c.req.param('id') ?? '';
  const jobs = new JobsRepo(c.env.DB);
  const job = isUlid(id) ? await jobs.findStoppedUnreported(id, runner.runnerId) : null;
  if (job === null) {
    return;
  }
  const input = checkFinishJobInput(await jsonBody(c));
  if (!input.ok) {
    c.get('logger').warn('end of a stopped job not recorded', { jobId: job.id, field: input.field });
    return;
  }
  const now = at.toISOString();
  const costUsd = finishCostOf(input.value.metrics);
  const recorded = await jobs.reportStopped(
    job.id,
    runner.runnerId,
    now,
    costUsd,
    auditOf(
      runner,
      job,
      now,
      'job.stop-reported',
      { stopId: job.stopId, kind: job.kind, slug: job.projectSlug, costKnown: costUsd !== null },
      c.req.header('CF-IPCountry') ?? null,
    ),
    budgetPauseAuditOf(job, now),
  );
  if (recorded) {
    c.get('logger').info('stopped job reported ended', { jobId: job.id, stopId: job.stopId });
  }
}

/** `recordStoppedEnd` beside a refusal: its own failure is logged and never replaces the answer the runner is due. */
async function noteStoppedEnd(c: Context, runner: RunnerIdentity, at: Date): Promise<void> {
  try {
    await recordStoppedEnd(c, runner, at);
  } catch (error: unknown) {
    c.get('logger').error('end of a stopped job not recorded', { error: errorFieldsOf(error) });
  }
}

/** The `team.paused` row of the finish that reaches the project's monthly budget (#684). */
function budgetPauseAuditOf(
  job: Pick<JobRecord, 'id' | 'accountId' | 'projectSlug'>,
  at: string,
): NewAuditEvent {
  return {
    accountId: job.accountId,
    at,
    actorKind: 'system',
    actor: 'budget',
    kind: 'team.paused',
    target: job.projectSlug,
    details: { reason: 'budget', jobId: job.id },
    ipCountry: null,
  };
}

export function auditOf(
  runner: RunnerIdentity,
  job: Pick<JobRecord, 'id' | 'accountId'>,
  at: string,
  kind: NewAuditEvent['kind'],
  details: Readonly<Record<string, unknown>>,
  ipCountry: string | null,
): NewAuditEvent {
  return {
    accountId: job.accountId,
    at,
    actorKind: 'runner',
    actor: runner.runnerId,
    kind,
    target: job.id,
    details,
    ipCountry,
  };
}

/**
 * `POST /api/v1/runner/jobs/claim|:id/heartbeat|:id/events|:id/finish` (#467, ADR 0006 "Claim", "Run", "Report";
 * ADR 0008 decisions 2, 8 and 12). The runner identity comes from its JWT (`runner-auth.ts`); the claim is
 * `JobsRepo.claim`, one UPDATE that holds the account match, the allow-list, the pause and the placement policy; the
 * job token it mints is accepted only with this runner's JWT (`job-auth.ts`, R4). Events and the finish summary go
 * through the shared redactor before an append-only row takes them.
 */
export function createRunnerJobRoutes(
  github: ApiGitHub,
  notices: NoticePushOptions,
): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .post('/jobs/claim', writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
      const runner = runnerOf(c);
      const logger = c.get('logger');
      // ADR 0008 decision 8: a runner without isolation serves fixture environments only.
      if (runner.isolation === 'none' && c.env.ENVIRONMENT === 'production') {
        logger.warn('claim refused', { reason: 'runner-isolation-none', runnerId: runner.runnerId });
        return problem(c, { type: 'runner-isolation-none', title: 'Forbidden', status: 403 });
      }
      // #668: an Actions identity holds the one job its exchange claimed and never pulls another.
      if (runner.isolation === 'actions-ephemeral') {
        logger.warn('claim refused', { reason: 'runner-isolation-ephemeral', runnerId: runner.runnerId });
        return problem(c, { type: 'runner-isolation-ephemeral', title: 'Forbidden', status: 403 });
      }
      const input = checkClaimRunnerInput(await jsonBody(c));
      if (!input.ok) {
        return invalid(c, 'claim-invalid', input.field, input.detail);
      }
      const runners = new RunnersRepo(c.env.DB);
      const now = new Date();
      const nowIso = now.toISOString();
      const jobs = new JobsRepo(c.env.DB);
      // #775 (SECURITY question 7): the declaration is stored before the claim reads it, so the claim's `AND` term
      // judges the stored row; a hosted or ephemeral identity's declaration is ignored by the write itself. #824: a
      // change cancels in the same batch the live jobs D3 no longer lets the runner serve, as a scope write does.
      if (
        input.value.accessSources !== undefined &&
        (await runners.setAccessSources(
          runner.runnerId,
          input.value.accessSources,
          jobs.cancelUnservedStatements(runner.runnerId, nowIso),
        ))
      ) {
        logger.info('runner declared access sources', {
          runnerId: runner.runnerId,
          accessSources: input.value.accessSources,
        });
      }
      // #1059 (S1): the stored declaration gates the owner's enqueue only; delivery below reads this body's.
      if (
        input.value.checks !== undefined &&
        (await runners.setChecks(runner.runnerId, input.value.checks))
      ) {
        logger.info('runner declared checks', { runnerId: runner.runnerId, checks: input.value.checks });
      }
      // N8: presence is recorded only now, so a runner that reads as online is already declared.
      const authenticated = c.get('pendingSighting') ?? null;
      await recordPendingSighting(c, logger);
      const teamState = new TeamStateRepo(c.env.DB);
      const lapsed = await jobs.requeueLapsed(nowIso);
      for (const lost of lapsed.lost) {
        await teamState.recordOutcome(lost.projectSlug, 'failed', nowIso);
      }
      // #1059: a check goes ahead of queued jobs (at most 30 s, and the owner is watching). This poll then claims no
      // job; the answer names the check alone, with no job, token, scope or team configuration (S2).
      const check = await new RunnerChecksRepo(c.env.DB).pickUp(
        runner.accountId,
        runner.runnerId,
        input.value.checks ?? [],
        nowIso,
      );
      if (check !== null) {
        logger.info('runner check picked up', {
          checkId: check.id,
          runnerId: runner.runnerId,
          kind: check.kind,
        });
        const answer: RunnerCheckClaimResponse = {
          check: { id: check.id, kind: check.kind, deadlineSeconds: RUNNER_CHECK_DEADLINE_SECONDS },
        };
        return c.json(answer);
      }
      // #1326 §4.2: the account's limits policy for this runner, from its own readings, both keyed by the JWT's ids —
      // never by anything in the body. It lowers the runner's cap; at 0 the claim is not even tried.
      const policyCap = (
        await new RunnerLimitsRepo(c.env.DB).capsOf(runner.accountId, [runner.runnerId], now)
      ).get(runner.runnerId);
      const token = newJobToken();
      const job = await jobs.claim({
        runnerId: runner.runnerId,
        accountId: runner.accountId,
        local: runner.capabilities.local,
        tokenHash: await sha256Hex(token),
        now: nowIso,
        leaseUntil: new Date(now.getTime() + JOB_LEASE_SECONDS * 1000).toISOString(),
        runnerCap: policyCap?.cap ?? null,
      });
      if (job === null) {
        const idle = idlePollSecondsOf(authenticated ?? (await runners.findById(runner.runnerId)), now);
        if (policyCap?.cap === 0) {
          logger.info('claim held by the limits policy', {
            runnerId: runner.runnerId,
            basis: policyCap.basis,
          });
        }
        c.header(
          'Retry-After',
          String(policyCap?.cap === 0 ? heldPollSecondsOf(policyCap.until, now, idle) : idle),
        );
        return c.body(null, 204);
      }
      const stored = await runners.findInAccount(runner.accountId, runner.runnerId);
      if (stored === null) {
        // The claim just wrote this runner's id on the job; a missing row is a bug, never an open door.
        throw new Error('the claiming runner has no row');
      }
      await jobs.appendEvents(
        job.id,
        runner.runnerId,
        [
          {
            level: 'info',
            kind: 'notice',
            payload: { claimed: true, runnerId: runner.runnerId, attempt: job.attempt },
          },
        ],
        nowIso,
      );
      const country = c.req.header('CF-IPCountry') ?? null;
      await new AuditRepo(c.env.DB).append(
        auditOf(
          runner,
          job,
          nowIso,
          'job.claimed',
          { kind: job.kind, slug: job.projectSlug, attempt: job.attempt, country },
          country,
        ),
      );
      logger.info('job claimed', { jobId: job.id, runnerId: runner.runnerId, kind: job.kind });
      const repository = await new ProjectsRepo(c.env.DB).linkedRepositoryOf(job.accountId, job.projectSlug);
      const body: ClaimResponse = {
        job: jobDtoOf(job, RUNNER_JOB_VIEW),
        jobToken: token,
        leaseSeconds: JOB_LEASE_SECONDS,
        // #775: the scope as this claim applied it; the runner holds itself to it, not to the enrol-time copy.
        scope: await scopeOf(runners, stored),
        // #687: the stamped revision's view; a change after this claim applies to the next one.
        ...(await claimTeamConfigOf(c.env.DB, job)),
        ...(repository === null ? {} : { repository }),
      };
      return c.json(body);
    })

    .post('/jobs/:id/heartbeat', writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
      const runner = runnerOf(c);
      const now = new Date();
      const job = await heldJobOf(c, runner, now.toISOString());
      if (job instanceof Response) {
        return job;
      }
      // No body at all is a beat without a report, as an older runner (or a job's own beat through the socket) sends.
      const raw = await c.req.text();
      const input = checkHeartbeatInput(raw.trim() === '' ? {} : parsedJsonOf(raw), now);
      if (!input.ok) {
        return invalid(c, 'job-heartbeat-invalid', input.field, input.detail);
      }
      // The lease never runs past the job's wall-clock limit (#490 review): `maxMinutes` is a server-side cap, not
      // only the runner's kill, counted from the start (or the claim, before any `started` event).
      const since = Date.parse(job.startedAt ?? job.claimedAt ?? now.toISOString());
      const deadline = since + job.maxMinutes * 60 * 1000;
      if (deadline <= now.getTime()) {
        return problem(c, {
          type: 'job-lease-expired',
          title: 'Conflict',
          status: 409,
          detail: 'The job is past its maxMinutes',
        });
      }
      const leaseUntil = new Date(Math.min(now.getTime() + JOB_LEASE_SECONDS * 1000, deadline)).toISOString();
      if (
        !(await new JobsRepo(c.env.DB).heartbeat(
          job.id,
          runner.runnerId,
          now.toISOString(),
          leaseUntil,
          input.value.watch ?? null,
        ))
      ) {
        return lostWriteRefusal(c, runner, job.id, now.toISOString());
      }
      // #1326: the usage-window readings, keyed by the JWT's runner and account alone. The lease matters more than a
      // reading, so a failed write is logged by name and the beat still succeeds.
      if (input.value.limits !== undefined) {
        try {
          await new RunnerLimitsRepo(c.env.DB).record(
            runner.runnerId,
            runner.accountId,
            input.value.limits,
            now,
          );
        } catch (error: unknown) {
          c.get('logger').warn('limit readings not recorded', {
            runnerId: runner.runnerId,
            error: error instanceof Error ? error.name : 'unknown',
          });
        }
      }
      const body: HeartbeatResponse = { leaseUntil };
      return c.json(body);
    })

    .post('/jobs/:id/events', writeLimit(TEXT_WRITE_MAX_BYTES), async (c) => {
      const runner = runnerOf(c);
      const now = new Date().toISOString();
      const job = await heldJobOf(c, runner, now);
      if (job instanceof Response) {
        return job;
      }
      const input = checkJobEventsInput(await jsonBody(c));
      if (!input.ok) {
        return invalid(c, 'job-events-invalid', input.field, input.detail);
      }
      const written = await new JobsRepo(c.env.DB).appendEvents(
        job.id,
        runner.runnerId,
        input.value.events,
        now,
      );
      if (!written.held) {
        return lostWriteRefusal(c, runner, job.id, now);
      }
      if (written.capped) {
        c.get('logger').warn('job events capped', { jobId: job.id });
      }
      const body: JobEventsResponse = { lastSeq: written.lastSeq, capped: written.capped };
      return c.json(body, 201);
    })

    .post('/jobs/:id/finish', writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
      const runner = runnerOf(c);
      const now = new Date().toISOString();
      const job = await heldJobOf(c, runner, now);
      if (job instanceof Response) {
        await noteStoppedEnd(c, runner, new Date(now));
        return job;
      }
      const input = checkFinishJobInput(await jsonBody(c));
      if (!input.ok) {
        return invalid(c, 'job-finish-invalid', input.field, input.detail);
      }
      const country = c.req.header('CF-IPCountry') ?? null;
      const logger = c.get('logger');
      // #684: the CLI's own figure, a floor of what the job spent (ADR 0009 d.6); none reported counts as nothing.
      const costUsd = finishCostOf(input.value.metrics);
      if (costUsd === null) {
        logger.info('job finished without a cost', { jobId: job.id, slug: job.projectSlug });
      }
      const limitShare = await limitShareOf(c, runner, job, now);
      // A setup refusal (#1612) carries its reason and nothing else: any other figure means something ran.
      const { reason, ...otherMetrics } = input.value.metrics;
      const setupRefusal =
        input.value.result === 'failed' && isRunnerSetupReason(reason) ? reason : undefined;
      const hasRun = Object.keys(otherMetrics).length > 0;
      const finished = await new JobsRepo(c.env.DB).finish(
        job.id,
        runner.runnerId,
        input.value,
        now,
        auditOf(
          runner,
          job,
          now,
          'job.finished',
          {
            result: input.value.result,
            kind: job.kind,
            slug: job.projectSlug,
            acted: input.value.acted,
            ...(setupRefusal === undefined ? {} : { refused: setupRefusal }),
          },
          country,
        ),
        {
          costUsd: costUsd ?? 0,
          pauseAudit: budgetPauseAuditOf(job, now),
        },
        limitShare,
      );
      if (!finished) {
        await noteStoppedEnd(c, runner, new Date());
        return lostWriteRefusal(c, runner, job.id, now);
      }
      // #1734: before the wake below, so the refused step is not followed by another that would be refused alike.
      const isKindRefused = setupRefusal === KIND_NOT_RUN && !hasRun;
      if (isKindRefused) {
        await new RunnerRefusedKindsRepo(c.env.DB).record(runner.runnerId, job.kind, now);
      }
      // A usage or rate limit (#571) is the runner's quota, not the project's fault: the streak leaves it out, but only
      // while this runner holds a pause (#596) — `metrics.reason` alone is the runner's say-so. A setup refusal (#1612)
      // has the same budget and no pause, and only while nothing ran.
      const streakReason = setupRefusal !== undefined && hasRun ? undefined : reason;
      // A kind the release does not run (#1734) has no budget: it is no outcome of the project's work at all, it is held
      // back from this runner from now on, and a runner restarted often must not spend its way back to the pause.
      const streak = isKindRefused
        ? { paused: false, excluded: true }
        : await new TeamStateRepo(c.env.DB).recordOutcome(
            job.projectSlug,
            input.value.result,
            now,
            {
              accountId: job.accountId,
              at: now,
              actorKind: 'system',
              actor: 'failure-streak',
              kind: 'team.paused',
              target: job.projectSlug,
              details: { reason: 'failure-streak', jobId: job.id },
              ipCountry: null,
            },
            {
              reason: streakReason,
              runnerId: runner.runnerId,
              accountId: runner.accountId,
              audit: auditOf(
                runner,
                job,
                now,
                'job.streak-excluded',
                { reason: streakReason, slug: job.projectSlug },
                country,
              ),
            },
            job.id,
          );
      if (streak.paused) {
        logger.warn('team paused on the failure streak', { slug: job.projectSlug });
      }
      if (streak.excluded) {
        logger.info('failure left out of the streak', {
          jobId: job.id,
          runnerId: runner.runnerId,
          reason: streakReason,
        });
      }
      if (!hasRun && isRunnerRepositoryRefusedTrigger(setupRefusal)) {
        await noticeRefusedRepository(c, notices, job, setupRefusal, now);
      }
      // #1039: any finish may be the last live job of a console run, so the run's next step is judged once, here.
      await wakeAfter(c.env.DB, logger, job.projectSlug, 'finish', new Date(now));
      // #17 (ADR 0011 decision 3): a chat job that finished while a newer owner message waited wakes the next PM turn.
      await wakeChatAfterFinish(c.env.DB, logger, job, input.value.result, new Date(now));
      // #716, #746: this job's slot is free, so the account's Actions jobs held back by a role's `max_parallel` or by the
      // account's entitled concurrency get their run now rather than at the next sweep, whichever way this job ran. The
      // dispatch's own write judges admission; nothing here can start one too many. No waiting job reads nothing more.
      await dispatchAdmittedActionsJobs(
        { env: c.env, github, logger },
        { accountId: job.accountId, limit: FINISH_DISPATCH_MAX },
      );
      const updated = await new JobsRepo(c.env.DB).findById(job.id);
      return c.json(updated === null ? null : jobDtoOf(updated, RUNNER_JOB_VIEW));
    });
}
