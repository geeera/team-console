import { httpFailureOf, kindBySlug, type HttpFailureTable } from '@console/shared/api';

/**
 * Why a chat call did not succeed, as the thread and the composer word it (#17, `routes/chat.ts`):
 * - `invalid` — 422 `chat-invalid`: the body was refused (blank, too long), `field` names what;
 * - `key-reused` — 422 `chat-key-reused`: this client key already sent another text;
 * - `rate-limited` — 429, with the `Retry-After` wait; never retried by the console on its own;
 * - `nothing-pending` — 409 `chat-nothing-pending`: every message has its reply, nothing to wake;
 * - `role-disabled` — 409 `role-disabled`: the team configuration has the PM switched off;
 * - `forbidden` — 403: a member may read but not write; `not-found` — 404: not the caller's project;
 * - a card's tap or a confirming send (#1553, `routes/chat-actions.ts`), each refusal writing nothing:
 *   `action-stale` — 409 `chat-action-stale`: the item changed since the PM proposed it (the card is now `stale`);
 *   `action-expired` — 409 `chat-action-expired`: past `expiresAt`; `action-ended` — 409 `chat-action-ended`: no
 *   longer open; `action-console-only` — 409 `chat-action-console-only`: only the console's own dialog confirms it;
 *   `action-conflict` — 409 `chat-action-conflict`: another write changed the item at once, a retry may pass;
 *   `action-not-found` — 404 `chat-action-not-found`; `decision-console-only` — 409 `decision-console-only`: the
 *   owner decides this in the console; `decision-reason` — 422 `decision-reason-invalid`: the owner's message gives
 *   no usable reason for the reject; `decision-word` — 422 `chat-confirm-word` with `confirm`: a decision takes its
 *   own word, the item's key or the button; `confirm-word` — 422 `chat-confirm-word`: the text with the card is not a
 *   confirmation word alone;
 * - `files-refused` — 404 `attachment-not-found` or 409 `attachment-not-linkable`: a file of the message is gone or
 *   already sent, nothing was stored, and the file has to be uploaded again (#1555); `files-off` — 503
 *   `attachments-off`: the environment takes no files;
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
  | 'action-stale'
  | 'action-expired'
  | 'action-ended'
  | 'action-console-only'
  | 'action-conflict'
  | 'action-not-found'
  | 'decision-console-only'
  | 'decision-reason'
  | 'decision-tap'
  | 'decision-word'
  | 'confirm-word'
  | 'files-refused'
  | 'files-off'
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
  bySlug: {
    'chat-action-stale': 'action-stale',
    'chat-action-expired': 'action-expired',
    'chat-action-ended': 'action-ended',
    'chat-action-console-only': 'action-console-only',
    'chat-action-conflict': 'action-conflict',
    'chat-action-not-found': 'action-not-found',
    'decision-console-only': 'decision-console-only',
    'decision-reason-invalid': 'decision-reason',
    'chat-confirm-word': 'confirm-word',
    'attachment-not-found': 'files-refused',
    'attachment-not-linkable': 'files-refused',
    'attachments-off': 'files-off',
  },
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
  // Only a decision card's refusal says what it takes instead (`word`, `key` or `tap`).
  const takes = kind === 'confirm-word' ? problem.extensions['confirm'] : undefined;
  return {
    kind: takes === undefined ? kind : takes === 'tap' ? 'decision-tap' : 'decision-word',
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
  'action-stale': 'chat.actionErr.stale',
  'action-expired': 'chat.actionErr.expired',
  'action-ended': 'chat.actionErr.ended',
  'action-console-only': 'chat.actionErr.consoleOnly',
  'action-conflict': 'chat.actionErr.conflict',
  'action-not-found': 'chat.actionErr.notFound',
  'decision-console-only': 'chat.actionErr.decisionConsoleOnly',
  'decision-reason': 'chat.actionErr.decisionReason',
  'decision-tap': 'chat.actionErr.decisionTap',
  'decision-word': 'chat.actionErr.decisionWord',
  'confirm-word': 'chat.actionErr.confirmWord',
  'files-refused': 'chat.filesRefused',
  'files-off': 'attachments.err.off',
  offline: 'commands.error.offline',
  timeout: 'jobs.err.timeout',
  'session-expired': 'jobs.err.sessionExpired',
  error: 'jobs.err.error',
};

export function chatFailureKeyOf(failure: ChatFailure): string {
  return FAILURE_KEYS[failure.kind];
}

/**
 * The refusals after which the card is not open any more, so repeating the same confirmation can only be refused
 * again: the composer drops its card and keeps the text, the card shows its new state. `action-conflict` is not one.
 */
const CARD_CLOSED_KINDS: ReadonlySet<ChatFailureKind> = new Set([
  'action-stale',
  'action-expired',
  'action-ended',
  'action-console-only',
  'action-not-found',
  'decision-console-only',
]);

export function closesChatCard(failure: ChatFailure): boolean {
  return CARD_CLOSED_KINDS.has(failure.kind);
}

/** The refusals of a confirming send's text: the card stays open, the same text can only be refused again. */
const TEXT_REFUSED_KINDS: ReadonlySet<ChatFailureKind> = new Set([
  'decision-reason',
  'decision-tap',
  'decision-word',
  'confirm-word',
]);

/**
 * A refusal of a confirming send that stored nothing and would be refused again (the card closed, or the text is not
 * a confirmation word): the send is over, the text goes back to the owner with the reason.
 */
export function endsChatConfirmation(failure: ChatFailure): boolean {
  return closesChatCard(failure) || TEXT_REFUSED_KINDS.has(failure.kind);
}

/**
 * A refused confirmation the owner can put right by typing the word the line asks for, such as adding the task's key
 * when several decisions are open: the chip stays, or the right word would name no card.
 */
export function canRetypeChatConfirmation(failure: ChatFailure): boolean {
  return failure.kind === 'decision-word';
}
