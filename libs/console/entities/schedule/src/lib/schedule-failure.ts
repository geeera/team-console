import { HttpErrorResponse } from '@angular/common/http';
import { httpProblemOf, isAccessSessionExpired } from '@console/shared/api';
import { TimeoutError } from 'rxjs';

/**
 * Why a schedule call did not succeed (#1037), branched on the status and the problem slug, never on the Worker's text:
 * - `forbidden` — 403: the schedule is the owner's to set;
 * - `not-found` — 404 `project-not-found`;
 * - `consent-required` — 422 `schedule-consent-required`: switching it on under a subscription needs the owner's tick;
 * - `invalid` — any other 422 (`schedule-invalid`, with `field`);
 * - `offline` — no answer; `timeout` — none in time; `session-expired` — Access wants a new login; `error` — the rest.
 */
export type ScheduleFailureKind =
  | 'forbidden'
  | 'not-found'
  | 'consent-required'
  | 'invalid'
  | 'offline'
  | 'timeout'
  | 'session-expired'
  | 'error';

export interface ScheduleFailure {
  readonly kind: ScheduleFailureKind;
  /** The 422's `field`, when the Worker named one. */
  readonly field: string | null;
}

export type ScheduleResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: ScheduleFailure };

export const SCHEDULE_CALL_TIMEOUT_MS = 15_000;

export function scheduleFailureOf(error: unknown): ScheduleFailure {
  if (error instanceof TimeoutError) {
    return { kind: 'timeout', field: null };
  }
  if (!(error instanceof HttpErrorResponse)) {
    return { kind: 'error', field: null };
  }
  // Before the status-0 check: Access's redirect arrives as an opaque status 0 while the network works (#367).
  if (isAccessSessionExpired(error, error.error)) {
    return { kind: 'session-expired', field: null };
  }
  const problem = httpProblemOf(error);
  switch (problem.status) {
    case 0:
      return { kind: 'offline', field: null };
    case 403:
      return { kind: 'forbidden', field: null };
    case 404:
      return { kind: 'not-found', field: null };
    case 422:
      return problem.slug === 'schedule-consent-required'
        ? { kind: 'consent-required', field: null }
        : {
            kind: 'invalid',
            field: typeof problem.extensions['field'] === 'string' ? problem.extensions['field'] : null,
          };
    default:
      return { kind: 'error', field: null };
  }
}
