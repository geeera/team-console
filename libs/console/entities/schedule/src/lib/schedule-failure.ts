import { httpFailureOf, kindBySlug, type HttpFailureTable } from '@console/shared/api';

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

const SCHEDULE_FAILURES: HttpFailureTable<ScheduleFailureKind> = {
  timeout: 'timeout',
  unexpected: 'error',
  sessionExpired: 'session-expired',
  offline: 'offline',
  byStatus: {
    403: 'forbidden',
    404: 'not-found',
    422: kindBySlug({ 'schedule-consent-required': 'consent-required' }, 'invalid'),
  },
  otherwise: 'error',
};

export function scheduleFailureOf(error: unknown): ScheduleFailure {
  const { kind, problem } = httpFailureOf(error, SCHEDULE_FAILURES);
  const field = problem?.extensions['field'];
  return { kind, field: kind === 'invalid' && typeof field === 'string' ? field : null };
}
