import {
  CHAT_PAGE_DEFAULT,
  CHAT_PAGE_MAX,
  CHAT_REPLIES_PER_JOB,
  type ChatAuthorKind,
  type JobState,
  type RunnerPlatform,
} from '@shared/contracts';
import { auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';
import { isConstraintError } from '../tracker/constraint-error';
import { platformOfRow, type RunnerSystemRow } from '../jobs/runner-system';

/**
 * The PM chat (#17, ADR 0011, migration 0053): the only reader and writer of `chat_messages`. Project and account come
 * from the caller's scoped project row and the author from the identity, never from a request body. Every write is
 * one INSERT guarded by `WHERE NOT EXISTS` on the client key, so a replay writes nothing and is answered with the first
 * row; the audit row rides in the same batch and is written only when the message was.
 */

export interface ChatMessageRecord {
  readonly id: string;
  readonly accountId: string;
  readonly projectSlug: string;
  readonly authorKind: ChatAuthorKind;
  readonly authorUserId: string | null;
  readonly jobId: string | null;
  readonly body: string;
  readonly clientKey: string | null;
  readonly createdAt: string;
}

/** Where a message goes: the route's scoped project row, never the request. */
export interface ChatProjectRef {
  readonly accountId: string;
  readonly projectSlug: string;
}

interface NewChatMessage extends ChatProjectRef {
  /** A fresh ULID of the caller's. */
  readonly id: string;
  readonly body: string;
  readonly clientKey: string;
  readonly at: string;
}

export interface NewOwnerMessage extends NewChatMessage {
  readonly authorUserId: string | null;
}

export interface NewPmReply extends NewChatMessage {
  /** The live `chat` job whose token is the author. */
  readonly jobId: string;
}

export type ChatWriteOutcome =
  | { readonly kind: 'inserted'; readonly message: ChatMessageRecord }
  /** The client key was used before with the same body: the first row, nothing written. */
  | { readonly kind: 'replayed'; readonly message: ChatMessageRecord }
  /** The client key was used before with another body or author: nothing written. */
  | { readonly kind: 'key-reused' };

export type ChatReplyOutcome =
  | ChatWriteOutcome
  /** The job already wrote `CHAT_REPLIES_PER_JOB` replies. */
  | { readonly kind: 'reply-cap' }
  /** The job is not a live `chat` job of the project (0053's trigger refused the row). */
  | { readonly kind: 'job-not-live' };

/** A `chat` job as the wake status needs it. */
export interface ChatJobRef {
  readonly id: string;
  readonly state: JobState;
  readonly createdAt: string;
  /** `metrics.reason` as the runner sent it: data to match against a closed list, never to show. */
  readonly reason: string | null;
  /** The system of the computer that ran it last; `null` when no runner took it or its system is not known. */
  readonly platform: RunnerPlatform | null;
}

export interface ChatPageQuery {
  /** Older than this id, newest first. */
  readonly before?: string;
  /** Newer than this id, oldest first (the tail a client polls for). */
  readonly after?: string;
  readonly limit?: number;
}

export interface ChatPage {
  readonly messages: readonly ChatMessageRecord[];
  /** The id to pass as `before` for the next older page; `null` when the start of the thread is shown. */
  readonly nextCursor: string | null;
}

export interface ChatUnanswered {
  /** Owner messages after the PM's last reply, oldest first, at most `CHAT_PAGE_MAX`. */
  readonly messages: readonly ChatMessageRecord[];
  readonly lastReplyId: string | null;
}

interface ChatRow {
  id: string;
  account_id: string;
  project_slug: string;
  author_kind: ChatAuthorKind;
  author_user_id: string | null;
  job_id: string | null;
  body: string;
  client_key: string | null;
  created_at: string;
}

const COLUMNS =
  'id, account_id, project_slug, author_kind, author_user_id, job_id, body, client_key, created_at';
const PM_BY_LIVE_CHAT_JOB = "a PM reply is written by the project's live chat job";

function toRecord(row: ChatRow): ChatMessageRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    projectSlug: row.project_slug,
    authorKind: row.author_kind,
    authorUserId: row.author_user_id,
    jobId: row.job_id,
    body: row.body,
    clientKey: row.client_key,
    createdAt: row.created_at,
  };
}

const pageSizeOf = (limit: number | undefined): number =>
  Math.min(Math.max(Math.trunc(limit ?? CHAT_PAGE_DEFAULT), 1), CHAT_PAGE_MAX);

/** The rows of `chat_messages` still waiting for the PM: the owner's after its last reply. `project` is a slug in SQL. */
export const unansweredSql = (project: string): string =>
  `project_slug = ${project} AND author_kind = 'owner' AND id > COALESCE(
     (SELECT max(id) FROM chat_messages WHERE project_slug = ${project} AND author_kind = 'pm'), '')`;

export class ChatMessagesRepo {
  constructor(private readonly db: D1Database) {}

  /**
   * The owner's message INSERT alone, for a batch that also runs what the message confirms (#1553 d.9): it writes
   * nothing when the key was used, and the confirmation's compare-and-set then refuses to move.
   */
  ownerStatement(message: NewOwnerMessage): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO chat_messages (${COLUMNS})
         SELECT ?1, ?2, ?3, 'owner', ?4, NULL, ?5, ?6, ?7
         WHERE NOT EXISTS (SELECT 1 FROM chat_messages WHERE project_slug = ?3 AND client_key = ?6)`,
      )
      .bind(
        message.id,
        message.accountId,
        message.projectSlug,
        message.authorUserId,
        message.body,
        message.clientKey,
        message.at,
      );
  }

  /**
   * An owner's message and its audit row; the author is the identity's, passed in by the route. `links` are the
   * message's files (#1555, `AttachmentsRepo.linkStatements`): in the same batch, so a file that cannot be linked, or
   * a client key used meanwhile, writes nothing and throws (`isAttachmentLinkRefusal`).
   */
  async insertOwner(
    message: NewOwnerMessage,
    audit: NewAuditEvent,
    links: readonly D1PreparedStatement[] = [],
  ): Promise<ChatWriteOutcome> {
    const write = this.ownerStatement(message);
    const [result] = await this.db.batch([...auditedWrite(this.db, write, audit), ...links]);
    if (result !== undefined && result.meta.changes === 1) {
      return { kind: 'inserted', message: await this.mustFind(message.projectSlug, message.id) };
    }
    return this.replayOf(
      message,
      (first) => first.authorKind === 'owner' && first.authorUserId === message.authorUserId,
    );
  }

  /**
   * The reply that carries an action card (#1553), for the action's batch: no client key of its own (the action's
   * answers a retry), the per-job cap judged inside the INSERT and 0053's live-job trigger as for any reply. When the
   * cap is reached nothing is inserted, and the action's receipt trigger then refuses the whole batch.
   */
  receiptStatement(reply: Omit<NewPmReply, 'clientKey'>): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO chat_messages (${COLUMNS})
         SELECT ?1, ?2, ?3, 'pm', NULL, ?4, ?5, NULL, ?6
         WHERE (SELECT count(*) FROM chat_messages WHERE job_id = ?4) < ?7`,
      )
      .bind(
        reply.id,
        reply.accountId,
        reply.projectSlug,
        reply.jobId,
        reply.body,
        reply.at,
        CHAT_REPLIES_PER_JOB,
      );
  }

  /** One message of the project, or `null`: another project's id reads as missing. */
  async find(projectSlug: string, id: string): Promise<ChatMessageRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM chat_messages WHERE project_slug = ?1 AND id = ?2`)
      .bind(projectSlug, id)
      .first<ChatRow>();
    return row === null ? null : toRecord(row);
  }

  /** How many replies the job wrote (the action route's early answer to the cap). */
  async replyCountOf(jobId: string): Promise<number> {
    const row = await this.db
      .prepare(`SELECT count(*) AS n FROM chat_messages WHERE job_id = ?1`)
      .bind(jobId)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /**
   * A reply of the project's `chat` job and its audit row. The per-job cap is judged inside the INSERT, so two
   * concurrent replies cannot both pass it; 0053's trigger refuses a job that is not a live `chat` job of the project.
   */
  async insertReply(reply: NewPmReply, audit: NewAuditEvent): Promise<ChatReplyOutcome> {
    const write = this.db
      .prepare(
        `INSERT INTO chat_messages (${COLUMNS})
         SELECT ?1, ?2, ?3, 'pm', NULL, ?4, ?5, ?6, ?7
         WHERE NOT EXISTS (SELECT 1 FROM chat_messages WHERE project_slug = ?3 AND client_key = ?6)
           AND (SELECT count(*) FROM chat_messages WHERE job_id = ?4) < ?8`,
      )
      .bind(
        reply.id,
        reply.accountId,
        reply.projectSlug,
        reply.jobId,
        reply.body,
        reply.clientKey,
        reply.at,
        CHAT_REPLIES_PER_JOB,
      );
    let changes: number;
    try {
      const [result] = await this.db.batch([...auditedWrite(this.db, write, audit)]);
      changes = result?.meta.changes ?? 0;
    } catch (error: unknown) {
      if (isConstraintError(error, PM_BY_LIVE_CHAT_JOB)) {
        return { kind: 'job-not-live' };
      }
      throw error;
    }
    if (changes === 1) {
      return { kind: 'inserted', message: await this.mustFind(reply.projectSlug, reply.id) };
    }
    if ((await this.findByClientKey(reply.projectSlug, reply.clientKey)) === null) {
      return { kind: 'reply-cap' };
    }
    return this.replayOf(reply, (first) => first.authorKind === 'pm' && first.jobId === reply.jobId);
  }

  async findByClientKey(projectSlug: string, clientKey: string): Promise<ChatMessageRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM chat_messages WHERE project_slug = ?1 AND client_key = ?2`)
      .bind(projectSlug, clientKey)
      .first<ChatRow>();
    return row === null ? null : toRecord(row);
  }

  /** One page of the project's thread; see `ChatPageQuery` for the two directions. */
  async pageOf(projectSlug: string, query: ChatPageQuery = {}): Promise<ChatPage> {
    const size = pageSizeOf(query.limit);
    if (query.after !== undefined) {
      const { results } = await this.db
        .prepare(
          `SELECT ${COLUMNS} FROM chat_messages WHERE project_slug = ?1 AND id > ?2 ORDER BY id ASC LIMIT ?3`,
        )
        .bind(projectSlug, query.after, size)
        .all<ChatRow>();
      return { messages: results.map(toRecord), nextCursor: null };
    }
    // One row past the page tells whether an older page exists.
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM chat_messages
         WHERE project_slug = ?1 AND (?2 IS NULL OR id < ?2)
         ORDER BY id DESC LIMIT ?3`,
      )
      .bind(projectSlug, query.before ?? null, size + 1)
      .all<ChatRow>();
    const messages = results.slice(0, size).map(toRecord);
    const last = messages.at(-1);
    return { messages, nextCursor: results.length > size && last !== undefined ? last.id : null };
  }

  /** What the PM has not answered yet: a reply answers every owner message before it. */
  async unansweredOf(projectSlug: string): Promise<ChatUnanswered> {
    const lastReplyId = await this.lastReplyIdOf(projectSlug);
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM chat_messages
         WHERE project_slug = ?1 AND author_kind = 'owner' AND (?2 IS NULL OR id > ?2)
         ORDER BY id ASC LIMIT ?3`,
      )
      .bind(projectSlug, lastReplyId, CHAT_PAGE_MAX)
      .all<ChatRow>();
    return { messages: results.map(toRecord), lastReplyId };
  }

  /** How many owner messages wait for a reply (uncapped, for the wake status). */
  async pendingCountOf(projectSlug: string): Promise<number> {
    const row = await this.db
      .prepare(
        `SELECT count(*) AS n FROM chat_messages
         WHERE ${unansweredSql('?1')}`,
      )
      .bind(projectSlug)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  async lastReplyIdOf(projectSlug: string): Promise<string | null> {
    const row = await this.db
      .prepare(`SELECT max(id) AS id FROM chat_messages WHERE project_slug = ?1 AND author_kind = 'pm'`)
      .bind(projectSlug)
      .first<{ id: string | null }>();
    return row?.id ?? null;
  }

  /** The newest message of the project, owner or PM: a client polls the tail only when this moved. */
  async latestIdOf(projectSlug: string): Promise<string | null> {
    const row = await this.db
      .prepare(`SELECT max(id) AS id FROM chat_messages WHERE project_slug = ?1`)
      .bind(projectSlug)
      .first<{ id: string | null }>();
    return row?.id ?? null;
  }

  /**
   * The project's newest `chat` job, live or ended (the wake status reads it). Read here rather than in `JobsRepo`
   * because only the chat asks for "the newest job of one kind".
   */
  async lastChatJobOf(projectSlug: string): Promise<ChatJobRef | null> {
    const row = await this.db
      .prepare(
        `SELECT jobs.id, state, created_at, r.isolation, json_extract(r.host, '$.os') AS os,
           CASE WHEN json_valid(result) AND json_type(result, '$.metrics.reason') = 'text'
             THEN json_extract(result, '$.metrics.reason') END AS reason
         FROM jobs LEFT JOIN runners r ON r.id = jobs.runner_id
         WHERE project_slug = ?1 AND kind = 'chat' ORDER BY jobs.id DESC LIMIT 1`,
      )
      .bind(projectSlug)
      .first<{ id: string; state: JobState; created_at: string; reason: string | null } & RunnerSystemRow>();
    return row === null
      ? null
      : {
          id: row.id,
          state: row.state,
          createdAt: row.created_at,
          reason: row.reason,
          platform: platformOfRow(row),
        };
  }

  /**
   * The newest `chatAct` notice among the project's last five `chat` jobs (#1553): `allowed`, or the reason the runner
   * held `chat act` back, an enum it sent; `null` when none of them judged it. Data to match, never to show.
   */
  async chatActNoticeOf(projectSlug: string): Promise<string | null> {
    const row = await this.db
      .prepare(
        `SELECT CASE json_extract(e.payload, '$.chatAct')
             WHEN 'allowed' THEN 'allowed'
             WHEN 'withheld' THEN CASE WHEN json_type(e.payload, '$.reason') = 'text'
               THEN json_extract(e.payload, '$.reason') END
           END AS notice
         FROM job_events e
         WHERE e.kind = 'notice' AND json_type(e.payload, '$.chatAct') = 'text'
           AND e.job_id IN (SELECT id FROM jobs WHERE project_slug = ?1 AND kind = 'chat' ORDER BY id DESC LIMIT 5)
         ORDER BY e.job_id DESC, e.seq DESC LIMIT 1`,
      )
      .bind(projectSlug)
      .first<{ notice: string | null }>();
    return row?.notice ?? null;
  }

  /** The oldest owner message waiting for a reply, or `null` when nothing waits. */
  async oldestPendingAtOf(projectSlug: string): Promise<string | null> {
    const row = await this.db
      .prepare(
        `SELECT min(created_at) AS at FROM chat_messages
         WHERE ${unansweredSql('?1')}`,
      )
      .bind(projectSlug)
      .first<{ at: string | null }>();
    return row?.at ?? null;
  }

  private async replayOf(
    message: NewChatMessage,
    sameAuthor: (first: ChatMessageRecord) => boolean,
  ): Promise<ChatWriteOutcome> {
    const first = await this.findByClientKey(message.projectSlug, message.clientKey);
    if (first === null) {
      // The key's row is gone between the INSERT and this read: rows are never deleted but with their account.
      throw new Error('a chat message vanished between its write and its replay read');
    }
    return first.body === message.body && sameAuthor(first)
      ? { kind: 'replayed', message: first }
      : { kind: 'key-reused' };
  }

  private async mustFind(projectSlug: string, id: string): Promise<ChatMessageRecord> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM chat_messages WHERE project_slug = ?1 AND id = ?2`)
      .bind(projectSlug, id)
      .first<ChatRow>();
    if (row === null) {
      throw new Error('a chat message is missing right after its write');
    }
    return toRecord(row);
  }
}
