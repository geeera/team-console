import { httpFailureOf, kindBySlug, type HttpFailureTable } from '@console/shared/api';

/**
 * Why a chat call did not succeed, as the thread and the composer word it (#17, `routes/chat.ts`):
 * - `invalid` — 422 `chat-invalid`: the body was refused (blank, too long), `field` names what;
 * - `key-reused` — 422 `chat-key-reused`: this client key already sent another text;
 * - `rate-limited` — 429, with the `Retry-After` wait; never retried by the console on its own;
 * - `nothing-pending` — 409 `chat-nothing-pending`: every message has its reply, nothing to wake;
 * - `role-disabled` — 409 `role-disabled`: the team configuration has the PM switched off;
 * - `forbidden` — 403: a member may read but not write; `not-found` — 404: not the caller's project;
 * - `offline` — no answer; `timeout` — none in `CHAT_CALL_TIMEOUT_MS`;
 * - `session-expired` — Access wants a new login (the app root takes over); `error` — anything else.
 */
export type ChatFailureKind =
  | 'invalid'
  | 'key-reused'
  | 'rate-limited'
  | 'nothing-pending'
  | 'role-disabled'
  | 'forbidden'
  | 'not-found'
  | 'offline'
  | 'timeout'
  | 'session-expired'
  | 'error';

export interface ChatFailure {
  readonly kind: ChatFailureKind;
  /** Our problem slug, when the answer was one of our problems. */
  readonly slug: string | null;
  /** The refused member of a 422, as the Worker named it. */
  readonly field: string | null;
  /** Seconds to wait after a 429, when the answer said. */
  readonly retryAfterSeconds: number | null;
}

export type ChatResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: ChatFailure };

/** A call with no answer in this long is reported as `timeout`; the message stays on screen as "not sent". */
export const CHAT_CALL_TIMEOUT_MS = 20_000;

const refusedKindOf = kindBySlug<ChatFailureKind>({ 'chat-key-reused': 'key-reused' }, 'invalid');

const CHAT_FAILURES: HttpFailureTable<ChatFailureKind> = {
  timeout: 'timeout',
  unexpected: 'error',
  sessionExpired: 'session-expired',
  offline: 'offline',
  byStatus: {
    403: 'forbidden',
    404: 'not-found',
    409: kindBySlug({ 'chat-nothing-pending': 'nothing-pending', 'role-disabled': 'role-disabled' }, 'error'),
    413: refusedKindOf,
    422: refusedKindOf,
    429: 'rate-limited',
  },
  otherwise: 'error',
};

/** Branches on the status and the problem slug only, never on `title` or `detail`. */
export function chatFailureOf(error: unknown): ChatFailure {
  const { kind, problem } = httpFailureOf(error, CHAT_FAILURES);
  if (problem === null) {
    return { kind, slug: null, field: null, retryAfterSeconds: null };
  }
  const field = problem.extensions['field'];
  return {
    kind,
    slug: problem.slug,
    field: typeof field === 'string' ? field : null,
    retryAfterSeconds: problem.retryAfterSeconds,
  };
}

/**
 * The key that explains a failure under the composer. The chat has no copy of its own for these (#17 copy check:
 * reuse), so the jobs' and the commands' lines stand in; `role-disabled` and `nothing-pending` are status-line
 * states, not errors, and read as a generic failure if they ever reach here.
 */
const FAILURE_KEYS: Readonly<Record<ChatFailureKind, string>> = {
  invalid: 'jobs.err.invalid',
  'key-reused': 'jobs.err.invalid',
  'rate-limited': 'jobs.err.rateLimited',
  'nothing-pending': 'jobs.err.error',
  'role-disabled': 'jobs.err.error',
  forbidden: 'jobs.err.forbidden',
  'not-found': 'jobs.err.notFound',
  offline: 'commands.error.offline',
  timeout: 'jobs.err.timeout',
  'session-expired': 'jobs.err.sessionExpired',
  error: 'jobs.err.error',
};

export function chatFailureKeyOf(failure: ChatFailure): string {
  return FAILURE_KEYS[failure.kind];
}
