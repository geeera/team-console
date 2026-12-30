import {
  ATTACHMENT_ACCOUNT_MAX_BYTES,
  ATTACHMENT_BYTES_PER_HOUR,
  ATTACHMENT_FRAMES_MAX,
  ATTACHMENT_RETENTION_DAYS,
  ATTACHMENT_UNSENT_HOURS,
  ATTACHMENT_UPLOADS_PER_HOUR,
  ATTACHMENT_VIDEO_RETENTION_DAYS,
  type AttachmentDeletedReason,
  type AttachmentKind,
  type AttachmentMediaType,
  type AttachmentState,
} from '@shared/contracts';
import {
  AUDITED_WRITE_HAPPENED_SQL,
  auditEventStatement,
  auditedWrite,
  type NewAuditEvent,
} from '../accounts/audit.repo';
import { JOB_TOKEN_HOLDS_PLAIN_SQL, jobTokenHoldParams, type JobTokenHold } from '../jobs/jobs.repo';
import { isConstraintError } from '../tracker/constraint-error';

/**
 * Files on tasks, comments and chat messages (#1555, ADR 0016, migration 0071): the only reader and writer of
 * `attachments`, `attachment_links`, `attachment_purges`, `attachment_usage`, `attachment_job_usage`,
 * `attachment_sweeps` and the reader of `attachment_account_bytes` (written by 0071's triggers alone).
 *
 * Two SQL fragments decide access, and every read and write goes through them: `readerRule` ("Who reads a file") and
 * `linkRule` ("Who links a file"). Every limit (quotas, hourly uploads, the daily R2 budgets, a job's totals, the part
 * cap) is judged inside the conditional write that spends it, so two requests can never both pass a limit one of
 * them would reach. No statement reads a number of rows that grows with the files ever written (threat model F20):
 * stored bytes are a counter row per account, the hourly limits read the last hour's rows, and the Cron's passes walk
 * from where they stopped. Project and account come from the caller's scoped project row, the uploader from the identity,
 * never from a request body. Statements use positional `?` parameters, in the order each fragment lists them.
 */

/** Who reads: a person who passed the project's read row of the route matrix, or a job of the project. */
export type AttachmentViewer =
  /** `userId`: how the identity's own uploads are recorded (NULL for the Access owner before the link). */
  | { readonly kind: 'person'; readonly userId: string | null }
  | { readonly kind: 'job'; readonly jobId: string };

/** Who links: an owner of the account, or a `pm` job (the route matrix admits no one else). */
export type AttachmentLinker =
  | { readonly kind: 'owner'; readonly userId: string | null }
  | { readonly kind: 'job'; readonly jobId: string };

/** A daily R2 budget of the environment, and the share one account may take of it. */
export interface AttachmentBudget {
  /** The UTC day, `YYYY-MM-DD`. */
  readonly day: string;
  readonly environmentMax: number;
  readonly accountMax: number;
}

export interface AttachmentRecord {
  readonly id: string;
  readonly accountId: string;
  readonly projectSlug: string;
  readonly uploaderUserId: string | null;
  readonly name: string;
  readonly sizeBytes: number;
  readonly mediaType: AttachmentMediaType | null;
  readonly kind: AttachmentKind | null;
  readonly state: AttachmentState;
  readonly uploadId: string | null;
  readonly clientKey: string;
  readonly parentId: string | null;
  readonly frameMs: number | null;
  readonly partsReceived: number;
  readonly createdAt: string;
  readonly readyAt: string | null;
  readonly deletedAt: string | null;
  readonly deletedReason: AttachmentDeletedReason | null;
}

export interface NewAttachment {
  /** A fresh ULID of the caller's. */
  readonly id: string;
  readonly accountId: string;
  readonly projectSlug: string;
  readonly uploaderUserId: string | null;
  readonly name: string;
  readonly sizeBytes: number;
  readonly clientKey: string;
  readonly parentId: string | null;
  readonly frameMs: number | null;
  readonly at: string;
}

/** What `reserve` decided; a refusal names the first limit the file did not fit. */
export type ReserveOutcome =
  | { readonly kind: 'reserved' }
  /** The client key was used before in this project: that row, nothing written. */
  | { readonly kind: 'replay'; readonly record: AttachmentRecord }
  | { readonly kind: 'budget' }
  /** The video a frame names is not a ready video of this uploader, or it already has its frames. */
  | { readonly kind: 'parent' }
  | { readonly kind: 'frames' }
  | { readonly kind: 'hourly'; readonly retryAt: string }
  | { readonly kind: 'account-full'; readonly usedBytes: number; readonly maxBytes: number }
  | { readonly kind: 'environment-full'; readonly usedBytes: number; readonly maxBytes: number };

export type PartOutcome = 'taken' | 'not-found' | 'parts-exhausted' | 'budget';

export type ReadOutcome = 'taken' | 'budget' | 'job-limit';

/** A job's totals for one content request: the file's size and the job's caps. */
export interface JobReadCaps {
  readonly jobId: string;
  readonly fileBytes: number;
  readonly requestsMax: number;
  readonly bytesMax: number;
}

/** Where a link goes: the column, and an expression (with its parameters) naming the target row. */
export interface AttachmentLinkTarget {
  readonly column: 'item_id' | 'comment_id' | 'chat_message_id';
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** One id of a link request, as the linker sees it. */
export interface Linkability {
  readonly id: string;
  readonly readable: boolean;
  readonly linkable: boolean;
}

export interface ItemAttachments {
  readonly records: readonly AttachmentRecord[];
  /** Frames by their video's id. */
  readonly frames: ReadonlyMap<string, readonly AttachmentRecord[]>;
  readonly placements: readonly { readonly attachmentId: string; readonly commentId: number | null }[];
}

export interface ChatAttachments {
  readonly byMessage: ReadonlyMap<string, readonly AttachmentRecord[]>;
  /** Frames by their video's id. */
  readonly frames: ReadonlyMap<string, readonly AttachmentRecord[]>;
}

export interface DuePurge {
  readonly id: number;
  readonly objectKey: string;
  readonly uploadId: string | null;
  readonly attempts: number;
}

interface Fragment {
  readonly sql: string;
  readonly params: readonly unknown[];
}

interface AttachmentRow {
  id: string;
  account_id: string;
  project_slug: string;
  uploader_user_id: string | null;
  name: string;
  size_bytes: number;
  media_type: AttachmentMediaType | null;
  kind: AttachmentKind | null;
  state: AttachmentState;
  upload_id: string | null;
  client_key: string;
  parent_id: string | null;
  frame_ms: number | null;
  parts_received: number;
  created_at: string;
  ready_at: string | null;
  deleted_at: string | null;
  deleted_reason: AttachmentDeletedReason | null;
}

const COLUMNS = [
  'id',
  'account_id',
  'project_slug',
  'uploader_user_id',
  'name',
  'size_bytes',
  'media_type',
  'kind',
  'state',
  'upload_id',
  'client_key',
  'parent_id',
  'frame_ms',
  'parts_received',
  'created_at',
  'ready_at',
  'deleted_at',
  'deleted_reason',
] as const;

const columnsOf = (alias: string): string => COLUMNS.map((column) => `${alias}.${column}`).join(', ');

function toRecord(row: AttachmentRow): AttachmentRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    projectSlug: row.project_slug,
    uploaderUserId: row.uploader_user_id,
    name: row.name,
    sizeBytes: row.size_bytes,
    mediaType: row.media_type,
    kind: row.kind,
    state: row.state,
    uploadId: row.upload_id,
    clientKey: row.client_key,
    parentId: row.parent_id,
    frameMs: row.frame_ms,
    partsReceived: row.parts_received,
    createdAt: row.created_at,
    readyAt: row.ready_at,
    deletedAt: row.deleted_at,
    deletedReason: row.deleted_reason,
  };
}

/** The trigger message `linkStatement`'s refusal raises (0071 `attachment_links_ready_file_of_project`). */
const LINK_REFUSED = 'an attachment link names a ready file';

/** Whether a failed batch was refused by the link rule: the file stopped being linkable while the request ran. */
export function isAttachmentLinkRefusal(error: unknown): boolean {
  return isConstraintError(error, LINK_REFUSED);
}

/** The object key of an attachment: built here and in 0071's purge triggers, never sent to a client. */
export function attachmentObjectKeyOf(accountId: string, id: string): string {
  return `a/${accountId}/${id}`;
}

const HAS_LINK = (alias: string): string =>
  `EXISTS (SELECT 1 FROM attachment_links l WHERE l.attachment_id = ${alias}.id)`;

/**
 * "Who reads a file" (ADR 0016), for the row `a` (a frame reads as its video, `s`). The caller adds the project
 * (`a.project_slug = ?`). `visible`: metadata, content and links (a deleted file is not found); `listed`: an item's
 * list, which shows a deleted file as deleted.
 *
 * - A person (whoever passed the read row of the route matrix): a sent file, or an unsent one they uploaded; an
 *   unfinished upload is its uploader's alone. The Access owner's NULL matches only a NULL uploader.
 * - A job: a ready file sent to the chat of its project for a `chat` job, to an item or a comment for every other kind
 *   (by kind, never by role: each reads what its own commands open, nothing more), while the job is live on a runner of the project's own account that is not an Actions runner (F21:
 *   another tenant's machine; F8: a GitHub-hosted one).
 */
function readerRule(alias: string, viewer: AttachmentViewer, mode: 'visible' | 'listed'): Fragment {
  const a = alias;
  if (viewer.kind === 'person') {
    const alive = mode === 'visible' ? `AND s.state <> 'deleted' AND ${a}.state <> 'deleted'` : '';
    return {
      sql: `EXISTS (
        SELECT 1 FROM attachments s
        WHERE s.id = COALESCE(${a}.parent_id, ${a}.id) ${alive}
          AND (${a}.state <> 'uploading' OR ${a}.uploader_user_id IS ?)
          AND (s.uploader_user_id IS ? OR ${HAS_LINK('s')})
      )`,
      params: [viewer.userId, viewer.userId],
    };
  }
  const state = mode === 'visible' ? `= 'ready'` : `IN ('ready', 'deleted')`;
  return {
    sql: `${a}.state ${state} AND EXISTS (
      SELECT 1 FROM attachments s
      JOIN jobs j ON j.id = ? AND j.project_slug = s.project_slug AND j.state IN ('claimed', 'running')
      JOIN runners r ON r.id = j.runner_id AND r.revoked_at IS NULL AND r.isolation <> 'actions-ephemeral'
      JOIN projects p ON p.slug = j.project_slug AND p.account_id = r.account_id
      WHERE s.id = COALESCE(${a}.parent_id, ${a}.id) AND s.state ${state}
        AND EXISTS (
          SELECT 1 FROM attachment_links l
          WHERE l.attachment_id = s.id AND (l.chat_message_id IS NOT NULL) = (j.kind = 'chat')
        )
    )`,
    params: [viewer.jobId],
  };
}

/**
 * "Who links a file" (ADR 0016), for the row `a`, judged in every batch that writes a link: a ready file that is no
 * frame and, for an owner, one they uploaded or one already sent in this project (never another owner's unsent file,
 * F3); for a `pm` job, one it can already read.
 */
function linkRule(alias: string, linker: AttachmentLinker): Fragment {
  const base = `${alias}.state = 'ready' AND ${alias}.parent_id IS NULL`;
  if (linker.kind === 'owner') {
    return {
      sql: `${base} AND (${alias}.uploader_user_id IS ? OR ${HAS_LINK(alias)})`,
      params: [linker.userId],
    };
  }
  const reads = readerRule(alias, { kind: 'job', jobId: linker.jobId }, 'visible');
  return { sql: `${base} AND ${reads.sql}`, params: reads.params };
}

function budgetLeft(column: 'writes' | 'reads', budget: AttachmentBudget, accountId: string): Fragment {
  return {
    sql: `(SELECT COALESCE(SUM(${column}), 0) FROM attachment_usage WHERE day = ?) < ?
      AND COALESCE((SELECT ${column} FROM attachment_usage WHERE day = ? AND account_id = ?), 0) < ?`,
    params: [budget.day, budget.environmentMax, budget.day, accountId, budget.accountMax],
  };
}

/** One request off the account's daily counter, only when `condition` holds. */
function takeStatement(
  db: D1Database,
  column: 'writes' | 'reads',
  budget: AttachmentBudget,
  accountId: string,
  condition: Fragment,
): D1PreparedStatement {
  const [writes, reads] = column === 'writes' ? [1, 0] : [0, 1];
  return db
    .prepare(
      `INSERT INTO attachment_usage (day, account_id, writes, reads)
       SELECT ?, ?, ${String(writes)}, ${String(reads)} WHERE ${condition.sql}
       ON CONFLICT (day, account_id) DO UPDATE SET ${column} = ${column} + 1`,
    )
    .bind(budget.day, accountId, ...condition.params);
}

// "The previous statement wrote" (as `JobsRepo.finish` uses it): the take sits directly after the write it pays for.
const AFTER_PREVIOUS: Fragment = { sql: AUDITED_WRITE_HAPPENED_SQL, params: [] };

// One counter row per account (0071, kept by triggers); the environment's total is one row per account holding files.
const USED_BY_ACCOUNT = `COALESCE((SELECT bytes FROM attachment_account_bytes WHERE account_id = ?), 0)`;
const USED_IN_ENVIRONMENT = `(SELECT COALESCE(SUM(bytes), 0) FROM attachment_account_bytes)`;

/** The account's uploads of the last hour, oldest first: at most `ATTACHMENT_UPLOADS_PER_HOUR` rows by construction. */
const HOUR_ROWS = `SELECT created_at, size_bytes FROM attachments WHERE account_id = ? AND created_at > ?`;

/**
 * When an hourly refusal ends: the first moment enough of the last hour's uploads have left the window for both the
 * count and the bytes to admit `sizeBytes` (#1577: the byte limit can be the reason, not only the count).
 */
export function hourlyRetryAtOf(
  window: readonly { readonly createdAt: string; readonly sizeBytes: number }[],
  sizeBytes: number,
  at: string,
): string {
  const oldestFirst = [...window].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let count = oldestFirst.length;
  let bytes = oldestFirst.reduce((sum, row) => sum + row.sizeBytes, 0);
  for (const row of oldestFirst) {
    if (count < ATTACHMENT_UPLOADS_PER_HOUR && bytes + sizeBytes <= ATTACHMENT_BYTES_PER_HOUR) {
      break;
    }
    count -= 1;
    bytes -= row.sizeBytes;
    at = new Date(Date.parse(row.createdAt) + 3_600_000).toISOString();
  }
  return at;
}

function parentFits(input: NewAttachment): Fragment {
  if (input.parentId === null) {
    return { sql: '1', params: [] };
  }
  return {
    sql: `EXISTS (
        SELECT 1 FROM attachments v
        WHERE v.id = ? AND v.project_slug = ? AND v.state = 'ready' AND v.kind = 'video' AND v.parent_id IS NULL
          AND v.uploader_user_id IS ?
      )`,
    params: [input.parentId, input.projectSlug, input.uploaderUserId],
  };
}

function framesFit(input: NewAttachment): Fragment {
  return input.parentId === null
    ? { sql: '1', params: [] }
    : {
        sql: `(SELECT COUNT(*) FROM attachments f WHERE f.parent_id = ? AND f.state <> 'deleted') < ?`,
        params: [input.parentId, ATTACHMENT_FRAMES_MAX],
      };
}

/**
 * The daily expiry's passes: closed tasks' own files, those of their comments, and links by id. Videos apart, since
 * their days differ.
 */
const EXPIRY_PASSES = [
  'expired-items-video',
  'expired-comments-video',
  'expired-links-video',
  'expired-items-other',
  'expired-comments-other',
  'expired-links-other',
] as const;
type ExpiryPass = (typeof EXPIRY_PASSES)[number];
type SweepName = 'abandoned' | ExpiryPass;

/** Comments a pass walks per holder it may take: most hold no file and cost it two rows read. */
const EXPIRY_COMMENTS_PER_HOLDER = 5;

/** Where a pass stopped: `within` is its place inside the task `ref`, empty once that task is done. */
interface SweepPosition {
  readonly at: string;
  readonly ref: string;
  readonly within: string;
}

/** `moved` counts what 0073's triggers saw; a pass stores its place only while it is as it was read. */
interface SweepCursor extends SweepPosition {
  readonly behind: 0 | 1;
  readonly moved: number;
}

/** What a pass took: the files to judge, how many holders it walked, and where it stopped (null: nothing was due). */
interface ExpiryTake {
  readonly files: readonly string[];
  readonly holders: number;
  readonly reached: SweepPosition | null;
  readonly isFull: boolean;
}

/** The closed tasks a pass may walk now, as the ends of a range of (`closed_at`, `id`). */
interface TaskRange {
  readonly first: { readonly id: number; readonly closed_at: string };
  readonly last: { readonly id: number; readonly closed_at: string };
  readonly count: number;
  /** The place inside `first`, when the pass stopped in it and it has not been closed anew since. */
  readonly within: string;
}

/** What one run of the expiry did; `behind` counts the passes that ended full and go on at the next hourly tick. */
export interface ExpirySweep {
  readonly expired: number;
  readonly holders: number;
  readonly behind: number;
}

/** Closed tasks from the range's first to its last, in the order of `items_closed`. */
const TASKS_IN_RANGE = `i.closed_at IS NOT NULL AND (i.closed_at, i.id) >= (?, ?) AND (i.closed_at, i.id) <= (?, ?)`;
const rangeParams = ({ first, last }: TaskRange): readonly (number | string)[] => [
  first.closed_at,
  first.id,
  last.closed_at,
  last.id,
];

const endOf = ({ last }: TaskRange): SweepPosition => ({
  at: last.closed_at,
  ref: String(last.id),
  within: '',
});

/** Sorts after every attachment id. */
const AFTER_EVERY_FILE = '~';

/** A place among a task's comments, as `takeCommentFiles` stores it: the comment's time and id, and the file. */
function commentPlaceOf(within: string): {
  readonly createdAt: string;
  readonly comment: number;
  readonly file: string;
} {
  if (within === '') {
    return { createdAt: '', comment: 0, file: '' };
  }
  const place: unknown = JSON.parse(within);
  if (Array.isArray(place)) {
    const [createdAt, comment, file] = place as readonly unknown[];
    if (typeof createdAt === 'string' && typeof comment === 'number' && typeof file === 'string') {
      return { createdAt, comment, file };
    }
  }
  throw new Error('an expiry cursor names no comment');
}

const isVideoPass = (name: ExpiryPass): boolean => name.endsWith('-video');

/** A holder made or closed after this still holds the pass's files. */
const expiryCutoffOf = (now: Date, name: ExpiryPass): string =>
  new Date(
    now.getTime() -
      (isVideoPass(name) ? ATTACHMENT_VIDEO_RETENTION_DAYS : ATTACHMENT_RETENTION_DAYS) * 86_400_000,
  ).toISOString();

/**
 * The ids of the files on the item itself (its comments' files left out) as one canonical JSON text, for a write that
 * must see them unchanged (#1553 slice 4).
 */
export const itemFilesTextSql = (itemId: string): string =>
  `(SELECT json_group_array(id) FROM (
     SELECT l.attachment_id AS id FROM attachment_links l CROSS JOIN attachments a ON a.id = l.attachment_id
     WHERE l.item_id = ${itemId} AND a.state <> 'deleted' ORDER BY l.attachment_id
   ))`;

/** The smallest ULID of `instant`'s millisecond: every id made earlier sorts below it (Crockford base 32). */
export function ulidFloorOf(instant: Date): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let time = Math.max(0, Math.floor(instant.getTime()));
  let prefix = '';
  for (let index = 0; index < 10; index += 1) {
    prefix = (alphabet[time % 32] ?? '0') + prefix;
    time = Math.floor(time / 32);
  }
  return `${prefix}${'0'.repeat(16)}`;
}

const hourBefore = (at: string): string => new Date(Date.parse(at) - 3_600_000).toISOString();

export class AttachmentsRepo {
  constructor(private readonly db: D1Database) {}

  async findByClientKey(projectSlug: string, clientKey: string): Promise<AttachmentRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${columnsOf('a')} FROM attachments a WHERE a.project_slug = ? AND a.client_key = ?`)
      .bind(projectSlug, clientKey)
      .first<AttachmentRow>();
    return row === null ? null : toRecord(row);
  }

  /** The file `viewer` may read in the project, not deleted; `null` for unknown, foreign, unsent-to-them or deleted. */
  async findReadable(
    projectSlug: string,
    id: string,
    viewer: AttachmentViewer,
  ): Promise<AttachmentRecord | null> {
    const rule = readerRule('a', viewer, 'visible');
    const row = await this.db
      .prepare(
        `SELECT ${columnsOf('a')} FROM attachments a WHERE a.id = ? AND a.project_slug = ? AND ${rule.sql}`,
      )
      .bind(id, projectSlug, ...rule.params)
      .first<AttachmentRow>();
    return row === null ? null : toRecord(row);
  }

  /** The bytes the account holds against its cap: live files and objects still waiting for deletion (one row). */
  async usedBytes(accountId: string): Promise<number> {
    const row = await this.db
      .prepare(`SELECT ${USED_BY_ACCOUNT} AS used`)
      .bind(accountId)
      .first<{ used: number }>();
    return row?.used ?? 0;
  }

  /**
   * Reserves a file's bytes before its first byte arrives (decision 3): one INSERT that judges the account's daily
   * write budget first (so a spent budget reads nothing else), then the replay key, its hourly uploads and bytes, its
   * stored bytes and the environment's, and a frame's video, then takes one write from the budget in the same batch.
   * A refusal reads the budget alone before anything else to say which limit.
   */
  async reserve(
    input: NewAttachment,
    budget: AttachmentBudget,
    environmentMaxBytes: number,
    isRetry = false,
  ): Promise<ReserveOutcome> {
    const since = hourBefore(input.at);
    const left = budgetLeft('writes', budget, input.accountId);
    const parent = parentFits(input);
    const frames = framesFit(input);
    const reserve = this.db
      .prepare(
        `INSERT INTO attachments (id, account_id, project_slug, uploader_user_id, name, size_bytes, state, client_key,
           parent_id, frame_ms, created_at)
         SELECT ?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?, ?
         WHERE ${left.sql}
           AND NOT EXISTS (SELECT 1 FROM attachments WHERE project_slug = ? AND client_key = ?)
           AND (SELECT COUNT(*) FROM attachments WHERE account_id = ? AND created_at > ?) < ?
           AND (SELECT COALESCE(SUM(size_bytes), 0) FROM attachments WHERE account_id = ? AND created_at > ?) + ? <= ?
           AND ${USED_BY_ACCOUNT} + ? <= ?
           AND ${USED_IN_ENVIRONMENT} + ? <= ?
           AND ${parent.sql} AND ${frames.sql}`,
      )
      .bind(
        input.id,
        input.accountId,
        input.projectSlug,
        input.uploaderUserId,
        input.name,
        input.sizeBytes,
        input.clientKey,
        input.parentId,
        input.frameMs,
        input.at,
        ...left.params,
        input.projectSlug,
        input.clientKey,
        input.accountId,
        since,
        ATTACHMENT_UPLOADS_PER_HOUR,
        input.accountId,
        since,
        input.sizeBytes,
        ATTACHMENT_BYTES_PER_HOUR,
        input.accountId,
        input.sizeBytes,
        ATTACHMENT_ACCOUNT_MAX_BYTES,
        input.sizeBytes,
        environmentMaxBytes,
        ...parent.params,
        ...frames.params,
      );
    const [reserved] = await this.db.batch([
      reserve,
      takeStatement(this.db, 'writes', budget, input.accountId, AFTER_PREVIOUS),
    ]);
    if ((reserved?.meta.changes ?? 0) > 0) {
      return { kind: 'reserved' };
    }
    return this.reserveRefusal(input, budget, environmentMaxBytes, isRetry);
  }

  private async reserveRefusal(
    input: NewAttachment,
    budget: AttachmentBudget,
    environmentMaxBytes: number,
    isRetry: boolean,
  ): Promise<ReserveOutcome> {
    // The budget first and alone: a request the day has already refused costs the counter rows and nothing more.
    const left = budgetLeft('writes', budget, input.accountId);
    const first = await this.db
      .prepare(`SELECT (${left.sql}) AS budget_left`)
      .bind(...left.params)
      .first<{ budget_left: number }>();
    if (first === null || first.budget_left === 0) {
      return { kind: 'budget' };
    }
    const earlier = await this.findByClientKey(input.projectSlug, input.clientKey);
    if (earlier !== null) {
      return { kind: 'replay', record: earlier };
    }
    const since = hourBefore(input.at);
    const parent = parentFits(input);
    const frames = framesFit(input);
    const [limits, hour] = await this.db.batch<{
      parent_fits?: number;
      frames_fit?: number;
      account_bytes?: number;
      environment_bytes?: number;
      created_at?: string;
      size_bytes?: number;
    }>([
      this.db
        .prepare(
          `SELECT (${parent.sql}) AS parent_fits, (${frames.sql}) AS frames_fit,
             ${USED_BY_ACCOUNT} AS account_bytes, ${USED_IN_ENVIRONMENT} AS environment_bytes`,
        )
        .bind(...parent.params, ...frames.params, input.accountId),
      this.db.prepare(HOUR_ROWS).bind(input.accountId, since),
    ]);
    const row = limits?.results[0];
    if (row === undefined) {
      return { kind: 'budget' };
    }
    if (row.parent_fits === 0) {
      return { kind: 'parent' };
    }
    if (row.frames_fit === 0) {
      return { kind: 'frames' };
    }
    const window = (hour?.results ?? []).map((entry) => ({
      createdAt: entry.created_at ?? input.at,
      sizeBytes: entry.size_bytes ?? 0,
    }));
    const hourBytes = window.reduce((sum, entry) => sum + entry.sizeBytes, 0);
    if (
      window.length >= ATTACHMENT_UPLOADS_PER_HOUR ||
      hourBytes + input.sizeBytes > ATTACHMENT_BYTES_PER_HOUR
    ) {
      return { kind: 'hourly', retryAt: hourlyRetryAtOf(window, input.sizeBytes, input.at) };
    }
    const accountBytes = row.account_bytes ?? 0;
    if (accountBytes + input.sizeBytes > ATTACHMENT_ACCOUNT_MAX_BYTES) {
      return { kind: 'account-full', usedBytes: accountBytes, maxBytes: ATTACHMENT_ACCOUNT_MAX_BYTES };
    }
    const environmentBytes = row.environment_bytes ?? 0;
    if (environmentBytes + input.sizeBytes > environmentMaxBytes) {
      return { kind: 'environment-full', usedBytes: environmentBytes, maxBytes: environmentMaxBytes };
    }
    // Every limit fits now: a concurrent request freed room between the INSERT and this read. Ask once more; a
    // second miss is answered as a full budget rather than looping.
    return isRetry ? { kind: 'budget' } : this.reserve(input, budget, environmentMaxBytes, true);
  }

  /** Names the multipart upload once (0071 refuses a second id). */
  async setUploadId(id: string, uploadId: string): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE attachments SET upload_id = ? WHERE id = ? AND state = 'uploading' AND upload_id IS NULL`,
      )
      .bind(uploadId, id)
      .run();
    return result.meta.changes > 0;
  }

  /** The uploader's own file in the project, in any state (parts, complete and their replays). */
  async findOwn(
    projectSlug: string,
    id: string,
    uploaderUserId: string | null,
  ): Promise<AttachmentRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT ${columnsOf('a')} FROM attachments a
         WHERE a.id = ? AND a.project_slug = ? AND a.uploader_user_id IS ? AND a.state <> 'deleted'`,
      )
      .bind(id, projectSlug, uploaderUserId)
      .first<AttachmentRow>();
    return row === null ? null : toRecord(row);
  }

  /**
   * One part request: counted against `partsMax` (repeats included) and the daily write budget inside one UPDATE,
   * then one write taken in the same batch. Only an unfinished upload of this uploader with its upload named.
   */
  async takePart(
    projectSlug: string,
    id: string,
    uploaderUserId: string | null,
    partsMax: number,
    accountId: string,
    budget: AttachmentBudget,
  ): Promise<PartOutcome> {
    const left = budgetLeft('writes', budget, accountId);
    const [counted] = await this.db.batch([
      this.db
        .prepare(
          `UPDATE attachments SET parts_received = parts_received + 1
           WHERE id = ? AND project_slug = ? AND state = 'uploading' AND upload_id IS NOT NULL
             AND uploader_user_id IS ? AND parts_received < ? AND ${left.sql}`,
        )
        .bind(id, projectSlug, uploaderUserId, partsMax, ...left.params),
      takeStatement(this.db, 'writes', budget, accountId, AFTER_PREVIOUS),
    ]);
    if ((counted?.meta.changes ?? 0) > 0) {
      return 'taken';
    }
    const row = await this.db
      .prepare(
        `SELECT a.parts_received AS parts, (${left.sql}) AS budget_left FROM attachments a
         WHERE a.id = ? AND a.project_slug = ? AND a.state = 'uploading' AND a.upload_id IS NOT NULL
           AND a.uploader_user_id IS ?`,
      )
      .bind(...left.params, id, projectSlug, uploaderUserId)
      .first<{ parts: number; budget_left: number }>();
    if (row === null) {
      return 'not-found';
    }
    return row.parts >= partsMax ? 'parts-exhausted' : 'budget';
  }

  /** One write off the budget for completing the uploader's unfinished upload; `false` when none is left. */
  async takeCompletion(
    projectSlug: string,
    id: string,
    uploaderUserId: string | null,
    accountId: string,
    budget: AttachmentBudget,
  ): Promise<boolean> {
    const left = budgetLeft('writes', budget, accountId);
    const result = await takeStatement(this.db, 'writes', budget, accountId, {
      sql: `${left.sql} AND EXISTS (
        SELECT 1 FROM attachments WHERE id = ? AND project_slug = ? AND state = 'uploading' AND upload_id IS NOT NULL
          AND uploader_user_id IS ?
      )`,
      params: [...left.params, id, projectSlug, uploaderUserId],
    }).run();
    return result.meta.changes > 0;
  }

  /** The sniffed type, by compare-and-set from `uploading` (F15); `false` when the row moved on. */
  async markReady(
    id: string,
    mediaType: AttachmentMediaType,
    kind: AttachmentKind,
    at: string,
  ): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE attachments SET state = 'ready', media_type = ?, kind = ?, ready_at = ?
         WHERE id = ? AND state = 'uploading'`,
      )
      .bind(mediaType, kind, at, id)
      .run();
    return result.meta.changes > 0;
  }

  /** Moves a file (and its frames) to `deleted`; 0071 queues each object's purge. */
  async discard(id: string, reason: AttachmentDeletedReason, at: string): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE attachments SET state = 'deleted', deleted_at = ?, deleted_reason = ?
         WHERE id = ? AND state <> 'deleted'`,
      )
      .bind(at, reason, id)
      .run();
    return result.meta.changes > 0;
  }

  /**
   * An owner's delete (never budgeted, so a leaked secret can always be removed): the file, and its frames by 0071's
   * `attachments_frames_follow_video`, with an
   * audit row written only when a row moved. The caller has found the file readable for this owner.
   */
  async deleteByOwner(projectSlug: string, id: string, at: string, audit: NewAuditEvent): Promise<boolean> {
    const [result] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE attachments SET state = 'deleted', deleted_at = ?, deleted_reason = 'owner'
             WHERE project_slug = ? AND id = ? AND state <> 'deleted'`,
          )
          .bind(at, projectSlug, id),
        audit,
      ),
    ]);
    return (result?.meta.changes ?? 0) > 0;
  }

  /**
   * One content request off the account's daily read budget and, for a job, off the job's totals (requests, and the
   * bytes of the files it asked for), judged in one statement and taken in one batch.
   */
  async takeRead(accountId: string, budget: AttachmentBudget, job: JobReadCaps | null): Promise<ReadOutcome> {
    const left = budgetLeft('reads', budget, accountId);
    if (job === null) {
      const result = await takeStatement(this.db, 'reads', budget, accountId, left).run();
      return result.meta.changes > 0 ? 'taken' : 'budget';
    }
    const [counted] = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO attachment_job_usage (job_id, requests, bytes)
           SELECT ?, 1, ? WHERE ${left.sql}
             AND COALESCE((SELECT requests FROM attachment_job_usage WHERE job_id = ?), 0) < ?
             AND COALESCE((SELECT bytes FROM attachment_job_usage WHERE job_id = ?), 0) + ? <= ?
           ON CONFLICT (job_id) DO UPDATE SET requests = requests + 1, bytes = bytes + excluded.bytes`,
        )
        .bind(
          job.jobId,
          job.fileBytes,
          ...left.params,
          job.jobId,
          job.requestsMax,
          job.jobId,
          job.fileBytes,
          job.bytesMax,
        ),
      takeStatement(this.db, 'reads', budget, accountId, AFTER_PREVIOUS),
    ]);
    if ((counted?.meta.changes ?? 0) > 0) {
      return 'taken';
    }
    const row = await this.db
      .prepare(`SELECT (${left.sql}) AS budget_left`)
      .bind(...left.params)
      .first<{ budget_left: number }>();
    return row?.budget_left === 0 ? 'budget' : 'job-limit';
  }

  /** How each id of a link request stands for `linker` in the project (a missing id is neither). */
  async linkability(
    projectSlug: string,
    ids: readonly string[],
    linker: AttachmentLinker,
  ): Promise<Linkability[]> {
    const viewer: AttachmentViewer =
      linker.kind === 'owner' ? { kind: 'person', userId: linker.userId } : linker;
    const reads = readerRule('a', viewer, 'visible');
    const links = linkRule('a', linker);
    const { results } = await this.db
      .prepare(
        `SELECT a.id AS id, (${reads.sql}) AS readable, (${links.sql}) AS linkable FROM attachments a
         WHERE a.project_slug = ? AND a.id IN (${ids.map(() => '?').join(', ')})`,
      )
      .bind(...reads.params, ...links.params, projectSlug, ...ids)
      .all<{ id: string; readable: number; linkable: number }>();
    const found = new Map(results.map((row) => [row.id, row]));
    return ids.map((id) => {
      const row = found.get(id);
      return { id, readable: row?.readable === 1, linkable: row?.readable === 1 && row.linkable === 1 };
    });
  }

  /**
   * The statements that link `ids` to `target` in the caller's batch (a new item, comment or chat message, an item), each
   * judged by the link rule: an id the rule refuses becomes NULL, 0071's trigger refuses it, and the whole batch is
   * rolled back (`isAttachmentLinkRefusal`). An existing link is left as it is.
   */
  linkStatements(
    projectSlug: string,
    ids: readonly string[],
    target: AttachmentLinkTarget,
    linker: AttachmentLinker,
    at: string,
    hold?: JobTokenHold,
  ): D1PreparedStatement[] {
    const link = linkRule('a', linker);
    const rule =
      hold === undefined
        ? link
        : {
            sql: `${link.sql} AND EXISTS (${JOB_TOKEN_HOLDS_PLAIN_SQL})`,
            params: [...link.params, ...jobTokenHoldParams(hold)],
          };
    return ids.map((id) =>
      this.db
        .prepare(
          `INSERT INTO attachment_links (attachment_id, ${target.column}, created_at)
           SELECT (SELECT a.id FROM attachments a WHERE a.id = ? AND a.project_slug = ? AND ${rule.sql}), ${target.sql}, ?
           WHERE NOT EXISTS (
             SELECT 1 FROM attachment_links WHERE attachment_id = ? AND ${target.column} IS ${target.sql}
           )`,
        )
        .bind(id, projectSlug, ...rule.params, ...target.params, at, id, ...target.params),
    );
  }

  /**
   * `POST …/items/:key/attachments`: the links and their audit row in one batch. Under a job token both land only while
   * the job still holds (#580); a write that finds it does not throws, for `withJobTokenHold` to answer.
   */
  async linkToItem(
    projectSlug: string,
    itemId: number,
    ids: readonly string[],
    linker: AttachmentLinker,
    at: string,
    audit: NewAuditEvent,
    hold?: JobTokenHold,
  ): Promise<void> {
    const target: AttachmentLinkTarget = { column: 'item_id', sql: '?', params: [itemId] };
    const results = await this.db.batch([
      ...this.linkStatements(projectSlug, ids, target, linker, at, hold),
      auditEventStatement(
        this.db,
        audit,
        hold === undefined
          ? undefined
          : { exists: JOB_TOKEN_HOLDS_PLAIN_SQL, params: jobTokenHoldParams(hold) },
      ),
    ]);
    // A repeat links nothing new, so only the missing audit row tells that the job was gone.
    if (hold !== undefined && results.at(-1)?.meta.changes !== 1) {
      throw new Error('the job no longer holds');
    }
  }

  /** An item's files and its comments' files `viewer` reads, in the order they were linked, frames by video, and where each shows. */
  async listForItem(projectSlug: string, itemId: number, viewer: AttachmentViewer): Promise<ItemAttachments> {
    const placed = await this.listLinked<number>(
      projectSlug,
      {
        sql: `(l.item_id = ? OR l.comment_id IN (SELECT id FROM comments WHERE item_id = ?))`,
        params: [itemId, itemId],
      },
      'comment_id',
      viewer,
    );
    const records = new Map(placed.files.map(({ record }) => [record.id, record]));
    return {
      records: [...records.values()],
      frames: placed.frames,
      placements: placed.files.map(({ record, place }) => ({ attachmentId: record.id, commentId: place })),
    };
  }

  /** The files `viewer` reads of each chat message, by the message's id, in the order they were attached. */
  async listForChat(
    projectSlug: string,
    messageIds: readonly string[],
    viewer: AttachmentViewer,
  ): Promise<ChatAttachments> {
    const placed = await this.listLinked<string>(
      projectSlug,
      // One parameter for the whole page: D1 binds at most 100.
      { sql: `l.chat_message_id IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(messageIds)] },
      'chat_message_id',
      viewer,
    );
    const byMessage = new Map<string, AttachmentRecord[]>();
    for (const { record, place } of placed.files) {
      if (place !== null) {
        byMessage.set(place, [...(byMessage.get(place) ?? []), record]);
      }
    }
    return { byMessage, frames: placed.frames };
  }

  /** Every file linked to a chat message, whatever its state: what a repeated send is compared with. */
  async linkedToChatMessage(messageId: string): Promise<readonly string[]> {
    const { results } = await this.db
      .prepare('SELECT attachment_id AS id FROM attachment_links WHERE chat_message_id = ? ORDER BY id')
      .bind(messageId)
      .all<{ id: string }>();
    return results.map((row) => row.id);
  }

  /** Whether the job has asked for the content of any file. Its counter goes once the job ends (`pruneCounters`). */
  async hasJobRead(jobId: string): Promise<boolean> {
    const row = await this.db
      .prepare('SELECT 1 AS found FROM attachment_job_usage WHERE job_id = ? AND requests > 0')
      .bind(jobId)
      .first<{ found: number }>();
    return row !== null;
  }

  private async listLinked<Place extends number | string>(
    projectSlug: string,
    on: Fragment,
    placeColumn: 'comment_id' | 'chat_message_id',
    viewer: AttachmentViewer,
  ): Promise<{
    readonly files: readonly { readonly record: AttachmentRecord; readonly place: Place | null }[];
    readonly frames: ReadonlyMap<string, readonly AttachmentRecord[]>;
  }> {
    const rule = readerRule('a', viewer, 'listed');
    const frameRule = readerRule('f', viewer, 'listed');
    // From the links to their files (`CROSS JOIN` fixes that order): never from the project's files, which would read
    // every file the project ever had (threat model F20).
    const [placed, frames] = await this.db.batch<AttachmentRow & { place: Place | null }>([
      this.db
        .prepare(
          `SELECT ${columnsOf('a')}, l.${placeColumn} AS place FROM attachment_links l
           CROSS JOIN attachments a ON a.id = l.attachment_id
           WHERE ${on.sql} AND a.project_slug = ? AND ${rule.sql}
           ORDER BY l.id`,
        )
        .bind(...on.params, projectSlug, ...rule.params),
      this.db
        .prepare(
          `SELECT DISTINCT ${columnsOf('f')}, NULL AS place FROM attachment_links l
           CROSS JOIN attachments f ON f.parent_id = l.attachment_id
           WHERE ${on.sql} AND f.project_slug = ? AND f.parent_id IS NOT NULL AND f.state <> 'deleted' AND f.state = 'ready'
             AND ${frameRule.sql}
           ORDER BY f.frame_ms, f.id`,
        )
        .bind(...on.params, projectSlug, ...frameRule.params),
    ]);
    const files = (placed?.results ?? []).map((row) => ({ record: toRecord(row), place: row.place }));
    const videos = new Set(files.map(({ record }) => record.id));
    const byVideo = new Map<string, AttachmentRecord[]>();
    for (const row of frames?.results ?? []) {
      if (row.parent_id !== null && videos.has(row.parent_id)) {
        byVideo.set(row.parent_id, [...(byVideo.get(row.parent_id) ?? []), toRecord(row)]);
      }
    }
    return { files, frames: byVideo };
  }

  /**
   * The Cron's hourly pass over unfinished and unsent uploads (ADR 0016 "Limits"): a file is judged once, when it is
   * `ATTACHMENT_UNSENT_HOURS` old: still uploading, or ready and never linked (links are append-only, so the answer
   * never changes after), and moved to `deleted` (`abandoned`), its frames with it (0071's trigger). The pass walks
   * attachment ids (ULIDs of their creation, `reserve`'s caller makes them from the same instant as `created_at`) from
   * where it stopped, at most `limit` per tick, so it reads the rows created in one hour and never the history.
   */
  async sweepAbandoned(now: Date, limit: number): Promise<{ abandoned: number; examined: number }> {
    const at = now.toISOString();
    const unsentBefore = new Date(now.getTime() - ATTACHMENT_UNSENT_HOURS * 3_600_000);
    const cursor = await this.sweepCursor('abandoned');
    const { results } = await this.db
      .prepare(`SELECT id FROM attachments WHERE id > ? AND id < ? ORDER BY id LIMIT ?`)
      .bind(cursor?.ref ?? '', ulidFloorOf(unsentBefore), limit)
      .all<{ id: string }>();
    const last = results.at(-1)?.id;
    if (last === undefined) {
      return { abandoned: 0, examined: 0 };
    }
    const ids = JSON.stringify(results.map((row) => row.id));
    const [abandoned] = await this.db.batch([
      this.db
        .prepare(
          `UPDATE attachments SET state = 'deleted', deleted_at = ?, deleted_reason = 'abandoned'
           WHERE id IN (SELECT value FROM json_each(?)) AND created_at < ? AND (
             state = 'uploading' OR (state = 'ready' AND parent_id IS NULL AND NOT ${HAS_LINK('attachments')})
           )
           RETURNING id`,
        )
        .bind(at, ids, unsentBefore.toISOString()),
      this.cursorStatement('abandoned', at, last),
    ]);
    // Counted from RETURNING: D1's `meta.changes` includes the purge rows the triggers insert.
    return { abandoned: abandoned?.results.length ?? 0, examined: results.length };
  }

  /**
   * The Cron's daily expiry (ADR 0016 "Limits"): a sent file is kept while any link holds it: a link younger than the
   * kind's days, an open item, or an item closed for less than them. So the days count from the later of sending and
   * closing, also for a file attached to an item closed long ago. A file can only lose its last holder when a
   * holder's time runs out, so each pass walks the holders whose time ran out since the last pass (items by
   * `closed_at`, links by id), at most `limit` each, and judges only their files. Video and other files run apart,
   * since their days differ. A reopened item drops out (its `closed_at` is NULL or later), so it is judged again
   * when it closes again. A holder that appears behind a cursor moves it back (0073's triggers).
   *
   * A pass takes at most `limit` holders and as many links, goes on from its place inside a task, and never walks a
   * link twice, so one task with thousands of files costs each run the same. A run retires at most `files` files, of
   * which every pass still to come keeps a share. A pass that ended full is `behind`: `onlyBehind` runs just those, so
   * the hourly tick catches up without costing a quiet day anything.
   */
  async sweepExpired(
    now: Date,
    limit: number,
    options: { readonly files?: number; readonly onlyBehind?: boolean } = {},
  ): Promise<ExpirySweep> {
    const files = options.files ?? limit * EXPIRY_PASSES.length;
    const share = Math.max(1, Math.floor(files / (2 * EXPIRY_PASSES.length)));
    const passes = options.onlyBehind === true ? await this.passesBehind() : EXPIRY_PASSES;
    let expired = 0;
    let holders = 0;
    let behind = 0;
    for (const [index, name] of passes.entries()) {
      const links = Math.min(limit, files - expired - share * (passes.length - index - 1));
      if (links < 1) {
        break;
      }
      const cursor = await this.sweepCursor(name);
      const take = await this.takeDue(now, name, cursor, limit, links);
      expired += await this.expireFiles(now, name, take.files);
      await this.storePlace(name, cursor, take);
      holders += take.holders;
      behind += take.isFull ? 1 : 0;
    }
    return { expired, holders, behind };
  }

  /** The passes that ended full: a search of their index, so no row is read when there is none. */
  private async passesBehind(): Promise<readonly ExpiryPass[]> {
    const { results } = await this.db
      .prepare(`SELECT name FROM attachment_sweeps WHERE behind = 1`)
      .all<{ name: string }>();
    return EXPIRY_PASSES.filter((pass) => results.some((row) => row.name === pass));
  }

  private async takeDue(
    now: Date,
    name: ExpiryPass,
    cursor: SweepCursor | null,
    limit: number,
    links: number,
  ): Promise<ExpiryTake> {
    const until = expiryCutoffOf(now, name);
    if (name.startsWith('expired-links')) {
      return this.takeLinks(cursor, until, now, links);
    }
    const range = await this.dueTasks(cursor, until, limit);
    if (range === null) {
      return { files: [], holders: 0, reached: null, isFull: false };
    }
    return name.startsWith('expired-items')
      ? this.takeTaskFiles(range, limit, links)
      : this.takeCommentFiles(range, limit, links);
  }

  /** At most `limit` closed tasks whose days ran out, from the one the pass stopped inside or the next. */
  private async dueTasks(
    cursor: SweepCursor | null,
    until: string,
    limit: number,
  ): Promise<TaskRange | null> {
    const from = cursor ?? { at: '', ref: '0', within: '' };
    const { results } = await this.db
      .prepare(
        `SELECT id, closed_at FROM items
         WHERE closed_at IS NOT NULL AND (closed_at, id) ${from.within === '' ? '>' : '>='} (?, ?) AND closed_at <= ?
         ORDER BY closed_at, id LIMIT ?`,
      )
      .bind(from.at, Number(from.ref), until, limit)
      .all<{ id: number; closed_at: string }>();
    const first = results.at(0);
    const last = results.at(-1);
    if (first === undefined || last === undefined) {
      return null;
    }
    const isSameClosing = first.closed_at === from.at && String(first.id) === from.ref;
    return { first, last, count: results.length, within: isSameClosing ? from.within : '' };
  }

  /** The tasks' own files, by task and file. */
  private async takeTaskFiles(range: TaskRange, limit: number, links: number): Promise<ExpiryTake> {
    const { results } = await this.db
      .prepare(
        `SELECT i.id, i.closed_at, l.attachment_id
         FROM items i CROSS JOIN attachment_links l ON l.item_id = i.id
         WHERE ${TASKS_IN_RANGE} AND l.attachment_id > CASE WHEN i.id = ? THEN ? ELSE '' END
         ORDER BY i.closed_at, i.id, l.attachment_id LIMIT ?`,
      )
      .bind(...rangeParams(range), range.first.id, range.within, links)
      .all<{ id: number; closed_at: string; attachment_id: string }>();
    const stop = results.length >= links ? results.at(-1) : undefined;
    return {
      files: results.map((row) => row.attachment_id),
      holders: range.count,
      reached:
        stop === undefined
          ? endOf(range)
          : { at: stop.closed_at, ref: String(stop.id), within: stop.attachment_id },
      isFull: stop !== undefined || range.count >= limit,
    };
  }

  /** The files of the tasks' comments, by task, comment and file. */
  private async takeCommentFiles(range: TaskRange, limit: number, links: number): Promise<ExpiryTake> {
    const inside = commentPlaceOf(range.within);
    const most = limit * EXPIRY_COMMENTS_PER_HOLDER;
    const { results: walked } = await this.db
      .prepare(
        `SELECT i.id AS item, i.closed_at, c.id, c.created_at,
           EXISTS (SELECT 1 FROM attachment_links l WHERE l.comment_id = c.id) AS has_files
         FROM items i CROSS JOIN comments c INDEXED BY comments_item ON c.item_id = i.id
         WHERE ${TASKS_IN_RANGE} AND c.created_at >= CASE WHEN i.id = ? THEN ? ELSE '' END
           AND (i.id <> ? OR c.created_at > ? OR c.id >= ?)
         ORDER BY i.closed_at, i.id, c.created_at, c.id LIMIT ?`,
      )
      .bind(
        ...rangeParams(range),
        range.first.id,
        inside.createdAt,
        range.first.id,
        inside.createdAt,
        inside.comment,
        most,
      )
      .all<{ item: number; closed_at: string; id: number; created_at: string; has_files: 0 | 1 }>();
    // No further than the comments whose files can fill the pass: the rest would be read again by the next one.
    let withFiles = 0;
    const cut = walked.findIndex((row) => (withFiles += row.has_files) >= links);
    const comments = cut === -1 ? walked : walked.slice(0, cut + 1);
    const isCut = comments.length < walked.length || walked.length >= most;
    const { results: found } = await this.db
      .prepare(
        `SELECT j.key AS place, l.attachment_id
         FROM json_each(?) j CROSS JOIN attachment_links l ON l.comment_id = j.value
         WHERE j.value <> ? OR l.attachment_id > ?
         ORDER BY j.key, l.attachment_id LIMIT ?`,
      )
      .bind(JSON.stringify(comments.map((row) => row.id)), inside.comment, inside.file, links)
      .all<{ place: number; attachment_id: string }>();
    const lastFound = found.length >= links ? found.at(-1) : undefined;
    const lastComment = isCut ? comments.at(-1) : undefined;
    const stop = lastFound === undefined ? lastComment : comments[lastFound.place];
    return {
      files: found.map((row) => row.attachment_id),
      holders: range.count,
      reached:
        stop === undefined
          ? endOf(range)
          : {
              at: stop.closed_at,
              ref: String(stop.item),
              within: JSON.stringify([
                stop.created_at,
                stop.id,
                lastFound?.attachment_id ?? AFTER_EVERY_FILE,
              ]),
            },
      isFull: stop !== undefined || range.count >= limit,
    };
  }

  /**
   * Links by id, the order they were made in. The next link is looked at alone first, so a day on which none is due
   * reads one of them; `created_at` has no index of its own, which would cost a written row per link.
   */
  private async takeLinks(
    cursor: SweepCursor | null,
    until: string,
    now: Date,
    links: number,
  ): Promise<ExpiryTake> {
    const linksAfter = async (count: number): Promise<{ id: number; attachment_id: string }[]> => {
      const { results } = await this.db
        .prepare(
          `SELECT id, attachment_id, created_at FROM attachment_links WHERE id > ? ORDER BY id LIMIT ?`,
        )
        .bind(Number(cursor?.ref ?? 0), count)
        .all<{ id: number; attachment_id: string; created_at: string }>();
      const firstYoung = results.findIndex((row) => row.created_at > until);
      return firstYoung === -1 ? results : results.slice(0, firstYoung);
    };
    const due = (await linksAfter(1)).length === 0 ? [] : await linksAfter(links);
    const last = due.at(-1);
    return {
      files: due.map((row) => row.attachment_id),
      holders: due.length,
      reached: last === undefined ? null : { at: now.toISOString(), ref: String(last.id), within: '' },
      isFull: due.length >= links,
    };
  }

  /** Moves those of `files` that no link holds any more to `deleted` (`expired`); how many. */
  private async expireFiles(now: Date, name: ExpiryPass, files: readonly string[]): Promise<number> {
    if (files.length === 0) {
      return 0;
    }
    const { results } = await this.db
      .prepare(
        `UPDATE attachments SET state = 'deleted', deleted_at = ?2, deleted_reason = 'expired'
         WHERE id IN (SELECT value FROM json_each(?1)) AND state = 'ready' AND parent_id IS NULL
           AND ${isVideoPass(name) ? `kind = 'video'` : `kind <> 'video'`}
           AND NOT EXISTS (
             SELECT 1 FROM attachment_links l
             LEFT JOIN items i ON i.id = l.item_id
             LEFT JOIN comments c ON c.id = l.comment_id
             LEFT JOIN items ci ON ci.id = c.item_id
             WHERE l.attachment_id = attachments.id AND (
               l.created_at > ?3
               OR (l.item_id IS NOT NULL AND (i.closed_at IS NULL OR i.closed_at > ?3))
               OR (l.comment_id IS NOT NULL AND (ci.closed_at IS NULL OR ci.closed_at > ?3))
             )
           )
         RETURNING id`,
      )
      .bind(JSON.stringify(files), now.toISOString(), expiryCutoffOf(now, name))
      .all<{ id: string }>();
    // Counted from RETURNING: D1's `meta.changes` includes the purge rows the triggers insert.
    return results.length;
  }

  /** Stores where a pass stopped, unless a trigger moved the cursor or saw a holder appear since the pass read it. */
  private async storePlace(name: ExpiryPass, cursor: SweepCursor | null, take: ExpiryTake): Promise<void> {
    const to = take.reached ?? cursor;
    if (to === null || (take.reached === null && cursor?.behind === 0)) {
      return;
    }
    await this.db
      .prepare(
        `INSERT INTO attachment_sweeps (name, at, ref, within, behind) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (name) DO UPDATE
           SET at = excluded.at, ref = excluded.ref, within = excluded.within, behind = excluded.behind
         WHERE attachment_sweeps.moved = ?`,
      )
      .bind(name, to.at, to.ref, to.within, take.isFull ? 1 : 0, cursor?.moved ?? 0)
      .run();
  }

  private async sweepCursor(name: SweepName): Promise<SweepCursor | null> {
    return this.db
      .prepare(`SELECT at, ref, within, behind, moved FROM attachment_sweeps WHERE name = ?`)
      .bind(name)
      .first<SweepCursor>();
  }

  private cursorStatement(name: SweepName, at: string, ref: string): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO attachment_sweeps (name, at, ref) VALUES (?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET at = excluded.at, ref = excluded.ref`,
      )
      .bind(name, at, ref);
  }

  /** The outbox's oldest entries, fewest attempts first. */
  async duePurges(limit: number): Promise<DuePurge[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id, object_key, upload_id, attempts FROM attachment_purges ORDER BY attempts, id LIMIT ?`,
      )
      .bind(limit)
      .all<{ id: number; object_key: string; upload_id: string | null; attempts: number }>();
    return results.map((row) => ({
      id: row.id,
      objectKey: row.object_key,
      uploadId: row.upload_id,
      attempts: row.attempts,
    }));
  }

  /** The object is gone: its entry leaves the outbox, and its bytes leave the caps. */
  async purgeDone(id: number): Promise<void> {
    await this.db.prepare(`DELETE FROM attachment_purges WHERE id = ?`).bind(id).run();
  }

  /** R2 refused: one more attempt recorded; the new count. */
  async purgeFailed(id: number, at: string): Promise<number> {
    const row = await this.db
      .prepare(
        `UPDATE attachment_purges SET attempts = attempts + 1, last_attempt_at = ? WHERE id = ? RETURNING attempts`,
      )
      .bind(at, id)
      .first<{ attempts: number }>();
    return row?.attempts ?? 0;
  }

  /** Counters no limit reads any more: days before `day`, and the totals of jobs that can never read again. */
  async pruneCounters(day: string): Promise<void> {
    await this.db.batch([
      this.db.prepare(`DELETE FROM attachment_usage WHERE day < ?`).bind(day),
      this.db.prepare(
        `DELETE FROM attachment_job_usage WHERE job_id IN (
           SELECT u.job_id FROM attachment_job_usage u LEFT JOIN jobs j ON j.id = u.job_id
           WHERE j.id IS NULL OR j.state NOT IN ('queued', 'claimed', 'running')
         )`,
      ),
    ]);
  }
}
