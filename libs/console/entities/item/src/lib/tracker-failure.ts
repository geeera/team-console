import { httpFailureOf, type HttpFailureTable } from '@console/shared/api';
import type { TrackerProblemType } from '@shared/contracts';

/**
 * Why a tracker write was not applied, as the task screen explains it (#409 spec §2.1, `err.*` copy):
 * - `conflict` — the item moved on since it was read (412 `item-version`, 409 `item-changed`): the owner's text stays;
 * - `gone` — the decision no longer waits (409 `ask-not-open`, `decision-command`, `item-closed`);
 * - `invalid` — 422 with the field to fix;
 * - `frozen` — a move into a sprint during its freeze (409 `sprint-frozen`, #556): nothing moved, no retry;
 * - `forbidden` — not the owner (403): nothing changed, no retry;
 * - `network` — no answer arrived (offline, dropped); `timeout` — none within `TRACKER_WRITE_TIMEOUT_MS`: both retry
 *   with the same idempotency key, so the write is never applied twice;
 * - `in-flight` — the same key is still being written (409 `idempotency-in-flight`): retry shortly;
 * - `key-reused` — the key already carries a different request (422 `idempotency-key-reused`): an earlier send with it
 *   may have landed, so only an explicit «send as new» with a fresh key goes on, never an automatic retry;
 * - `not-found` — the item or project is gone; `session-expired` — Access wants a new login (the app root takes over);
 * - `unknown` — anything else, retried like `network`.
 */
export type TrackerFailureKind =
  | 'conflict'
  | 'gone'
  | 'invalid'
  | 'frozen'
  | 'forbidden'
  | 'network'
  | 'timeout'
  | 'in-flight'
  | 'key-reused'
  | 'not-found'
  | 'session-expired'
  | 'unknown';

export interface TrackerFailure {
  readonly kind: TrackerFailureKind;
  /** The body member a 422 names (`title`, `body`, …), when it named one. */
  readonly field: string | null;
  /** Seconds from `Retry-After`, when the server sent one. */
  readonly retryAfter: number | null;
  /**
   * The problem slug and its extension members as the server sent them, still untrusted (#1323: the option card reads
   * `question-changed`, `already-answered` and `answer-confirmation-required` apart from the kind); absent when no
   * problem body arrived.
   */
  readonly problem?: { readonly slug: string | null; readonly extensions: Readonly<Record<string, unknown>> };
}

/**
 * A failed write handed up to the screen, which shows it at the top (#409 §2.1): `retry` repeats exactly that write,
 * idempotency key included.
 */
export interface FailedWrite {
  readonly failure: TrackerFailure;
  readonly retry: () => Promise<void>;
}

/** A write that gets no answer in this long is reported as `timeout`; its retry reuses the key. */
export const TRACKER_WRITE_TIMEOUT_MS = 20_000;

/**
 * The one table from a tracker problem slug to its kind (#457): the task screen's writes and the owner decisions of
 * `AnswerQuestion` and the batch dialog all read their failures through `trackerFailureOf`, so the slugs can never be
 * mapped two ways. Typed by the server's `TrackerProblemType`, so a renamed slug fails to compile here. A slug not
 * listed falls to its status (403, 404, 412, 422) below.
 */
const KIND_BY_PROBLEM: Partial<
  Readonly<Record<TrackerProblemType | 'project-not-found', TrackerFailureKind>>
> = {
  'item-version': 'conflict',
  'item-version-required': 'conflict',
  'item-changed': 'conflict',
  'ask-not-open': 'gone',
  'ask-imported': 'gone',
  'decision-command': 'gone',
  'item-closed': 'gone',
  'item-not-found': 'not-found',
  'project-not-found': 'not-found',
  'sprint-not-found': 'not-found',
  'idempotency-in-flight': 'in-flight',
  'idempotency-key-reused': 'key-reused',
  'sprint-frozen': 'frozen',
};

const TRACKER_FAILURES: HttpFailureTable<TrackerFailureKind> = {
  timeout: 'timeout',
  unexpected: 'unknown',
  sessionExpired: 'session-expired',
  offline: 'network',
  bySlug: KIND_BY_PROBLEM,
  byStatus: { 403: 'forbidden', 404: 'not-found', 412: 'conflict', 413: 'invalid', 422: 'invalid' },
  otherwise: 'unknown',
};

/** Whether a failure is worth the same request again (the idempotency key makes that safe). */
export function isRetryable(failure: TrackerFailure): boolean {
  return (
    failure.kind === 'network' ||
    failure.kind === 'timeout' ||
    failure.kind === 'in-flight' ||
    failure.kind === 'unknown'
  );
}

/** Branches on the status and the problem slug only, never on `title` or `detail`. */
export function trackerFailureOf(error: unknown): TrackerFailure {
  const { kind, problem } = httpFailureOf(error, TRACKER_FAILURES);
  if (problem === null) {
    return { kind, field: null, retryAfter: null };
  }
  // A listed slug keeps its field: `decision-command` is the one `gone` problem that names one (`command`, #470
  // item 3), so the screen can word it apart from `ask-not-open`/`ask-imported`/`item-closed`, which never do.
  const listed = problem.slug !== null && Object.hasOwn(KIND_BY_PROBLEM, problem.slug);
  const field = typeof problem.extensions['field'] === 'string' ? problem.extensions['field'] : null;
  return {
    kind,
    field: kind !== 'network' && (listed || kind === 'invalid') ? field : null,
    retryAfter: problem.retryAfterSeconds,
    problem: { slug: problem.slug, extensions: problem.extensions },
  };
}

/** A fresh `Idempotency-Key` for one intended write; a retry of that write sends the same one. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
