import { httpFailureOf, type HttpFailureTable } from '@console/shared/api';

/**
 * Why a file call did not succeed, as the control and the viewer word it (#1555, `routes/attachments.ts`):
 * - `too-large`, `empty`, `quota` — the file itself does not fit; `invalid` — the request was refused (its name);
 * - `rate` — 429, too many uploads this hour, with the wait; never retried by the console on its own;
 * - `budget` — 503 `attachments-budget`: the UTC day's allowance is spent, so nothing works before tomorrow;
 * - `restart` — this upload can go no further, a fresh one can (`attachment-parts-exhausted`, a size that does not match);
 * - `refused` — the message was refused over its files: one of them is gone or was sent before, so each uploads anew;
 * - `off` — no file storage here; `forbidden` — a member; `not-found` — gone, or never the caller's;
 * - `connection` — no answer, a timeout or a server fault: the same call may be repeated;
 * - `metadata` — a JPEG whose metadata could not be removed (`jpeg-metadata.ts`), refused before any request;
 * - `metadata-size` — a JPEG too large to clean in the browser's memory (`JPEG_CLEAN_MAX_BYTES`), refused the same way;
 * - `cancelled` — the caller aborted it; `session-expired` — Access wants a new login (the app root takes over);
 * - `error` — anything else.
 */
export type AttachmentFailureKind =
  | 'too-large'
  | 'empty'
  | 'quota'
  | 'rate'
  | 'budget'
  | 'restart'
  | 'refused'
  | 'invalid'
  | 'off'
  | 'forbidden'
  | 'not-found'
  | 'connection'
  | 'metadata'
  | 'metadata-size'
  | 'cancelled'
  | 'session-expired'
  | 'error';

export interface AttachmentFailure {
  readonly kind: AttachmentFailureKind;
  /** Seconds to wait after a `rate`, when the answer said. */
  readonly retryAfterSeconds: number | null;
  /** `quota`: what the account holds and may hold; `too-large`: the limit. */
  readonly usedBytes: number | null;
  readonly limitBytes: number | null;
}

export type AttachmentResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: AttachmentFailure };

/** Thrown inside a call its `AbortSignal` ended, so the one mapper below names it. */
export class AttachmentCallCancelled extends Error {
  constructor() {
    super('the attachment call was cancelled');
    this.name = 'AttachmentCallCancelled';
  }
}

const ATTACHMENT_FAILURES: HttpFailureTable<AttachmentFailureKind> = {
  timeout: 'connection',
  unexpected: 'error',
  sessionExpired: 'session-expired',
  offline: 'connection',
  bySlug: {
    'attachment-too-large': 'too-large',
    'attachment-empty': 'empty',
    'attachment-quota': 'quota',
    'attachment-rate': 'rate',
    'attachments-budget': 'budget',
    'attachments-off': 'off',
    'attachment-parts-exhausted': 'restart',
    'attachment-part-length': 'restart',
    'attachment-size-mismatch': 'restart',
    'attachment-frame-invalid': 'invalid',
    'attachment-storage': 'connection',
  },
  byStatus: {
    403: 'forbidden',
    404: 'not-found',
    413: 'too-large',
    422: 'invalid',
    429: 'rate',
    500: 'connection',
    502: 'connection',
    503: 'connection',
    504: 'connection',
  },
  otherwise: 'error',
};

export function attachmentFailureOfKind(
  kind: AttachmentFailureKind,
  details: Partial<Omit<AttachmentFailure, 'kind'>> = {},
): AttachmentFailure {
  return { kind, retryAfterSeconds: null, usedBytes: null, limitBytes: null, ...details };
}

const bytesOf = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** Branches on the status and the problem slug only, never on `title` or `detail`. */
export function attachmentFailureOf(error: unknown): AttachmentFailure {
  if (error instanceof AttachmentCallCancelled) {
    return attachmentFailureOfKind('cancelled');
  }
  const { kind, problem } = httpFailureOf(error, ATTACHMENT_FAILURES);
  return attachmentFailureOfKind(kind, {
    retryAfterSeconds: problem?.retryAfterSeconds ?? null,
    usedBytes: bytesOf(problem?.extensions['usedBytes']),
    limitBytes: bytesOf(problem?.extensions['limitBytes']),
  });
}
