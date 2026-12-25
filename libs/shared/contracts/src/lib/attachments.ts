import { looksBlank, withoutInvisibles } from '@shared/plain-text';
import { isUlid } from './account';
import { isNullable, isString, isTimestamp } from './guards';
import { isOneOf } from './one-of';
import { InputError, attachmentIdsOf, checked, isRecord, record, type InputCheck } from './tracker/inputs';

export { ATTACHMENTS_PER_MESSAGE_MAX, ATTACHMENT_ONLY_BODY } from './tracker/inputs';

/**
 * Files on tasks, comments and chat messages (#1555, ADR 0016; migration 0071). Bytes live in the api Worker's private
 * R2 bucket; these are the shapes and limits the Worker, the console and the plugin share. The type of a file is
 * decided by its content on the server (`sniffFile`), never by its name or the browser's type.
 */

const MB = 1_000_000;
const GB = 1_000_000_000;
const MIB = 1024 * 1024;

/** One file (ADR 0016 "Limits"); migration 0071 CHECKs the same bound. */
export const ATTACHMENT_FILE_MAX_BYTES = 200 * MB;
/** One account's stored bytes, unfinished uploads and objects waiting for deletion included. */
export const ATTACHMENT_ACCOUNT_MAX_BYTES = 2 * GB;
/** New uploads per account per hour. */
export const ATTACHMENT_UPLOADS_PER_HOUR = 120;
/** Declared bytes per account per hour, whether or not the file is deleted afterwards. */
export const ATTACHMENT_BYTES_PER_HOUR = 1 * GB;
/** R2's multipart part size: every part but the last is exactly this long (R2 needs 5 MiB parts). */
export const ATTACHMENT_PART_BYTES = 5 * MIB;
/** Part requests per upload, repeats included, as a multiple of its part count. */
export const ATTACHMENT_PART_REQUESTS_FACTOR = 2;
/** Key frames of one video (decision 8). */
export const ATTACHMENT_FRAMES_MAX = 12;
/** What complete reads to decide the type. */
export const ATTACHMENT_SNIFF_BYTES = 4096;
/** A key frame's time: at most a day into its video (0071 CHECKs the same bound). */
export const ATTACHMENT_FRAME_MS_MAX = 86_400_000;

/** An image whose header claims more pixels is served as a download (threat model F13). */
export const ATTACHMENT_IMAGE_MAX_PIXELS = 50_000_000;
/** One job's content requests and the bytes of the files it asked for (threat model F12/F20). */
export const ATTACHMENT_JOB_REQUESTS_MAX = 200;
export const ATTACHMENT_JOB_BYTES_MAX = 500 * MB;
/** A runner whose proxy buffers (no `X-Runner-Proxy: stream`): per file and per job. */
export const ATTACHMENT_BUFFERED_FILE_MAX_BYTES = 8 * MIB;
export const ATTACHMENT_BUFFERED_JOB_MAX_BYTES = 64 * MIB;
/** An upload not completed, or completed and never sent, is moved to `deleted` (`abandoned`) after this. */
export const ATTACHMENT_UNSENT_HOURS = 24;
/** How long a sent file is kept after its last link stops holding it (a closed task, an old chat message). */
export const ATTACHMENT_VIDEO_RETENTION_DAYS = 30;
export const ATTACHMENT_RETENTION_DAYS = 180;
/** The name's bound in code points; migration 0071 CHECKs the same. */
export const ATTACHMENT_NAME_MAX_LENGTH = 200;
/** The header a streaming runner adds to every request it forwards; a job cannot set it (ADR 0016 "Runner"). */
export const RUNNER_PROXY_HEADER = 'X-Runner-Proxy';
export const RUNNER_PROXY_STREAM = 'stream';

/** Per environment (every account together); one account may take at most half of a daily budget. */
export interface AttachmentEnvironmentLimits {
  readonly storageBytes: number;
  readonly writesPerDay: number;
  readonly readsPerDay: number;
}

const DEV_LIMITS: AttachmentEnvironmentLimits = {
  storageBytes: 3 * GB,
  writesPerDay: 800,
  readsPerDay: 1000,
};
const STAGE_LIMITS: AttachmentEnvironmentLimits = {
  storageBytes: 1 * GB,
  writesPerDay: 200,
  readsPerDay: 500,
};
const PRODUCTION_LIMITS: AttachmentEnvironmentLimits = {
  storageBytes: 5 * GB,
  writesPerDay: 2000,
  readsPerDay: 3500,
};

/** The environment's caps; an unknown name gets the smallest, so a misconfigured Worker fails closed. */
export function attachmentEnvironmentLimitsOf(environment: string): AttachmentEnvironmentLimits {
  switch (environment) {
    case 'local':
    case 'dev':
      return DEV_LIMITS;
    case 'production':
      return PRODUCTION_LIMITS;
    default:
      return STAGE_LIMITS;
  }
}

/** One account's share of a daily budget. */
export const accountShareOf = (perDay: number): number => Math.floor(perDay / 2);

export const ATTACHMENT_KINDS = ['image', 'video', 'audio', 'pdf', 'text', 'file'] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];
export const isAttachmentKind = (value: unknown): value is AttachmentKind => isOneOf(ATTACHMENT_KINDS, value);

export const ATTACHMENT_STATES = ['uploading', 'ready', 'deleted'] as const;
export type AttachmentState = (typeof ATTACHMENT_STATES)[number];
export const isAttachmentState = (value: unknown): value is AttachmentState =>
  isOneOf(ATTACHMENT_STATES, value);

export const ATTACHMENT_DELETED_REASONS = ['owner', 'expired', 'abandoned'] as const;
export type AttachmentDeletedReason = (typeof ATTACHMENT_DELETED_REASONS)[number];
export const isAttachmentDeletedReason = (value: unknown): value is AttachmentDeletedReason =>
  isOneOf(ATTACHMENT_DELETED_REASONS, value);

/** The closed list of types `sniffFile` can decide (migration 0071 CHECKs the same). SVG, HTML and XML are never in it. */
export const ATTACHMENT_MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'audio/mpeg',
  'audio/wav',
  'audio/ogg',
  'audio/flac',
  'audio/mp4',
  'application/pdf',
  'text/plain',
  'application/octet-stream',
] as const;
export type AttachmentMediaType = (typeof ATTACHMENT_MEDIA_TYPES)[number];
export const isAttachmentMediaType = (value: unknown): value is AttachmentMediaType =>
  isOneOf(ATTACHMENT_MEDIA_TYPES, value);

/** The only types served `inline` under their own type (threat model F4); everything else is a download. */
export const INLINE_ATTACHMENT_MEDIA_TYPES: readonly AttachmentMediaType[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'video/quicktime',
];

export const isInlineAttachmentMediaType = (value: string): boolean =>
  (INLINE_ATTACHMENT_MEDIA_TYPES as readonly string[]).includes(value);

/** How many parts a file of `sizeBytes` is uploaded in. */
export function attachmentPartCountOf(sizeBytes: number): number {
  return Math.ceil(sizeBytes / ATTACHMENT_PART_BYTES);
}

/** The exact length of part `n` (1-based) of a file of `sizeBytes`; `null` for a part the file does not have. */
export function attachmentPartLengthOf(sizeBytes: number, n: number): number | null {
  const parts = attachmentPartCountOf(sizeBytes);
  if (!Number.isSafeInteger(n) || n < 1 || n > parts) {
    return null;
  }
  return n < parts ? ATTACHMENT_PART_BYTES : sizeBytes - (parts - 1) * ATTACHMENT_PART_BYTES;
}

/** One file as the console and a job read it. Its key and upload are never part of it. */
export interface AttachmentDto {
  readonly id: string;
  readonly name: string;
  readonly sizeBytes: number;
  /** `null` while uploading. */
  readonly mediaType: AttachmentMediaType | null;
  readonly kind: AttachmentKind | null;
  readonly state: AttachmentState;
  readonly deletedReason: AttachmentDeletedReason | null;
  /** A key frame's video, and its time in the video. */
  readonly parentId: string | null;
  readonly frameMs: number | null;
  readonly createdAt: string;
  readonly readyAt: string | null;
  readonly deletedAt: string | null;
}

/** `POST …/attachments`: the reserved file and how to send it. */
export interface AttachmentUploadDto {
  readonly attachment: AttachmentDto;
  readonly partBytes: number;
  readonly partCount: number;
}

/** `PUT …/attachments/:id/parts/:n`: what complete needs back. */
export interface AttachmentPartDto {
  readonly n: number;
  readonly etag: string;
}

/** `GET …/attachments/limits`: whether files are on here, the limits, and what the account already holds. */
export type AttachmentLimitsDto =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      readonly fileMaxBytes: number;
      readonly filesPerMessageMax: number;
      readonly partBytes: number;
      readonly accountMaxBytes: number;
      /** The account owner's alone: absent means hidden, and a member's answer never has it. */
      readonly accountUsedBytes?: number;
    };

/** A key frame under its video. */
export interface AttachmentWithFramesDto extends AttachmentDto {
  readonly frames: readonly AttachmentDto[];
}

/**
 * `GET …/items/:key/attachments`, and the answer of `POST …/items/:key/attachments` after its links: the files of an
 * item and of its comments, in the order they were linked (within one message, as its author attached them), frames
 * under their video;
 * `placements` says where each shows (`commentId` `null`: on the item itself). Deleted files stay, so the console says
 * «Файл удалён» instead of drawing nothing.
 */
export interface AttachmentListDto {
  readonly attachments: readonly AttachmentWithFramesDto[];
  readonly placements: readonly { readonly attachmentId: string; readonly commentId: number | null }[];
}

const isSize = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 1 &&
  value <= ATTACHMENT_FILE_MAX_BYTES;

export function isAttachmentDto(value: unknown): value is AttachmentDto {
  if (!isRecord(value)) return false;
  const state = value['state'];
  return (
    isUlid(value['id']) &&
    isString(value['name']) &&
    isSize(value['sizeBytes']) &&
    isNullable(value['mediaType'], isAttachmentMediaType) &&
    isNullable(value['kind'], isAttachmentKind) &&
    isAttachmentState(state) &&
    isNullable(value['deletedReason'], isAttachmentDeletedReason) &&
    (state === 'deleted') === (value['deletedReason'] !== null) &&
    (state !== 'ready' || value['mediaType'] !== null) &&
    isNullable(value['parentId'], isUlid) &&
    isNullable(value['frameMs'], (inner): inner is number => typeof inner === 'number') &&
    isTimestamp(value['createdAt']) &&
    isNullable(value['readyAt'], isTimestamp) &&
    isNullable(value['deletedAt'], isTimestamp)
  );
}

export function isAttachmentUploadDto(value: unknown): value is AttachmentUploadDto {
  return (
    isRecord(value) &&
    isAttachmentDto(value['attachment']) &&
    value['partBytes'] === ATTACHMENT_PART_BYTES &&
    typeof value['partCount'] === 'number' &&
    Number.isSafeInteger(value['partCount']) &&
    value['partCount'] >= 1
  );
}

export function isAttachmentPartDto(value: unknown): value is AttachmentPartDto {
  return (
    isRecord(value) &&
    typeof value['n'] === 'number' &&
    Number.isSafeInteger(value['n']) &&
    isString(value['etag'])
  );
}

const isByteCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function isAttachmentLimitsDto(value: unknown): value is AttachmentLimitsDto {
  if (!isRecord(value)) return false;
  if (value['enabled'] === false) return Object.keys(value).length === 1;
  return (
    value['enabled'] === true &&
    isByteCount(value['fileMaxBytes']) &&
    isByteCount(value['filesPerMessageMax']) &&
    isByteCount(value['partBytes']) &&
    isByteCount(value['accountMaxBytes']) &&
    (!('accountUsedBytes' in value) || isByteCount(value['accountUsedBytes']))
  );
}

export function isAttachmentWithFramesDto(value: unknown): value is AttachmentWithFramesDto {
  return (
    isRecord(value) &&
    Array.isArray(value['frames']) &&
    value['frames'].every(isAttachmentDto) &&
    isAttachmentDto(value)
  );
}

export function isAttachmentListDto(value: unknown): value is AttachmentListDto {
  if (!isRecord(value)) return false;
  const attachments = value['attachments'];
  const placements = value['placements'];
  return (
    Array.isArray(attachments) &&
    attachments.every(isAttachmentWithFramesDto) &&
    Array.isArray(placements) &&
    placements.every(
      (entry) =>
        isRecord(entry) &&
        isUlid(entry['attachmentId']) &&
        (entry['commentId'] === null ||
          (typeof entry['commentId'] === 'number' && Number.isSafeInteger(entry['commentId']))),
    )
  );
}

/** The console's per-file key, the replay guard of create (0071 CHECKs the same shape). */
const CLIENT_KEY = /^[0-9A-Za-z:_-]{8,64}$/;
export function isAttachmentClientKey(value: unknown): value is string {
  return typeof value === 'string' && CLIENT_KEY.test(value);
}

// C0 and C1 controls and DEL; `withoutInvisibles` already drops most of them, the name never keeps any.
// eslint-disable-next-line no-control-regex -- control characters are what this removes
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;
const SEPARATORS = /[/\\]/g;

/**
 * The stored name (threat model F5): invisible and control characters removed, `/` and `\` replaced by `_`, the ends
 * trimmed. `null` when nothing a reader would see is left or it is longer than `ATTACHMENT_NAME_MAX_LENGTH` code
 * points.
 */
export function cleanAttachmentName(raw: string): string | null {
  const cleaned = withoutInvisibles(raw).replace(CONTROLS, '').replace(SEPARATORS, '_').trim();
  if (cleaned.length === 0 || looksBlank(cleaned) || [...cleaned].length > ATTACHMENT_NAME_MAX_LENGTH) {
    return null;
  }
  return cleaned;
}

/** `POST …/attachments`. `parentId` and `frameMs` go together: a key frame of a ready video. */
export interface CreateAttachmentInput {
  readonly name: string;
  readonly sizeBytes: number;
  readonly clientKey: string;
  readonly parentId: string | null;
  readonly frameMs: number | null;
}

export function checkCreateAttachmentInput(body: unknown): InputCheck<CreateAttachmentInput> {
  return checked(() => {
    const input = record(body, ['name', 'sizeBytes', 'clientKey', 'parentId', 'frameMs'], {
      nameServerMembers: true,
    });
    const rawName = input['name'];
    const name = typeof rawName === 'string' ? cleanAttachmentName(rawName) : null;
    if (name === null) {
      throw new InputError(
        'name',
        `name must be 1 to ${String(ATTACHMENT_NAME_MAX_LENGTH)} characters a reader can see`,
      );
    }
    const sizeBytes = input['sizeBytes'];
    if (typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
      throw new InputError('sizeBytes', 'sizeBytes must be a whole number of bytes');
    }
    const clientKey = input['clientKey'];
    if (!isAttachmentClientKey(clientKey)) {
      throw new InputError('clientKey', 'clientKey must be 8 to 64 of [0-9A-Za-z:_-]');
    }
    const parentId = input['parentId'] ?? null;
    const frameMs = input['frameMs'] ?? null;
    if (parentId !== null && !isUlid(parentId)) {
      throw new InputError('parentId', 'parentId must be an attachment id');
    }
    if (
      frameMs !== null &&
      (typeof frameMs !== 'number' ||
        !Number.isSafeInteger(frameMs) ||
        frameMs < 0 ||
        frameMs > ATTACHMENT_FRAME_MS_MAX)
    ) {
      throw new InputError('frameMs', 'frameMs must be a whole number of milliseconds, at most a day');
    }
    if ((parentId === null) !== (frameMs === null)) {
      throw new InputError('frameMs', 'parentId and frameMs go together');
    }
    return { name, sizeBytes, clientKey, parentId, frameMs: frameMs as number | null };
  });
}

/** `POST …/attachments/:id/complete`: every part, in order, with the etag its upload answered. */
export interface CompleteAttachmentInput {
  readonly parts: readonly AttachmentPartDto[];
}

export function checkCompleteAttachmentInput(
  body: unknown,
  partCount: number,
): InputCheck<CompleteAttachmentInput> {
  return checked(() => {
    const input = record(body, ['parts']);
    const parts = input['parts'];
    if (!Array.isArray(parts) || parts.length !== partCount) {
      throw new InputError('parts', `parts must list all ${String(partCount)} parts`);
    }
    const checkedParts = parts.map((part, index) => {
      if (!isAttachmentPartDto(part) || Object.keys(part).length !== 2 || part.n !== index + 1) {
        throw new InputError('parts', 'parts are {n, etag} for n = 1, 2, … in order');
      }
      if (part.etag.length === 0 || part.etag.length > 256) {
        throw new InputError('parts', 'an etag is the one its part upload answered');
      }
      return { n: part.n, etag: part.etag };
    });
    return { parts: checkedParts };
  });
}

/** `POST …/items/:key/attachments`. */
export interface LinkAttachmentsInput {
  readonly ids: readonly string[];
}

export function checkLinkAttachmentsInput(body: unknown): InputCheck<LinkAttachmentsInput> {
  return checked(() => {
    const input = record(body, ['ids']);
    return { ids: attachmentIdsOf(input['ids'], 'ids') };
  });
}
