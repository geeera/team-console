import { HttpErrorResponse } from '@angular/common/http';
import { httpProblemOf, isAccessSessionExpired } from '@console/shared/api';
import { TimeoutError } from 'rxjs';

/**
 * Why a gate call did not succeed (#1106), branched on the status and the problem slug, never on the Worker's text:
 * - `forbidden` — 403: the gate-source switch and its readiness are the owner's, the verdict texts the account's;
 * - `not-found` — 404 (`pull-request-not-found`, `project-not-found`);
 * - `not-cut-over` — 409 `tracker-not-cut-over`: the console judges merges only once the project moved to it;
 * - `invalid` — 422; `offline` — no answer; `timeout` — none in time;
 * - `session-expired` — Access wants a new login (the app root takes over); `error` — anything else.
 */
export type GateFailureKind =
  | 'forbidden'
  | 'not-found'
  | 'not-cut-over'
  | 'invalid'
  | 'offline'
  | 'timeout'
  | 'session-expired'
  | 'error';

export interface GateFailure {
  readonly kind: GateFailureKind;
  readonly slug: string | null;
}

export type GateResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: GateFailure };

/** A call with no answer in this long is reported as `timeout`; the gate read makes a few provider reads. */
export const GATE_CALL_TIMEOUT_MS = 20_000;

export function gateFailureOf(error: unknown): GateFailure {
  if (error instanceof TimeoutError) {
    return { kind: 'timeout', slug: null };
  }
  if (!(error instanceof HttpErrorResponse)) {
    return { kind: 'error', slug: null };
  }
  // Before the status-0 check: Access's redirect arrives as an opaque status 0 while the network works (#367).
  if (isAccessSessionExpired(error, error.error)) {
    return { kind: 'session-expired', slug: null };
  }
  const problem = httpProblemOf(error);
  const failure = (kind: GateFailureKind): GateFailure => ({ kind, slug: problem.slug });
  switch (problem.status) {
    case 0:
      return failure('offline');
    case 403:
      return failure('forbidden');
    case 404:
      return failure('not-found');
    case 409:
      return failure(problem.slug === 'tracker-not-cut-over' ? 'not-cut-over' : 'error');
    case 422:
      return failure('invalid');
    default:
      return failure('error');
  }
}
