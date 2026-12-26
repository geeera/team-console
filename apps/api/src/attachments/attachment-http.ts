import {
  ATTACHMENT_BUFFERED_FILE_MAX_BYTES,
  ATTACHMENT_BUFFERED_JOB_MAX_BYTES,
  ATTACHMENT_JOB_BYTES_MAX,
  ATTACHMENT_JOB_REQUESTS_MAX,
  RUNNER_PROXY_HEADER,
  RUNNER_PROXY_STREAM,
  accountShareOf,
  attachmentEnvironmentLimitsOf,
  isInlineAttachmentMediaType,
  type AttachmentDto,
  type AttachmentWithFramesDto,
} from '@shared/contracts';
import { problem, type ProblemExtensionValue, type WorkerContext } from '@worker/core';
import type {
  AttachmentBudget,
  AttachmentLinker,
  AttachmentRecord,
  AttachmentViewer,
  JobReadCaps,
} from '@worker/db';
import type { ApiEnv } from '../env';

/** Pieces the attachment routes share (#1555, ADR 0016): the bucket, budgets, viewers, problems and headers. */

type Context = WorkerContext<ApiEnv>;

/** The bucket, or 503 `attachments-off` while the environment has none bound (ADR 0016 "API"). */
export function filesOf(c: Context): R2Bucket | Response {
  return (
    c.env.FILES ??
    problem(c, {
      type: 'attachments-off',
      title: 'Files are not switched on here',
      status: 503,
      detail: 'This environment has no file storage yet',
    })
  );
}

/** The UTC day a budget counts in. */
export const utcDayOf = (now: Date): string => now.toISOString().slice(0, 10);

/** Today's write or read budget of the environment, and one account's half of it (decision 10). */
export function budgetOf(env: ApiEnv, kind: 'writes' | 'reads', now: Date): AttachmentBudget {
  const limits = attachmentEnvironmentLimitsOf(env.ENVIRONMENT);
  const perDay = kind === 'writes' ? limits.writesPerDay : limits.readsPerDay;
  return { day: utcDayOf(now), environmentMax: perDay, accountMax: accountShareOf(perDay) };
}

export const environmentMaxBytesOf = (env: ApiEnv): number =>
  attachmentEnvironmentLimitsOf(env.ENVIRONMENT).storageBytes;

/** How a person's own uploads are recorded: the user row, or NULL for the Access owner and the local bypass. */
export function uploaderOf(c: Context): string | null {
  const identity = c.get('identity');
  return identity.kind === 'user' ? identity.userId : null;
}

/** Who reads: the project's job, or a person who passed the matrix row. */
export function viewerOf(c: Context): AttachmentViewer {
  const identity = c.get('identity');
  return identity.kind === 'job'
    ? { kind: 'job', jobId: identity.jobId }
    : { kind: 'person', userId: uploaderOf(c) };
}

/** Who links: the matrix admits only the owner and a `pm` job to a link. */
export function linkerOf(c: Context): AttachmentLinker {
  const identity = c.get('identity');
  return identity.kind === 'job'
    ? { kind: 'job', jobId: identity.jobId }
    : { kind: 'owner', userId: uploaderOf(c) };
}

export function attachmentDtoOf(record: AttachmentRecord): AttachmentDto {
  return {
    id: record.id,
    name: record.name,
    sizeBytes: record.sizeBytes,
    mediaType: record.mediaType,
    kind: record.kind,
    state: record.state,
    deletedReason: record.deletedReason,
    parentId: record.parentId,
    frameMs: record.frameMs,
    createdAt: record.createdAt,
    readyAt: record.readyAt,
    deletedAt: record.deletedAt,
  };
}

export function attachmentWithFramesDtoOf(
  record: AttachmentRecord,
  frames: ReadonlyMap<string, readonly AttachmentRecord[]>,
): AttachmentWithFramesDto {
  return { ...attachmentDtoOf(record), frames: (frames.get(record.id) ?? []).map(attachmentDtoOf) };
}

/** Unknown, foreign, unsent-to-you and deleted are one answer (threat model F1). */
export function attachmentNotFound(c: Context): Response {
  return problem(c, { type: 'attachment-not-found', title: 'File not found', status: 404 });
}

export function attachmentInvalid(c: Context, field: string, detail: string): Response {
  return problem(c, {
    type: 'attachment-invalid',
    title: 'The file request is not valid',
    status: 422,
    detail,
    extensions: { field },
  });
}

/** The daily budget is spent for this account or the environment: it starts again at the next UTC midnight. */
export function budgetSpent(c: Context, now: Date): Response {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return problem(c, {
    type: 'attachments-budget',
    title: 'Files are paused until tomorrow',
    status: 503,
    detail: 'Today’s file traffic is used up; it starts again at midnight UTC',
    retryAfter: Math.max(1, Math.ceil((midnight - now.getTime()) / 1000)),
  });
}

export function quotaFull(
  c: Context,
  scope: 'account' | 'environment',
  usedBytes: number,
  limitBytes: number,
): Response {
  const extensions: Record<string, ProblemExtensionValue> = { scope, usedBytes, limitBytes };
  return problem(c, {
    type: 'attachment-quota',
    title: 'No room for this file',
    status: 409,
    detail: scope === 'account' ? 'The account’s files are full' : 'This environment’s files are full',
    extensions,
  });
}

/** R2 refused or failed: nothing is promised, the client may try again. */
export function storageFailed(c: Context, step: string, error: unknown): Response {
  c.get('logger').error('attachment storage failed', {
    step,
    error: error instanceof Error ? error.name : 'unknown',
  });
  return problem(c, {
    type: 'attachment-storage',
    title: 'File storage did not answer',
    status: 503,
    retryAfter: 5,
  });
}

/**
 * A job's caps for one content request (decision 6, threat model F12, F20). Only a runner whose proxy streams sends
 * `X-Runner-Proxy: stream` (its socket forwards an allow-list a job cannot extend); without it the proxy buffers the
 * answer in the process that holds the keys, so a file over 8 MiB is refused and the job's total is 64 MiB.
 */
export function jobReadCapsOf(c: Context, jobId: string, fileBytes: number): JobReadCaps | 'runner-too-old' {
  const isStreaming = c.req.header(RUNNER_PROXY_HEADER) === RUNNER_PROXY_STREAM;
  if (!isStreaming && fileBytes > ATTACHMENT_BUFFERED_FILE_MAX_BYTES) {
    return 'runner-too-old';
  }
  return {
    jobId,
    fileBytes,
    requestsMax: ATTACHMENT_JOB_REQUESTS_MAX,
    bytesMax: isStreaming ? ATTACHMENT_JOB_BYTES_MAX : ATTACHMENT_BUFFERED_JOB_MAX_BYTES,
  };
}

export interface ByteRange {
  readonly offset: number;
  readonly length: number;
}

/**
 * One `Range` (RFC 9110 §14.1.2) over a file of `size` bytes: `bytes=a-b`, `bytes=a-` or `bytes=-n`. `null` without
 * the header (the whole file); `'unsatisfiable'` for anything else, several ranges included (threat model F12).
 */
export function byteRangeOf(header: string | undefined, size: number): ByteRange | null | 'unsatisfiable' {
  if (header === undefined) {
    return null;
  }
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header.trim());
  if (match === null) {
    return 'unsatisfiable';
  }
  const [, first = '', last = ''] = match;
  if (first === '' && last === '') {
    return 'unsatisfiable';
  }
  if (first === '') {
    const suffix = Number(last);
    if (suffix === 0) {
      return 'unsatisfiable';
    }
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }
  const offset = Number(first);
  if (offset >= size) {
    return 'unsatisfiable';
  }
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (end < offset) {
    return 'unsatisfiable';
  }
  return { offset, length: end - offset + 1 };
}

/** RFC 8187 `ext-value` of a UTF-8 name: every byte outside `attr-char` percent-encoded. */
function extValueOf(name: string): string {
  return encodeURIComponent(name).replace(
    /['()*!]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * The headers of a file's bytes (threat model F4, F5, F17). Only the inline types are named as themselves; every other
 * file is an `application/octet-stream` download. The name rides only in `filename*`, beside a fixed ASCII fallback.
 */
export function contentHeadersOf(record: AttachmentRecord, range: ByteRange | null): Headers {
  const mediaType = record.mediaType ?? 'application/octet-stream';
  const isInline = isInlineAttachmentMediaType(mediaType);
  const length = range?.length ?? record.sizeBytes;
  const headers = new Headers({
    'Content-Type': isInline ? mediaType : 'application/octet-stream',
    'Content-Length': String(length),
    'Content-Disposition': `${isInline ? 'inline' : 'attachment'}; filename="file"; filename*=UTF-8''${extValueOf(record.name)}`,
    'Cache-Control': isInline ? 'private, max-age=300' : 'private, no-store',
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
  });
  if (range !== null) {
    headers.set(
      'Content-Range',
      `bytes ${String(range.offset)}-${String(range.offset + range.length - 1)}/${String(record.sizeBytes)}`,
    );
  }
  return headers;
}
