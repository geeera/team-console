import { httpFailureOf, kindBySlug, type HttpFailureTable } from '@console/shared/api';
import { isGateSwitchBlocker, type GateSwitchBlocker } from '@shared/contracts';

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

const GATE_FAILURES: HttpFailureTable<GateFailureKind> = {
  timeout: 'timeout',
  unexpected: 'error',
  sessionExpired: 'session-expired',
  offline: 'offline',
  byStatus: {
    403: 'forbidden',
    404: 'not-found',
    409: kindBySlug({ 'gate-source-held': 'held', 'tracker-not-cut-over': 'not-cut-over' }, 'error'),
    422: 'invalid',
  },
  otherwise: 'error',
};

export function gateFailureOf(error: unknown): GateFailure {
  const { kind, problem } = httpFailureOf(error, GATE_FAILURES);
  if (problem === null) {
    return { kind, slug: null };
  }
  return kind === 'held'
    ? { kind, slug: problem.slug, held: switchHeldOf(problem.extensions) }
    : { kind, slug: problem.slug };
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
