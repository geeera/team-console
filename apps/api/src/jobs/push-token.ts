import {
  CHILD_BASES,
  JOB_PUSH_PREFIX_OF_BASE,
  isUlid,
  jobPushBranchOf,
  pushBranchRefusalOf,
  type AuditEventKind,
  type ChildBase,
  type JobPushBranchProblemReason,
  type JobPushItemRefusal,
  type JobPushRunRefusal,
  type JobPushTokenDto,
  type RunnerIsolation,
} from '@shared/contracts';
import { newUlid, type Logger } from '@worker/core';
import {
  JobPushTokensRepo,
  OperatorStopsRepo,
  PUSH_WORKABLE_STATUSES,
  type JobPushFactsRecord,
  type JobPushFailure,
  type JobRecord,
  type NewAuditEvent,
} from '@worker/db';
import {
  GitHubError,
  scopedMintFailureOf,
  type ScopedInstallationToken,
  type ScopedRevokeOutcome,
} from '@worker/github';
import type { ApiEnv } from '../env';
import { jobPushOf, type ApiGitHub } from '../github';

/**
 * A push token for one `task` job (#1371 token slice 1; ADR 0008 "Amendment (#1371)"). The one caller of the
 * `job-push` scoped mint (`tools/workspace-checks/src/scoped-mint-kinds.spec.ts`).
 *
 * Who gets one: the runner that holds the job's live lease, on the `user` isolation, for a job of kind `task` whose
 * console run is live and not stopping, whose one item is open, approved and workable, on a project with a connected
 * repository. What it can do: write the contents of that one repository (by id) for about an hour; nothing else of
 * GitHub. Everything the answer names — repository, branch, expected remote state — comes from the console's rows.
 *
 * The order keeps every refusal that needs no GitHub call ahead of the mint: the switch and the operator's stop, the
 * job's kind, the runner's isolation, the account's stop, the run, the repository, the item, the rework case, the branch; then the
 * `pending` row, whose INSERT judges again every rule a race could break and adds one live token per job and the
 * hourly cap. Only then is GitHub asked. A refusal by GitHub settles the row as `withheld`, so the job is not blocked.
 */

export interface JobPushDeps {
  readonly env: ApiEnv;
  readonly github: ApiGitHub;
  readonly logger: Logger;
  /** An audit row of the runner on the job's account, targeting the job. */
  readonly audit: (kind: AuditEventKind, details: Readonly<Record<string, unknown>>) => NewAuditEvent;
}

export interface JobPushCaller {
  readonly runnerId: string;
  readonly isolation: RunnerIsolation;
}

export type JobPushOutcome =
  | { readonly kind: 'issued'; readonly dto: JobPushTokenDto }
  | { readonly kind: 'kind' }
  | { readonly kind: 'isolation' }
  | { readonly kind: 'run-stopped'; readonly reason: JobPushRunRefusal }
  | { readonly kind: 'repository' }
  | { readonly kind: 'item'; readonly reason: JobPushItemRefusal }
  | { readonly kind: 'rework' }
  | { readonly kind: 'branch'; readonly reason: JobPushBranchProblemReason }
  /** `tokenId` only for this runner's own issued token: a hand-over it never received, to settle as `unused`. */
  | { readonly kind: 'live'; readonly until: string; readonly tokenId: string | null }
  | { readonly kind: 'rate'; readonly retryAfterSeconds: number }
  /** The job is no longer the runner's live job (it ended between the reads and the insert, or before the hand-over). */
  | { readonly kind: 'not-admitted' }
  /** The operator's stop was set while GitHub minted: the token was revoked and never handed out. */
  | { readonly kind: 'stopped' }
  /** The owner stopped all work of the account (#1559), before the request or while GitHub minted. */
  | { readonly kind: 'account-stopped' }
  | { readonly kind: 'github'; readonly failure: JobPushFailure; readonly githubStatus: number | null };

/**
 * Whether the route may mint at all: the reviewed var of this Worker (`ALLOW_JOB_PUSH_TOKENS`, exactly `true`) and no
 * operator stop `job-push-token` in D1. Read on every request, so a stop takes effect without a deploy; a failed read
 * throws, never reads as "not stopped".
 */
export async function isJobPushAllowed(env: ApiEnv): Promise<'allowed' | 'disabled' | 'stopped'> {
  if (jobPushOf(env) !== 'enabled') {
    return 'disabled';
  }
  return (await new OperatorStopsRepo(env.DB).isStopped('job-push-token')) ? 'stopped' : 'allowed';
}

const isChildBase = (value: unknown): value is ChildBase =>
  (CHILD_BASES as readonly unknown[]).includes(value);

/** The job's one item, from its payload; `null` when it holds none or more than one. */
function itemOf(job: JobRecord): number | null {
  const items = job.payload['items'];
  if (!Array.isArray(items) || items.length !== 1) {
    return null;
  }
  const [item] = items as unknown[];
  return typeof item === 'number' && Number.isSafeInteger(item) && item >= 1 ? item : null;
}

function runRefusalOf(run: unknown, facts: JobPushFactsRecord): JobPushRunRefusal | null {
  if (!isUlid(run)) {
    return 'no-run';
  }
  if (facts.liveRunId !== run) {
    return 'ended';
  }
  return facts.stoppingAt === null ? null : 'stopping';
}

function itemRefusalOf(facts: JobPushFactsRecord): JobPushItemRefusal | null {
  // The item's state lives in D1 on the console tracker only; elsewhere it cannot be judged from the console's rows.
  if (facts.tracker !== 'console') {
    return 'tracker';
  }
  const { item } = facts;
  if (item === null) {
    return 'missing';
  }
  if (item.closedAt !== null) {
    return 'closed';
  }
  if (item.approvedAt === null) {
    return 'not-approved';
  }
  return PUSH_WORKABLE_STATUSES.includes(item.status) ? null : 'status';
}

/**
 * The branch of new work, decided by the console from the job's payload (`base` and `branchPrefix`, which the children
 * route wrote from enums): the prefix must be the one the gitflow gives the base, so a `feature` from `main` or a `chore`
 * is refused rather than guessed. A stored branch wins, so every retry answers the same one.
 */
function branchOf(
  job: JobRecord,
  item: number,
  facts: JobPushFactsRecord,
): { readonly branch: string; readonly base: ChildBase } | { readonly refusal: JobPushBranchProblemReason } {
  const base = job.payload['base'];
  if (!isChildBase(base)) {
    return { refusal: 'base' };
  }
  const prefix = JOB_PUSH_PREFIX_OF_BASE[base];
  if (job.payload['branchPrefix'] !== prefix) {
    return { refusal: 'prefix-of-base' };
  }
  const branch = facts.branch?.branch ?? jobPushBranchOf(prefix, item, job.id);
  const refusal = pushBranchRefusalOf(branch, { defaultBranch: facts.defaultBranch });
  return refusal === null ? { branch, base: facts.branch?.base ?? base } : { refusal };
}

/** What changed between the reads and the insert: the run or the item, else the job itself is no longer held. */
async function changedUnder(
  repo: JobPushTokensRepo,
  job: JobRecord,
  item: number,
  run: string,
): Promise<JobPushOutcome> {
  const facts = await repo.factsOf({ id: job.id, projectSlug: job.projectSlug, itemNumber: item });
  if (facts === null) {
    return { kind: 'repository' };
  }
  if (facts.accountStopped) {
    return { kind: 'account-stopped' };
  }
  const runRefusal = runRefusalOf(run, facts);
  if (runRefusal !== null) {
    return { kind: 'run-stopped', reason: runRefusal };
  }
  const itemRefusal = itemRefusalOf(facts);
  return itemRefusal === null ? { kind: 'not-admitted' } : { kind: 'item', reason: itemRefusal };
}

const secondsUntil = (iso: string, now: Date): number =>
  Math.max(1, Math.ceil((Date.parse(iso) - now.getTime()) / 1000));

export async function issueJobPushToken(
  deps: JobPushDeps,
  caller: JobPushCaller,
  job: JobRecord,
  now: Date,
): Promise<JobPushOutcome> {
  const { env, logger } = deps;
  if (job.kind !== 'task') {
    return { kind: 'kind' };
  }
  // Only where the runner and the job are different system users does the token stay out of the job's reach.
  if (caller.isolation !== 'user') {
    return { kind: 'isolation' };
  }
  const item = itemOf(job);
  if (item === null) {
    return { kind: 'item', reason: 'items' };
  }
  const repo = new JobPushTokensRepo(env.DB);
  const facts = await repo.factsOf({ id: job.id, projectSlug: job.projectSlug, itemNumber: item });
  if (facts === null) {
    return { kind: 'repository' };
  }
  if (facts.accountStopped) {
    return { kind: 'account-stopped' };
  }
  const run = job.payload['run'];
  const runRefusal = runRefusalOf(run, facts);
  if (runRefusal !== null || !isUlid(run)) {
    return { kind: 'run-stopped', reason: runRefusal ?? 'no-run' };
  }
  const installationId = facts.linkedInstallationId;
  if (facts.repoId === null || installationId === null) {
    return { kind: 'repository' };
  }
  const itemRefusal = itemRefusalOf(facts);
  if (itemRefusal !== null) {
    return { kind: 'item', reason: itemRefusal };
  }
  // A rework pushes only to the branch of a pull request the console itself opened for this item, expecting the head it
  // recorded. That record arrives with the console's own pull requests; until then a job carrying a PR gets no token.
  if (job.payload['pr'] !== null && job.payload['pr'] !== undefined) {
    return { kind: 'rework' };
  }
  const decided = branchOf(job, item, facts);
  if ('refusal' in decided) {
    return { kind: 'branch', reason: decided.refusal };
  }

  const nowIso = now.toISOString();
  const tokenId = newUlid(now.getTime());
  const requested = await repo.request({
    tokenId,
    jobId: job.id,
    accountId: job.accountId,
    projectSlug: job.projectSlug,
    runnerId: caller.runnerId,
    installationId,
    repoId: facts.repoId,
    itemNumber: item,
    run,
    base: decided.base,
    branch: decided.branch,
    now: nowIso,
  });
  switch (requested.kind) {
    case 'pending':
      break;
    case 'live':
      return { kind: 'live', until: requested.until, tokenId: requested.tokenId };
    case 'rate':
      return { kind: 'rate', retryAfterSeconds: secondsUntil(requested.retryAt, now) };
    case 'branch-conflict':
      return { kind: 'branch', reason: 'taken' };
    case 'not-admitted':
      return changedUnder(repo, job, item, run);
  }

  const repositoryId = facts.repoId;
  // The row id under `grantId`: redaction would mask a key with `token` in its name, and this id must stay readable.
  const mintFacts = { grantId: tokenId, repositoryId, installationId, branch: requested.branch };
  // `revoke`: whether GitHub took the revoke of a token that was minted but not handed out; `null` when none was minted.
  const withhold = async (
    failure: JobPushFailure,
    githubStatus: number | null,
    revoke: ScopedRevokeOutcome | null = null,
  ): Promise<void> => {
    const at = new Date().toISOString();
    const written = await repo.withhold(
      tokenId,
      failure,
      at,
      deps.audit('job.push-token-withheld', { ...mintFacts, failure, githubStatus, revoke }),
    );
    if (!written) {
      logger.error('push token row not withheld', { jobId: job.id, grantId: tokenId, failure });
    }
  };

  let connection: Awaited<ReturnType<ApiGitHub['connect']>>;
  let token: ScopedInstallationToken<'job-push'>;
  try {
    connection = await deps.github.connect(env);
    token = await connection.auth.mintScoped('job-push', { installationId, repositoryId }, async (event) => {
      if (event.outcome === 'failed') {
        logger.warn('job push token', {
          jobId: job.id,
          grantId: tokenId,
          outcome: 'failed',
          failure: event.failure,
          githubStatus: event.githubStatus,
        });
      }
    });
  } catch (error: unknown) {
    const failure = scopedMintFailureOf(error);
    const githubStatus = error instanceof GitHubError ? error.githubStatus : null;
    await withhold(failure, githubStatus);
    if (!(error instanceof GitHubError)) {
      throw error;
    }
    return { kind: 'github', failure, githubStatus };
  }

  const expiresAt = token.expiresAt === null ? null : new Date(token.expiresAt).toISOString();
  const recordIssued = async (until: string): Promise<boolean> => {
    try {
      return await repo.markIssued(
        tokenId,
        until,
        new Date().toISOString(),
        deps.audit('job.push-token-minted', {
          ...mintFacts,
          expectedHead: requested.expectedHead,
          expiresAt: until,
        }),
      );
    } catch (error: unknown) {
      // Not recorded, so not handed out; the row stays `pending` until its deadline.
      await connection.auth.revokeScoped(token);
      throw error;
    }
  };
  const issued = expiresAt !== null && (await recordIssued(expiresAt));
  if (!issued) {
    // The job ended (a cancel, a lapse, a revoke), its project was archived, the operator's stop or the account's was set
    // while GitHub minted, or the mint outran its deadline: the token is revoked here and never handed out.
    const revoke = await connection.auth.revokeScoped(token);
    if (expiresAt === null) {
      await withhold('internal', null, revoke);
      return { kind: 'not-admitted' };
    }
    if (await new OperatorStopsRepo(env.DB).isStopped('job-push-token')) {
      await withhold('stopped', null, revoke);
      return { kind: 'stopped' };
    }
    const facts = await repo.factsOf({ id: job.id, projectSlug: job.projectSlug, itemNumber: item });
    if (facts?.accountStopped === true) {
      await withhold('account-stopped', null, revoke);
      return { kind: 'account-stopped' };
    }
    await withhold('job-ended', null, revoke);
    return facts === null ? { kind: 'repository' } : { kind: 'not-admitted' };
  }
  logger.info('job push token issued', { jobId: job.id, grantId: tokenId, repositoryId });
  return {
    kind: 'issued',
    dto: {
      tokenId,
      token: token.bearer(),
      expiresAt,
      repository: { id: repositoryId, fullName: facts.repo },
      branch: requested.branch,
      expectedHead: requested.expectedHead,
    },
  };
}
