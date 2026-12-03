import { HttpErrorResponse } from '@angular/common/http';
import { httpProblemOf, isAccessSessionExpired } from '@console/shared/api';
import { isGateSwitchBlocker, type GateSwitchBlocker } from '@shared/contracts';
import { TimeoutError } from 'rxjs';

/**
 * Why a gate call did not succeed (#1106), branched on the status and the problem slug, never on the Worker's text:
 * - `forbidden` — 403: the gate-source switch and its readiness are the owner's, the verdict texts the account's;
 * - `not-found` — 404 (`pull-request-not-found`, `project-not-found`);
 * - `not-cut-over` — 409 `tracker-not-cut-over`: the console judges merges only once the project moved to it;
 * - `held` — 409 `gate-source-held` (#1137): the Worker holds the switch to the console, `held` says why;
 * - `invalid` — 422; `offline` — no answer; `timeout` — none in time;
 * - `session-expired` — Access wants a new login (the app root takes over); `error` — anything else.
 */
export type GateFailureKind =
  | 'forbidden'
  | 'not-found'
  | 'not-cut-over'
  | 'held'
  | 'invalid'
  | 'offline'
  | 'timeout'
  | 'session-expired'
  | 'error';

/** What the Worker's `gate-source-held` named: its blockers in fix order and the shadow window's counts. */
export interface GateSwitchHeld {
  readonly blockers: readonly GateSwitchBlocker[];
  readonly mergedPrs: number;
  readonly days: number;
}

export interface GateFailure {
  readonly kind: GateFailureKind;
  readonly slug: string | null;
  /** Set for `held` only. */
  readonly held?: GateSwitchHeld;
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
      if (problem.slug === 'gate-source-held') {
        return { kind: 'held', slug: problem.slug, held: switchHeldOf(problem.extensions) };
      }
      return failure(problem.slug === 'tracker-not-cut-over' ? 'not-cut-over' : 'error');
    case 422:
      return failure('invalid');
    default:
      return failure('error');
  }
}

const countOf = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** Unknown blockers are dropped, never shown; with none left the refusal still reads as held (the window). */
function switchHeldOf(extensions: Readonly<Record<string, unknown>>): GateSwitchHeld {
  const raw = extensions['blockers'];
  const blockers = Array.isArray(raw) ? raw.filter(isGateSwitchBlocker) : [];
  return {
    blockers: blockers.length > 0 ? blockers : ['shadow-window'],
    mergedPrs: countOf(extensions['mergedPrs']),
    days: countOf(extensions['days']),
  };
}
