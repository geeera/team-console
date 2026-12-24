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
 * - A job: a ready file sent to an item or a comment of its project, or to the chat for a `chat` job (by kind, never
 *   by role), while the job is live on a runner of the project's own account that is not an Actions runner (F21:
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
          WHERE l.attachment_id = s.id AND (l.chat_message_id IS NULL OR j.kind = 'chat')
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

/** The daily expiry's passes: tasks by closing and links by id, videos apart, since their days differ. */
const EXPIRY_PASSES = [
  'expired-items-video',
  'expired-links-video',
  'expired-items-other',
  'expired-links-other',
] as const;
type ExpiryPass = (typeof EXPIRY_PASSES)[number];
type SweepName = 'abandoned' | ExpiryPass;

/** Where a pass stopped, and whether it ended full. */
interface SweepCursor {
  readonly at: string;
  readonly ref: string;
  readonly behind: 0 | 1;
}

interface PassResult {
  readonly expired: number;
  readonly holders: number;
  readonly isBehind: boolean;
}

/** What one run of the expiry did; `behind` counts the passes that ended full and go on at the next hourly tick. */
export interface ExpirySweep {
  readonly expired: number;
  readonly holders: number;
  readonly behind: number;
}

const isVideoPass = (name: ExpiryPass): boolean => name.endsWith('-video');

/** A holder made or closed after this still holds the pass's files. */
const expiryCutoffOf = (now: Date, name: ExpiryPass): string =>
  new Date(
    now.getTime() -
      (isVideoPass(name) ? ATTACHMENT_VIDEO_RETENTION_DAYS : ATTACHMENT_RETENTION_DAYS) * 86_400_000,
  ).toISOString();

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
   * The statements that link `ids` to `target` inside the caller's batch (a new item, a new comment, an item), each
   * judged by the link rule: an id the rule refuses becomes NULL, 0071's trigger refuses it, and the whole batch is
   * rolled back (`isAttachmentLinkRefusal`). An existing link is left as it is.
   */
  linkStatements(
    projectSlug: string,
    ids: readonly string[],
    target: AttachmentLinkTarget,
    linker: AttachmentLinker,
    at: string,
  ): D1PreparedStatement[] {
    const rule = linkRule('a', linker);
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

  /** `POST …/items/:key/attachments`: the links and their audit row in one batch. */
  async linkToItem(
    projectSlug: string,
    itemId: number,
    ids: readonly string[],
    linker: AttachmentLinker,
    at: string,
    audit: NewAuditEvent,
  ): Promise<void> {
    await this.db.batch([
      ...this.linkStatements(projectSlug, ids, { column: 'item_id', sql: '?', params: [itemId] }, linker, at),
      auditEventStatement(this.db, audit),
    ]);
  }

  /** An item's files and its comments' files `viewer` reads, in the order they were linked, frames by video, and where each shows. */
  async listForItem(projectSlug: string, itemId: number, viewer: AttachmentViewer): Promise<ItemAttachments> {
    const rule = readerRule('a', viewer, 'listed');
    const frameRule = readerRule('f', viewer, 'listed');
    // From the item's links to their files (`CROSS JOIN` fixes that order): never from the project's files, which
    // would read every file the project ever had (threat model F20).
    const onItem = `(l.item_id = ? OR l.comment_id IN (SELECT id FROM comments WHERE item_id = ?))`;
    const [placed, frames] = await this.db.batch<AttachmentRow & { comment_id: number | null }>([
      this.db
        .prepare(
          `SELECT ${columnsOf('a')}, l.comment_id AS comment_id FROM attachment_links l
           CROSS JOIN attachments a ON a.id = l.attachment_id
           WHERE ${onItem} AND a.project_slug = ? AND ${rule.sql}
           ORDER BY l.id`,
        )
        .bind(itemId, itemId, projectSlug, ...rule.params),
      this.db
        .prepare(
          `SELECT DISTINCT ${columnsOf('f')}, NULL AS comment_id FROM attachment_links l
           CROSS JOIN attachments f ON f.parent_id = l.attachment_id
           WHERE ${onItem} AND f.project_slug = ? AND f.parent_id IS NOT NULL AND f.state <> 'deleted' AND f.state = 'ready'
             AND ${frameRule.sql}
           ORDER BY f.frame_ms, f.id`,
        )
        .bind(itemId, itemId, projectSlug, ...frameRule.params),
    ]);
    const records = new Map<string, AttachmentRecord>();
    const placements: { attachmentId: string; commentId: number | null }[] = [];
    for (const row of placed?.results ?? []) {
      records.set(row.id, toRecord(row));
      placements.push({ attachmentId: row.id, commentId: row.comment_id });
    }
    const byVideo = new Map<string, AttachmentRecord[]>();
    for (const row of frames?.results ?? []) {
      if (row.parent_id !== null && records.has(row.parent_id)) {
        byVideo.set(row.parent_id, [...(byVideo.get(row.parent_id) ?? []), toRecord(row)]);
      }
    }
    return { records: [...records.values()], frames: byVideo, placements };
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
   * A pass retires at most `files` files. One that used up either bound is `behind`: `onlyBehind` runs just those, so
   * the hourly tick catches up without costing a quiet day anything.
   */
  async sweepExpired(
    now: Date,
    limit: number,
    options: { readonly files?: number; readonly onlyBehind?: boolean } = {},
  ): Promise<ExpirySweep> {
    const files = options.files ?? limit;
    const passes = options.onlyBehind === true ? await this.passesBehind() : EXPIRY_PASSES;
    let expired = 0;
    let holders = 0;
    let behind = 0;
    for (const name of passes) {
      const pass = name.startsWith('expired-items')
        ? await this.expireItems(now, name, limit, files)
        : await this.expireLinks(now, name, limit, files);
      expired += pass.expired;
      holders += pass.holders;
      behind += pass.isBehind ? 1 : 0;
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

  private async expireItems(now: Date, name: ExpiryPass, limit: number, files: number): Promise<PassResult> {
    const cursor = await this.sweepCursor(name);
    const { results } = await this.db
      .prepare(
        `SELECT id, closed_at FROM items
         WHERE closed_at IS NOT NULL AND (closed_at, id) > (?, ?) AND closed_at <= ?
         ORDER BY closed_at, id LIMIT ?`,
      )
      .bind(cursor?.at ?? '', Number(cursor?.ref ?? 0), expiryCutoffOf(now, name), limit)
      .all<{ id: number; closed_at: string }>();
    const last = results.at(-1);
    const expired = await this.expireFiles(
      now,
      name,
      `SELECT l.attachment_id FROM attachment_links l WHERE l.item_id IN (SELECT value FROM json_each(?1))
       UNION SELECT l.attachment_id FROM attachment_links l
       WHERE l.comment_id IN (SELECT c.id FROM comments c WHERE c.item_id IN (SELECT value FROM json_each(?1)))`,
      results.map((row) => row.id),
      files,
    );
    return this.settlePass(
      name,
      cursor,
      last === undefined ? null : { at: last.closed_at, ref: { sql: '?', params: [String(last.id)] } },
      { expired, holders: results.length, limit, files },
    );
  }

  /**
   * Links by id, the order they were made in. The next link is looked at alone first, so a day on which none is due
   * reads one of them; `created_at` has no index of its own, which would cost a written row per link.
   */
  private async expireLinks(now: Date, name: ExpiryPass, limit: number, files: number): Promise<PassResult> {
    const cursor = await this.sweepCursor(name);
    const until = expiryCutoffOf(now, name);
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
    const due = (await linksAfter(1)).length === 0 ? [] : await linksAfter(limit);
    const last = due.at(-1);
    const expired = await this.expireFiles(
      now,
      name,
      `SELECT value FROM json_each(?1)`,
      due.map((row) => row.attachment_id),
      files,
    );
    return this.settlePass(
      name,
      cursor,
      last === undefined
        ? null
        : {
            at: now.toISOString(),
            // The highest walked link that is still there and still old: one removed meanwhile frees its id for a new one.
            ref: {
              sql: `(SELECT CAST(COALESCE(MAX(id), 0) AS TEXT) FROM attachment_links WHERE id <= ? AND created_at <= ?)`,
              params: [last.id, until],
            },
          },
      { expired, holders: due.length, limit, files },
    );
  }

  /**
   * Stores where a pass stopped. With its files used up it stays where it was, since the same holders may have more.
   * The write holds only while the cursor is where the pass read it: 0073's triggers may have moved it back meanwhile.
   */
  private async settlePass(
    name: ExpiryPass,
    cursor: SweepCursor | null,
    reached: { readonly at: string; readonly ref: Fragment } | null,
    pass: {
      readonly expired: number;
      readonly holders: number;
      readonly limit: number;
      readonly files: number;
    },
  ): Promise<PassResult> {
    const areFilesUsedUp = pass.expired >= pass.files;
    const isBehind = areFilesUsedUp || pass.holders >= pass.limit;
    const from = { at: cursor?.at ?? '', ref: cursor?.ref ?? '0' };
    const to =
      areFilesUsedUp || reached === null ? { at: from.at, ref: { sql: '?', params: [from.ref] } } : reached;
    if (reached !== null || cursor?.behind === 1) {
      await this.db
        .prepare(
          `INSERT INTO attachment_sweeps (name, at, ref, behind) VALUES (?, ?, ${to.ref.sql}, ?)
           ON CONFLICT (name) DO UPDATE SET at = excluded.at, ref = excluded.ref, behind = excluded.behind
           WHERE attachment_sweeps.at = ? AND attachment_sweeps.ref = ?`,
        )
        .bind(name, to.at, ...to.ref.params, isBehind ? 1 : 0, from.at, from.ref)
        .run();
    }
    return { expired: pass.expired, holders: pass.holders, isBehind };
  }

  /** Moves at most `files` of the candidates that no link holds any more to `deleted` (`expired`); how many. */
  private async expireFiles(
    now: Date,
    name: ExpiryPass,
    candidates: string,
    candidatesParam: readonly (number | string)[],
    files: number,
  ): Promise<number> {
    if (candidatesParam.length === 0) {
      return 0;
    }
    const { results } = await this.db
      .prepare(
        `UPDATE attachments SET state = 'deleted', deleted_at = ?2, deleted_reason = 'expired'
         WHERE id IN (
           SELECT a.id FROM attachments a
           WHERE a.id IN (${candidates}) AND a.state = 'ready' AND a.parent_id IS NULL
             AND ${isVideoPass(name) ? `a.kind = 'video'` : `a.kind <> 'video'`}
             AND NOT EXISTS (
               SELECT 1 FROM attachment_links l
               LEFT JOIN items i ON i.id = l.item_id
               LEFT JOIN comments c ON c.id = l.comment_id
               LEFT JOIN items ci ON ci.id = c.item_id
               WHERE l.attachment_id = a.id AND (
                 l.created_at > ?3
                 OR (l.item_id IS NOT NULL AND (i.closed_at IS NULL OR i.closed_at > ?3))
                 OR (l.comment_id IS NOT NULL AND (ci.closed_at IS NULL OR ci.closed_at > ?3))
               )
             )
           LIMIT ?4
         )
         RETURNING id`,
      )
      .bind(JSON.stringify(candidatesParam), now.toISOString(), expiryCutoffOf(now, name), files)
      .all<{ id: string }>();
    // Counted from RETURNING: D1's `meta.changes` includes the purge rows the triggers insert.
    return results.length;
  }

  private async sweepCursor(name: SweepName): Promise<SweepCursor | null> {
    return this.db
      .prepare(`SELECT at, ref, behind FROM attachment_sweeps WHERE name = ?`)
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
