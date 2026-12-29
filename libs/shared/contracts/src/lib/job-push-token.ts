import { isUlid } from './account';
import { isTimestamp } from './guards';
import { CHILD_BASES, type ChildBase } from './orchestration';
import { InputError, checked, isRecord, oneOf, record, type InputCheck } from './tracker/inputs';

/**
 * Push tokens for `task` jobs (#1371 token slice 1; ADR 0008 "Amendment (#1371)"). The runner holding a live `task`
 * job asks `POST /api/v1/runner/jobs/:id/vcs-token` for a GitHub token that can push one branch, and reports what it
 * did with `POST …/vcs-token/:tokenId/settle`. Nothing in either body chooses the repository, the branch or the
 * expected remote state: the console takes all three from its own rows. The branch rules below are shared with the
 * runner, which checks the console's answer against them again before it pushes.
 */

/**
 * Tokens one job may ask for in a rolling hour, counted inside the insert, every attempt included. A job pushes its
 * branch a few times (the first push, then fixes after CI or a review), each push one token; six covers one push every
 * ten minutes, while a runner stuck in a loop asks GitHub for at most six tokens an hour per job.
 */
export const JOB_PUSH_TOKENS_PER_HOUR = 6;

/**
 * Tokens of one job that may be settled `unknown` and not yet expired: at this many, the next request waits for the
 * first of them to expire. One lost answer costs a job nothing; a second one means that its answers do not arrive.
 */
export const JOB_PUSH_UNKNOWN_TOKENS_MAX = 2;

/**
 * How long a token request may wait for GitHub before its row stops counting as live: six times the console's GitHub
 * deadline (10 s), so a slow mint never lets a second one start, and a request lost half way (the isolate gone) blocks
 * the job for a minute at most.
 */
export const JOB_PUSH_PENDING_SECONDS = 60;

/**
 * How long after a token's expiry its runner's report is still taken. A token can push until GitHub's expiry, so a
 * report that it did is true until then, whether or not the runner still holds the job (a push may finish at the edge
 * of the lease). The extra two minutes cover a push still in flight at the expiry and the report's own retry; later
 * than that, no push of the token can have happened that the report would describe.
 */
export const JOB_PUSH_SETTLE_GRACE_SECONDS = 120;

/** The prefix of a new branch, by the base it starts from (the project's gitflow: features, stage fixes, hotfixes). */
export const JOB_PUSH_PREFIX_OF_BASE: { readonly [B in ChildBase]: JobPushBranchPrefix } = Object.freeze({
  dev: 'feature',
  stage: 'fix',
  main: 'hotfix',
});

export const JOB_PUSH_BRANCH_PREFIXES = ['feature', 'fix', 'hotfix'] as const;
export type JobPushBranchPrefix = (typeof JOB_PUSH_BRANCH_PREFIXES)[number];

/** Branches nothing here ever pushes: the gitflow bases and the usual default names, whatever GitHub protects. */
export const JOB_PUSH_PROTECTED_BRANCHES: readonly string[] = Object.freeze([...CHILD_BASES, 'master']);

/** The prefix reserved for the team's own automation branches. */
export const JOB_PUSH_RESERVED_PREFIX = 'chore/product-team-';

export const JOB_PUSH_BRANCH_MAX_LENGTH = 200;

/** Why a branch name may not be pushed. */
export type JobPushBranchRefusal = 'format' | 'prefix' | 'reserved' | 'protected';

/**
 * Whether `name` is a branch name `git check-ref-format --branch` would accept, narrowed further to ASCII letters,
 * digits, `.`, `_`, `-` and `/`, at most `JOB_PUSH_BRANCH_MAX_LENGTH` characters.
 */
export function isPushableRefName(name: string): boolean {
  if (name.length === 0 || name.length > JOB_PUSH_BRANCH_MAX_LENGTH || !/^[A-Za-z0-9._/-]+$/.test(name)) {
    return false;
  }
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) {
    return false;
  }
  if (name.includes('..') || name.includes('//') || name === '@') {
    return false;
  }
  return name.split('/').every((part) => part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock'));
}

/**
 * Why `name` may not be pushed for a job, or `null` when it may: a valid ref name, one of the allowed prefixes
 * followed by a slash, never the reserved automation prefix, never a protected name or the repository's default
 * branch (compared case-insensitively, as a case-insensitive file system would see them).
 */
export function pushBranchRefusalOf(
  name: string,
  context: { readonly defaultBranch: string | null },
): JobPushBranchRefusal | null {
  if (!isPushableRefName(name)) {
    return 'format';
  }
  const lowered = name.toLowerCase();
  if (lowered.startsWith(JOB_PUSH_RESERVED_PREFIX)) {
    return 'reserved';
  }
  const protectedNames = [
    ...JOB_PUSH_PROTECTED_BRANCHES,
    ...(context.defaultBranch === null ? [] : [context.defaultBranch]),
  ];
  if (protectedNames.some((protectedName) => protectedName.toLowerCase() === lowered)) {
    return 'protected';
  }
  if (!JOB_PUSH_BRANCH_PREFIXES.some((prefix) => name.startsWith(`${prefix}/`))) {
    return 'prefix';
  }
  return null;
}

/**
 * The branch of new work for a job: `<prefix>/<item>-job-<job id in lower case>`. The job id makes it unique to the
 * job and the same on every retry; the item number keeps the plugin's `feature|fix|hotfix/<n>-…` reading of it.
 */
export function jobPushBranchOf(prefix: JobPushBranchPrefix, item: number, jobId: string): string {
  if (!Number.isSafeInteger(item) || item < 1 || !isUlid(jobId)) {
    throw new RangeError('a job push branch is built from an item number and a job id');
  }
  return `${prefix}/${String(item)}-job-${jobId.toLowerCase()}`;
}

/** A full SHA-1 commit id, 40 lower-case hex characters: what a push reports (`designs.ts` `isCommitSha` also takes SHA-256). */
export const isPushCommitSha = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);

/**
 * What the remote branch must be before the push: the sha of this job's latest reported push to its branch, else
 * `absent`. The console computes it; a push whose report never arrived keeps the earlier expectation.
 */
export type JobPushExpectedHead = 'absent' | string;

const isExpectedHead = (value: unknown): value is JobPushExpectedHead =>
  value === 'absent' || isPushCommitSha(value);

/**
 * The answer of `POST …/vcs-token` (`Cache-Control: no-store`). `token` is the GitHub token: it is in this answer and
 * nowhere else the console writes. The runner pushes `branch` of the repository by `repository.id`, never by its name.
 */
export interface JobPushTokenDto {
  readonly tokenId: string;
  readonly token: string;
  readonly expiresAt: string;
  readonly repository: { readonly id: number; readonly fullName: string };
  readonly branch: string;
  readonly expectedHead: JobPushExpectedHead;
}

export function isJobPushTokenDto(value: unknown): value is JobPushTokenDto {
  if (!isRecord(value) || !isRecord(value['repository'])) {
    return false;
  }
  const repository = value['repository'];
  return (
    isUlid(value['tokenId']) &&
    typeof value['token'] === 'string' &&
    /^\S{1,512}$/.test(value['token']) &&
    isTimestamp(value['expiresAt']) &&
    typeof repository['id'] === 'number' &&
    Number.isSafeInteger(repository['id']) &&
    repository['id'] > 0 &&
    typeof repository['fullName'] === 'string' &&
    typeof value['branch'] === 'string' &&
    isPushableRefName(value['branch']) &&
    isExpectedHead(value['expectedHead'])
  );
}

/** `POST …/vcs-token` takes no members: no body, or `{}` (`undefined` stands for no body). */
export function checkJobPushTokenInput(body: unknown): InputCheck<Record<string, never>> {
  return checked(() => {
    if (body !== undefined) {
      record(body, []);
    }
    return {};
  });
}

export const JOB_PUSH_OUTCOMES = ['pushed', 'refused', 'unused', 'unknown'] as const;
export type JobPushOutcome = (typeof JOB_PUSH_OUTCOMES)[number];
const isJobPushOutcome = (value: unknown): value is JobPushOutcome =>
  (JOB_PUSH_OUTCOMES as readonly unknown[]).includes(value);

/**
 * `POST …/vcs-token/:tokenId/settle`: `pushed` names the full commit the remote branch now points at; `refused` (the
 * remote refused the push) and `unused` name none. `unknown` is a token the console handed out that its runner does not
 * hold: it may have been used, names no commit and cannot have been revoked. `revoked` says whether the runner revoked
 * the token at GitHub.
 */
export interface SettleJobPushTokenInput {
  readonly outcome: JobPushOutcome;
  readonly sha: string | null;
  readonly revoked: boolean;
}

export function checkSettleJobPushTokenInput(body: unknown): InputCheck<SettleJobPushTokenInput> {
  return checked(() => {
    const fields = record(body, ['outcome', 'sha', 'revoked']);
    const outcome = oneOf('outcome', fields['outcome'], isJobPushOutcome);
    const sha = fields['sha'] ?? null;
    if (outcome === 'pushed' ? !isPushCommitSha(sha) : sha !== null) {
      throw new InputError(
        'sha',
        outcome === 'pushed' ? 'sha must be the full 40-character commit id' : 'sha is sent with a push only',
      );
    }
    const revoked = fields['revoked'];
    if (typeof revoked !== 'boolean') {
      throw new InputError('revoked', 'revoked must be a boolean');
    }
    if (outcome === 'unknown' && revoked) {
      throw new InputError('revoked', 'a token the runner does not hold cannot have been revoked by it');
    }
    return { outcome, sha: sha as string | null, revoked };
  });
}

/** The stored report of one token: the record later slices read ("job X pushed sha S to branch B of repository R"). */
export interface JobPushSettlementDto {
  readonly tokenId: string;
  readonly jobId: string;
  readonly repositoryId: number;
  readonly branch: string;
  readonly outcome: JobPushOutcome;
  readonly sha: string | null;
  readonly revoked: boolean;
  readonly settledAt: string;
}

export function isJobPushSettlementDto(value: unknown): value is JobPushSettlementDto {
  return (
    isRecord(value) &&
    isUlid(value['tokenId']) &&
    isUlid(value['jobId']) &&
    typeof value['repositoryId'] === 'number' &&
    Number.isSafeInteger(value['repositoryId']) &&
    typeof value['branch'] === 'string' &&
    isJobPushOutcome(value['outcome']) &&
    (value['outcome'] === 'pushed' ? isPushCommitSha(value['sha']) : value['sha'] === null) &&
    typeof value['revoked'] === 'boolean' &&
    !(value['outcome'] === 'unknown' && value['revoked']) &&
    isTimestamp(value['settledAt'])
  );
}

/** Why `POST …/vcs-token` handed out no token; the route judges them in this order (the job's own 404/409s aside). */
export const JOB_PUSH_TOKEN_PROBLEM_TYPES = [
  'vcs-token-disabled',
  'vcs-token-stopped',
  'vcs-token-invalid',
  'vcs-token-kind',
  'vcs-token-isolation',
  'vcs-token-account-stopped',
  'vcs-token-run-stopped',
  'vcs-token-repository',
  'vcs-token-item',
  'vcs-token-rework',
  'vcs-token-branch',
  /** `until`; and `tokenId` when the live token was issued to the asking runner, so it can settle a lost hand-over. */
  'vcs-token-live',
  'vcs-token-rate',
  'vcs-token-permission-missing',
  'vcs-token-installation-missing',
  'vcs-token-github',
] as const;
export type JobPushTokenProblemType = (typeof JOB_PUSH_TOKEN_PROBLEM_TYPES)[number];

/** Why `POST …/vcs-token/:token/settle` took no report. */
export const JOB_PUSH_SETTLE_PROBLEM_TYPES = [
  'vcs-token-not-found',
  'vcs-token-settle-invalid',
  'vcs-token-not-issued',
  'vcs-token-settle-late',
  'vcs-token-settled',
] as const;
export type JobPushSettleProblemType = (typeof JOB_PUSH_SETTLE_PROBLEM_TYPES)[number];

/** `vcs-token-item`'s `reason`: what about the job's item stops a push. */
export const JOB_PUSH_ITEM_REFUSALS = [
  'items',
  'tracker',
  'missing',
  'closed',
  'not-approved',
  'status',
] as const;
export type JobPushItemRefusal = (typeof JOB_PUSH_ITEM_REFUSALS)[number];

/** `vcs-token-run-stopped`'s `reason`: the job's console run ended, is stopping, or the job carries no run. */
export const JOB_PUSH_RUN_REFUSALS = ['no-run', 'ended', 'stopping'] as const;
export type JobPushRunRefusal = (typeof JOB_PUSH_RUN_REFUSALS)[number];

/**
 * `vcs-token-branch`'s `reason`: the job's base and prefix decide no allowed branch, the name breaks a rule, or the
 * stored branch is another repository's or another job's.
 */
export type JobPushBranchProblemReason = 'base' | 'prefix-of-base' | 'taken' | JobPushBranchRefusal;
