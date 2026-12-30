import { Hono } from 'hono';
import {
  checkJobReadTokenInput,
  checkSettleJobReadTokenInput,
  isUlid,
  type JobReadSettlementDto,
  type JobReadSettleProblemType,
  type JobReadTokenProblemType,
} from '@shared/contracts';
import { problem, type WorkerHonoEnv } from '@worker/core';
import { JobReadTokensRepo, type JobReadTokenRecord } from '@worker/db';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { isJobReadAllowed, issueJobReadToken, type JobReadOutcome } from '../jobs/read-token';
import { jsonBody } from '../json-body';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { auditOf, heldJobOf, runnerOf, type RunnerIdentity } from './runner-jobs';
import { emptyBodyOf, lostOrChanged, noStore, refused, type TokenRouteContext } from './runner-token-http';

const refuse = refused<JobReadTokenProblemType | JobReadSettleProblemType>;

/** The problem of a request that handed out no token; `issued` never reaches here. */
async function refusalOf(
  c: TokenRouteContext,
  runner: RunnerIdentity,
  jobId: string,
  outcome: Exclude<JobReadOutcome, { kind: 'issued' }>,
  now: string,
): Promise<Response> {
  switch (outcome.kind) {
    case 'isolation':
      return refuse(
        c,
        'read-token-isolation',
        403,
        'Read tokens are given only to a runner that runs jobs as a separate system user',
      );
    case 'repository':
      return refuse(
        c,
        'read-token-repository',
        409,
        'The project has no connected repository with the console app linked to its account',
      );
    case 'used':
      return refuse(c, 'read-token-used', 409, 'This attempt of the job has already had its read token');
    case 'live':
      return refuse(c, 'read-token-live', 409, 'A read token of this job is still live', {
        until: outcome.until,
        ...(outcome.tokenId === null ? {} : { tokenId: outcome.tokenId }),
      });
    case 'rate':
      return refuse(
        c,
        'read-token-rate',
        429,
        'This job has asked for its hourly number of read tokens',
        undefined,
        outcome.retryAfterSeconds,
      );
    case 'not-admitted':
      return lostOrChanged(c, runner, jobId, now);
    case 'stopped':
      return refuse(c, 'read-token-stopped', 503, 'The operator has stopped read tokens for jobs');
    case 'account-stopped':
      return refuse(
        c,
        'read-token-account-stopped',
        409,
        'All work of this account is stopped: no read token is given until it resumes',
      );
    case 'github':
      switch (outcome.failure) {
        case 'permission-missing':
          return refuse(
            c,
            'read-token-permission-missing',
            409,
            'The console app has not been granted Contents read on this repository',
          );
        case 'installation-missing':
          return refuse(
            c,
            'read-token-installation-missing',
            409,
            'GitHub knows no installation of the console app for this repository',
          );
        case 'switched-off':
          return refuse(
            c,
            'read-token-disabled',
            503,
            'Read tokens for jobs are switched off on this console',
          );
        default:
          return refuse(c, 'read-token-github', 502, 'GitHub handed out no token', {
            failure: outcome.failure,
            ...(outcome.githubStatus === null ? {} : { githubStatus: outcome.githubStatus }),
          });
      }
  }
}

function settlementOf(record: JobReadTokenRecord): JobReadSettlementDto {
  if (record.outcome === null || record.settledAt === null || record.revoked === null) {
    throw new Error('a settlement read from a row without a report');
  }
  return {
    tokenId: record.id,
    jobId: record.jobId,
    repositoryId: record.repoId,
    outcome: record.outcome,
    revoked: record.revoked,
    settledAt: record.settledAt,
  };
}

/**
 * `POST /api/v1/runner/jobs/:id/read-token` and `POST …/read-token/:token/settle` (#1695, ADR 0008 "Amendment
 * (#1695)"), on the runner's own JWT. The first hands the runner that holds the job's live lease a GitHub token for its
 * own fetch (`jobs/read-token.ts` judges who may have one); the second takes the runner's report. Neither body names a
 * repository.
 */
export function createRunnerReadTokenRoutes(github: ApiGitHub): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .post('/jobs/:id/read-token', writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
      noStore(c);
      const runner = runnerOf(c);
      const logger = c.get('logger');
      const allowed = await isJobReadAllowed(c.env);
      if (allowed !== 'allowed') {
        logger.info('job read token refused', { reason: allowed, runnerId: runner.runnerId });
        return allowed === 'disabled'
          ? refuse(c, 'read-token-disabled', 503, 'Read tokens for jobs are switched off on this console')
          : refuse(c, 'read-token-stopped', 503, 'The operator has stopped read tokens for jobs');
      }
      const now = new Date();
      const nowIso = now.toISOString();
      const job = await heldJobOf(c, runner, nowIso);
      if (job instanceof Response) {
        logger.info('job read token refused', {
          reason: 'job-not-held',
          status: job.status,
          runnerId: runner.runnerId,
        });
        return job;
      }
      const input = checkJobReadTokenInput(await emptyBodyOf(c));
      if (!input.ok) {
        logger.info('job read token refused', { reason: 'invalid', jobId: job.id });
        return problem(c, {
          type: 'read-token-invalid',
          title: 'Invalid request',
          status: 422,
          detail: 'This request takes no members: the console decides the repository',
          extensions: { field: input.field },
        });
      }
      const country = c.req.header('CF-IPCountry') ?? null;
      const outcome = await issueJobReadToken(
        {
          env: c.env,
          github,
          logger,
          audit: (kind, details) => auditOf(runner, job, new Date().toISOString(), kind, details, country),
        },
        { runnerId: runner.runnerId, isolation: runner.isolation },
        job,
        now,
      );
      if (outcome.kind !== 'issued') {
        logger.info('job read token refused', { reason: outcome.kind, jobId: job.id });
        return refusalOf(c, runner, job.id, outcome, nowIso);
      }
      return c.json(outcome.dto, 201);
    })

    .post('/jobs/:id/read-token/:token/settle', writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
      noStore(c);
      const runner = runnerOf(c);
      const jobId = c.req.param('id');
      const tokenId = c.req.param('token');
      const notFound = (): Response =>
        refuse(c, 'read-token-not-found', 404, 'No read token of this runner has that id');
      if (!isUlid(jobId) || !isUlid(tokenId)) {
        return notFound();
      }
      const input = checkSettleJobReadTokenInput(await jsonBody(c));
      if (!input.ok) {
        return problem(c, {
          type: 'read-token-settle-invalid',
          title: 'Invalid request',
          status: 422,
          detail: input.detail,
          extensions: { field: input.field },
        });
      }
      const repo = new JobReadTokensRepo(c.env.DB);
      const stored = await repo.findToken(tokenId);
      // Another runner's token, another job's, another account's or none at all: one answer.
      if (
        stored === null ||
        stored.jobId !== jobId ||
        stored.runnerId !== runner.runnerId ||
        stored.accountId !== runner.accountId
      ) {
        return notFound();
      }
      const { outcome, revoked } = input.value;
      const now = new Date().toISOString();
      const settled = await repo.settle({
        tokenId,
        jobId,
        runnerId: runner.runnerId,
        outcome,
        revoked,
        now,
        audit: {
          accountId: stored.accountId,
          at: now,
          actorKind: 'runner',
          actor: runner.runnerId,
          kind: 'job.read-token-settled',
          target: jobId,
          details: { grantId: tokenId, repositoryId: stored.repoId, outcome, revoked },
          ipCountry: c.req.header('CF-IPCountry') ?? null,
        },
      });
      switch (settled.kind) {
        case 'settled':
          c.get('logger').info('job read token settled', { jobId, grantId: tokenId, outcome, revoked });
          return c.json(settlementOf(settled.record), 201);
        case 'replayed':
          return c.json(settlementOf(settled.record), 200);
        case 'not-found':
          return notFound();
        case 'not-issued':
          return refuse(c, 'read-token-not-issued', 409, 'This read token was never handed out');
        case 'late':
          return refuse(c, 'read-token-settle-late', 409, 'The report came after the token had long expired');
        case 'conflict':
          return refuse(c, 'read-token-settled', 409, 'This read token already has another report', {
            outcome: settled.record.outcome ?? 'unknown',
          });
      }
    });
}
