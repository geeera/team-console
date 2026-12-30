import type { AuditEventKind, JobReadTokenDto, RunnerIsolation } from '@shared/contracts';
import { newUlid, type Logger } from '@worker/core';
import {
  JobReadTokensRepo,
  OperatorStopsRepo,
  type JobReadFactsRecord,
  type JobReadFailure,
  type JobRecord,
  type NewAuditEvent,
} from '@worker/db';
import {
  GitHubError,
  scopedMintFailureOf,
  type ScopedInstallationToken,
  type ScopedMintFailure,
  type ScopedRevokeOutcome,
} from '@worker/github';
import type { ApiEnv } from '../env';
import { jobReadOf, type ApiGitHub } from '../github';

/**
 * A read token for the git of the runner that holds a live job (#1695; ADR 0008 "Amendment (#1695)"). The one caller
 * of the `job-read` scoped mint (`tools/workspace-checks/src/scoped-mint-kinds.spec.ts`).
 *
 * Who gets one: the runner that holds the job's live lease, on the `user` isolation, for any kind of job, on a project
 * with a connected repository. What it can do: read the contents of that one repository (by id) for about an hour.
 *
 * As for push tokens, every refusal that needs no GitHub call comes before the mint, the `pending` row's INSERT judges
 * again what a race could break, and a token is handed out only if all of it still holds after GitHub answered.
 */

export interface JobReadDeps {
  readonly env: ApiEnv;
  readonly github: ApiGitHub;
  readonly logger: Logger;
  /** An audit row of the runner on the job's account, targeting the job. */
  readonly audit: (kind: AuditEventKind, details: Readonly<Record<string, unknown>>) => NewAuditEvent;
}

export interface JobReadCaller {
  readonly runnerId: string;
  readonly isolation: RunnerIsolation;
}

export type JobReadOutcome =
  | { readonly kind: 'issued'; readonly dto: JobReadTokenDto }
  | { readonly kind: 'isolation' }
  | { readonly kind: 'repository' }
  | { readonly kind: 'used' }
  /** `tokenId` only for this runner's own issued token: a hand-over it never received, to settle as `unknown`. */
  | { readonly kind: 'live'; readonly until: string; readonly tokenId: string | null }
  | { readonly kind: 'rate'; readonly retryAfterSeconds: number }
  /** The job is no longer the runner's live job. */
  | { readonly kind: 'not-admitted' }
  /** The operator's stop was set while GitHub minted: the token was revoked and never handed out. */
  | { readonly kind: 'stopped' }
  | { readonly kind: 'account-stopped' }
  | { readonly kind: 'github'; readonly failure: JobReadFailure; readonly githubStatus: number | null };

/**
 * Whether the route may mint at all: the reviewed var of this Worker (`ALLOW_JOB_READ_TOKENS`, exactly `true`) and no
 * operator stop `job-read-token` in D1. Read on every request, so a stop takes effect without a deploy; a failed read
 * throws, never reads as "not stopped".
 */
export async function isJobReadAllowed(env: ApiEnv): Promise<'allowed' | 'disabled' | 'stopped'> {
  if (jobReadOf(env) !== 'enabled') {
    return 'disabled';
  }
  return (await new OperatorStopsRepo(env.DB).isStopped('job-read-token')) ? 'stopped' : 'allowed';
}

const failureOf = (failure: ScopedMintFailure): JobReadFailure =>
  failure === 'write-disabled' ? 'switched-off' : failure;

interface Connected {
  readonly repo: string;
  readonly repoId: number;
  readonly installationId: number;
}

function connectedOf(facts: JobReadFactsRecord | null): Connected | null {
  return facts === null || facts.repoId === null || facts.linkedInstallationId === null
    ? null
    : { repo: facts.repo, repoId: facts.repoId, installationId: facts.linkedInstallationId };
}

type Changed = 'account-stopped' | 'repository-changed' | 'job-ended';

/** What stopped holding since `was` was read: the account's stop, the project's repository, else the job itself. */
async function changedSince(repo: JobReadTokensRepo, job: JobRecord, was: Connected): Promise<Changed> {
  const facts = await repo.factsOf(job.accountId, job.projectSlug);
  if (facts?.accountStopped === true) {
    return 'account-stopped';
  }
  const now = connectedOf(facts);
  return now?.repoId === was.repoId && now.installationId === was.installationId
    ? 'job-ended'
    : 'repository-changed';
}

const OUTCOME_OF_CHANGE: { readonly [C in Changed]: JobReadOutcome } = {
  'account-stopped': { kind: 'account-stopped' },
  'repository-changed': { kind: 'repository' },
  'job-ended': { kind: 'not-admitted' },
};

export async function issueJobReadToken(
  deps: JobReadDeps,
  caller: JobReadCaller,
  job: JobRecord,
  now: Date,
): Promise<JobReadOutcome> {
  const { env, logger } = deps;
  // Only where the runner and the job are different system users does the token stay out of the job's reach.
  if (caller.isolation !== 'user') {
    return { kind: 'isolation' };
  }
  const repo = new JobReadTokensRepo(env.DB);
  const facts = await repo.factsOf(job.accountId, job.projectSlug);
  if (facts?.accountStopped === true) {
    return { kind: 'account-stopped' };
  }
  const connected = connectedOf(facts);
  if (connected === null) {
    return { kind: 'repository' };
  }
  const { installationId, repoId: repositoryId } = connected;

  const tokenId = newUlid(now.getTime());
  const requested = await repo.request({
    tokenId,
    jobId: job.id,
    attempt: job.attempt,
    accountId: job.accountId,
    projectSlug: job.projectSlug,
    runnerId: caller.runnerId,
    installationId,
    repoId: repositoryId,
    now: now.toISOString(),
  });
  switch (requested.kind) {
    case 'pending':
      break;
    case 'live':
      return { kind: 'live', until: requested.until, tokenId: requested.tokenId };
    case 'used':
      return { kind: 'used' };
    case 'rate':
      return {
        kind: 'rate',
        retryAfterSeconds: Math.max(1, Math.ceil((Date.parse(requested.retryAt) - now.getTime()) / 1000)),
      };
    case 'not-admitted':
      return OUTCOME_OF_CHANGE[await changedSince(repo, job, connected)];
  }

  // The row id under `grantId`: redaction would mask a key with `token` in its name, and this id must stay readable.
  const mintFacts = { grantId: tokenId, repositoryId, installationId, attempt: job.attempt };
  // `revoke`: whether GitHub took the revoke of a token that was minted but not handed out; `null` when none was minted.
  const withhold = async (
    failure: JobReadFailure,
    githubStatus: number | null,
    revoke: ScopedRevokeOutcome | null,
  ): Promise<void> => {
    const written = await repo.withhold(
      tokenId,
      failure,
      new Date().toISOString(),
      deps.audit('job.read-token-withheld', { ...mintFacts, failure, githubStatus, revoke }),
    );
    if (!written) {
      logger.error('read token row not withheld', { jobId: job.id, grantId: tokenId, failure });
    }
  };

  let connection: Awaited<ReturnType<ApiGitHub['connect']>>;
  let token: ScopedInstallationToken<'job-read'>;
  try {
    connection = await deps.github.connect(env);
    token = await connection.auth.mintScoped('job-read', { installationId, repositoryId }, async (event) => {
      if (event.outcome === 'failed') {
        logger.warn('job read token', {
          jobId: job.id,
          grantId: tokenId,
          outcome: 'failed',
          failure: event.failure,
          githubStatus: event.githubStatus,
        });
      }
    });
  } catch (error: unknown) {
    const failure = failureOf(scopedMintFailureOf(error));
    const githubStatus = error instanceof GitHubError ? error.githubStatus : null;
    await withhold(failure, githubStatus, null);
    if (!(error instanceof GitHubError)) {
      throw error;
    }
    return { kind: 'github', failure, githubStatus };
  }

  const expiresAt = token.expiresAt === null ? null : new Date(token.expiresAt).toISOString();
  let issued = false;
  if (expiresAt !== null) {
    try {
      issued = await repo.markIssued(
        tokenId,
        expiresAt,
        new Date().toISOString(),
        deps.audit('job.read-token-minted', { ...mintFacts, expiresAt }),
      );
    } catch (error: unknown) {
      // Not recorded, so not handed out; the row stays `pending` until its deadline.
      await connection.auth.revokeScoped(token);
      throw error;
    }
  }
  if (expiresAt === null || !issued) {
    const revoke = await connection.auth.revokeScoped(token);
    if (expiresAt === null) {
      await withhold('internal', null, revoke);
      return { kind: 'not-admitted' };
    }
    if (await new OperatorStopsRepo(env.DB).isStopped('job-read-token')) {
      await withhold('stopped', null, revoke);
      return { kind: 'stopped' };
    }
    const changed = await changedSince(repo, job, connected);
    await withhold(changed, null, revoke);
    return OUTCOME_OF_CHANGE[changed];
  }
  logger.info('job read token issued', { jobId: job.id, grantId: tokenId, repositoryId });
  return {
    kind: 'issued',
    dto: {
      tokenId,
      token: token.bearer(),
      expiresAt,
      repository: { id: repositoryId, fullName: connected.repo },
    },
  };
}
