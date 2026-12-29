import { Hono } from 'hono';
import {
  checkJobPushTokenInput,
  checkSettleJobPushTokenInput,
  isUlid,
  type JobPushSettlementDto,
  type JobPushSettleProblemType,
  type JobPushTokenProblemType,
} from '@shared/contracts';
import { problem, type WorkerHonoEnv } from '@worker/core';
import { JobPushTokensRepo, type JobPushTokenRecord } from '@worker/db';
import type { ApiEnv } from '../env';
import type { ApiGitHub } from '../github';
import { isJobPushAllowed, issueJobPushToken, type JobPushOutcome } from '../jobs/push-token';
import { jsonBody } from '../json-body';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { auditOf, heldJobOf, runnerOf, type RunnerIdentity } from './runner-jobs';
import { emptyBodyOf, lostOrChanged, noStore, refused, type TokenRouteContext } from './runner-token-http';

const refuse = refused<JobPushTokenProblemType | JobPushSettleProblemType>;

/** The problem of a token request that handed out no token; `issued` never reaches here. */
async function refusalOf(
  c: TokenRouteContext,
  runner: RunnerIdentity,
  jobId: string,
  outcome: Exclude<JobPushOutcome, { kind: 'issued' }>,
  now: string,
): Promise<Response> {
  switch (outcome.kind) {
    case 'kind':
      return refuse(c, 'vcs-token-kind', 403, 'Push tokens are given for task jobs only');
    case 'isolation':
      return refuse(
        c,
        'vcs-token-isolation',
        403,
        'Push tokens are given only to a runner that runs jobs as a separate system user',
      );
    case 'run-stopped':
      return refuse(c, 'vcs-token-run-stopped', 409, 'The console run of this job has ended or is stopping', {
        reason: outcome.reason,
      });
    case 'repository':
      return refuse(
        c,
        'vcs-token-repository',
        409,
        'The project has no connected repository with the console app linked to its account',
      );
    case 'item':
      return refuse(c, 'vcs-token-item', 409, 'The job’s item does not admit a push', {
        reason: outcome.reason,
      });
    case 'rework':
      return refuse(
        c,
        'vcs-token-rework',
        409,
        'A job that reworks a pull request gets no push token until the console records the pull requests it opens',
      );
    case 'branch':
      return refuse(c, 'vcs-token-branch', 409, 'The console decides no allowed branch for this job', {
        reason: outcome.reason,
      });
    case 'live':
      // The id only for the runner's own issued token: it settles a hand-over it never received as `unused`.
      return refuse(c, 'vcs-token-live', 409, 'A push token of this job is still live', {
        until: outcome.until,
        ...(outcome.tokenId === null ? {} : { tokenId: outcome.tokenId }),
      });
    case 'rate':
      return refuse(
        c,
        'vcs-token-rate',
        429,
        'This job has asked for its hourly number of push tokens',
        undefined,
        outcome.retryAfterSeconds,
      );
    case 'not-admitted':
      return lostOrChanged(c, runner, jobId, now);
    case 'stopped':
      return refuse(c, 'vcs-token-stopped', 503, 'The operator has stopped push tokens for jobs');
    case 'account-stopped':
      return refuse(
        c,
        'vcs-token-account-stopped',
        409,
        'All work of this account is stopped: no push token is given until it resumes',
      );
    case 'github':
      if (outcome.failure === 'permission-missing') {
        return refuse(
          c,
          'vcs-token-permission-missing',
          409,
          'The console app has not been granted Contents write on this repository',
        );
      }
      if (outcome.failure === 'installation-missing') {
        return refuse(
          c,
          'vcs-token-installation-missing',
          409,
          'GitHub knows no installation of the console app for this repository',
        );
      }
      if (outcome.failure === 'write-disabled') {
        return refuse(c, 'vcs-token-disabled', 503, 'Push tokens for jobs are switched off on this console');
      }
      return refuse(c, 'vcs-token-github', 502, 'GitHub handed out no token', {
        failure: outcome.failure,
        ...(outcome.githubStatus === null ? {} : { githubStatus: outcome.githubStatus }),
      });
  }
}

function settlementOf(record: JobPushTokenRecord): JobPushSettlementDto {
  if (record.outcome === null || record.settledAt === null || record.revoked === null) {
    throw new Error('a settlement read from a row without a report');
  }
  return {
    tokenId: record.id,
    jobId: record.jobId,
    repositoryId: record.repoId,
    branch: record.branch,
    outcome: record.outcome,
    sha: record.pushedSha,
    revoked: record.revoked,
    settledAt: record.settledAt,
  };
}

/**
 * `POST /api/v1/runner/jobs/:id/vcs-token` and `POST …/vcs-token/:token/settle` (#1371 token slice 1, ADR 0008
 * "Amendment (#1371)"), on the runner's own JWT. The first hands the runner that holds the job's live lease a GitHub
 * token for one push (`jobs/push-token.ts` judges who may have one); the second takes the runner's report of what that
 * token did, the console's record of the push. Neither body names a repository, branch or commit to push to.
 */
export function createRunnerPushTokenRoutes(github: ApiGitHub): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .post('/jobs/:id/vcs-token', writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
      noStore(c);
      const runner = runnerOf(c);
      const logger = c.get('logger');
      const allowed = await isJobPushAllowed(c.env);
      if (allowed !== 'allowed') {
        logger.info('job push token refused', { reason: allowed, runnerId: runner.runnerId });
        return allowed === 'disabled'
          ? refuse(c, 'vcs-token-disabled', 503, 'Push tokens for jobs are switched off on this console')
          : refuse(c, 'vcs-token-stopped', 503, 'The operator has stopped push tokens for jobs');
      }
      const now = new Date();
      const nowIso = now.toISOString();
      const job = await heldJobOf(c, runner, nowIso);
      if (job instanceof Response) {
        logger.info('job push token refused', {
          reason: 'job-not-held',
          status: job.status,
          runnerId: runner.runnerId,
        });
        return job;
      }
      const input = checkJobPushTokenInput(await emptyBodyOf(c));
      if (!input.ok) {
        logger.info('job push token refused', { reason: 'invalid', jobId: job.id });
        return problem(c, {
          type: 'vcs-token-invalid',
          title: 'Invalid request',
          status: 422,
          detail: 'This request takes no members: the console decides repository, branch and expected head',
          extensions: { field: input.field },
        });
      }
      const country = c.req.header('CF-IPCountry') ?? null;
      const outcome = await issueJobPushToken(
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
        logger.info('job push token refused', { reason: outcome.kind, jobId: job.id });
        return refusalOf(c, runner, job.id, outcome, nowIso);
      }
      return c.json(outcome.dto, 201);
    })

    .post('/jobs/:id/vcs-token/:token/settle', writeLimit(SMALL_WRITE_MAX_BYTES), async (c) => {
      noStore(c);
      const runner = runnerOf(c);
      const jobId = c.req.param('id');
      const tokenId = c.req.param('token');
      if (!isUlid(jobId) || !isUlid(tokenId)) {
        return refuse(c, 'vcs-token-not-found', 404, 'No push token of this runner has that id');
      }
      const input = checkSettleJobPushTokenInput(await jsonBody(c));
      if (!input.ok) {
        return problem(c, {
          type: 'vcs-token-settle-invalid',
          title: 'Invalid request',
          status: 422,
          detail: input.detail,
          extensions: { field: input.field },
        });
      }
      const repo = new JobPushTokensRepo(c.env.DB);
      const stored = await repo.findToken(tokenId);
      // Another runner's token, another job's, another account's or none at all: one answer.
      if (
        stored === null ||
        stored.jobId !== jobId ||
        stored.runnerId !== runner.runnerId ||
        stored.accountId !== runner.accountId
      ) {
        return refuse(c, 'vcs-token-not-found', 404, 'No push token of this runner has that id');
      }
      const now = new Date().toISOString();
      const country = c.req.header('CF-IPCountry') ?? null;
      const settled = await repo.settle({
        tokenId,
        jobId,
        runnerId: runner.runnerId,
        outcome: input.value.outcome,
        sha: input.value.sha,
        revoked: input.value.revoked,
        now,
        audit: {
          accountId: stored.accountId,
          at: now,
          actorKind: 'runner',
          actor: runner.runnerId,
          kind: 'job.push-token-settled',
          target: jobId,
          details: {
            grantId: tokenId,
            repositoryId: stored.repoId,
            branch: stored.branch,
            outcome: input.value.outcome,
            sha: input.value.sha,
            revoked: input.value.revoked,
          },
          ipCountry: country,
        },
      });
      switch (settled.kind) {
        case 'settled':
          c.get('logger').info('job push token settled', {
            jobId,
            grantId: tokenId,
            outcome: settled.record.outcome,
            revoked: settled.record.revoked,
          });
          return c.json(settlementOf(settled.record), 201);
        case 'replayed':
          return c.json(settlementOf(settled.record), 200);
        case 'not-found':
          return refuse(c, 'vcs-token-not-found', 404, 'No push token of this runner has that id');
        case 'not-issued':
          return refuse(c, 'vcs-token-not-issued', 409, 'This push token was never handed out');
        case 'late':
          return refuse(c, 'vcs-token-settle-late', 409, 'The report came after the token had long expired');
        case 'conflict':
          return refuse(c, 'vcs-token-settled', 409, 'This push token already has another report', {
            outcome: settled.record.outcome ?? 'unknown',
          });
      }
    });
}
