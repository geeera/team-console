import { httpFailureOf, kindBySlug, type HttpFailureTable } from '@console/shared/api';

/**
 * Why an orchestration call did not succeed (#1042, routes of ADR 0010), branched on the status and the problem slug:
 * - `active` — 409 `orchestration-active`: a run is already on, so Start changed nothing;
 * - `idle` — 409 `orchestration-idle`: no run is on, so Stop changed nothing;
 * - `paused` — 409 `run-paused`: development is paused, Start is refused until it is resumed;
 * - `exists` — 409 `job-exists`: another orchestrator job (a slot started with Run now) holds the project's lock;
 * - `account-stopped` — 409: all work of the account is stopped (#1559), nothing starts until it is resumed;
 * - `kind-not-run` — 409: no connected runner runs a team's steps (#1734), so nothing was started;
 * - `forbidden` — 403 (`owner-only`): Start and Stop are the account owner's;
 * - `not-found` — 404; `invalid` — 413/422; `rate-limited` — 429; `offline` — no answer; `timeout` — none in time;
 * - `session-expired` — Access wants a new login (the app root takes over); `error` — anything else, any other slug.
 */
export type OrchestrationFailureKind =
  | 'active'
  | 'idle'
  | 'paused'
  | 'exists'
  | 'account-stopped'
  | 'kind-not-run'
  | 'forbidden'
  | 'not-found'
  | 'invalid'
  | 'rate-limited'
  | 'offline'
  | 'timeout'
  | 'session-expired'
  | 'error';

export interface OrchestrationFailure {
  readonly kind: OrchestrationFailureKind;
  /** Our problem slug, when the answer was one of our problems. */
  readonly slug: string | null;
}

export type OrchestrationResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: OrchestrationFailure };

/** A call with no answer in this long is reported as `timeout`. */
export const ORCHESTRATION_CALL_TIMEOUT_MS = 20_000;

const CONFLICTS: Readonly<Record<string, OrchestrationFailureKind>> = {
  'orchestration-active': 'active',
  'orchestration-idle': 'idle',
  'run-paused': 'paused',
  'job-exists': 'exists',
  'account-stopped': 'account-stopped',
  'kind-not-run': 'kind-not-run',
};

const ORCHESTRATION_FAILURES: HttpFailureTable<OrchestrationFailureKind> = {
  timeout: 'timeout',
  unexpected: 'error',
  sessionExpired: 'session-expired',
  offline: 'offline',
  byStatus: {
    403: 'forbidden',
    404: 'not-found',
    409: kindBySlug<OrchestrationFailureKind>(CONFLICTS, 'error'),
    413: 'invalid',
    422: 'invalid',
    429: 'rate-limited',
  },
  otherwise: 'error',
};

/** Never branches on `title` or `detail`: those are the Worker's English, not the owner's words. */
export function orchestrationFailureOf(error: unknown): OrchestrationFailure {
  const { kind, problem } = httpFailureOf(error, ORCHESTRATION_FAILURES);
  return { kind, slug: problem?.slug ?? null };
}

const FAILURE_KEYS: Readonly<Record<OrchestrationFailureKind, string>> = {
  active: 'orchestration.err.active',
  idle: 'orchestration.err.idle',
  paused: 'orchestration.err.paused',
  exists: 'orchestration.err.exists',
  'account-stopped': 'stop.off.owner',
  'kind-not-run': 'orchestration.reason.kindNotRun',
  forbidden: 'orchestration.err.forbidden',
  'not-found': 'orchestration.err.notFound',
  invalid: 'orchestration.err.invalid',
  'rate-limited': 'orchestration.err.rateLimited',
  offline: 'orchestration.err.offline',
  timeout: 'orchestration.err.timeout',
  'session-expired': 'orchestration.err.sessionExpired',
  error: 'orchestration.err.error',
};

/** The `orchestration.err.*` key that words a failure: one table for Start, Stop and the state read. */
export function orchestrationFailureKeyOf(failure: OrchestrationFailure): string {
  return FAILURE_KEYS[failure.kind];
}
