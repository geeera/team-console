import { httpFailureOf, kindBySlug, type HttpFailureTable } from '@console/shared/api';

/**
 * Why a jobs call did not succeed, as Run now and the job view word it (#464, routes of #467):
 * - `forbidden` — 403: Run now is the owner's (`owner-only`), or this identity may not read the project's jobs;
 * - `not-found` — 404: the project (or job) is not the caller's, the same answer as a missing one;
 * - `not-cut-over` — 409 `tracker-not-cut-over`: the project is still on GitHub Issues and the kind is off the
 *   allow-list (#775), so nothing was queued;
 * - `exists` — 409 `job-exists`: a job of this kind is already queued or running for the project;
 * - `account-stopped` — 409: all work of the account is stopped (#1559);
 * - `kind-not-run` — 409: no connected runner runs jobs of this kind (#1734), so nothing was queued;
 * - `invalid` — 413/422 (`job-invalid`): the request was refused as malformed;
 * - `rate-limited` — 429; `offline` — no answer; `timeout` — none in `JOB_CALL_TIMEOUT_MS`;
 * - `session-expired` — Access wants a new login (the app root takes over); `error` — anything else.
 */
export type JobFailureKind =
  | 'forbidden'
  | 'not-found'
  | 'not-cut-over'
  | 'exists'
  | 'account-stopped'
  | 'kind-not-run'
  | 'invalid'
  | 'rate-limited'
  | 'offline'
  | 'timeout'
  | 'session-expired'
  | 'error';

export interface JobFailure {
  readonly kind: JobFailureKind;
  /** Our problem slug, when the answer was one of our problems. */
  readonly slug: string | null;
}

export type JobResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: JobFailure };

/** A call with no answer in this long is reported as `timeout`. */
export const JOB_CALL_TIMEOUT_MS = 20_000;

const JOB_FAILURES: HttpFailureTable<JobFailureKind> = {
  timeout: 'timeout',
  unexpected: 'error',
  sessionExpired: 'session-expired',
  offline: 'offline',
  byStatus: {
    403: 'forbidden',
    404: 'not-found',
    409: kindBySlug(
      {
        'job-exists': 'exists',
        'account-stopped': 'account-stopped',
        'kind-not-run': 'kind-not-run',
        'tracker-not-cut-over': 'not-cut-over',
      },
      'error',
    ),
    413: 'invalid',
    422: 'invalid',
    429: 'rate-limited',
  },
  otherwise: 'error',
};

/** Branches on the status and the problem slug only, never on `title` or `detail`. */
export function jobFailureOf(error: unknown): JobFailure {
  const { kind, problem } = httpFailureOf(error, JOB_FAILURES);
  return { kind, slug: problem?.slug ?? null };
}

const FAILURE_KEYS: Readonly<Record<JobFailureKind, string>> = {
  forbidden: 'jobs.err.forbidden',
  'not-found': 'jobs.err.notFound',
  'not-cut-over': 'jobs.err.kindNotAllowed',
  exists: 'jobs.err.exists',
  'account-stopped': 'stop.off.owner',
  'kind-not-run': 'jobs.err.kindNotRun',
  invalid: 'jobs.err.invalid',
  'rate-limited': 'jobs.err.rateLimited',
  offline: 'jobs.err.offline',
  timeout: 'jobs.err.timeout',
  'session-expired': 'jobs.err.sessionExpired',
  error: 'jobs.err.error',
};

/** The `jobs.err.*` key that explains a failure: one table for Run now and the job view. */
export function jobFailureKeyOf(failure: JobFailure): string {
  return FAILURE_KEYS[failure.kind];
}
