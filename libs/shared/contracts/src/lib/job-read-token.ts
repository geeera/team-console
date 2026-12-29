import { isUlid } from './account';
import { isTimestamp } from './guards';
import { checked, InputError, isRecord, oneOf, record, type InputCheck } from './tracker/inputs';

/**
 * Read tokens for a runner's git (#1695; ADR 0008 "Amendment (#1695)"). The runner holding a live job asks
 * `POST /api/v1/runner/jobs/:id/read-token` for a GitHub token that reads the project's one repository, uses it for
 * its own fetch, revokes it and reports with `POST …/read-token/:tokenId/settle`. Neither body names a repository.
 */

/** Tokens one job may ask for in a rolling hour, every attempt included: a fetch each for its first run and restarts. */
export const JOB_READ_TOKENS_PER_HOUR = 6;

/** Tokens of one job settled `unknown` and not yet expired: at this many the next request waits for the first to expire. */
export const JOB_READ_UNKNOWN_TOKENS_MAX = 2;

/** How long a request may wait for GitHub before its row stops counting as live: six times GitHub's deadline of 10 s. */
export const JOB_READ_PENDING_SECONDS = 60;

/** How long after a token's expiry its runner's report is still taken: a fetch at the expiry, and the report's retry. */
export const JOB_READ_SETTLE_GRACE_SECONDS = 120;

/**
 * The answer of `POST …/read-token` (`Cache-Control: no-store`). `token` is in this answer and nowhere else the console
 * writes. The runner checks `repository.id` against the repository its claim named before it uses the token.
 */
export interface JobReadTokenDto {
  readonly tokenId: string;
  readonly token: string;
  readonly expiresAt: string;
  readonly repository: { readonly id: number; readonly fullName: string };
}

const isRepositoryId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function isJobReadTokenDto(value: unknown): value is JobReadTokenDto {
  if (!isRecord(value) || !isRecord(value['repository'])) {
    return false;
  }
  return (
    isUlid(value['tokenId']) &&
    typeof value['token'] === 'string' &&
    /^\S{1,512}$/.test(value['token']) &&
    isTimestamp(value['expiresAt']) &&
    isRepositoryId(value['repository']['id']) &&
    typeof value['repository']['fullName'] === 'string'
  );
}

/** `POST …/read-token` takes no members: no body, or `{}` (`undefined` stands for no body). */
export function checkJobReadTokenInput(body: unknown): InputCheck<Record<string, never>> {
  return checked(() => {
    if (body !== undefined) {
      record(body, []);
    }
    return {};
  });
}

export const JOB_READ_OUTCOMES = ['fetched', 'failed', 'unused', 'unknown'] as const;
export type JobReadOutcome = (typeof JOB_READ_OUTCOMES)[number];
const isJobReadOutcome = (value: unknown): value is JobReadOutcome =>
  (JOB_READ_OUTCOMES as readonly unknown[]).includes(value);

/**
 * `POST …/read-token/:tokenId/settle`: git took the repository's state (`fetched`), did not (`failed`), or was never
 * given the token (`unused`). `unknown` is a token the console handed out that its runner does not hold: it may have
 * been used and cannot have been revoked. `revoked` says whether the runner revoked the token at GitHub.
 */
export interface SettleJobReadTokenInput {
  readonly outcome: JobReadOutcome;
  readonly revoked: boolean;
}

export function checkSettleJobReadTokenInput(body: unknown): InputCheck<SettleJobReadTokenInput> {
  return checked(() => {
    const fields = record(body, ['outcome', 'revoked']);
    const outcome = oneOf('outcome', fields['outcome'], isJobReadOutcome);
    const revoked = fields['revoked'];
    if (typeof revoked !== 'boolean') {
      throw new InputError('revoked', 'revoked must be a boolean');
    }
    if (outcome === 'unknown' && revoked) {
      throw new InputError('revoked', 'a token the runner does not hold cannot have been revoked by it');
    }
    return { outcome, revoked };
  });
}

export interface JobReadSettlementDto {
  readonly tokenId: string;
  readonly jobId: string;
  readonly repositoryId: number;
  readonly outcome: JobReadOutcome;
  readonly revoked: boolean;
  readonly settledAt: string;
}

export function isJobReadSettlementDto(value: unknown): value is JobReadSettlementDto {
  return (
    isRecord(value) &&
    isUlid(value['tokenId']) &&
    isUlid(value['jobId']) &&
    isRepositoryId(value['repositoryId']) &&
    isJobReadOutcome(value['outcome']) &&
    typeof value['revoked'] === 'boolean' &&
    !(value['outcome'] === 'unknown' && value['revoked']) &&
    isTimestamp(value['settledAt'])
  );
}

/** Why `POST …/read-token` handed out no token (the job's own 404/409s aside). */
export const JOB_READ_TOKEN_PROBLEM_TYPES = [
  'read-token-disabled',
  'read-token-stopped',
  'read-token-invalid',
  'read-token-isolation',
  'read-token-account-stopped',
  'read-token-repository',
  /** This attempt of the job had its token: one fetch per attempt. */
  'read-token-used',
  /** `until`; and `tokenId` when the live token was issued to the asking runner, so it can settle a lost hand-over. */
  'read-token-live',
  'read-token-rate',
  'read-token-permission-missing',
  'read-token-installation-missing',
  'read-token-github',
] as const;
export type JobReadTokenProblemType = (typeof JOB_READ_TOKEN_PROBLEM_TYPES)[number];

/** Why `POST …/read-token/:token/settle` took no report. */
export const JOB_READ_SETTLE_PROBLEM_TYPES = [
  'read-token-not-found',
  'read-token-settle-invalid',
  'read-token-not-issued',
  'read-token-settle-late',
  'read-token-settled',
] as const;
export type JobReadSettleProblemType = (typeof JOB_READ_SETTLE_PROBLEM_TYPES)[number];
