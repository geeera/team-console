import { httpFailureOf, kindBySlug, type HttpFailureTable } from '@console/shared/api';
import { ACTIONS_NOT_READY } from '@shared/contracts';

/**
 * Why a Settings › Runners call did not succeed, as the screens word it (#464):
 * - `forbidden` — 403: the caller is no owner of the account (`account-owner-only`), this identity may not act, or
 *   another owner tried to add projects to a subscription runner (`runner-scope-enroller-only`, #795), or the caller
 *   is not the account's sole owner (`runner-enroller-not-sole-owner`, #827), or has no user id yet
 *   (`runner-enroller-unlinked`, #837: the Access owner before the GitHub link);
 * - `not-found` — 404: the account, runner or project is not the caller's (the same answer as one that is missing);
 * - `invalid` — 422 with the problem slug (`allowed-projects-invalid`, `runner-scope-fixed`, `runner-policy-invalid`, …)
 *   and the field;
 * - `revoked` — 409 `runner-revoked`: someone revoked it meanwhile;
 * - `not-suspect` — 409 `runner-not-suspect`: its suspect mark was cleared meanwhile (#492);
 * - `enroller-set` — 409 `runner-enroller-set`: its enroller was recorded meanwhile (#827);
 * - `conflict` — 409 on an enrolment intent (#634 PR 4): the open-request limit, or the request changed or is not
 *   bound yet; the slug says which;
 * - `rate-limited` — 429; `offline` — no answer; `timeout` — none in `RUNNER_CALL_TIMEOUT_MS`;
 * - `session-expired` — Access wants a new login (the app root takes over); `error` — anything else.
 */
export type RunnerFailureKind =
  | 'forbidden'
  | 'not-found'
  | 'invalid'
  | 'revoked'
  | 'not-suspect'
  | 'enroller-set'
  | 'conflict'
  | 'rate-limited'
  | 'offline'
  | 'timeout'
  | 'session-expired'
  | 'error';

export interface RunnerFailure {
  readonly kind: RunnerFailureKind;
  /** Our problem slug, when the answer was one of our problems. */
  readonly slug: string | null;
  /** The body member a 422 names. */
  readonly field: string | null;
  /** 422 `actions-not-ready` (#759): the readiness items that hold the switch back, as the problem names them. */
  readonly items?: readonly string[];
  /** 429 (#879): seconds from `Retry-After`, `null` when the answer named none. */
  readonly retryAfterSeconds?: number | null;
}

export type RunnerResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: RunnerFailure };

/** A call with no answer in this long is reported as `timeout`. */
export const RUNNER_CALL_TIMEOUT_MS = 20_000;

const CONFLICTS: Readonly<Record<string, RunnerFailureKind>> = {
  'runner-revoked': 'revoked',
  'runner-not-suspect': 'not-suspect',
  'runner-enroller-set': 'enroller-set',
  'enrolment-intent-limit': 'conflict',
  'enrolment-intent-changed': 'conflict',
  'enrolment-fingerprint-mismatch': 'conflict',
  'enrolment-intent-not-bound': 'conflict',
};

const RUNNER_FAILURES: HttpFailureTable<RunnerFailureKind> = {
  timeout: 'timeout',
  unexpected: 'error',
  sessionExpired: 'session-expired',
  offline: 'offline',
  byStatus: {
    403: 'forbidden',
    404: 'not-found',
    409: kindBySlug<RunnerFailureKind>(CONFLICTS, 'error'),
    413: 'invalid',
    422: 'invalid',
    429: 'rate-limited',
  },
  otherwise: 'error',
};

/** Branches on the status and the problem slug only, never on `title` or `detail`. */
export function runnerFailureOf(error: unknown): RunnerFailure {
  const { kind, problem } = httpFailureOf(error, RUNNER_FAILURES);
  if (problem === null) {
    return { kind, slug: null, field: null };
  }
  const field = typeof problem.extensions['field'] === 'string' ? problem.extensions['field'] : null;
  const failure: RunnerFailure =
    problem.slug === ACTIONS_NOT_READY
      ? { kind, slug: problem.slug, field, items: itemIdsOf(problem.extensions['items']) }
      : { kind, slug: problem.slug, field };
  return kind === 'rate-limited' ? { ...failure, retryAfterSeconds: problem.retryAfterSeconds } : failure;
}

/**
 * The `runners.err.*` key that explains a failure: one table for every Settings › Runners screen, so a refusal
 * reads the same in the list, the enrolment dialog and the policy editor.
 */
export function runnerFailureKeyOf(failure: RunnerFailure): string {
  if (failure.kind === 'invalid') {
    switch (failure.slug) {
      case 'allowed-projects-invalid':
        return 'runners.err.allowedProjects';
      // #775: a hosted or GitHub Actions identity keeps the scope the console gave it.
      case 'runner-scope-fixed':
        return 'runners.err.scopeFixed';
      case 'runner-policy-invalid':
        return failure.field === 'runner' ? 'runners.err.policyRunner' : 'runners.err.policy';
      // #670: the dispatch switch's refusals.
      case 'access-source-hosted':
        return 'runners.err.accessSourceHosted';
      case 'dispatch-repository-unverified':
        return 'runners.err.repositoryUnverified';
      // #759: the screens that can name the items and link the setup page word it themselves.
      case ACTIONS_NOT_READY:
        return 'runners.err.actionsNotReadyBare';
      default:
        return 'runners.err.invalid';
    }
  }
  // #795: a subscription runner takes new projects from the owner who enrolled it only.
  if (failure.kind === 'forbidden' && failure.slug === 'runner-scope-enroller-only') {
    return 'runners.err.enrollerOnly';
  }
  if (failure.kind === 'forbidden' && failure.slug === 'runner-enroller-not-sole-owner') {
    return 'runners.err.enrollerNotSoleOwner';
  }
  // #899: the list offers this caller no claim, so only a stale list or a direct call gets here.
  if (failure.kind === 'forbidden' && failure.slug === 'runner-enroller-unlinked') {
    return 'runners.err.enrollerUnlinked';
  }
  if (failure.kind === 'forbidden' && failure.slug === 'account-suspended') {
    return 'runners.wizard.err.suspended';
  }
  if (failure.kind === 'conflict') {
    // Mismatch and changed read alike to the owner: the machine behind the request is not the one they saw.
    return failure.slug === 'enrolment-intent-limit'
      ? 'runners.wizard.err.limit'
      : 'runners.wizard.err.changed';
  }
  if (failure.kind === 'not-found' && failure.slug === 'enrolment-not-found') {
    return 'runners.err.enrolmentGone';
  }
  return FAILURE_KEYS[failure.kind];
}

/**
 * Whether the same request again may succeed (#825): only a failure of the call itself — no answer, a timeout, a
 * rate limit or a server error. A refusal (403, 404, 409, 422, …) answers the same until something else changes, so
 * the screens show its reason rather than Try again.
 */
export function isRetryableRunnerFailure(failure: RunnerFailure): boolean {
  return RETRYABLE_KINDS.includes(failure.kind);
}

const RETRYABLE_KINDS: readonly RunnerFailureKind[] = ['offline', 'timeout', 'rate-limited', 'error'];

const FAILURE_KEYS: Readonly<Record<Exclude<RunnerFailureKind, 'invalid' | 'conflict'>, string>> = {
  forbidden: 'runners.err.forbidden',
  'not-found': 'runners.err.notFound',
  revoked: 'runners.err.revoked',
  'not-suspect': 'runners.err.notSuspect',
  'enroller-set': 'runners.err.enrollerSet',
  'rate-limited': 'runners.err.rateLimited',
  offline: 'runners.err.offline',
  timeout: 'runners.err.timeout',
  'session-expired': 'runners.err.sessionExpired',
  error: 'runners.err.error',
};

/** Item ids are short kebab-case words; anything else in the problem body is left out. */
function itemIdsOf(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string' && /^[a-z][a-z-]{0,39}$/.test(id))
    : [];
}
