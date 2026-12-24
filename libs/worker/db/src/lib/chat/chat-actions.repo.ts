import {
  CHAT_ACTIONS_PAGE_MAX,
  type ChatActionBinding,
  type ChatActionChange,
  type ChatActionState,
  type ChatActionTarget,
  type ChatActionText,
} from '@shared/contracts';
import { auditEventStatement, type NewAuditEvent } from '../accounts/audit.repo';
import { isConstraintError } from '../tracker/constraint-error';

/**
 * Actions from the PM chat (#1553, ADR 0011 amendment, migration 0072): the only reader and writer of `chat_actions`.
 * Project and account come from the caller's scoped project row, the job from the job identity, never a body. The
 * writes are statements for the caller's batch, so a row, its effect on the tracker and its audit rows land in one
 * transaction or not at all; the caps, the authorising message and the state machine are the schema's triggers.
 */

export interface ChatActionRecord {
  readonly id: string;
  readonly accountId: string;
  readonly projectSlug: string;
  readonly jobId: string | null;
  readonly messageId: string;
  readonly authorisedByMessageId: string;
  readonly kind: string;
  readonly target: ChatActionTarget;
  readonly binding: ChatActionBinding;
  readonly change: ChatActionChange;
  readonly text: ChatActionText | null;
  readonly matchedWord: string | null;
  readonly state: ChatActionState;
  readonly confirmedByMessageId: string | null;
  readonly confirmedByUserId: string | null;
  readonly resultItemNumber: number | null;
  readonly clientKey: string | null;
  readonly createdAt: string;
  readonly confirmedAt: string | null;
  readonly endedAt: string | null;
  readonly changedAt: string;
}

export interface NewChatAction {
  readonly id: string;
  readonly accountId: string;
  readonly projectSlug: string;
  readonly jobId: string;
  readonly messageId: string;
  readonly authorisedByMessageId: string;
  readonly kind: string;
  readonly target: ChatActionTarget;
  readonly binding: ChatActionBinding;
  readonly change: ChatActionChange;
  readonly text: ChatActionText | null;
  /** Set for a Tier-A run (state `executed`), `null` for a proposal. */
  readonly matchedWord: string | null;
  readonly state: 'proposed' | 'executed';
  readonly resultItemNumber: number | null;
  readonly clientKey: string;
  readonly at: string;
}

/** The confirmation that runs a proposal: its CAS refuses everything but an open, unexpired row (d.9, d.11). */
export interface ChatActionExecution {
  readonly id: string;
  readonly projectSlug: string;
  readonly at: string;
  /** Proposals created at or before this instant have expired. */
  readonly expiredAtOrBefore: string;
  readonly confirmedByMessageId: string | null;
  readonly confirmedByUserId: string | null;
  readonly resultItemNumber: number | null;
  /** The item version the binding names, re-judged inside the statement (a note changes no version of its own). */
  readonly itemVersion: {
    readonly projectSlug: string;
    readonly number: number;
    readonly version: number;
  } | null;
  /** A confirming send's message: the transition happens only if this request's INSERT of it did. */
  readonly requireMessageId: string | null;
}

/** Which trigger refused a batch, for the route's answer; `null` when it was none of the chat action guards. */
export type ChatActionRefusal =
  'message-cap' | 'job-cap' | 'job-not-live' | 'unauthorised' | 'replaced' | 'open-conflict' | 'state';

interface ChatActionRow {
  id: string;
  account_id: string;
  project_slug: string;
  job_id: string | null;
  message_id: string;
  authorised_by_message_id: string;
  kind: string;
  target: string;
  binding: string;
  change: string;
  text: string | null;
  matched_word: string | null;
  state: ChatActionState;
  confirmed_by_message_id: string | null;
  confirmed_by_user_id: string | null;
  result_item_number: number | null;
  client_key: string | null;
  created_at: string;
  confirmed_at: string | null;
  ended_at: string | null;
  changed_at: string;
}

const COLUMNS = `id, account_id, project_slug, job_id, message_id, authorised_by_message_id, kind, target, binding,
  change, text, matched_word, state, confirmed_by_message_id, confirmed_by_user_id, result_item_number, client_key,
  created_at, confirmed_at, ended_at, changed_at`;

function objectOf<T>(json: string): T {
  return JSON.parse(json) as T;
}

function toRecord(row: ChatActionRow): ChatActionRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    projectSlug: row.project_slug,
    jobId: row.job_id,
    messageId: row.message_id,
    authorisedByMessageId: row.authorised_by_message_id,
    kind: row.kind,
    target: objectOf<ChatActionTarget>(row.target),
    binding: objectOf<ChatActionBinding>(row.binding),
    change: objectOf<ChatActionChange>(row.change),
    text: row.text === null ? null : objectOf<ChatActionText>(row.text),
    matchedWord: row.matched_word,
    state: row.state,
    confirmedByMessageId: row.confirmed_by_message_id,
    confirmedByUserId: row.confirmed_by_user_id,
    resultItemNumber: row.result_item_number,
    clientKey: row.client_key,
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at,
    endedAt: row.ended_at,
    changedAt: row.changed_at,
  };
}

/** The stored form of a target: one canonical text, so the one-open-proposal index compares like with like. */
export function chatActionTargetText(target: ChatActionTarget): string {
  return target.item === undefined ? '{}' : JSON.stringify({ item: target.item });
}

const REFUSALS: readonly (readonly [string, ChatActionRefusal])[] = [
  ['a chat message authorises at most 3 chat actions', 'message-cap'],
  ['a chat job writes at most 5 chat actions', 'job-cap'],
  ["a chat action is written by the project's live chat job", 'job-not-live'],
  ['a chat action is authorised by a recent owner message of its project', 'unauthorised'],
  ['a chat action is never replaced', 'replaced'],
  ['UNIQUE constraint failed: chat_actions.client_key', 'replaced'],
  ['UNIQUE constraint failed: chat_actions.project_slug, chat_actions.client_key', 'replaced'],
  ['UNIQUE constraint failed: chat_actions.project_slug, chat_actions.kind', 'open-conflict'],
  ['a chat action moves forward only', 'state'],
  ['NOT NULL constraint failed: chat_actions.state', 'state'],
];

/** Which chat action guard refused a failed batch. */
export function chatActionRefusalOf(error: unknown): ChatActionRefusal | null {
  return REFUSALS.find(([marker]) => isConstraintError(error, marker))?.[1] ?? null;
}

export class ChatActionsRepo {
  constructor(private readonly db: D1Database) {}

  /** The row, plus its audit row only when it was written (the pair is adjacent, as `auditedWrite` wants). */
  insertStatements(action: NewChatAction, audits: readonly NewAuditEvent[]): D1PreparedStatement[] {
    return [
      this.db
        .prepare(
          `INSERT INTO chat_actions (id, account_id, project_slug, job_id, message_id, authorised_by_message_id, kind,
             target, binding, change, text, matched_word, state, result_item_number, client_key, created_at, ended_at,
             changed_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?16)`,
        )
        .bind(
          action.id,
          action.accountId,
          action.projectSlug,
          action.jobId,
          action.messageId,
          action.authorisedByMessageId,
          action.kind,
          chatActionTargetText(action.target),
          JSON.stringify(action.binding),
          JSON.stringify(action.change),
          action.text === null ? null : JSON.stringify(action.text),
          action.matchedWord,
          action.state,
          action.resultItemNumber,
          action.clientKey,
          action.at,
          action.state === 'executed' ? action.at : null,
        ),
      // An INSERT that fails aborts the batch, so these rows exist exactly when the action does.
      ...audits.map((audit) => auditEventStatement(this.db, audit)),
    ];
  }

  /**
   * Ends the open proposal of `(kind, target)`, if any, as `stale`: a newer proposal replaces it (d.11). Its audit row
   * rides only when a row moved.
   */
  replaceOpenStatements(
    projectSlug: string,
    kind: string,
    target: ChatActionTarget,
    at: string,
    audit: NewAuditEvent,
  ): D1PreparedStatement[] {
    return [
      this.db
        .prepare(
          `UPDATE chat_actions SET state = 'stale', ended_at = ?4, changed_at = ?4
           WHERE project_slug = ?1 AND kind = ?2 AND target = ?3 AND state = 'proposed'`,
        )
        .bind(projectSlug, kind, chatActionTargetText(target), at),
      auditEventStatement(this.db, audit, { exists: 'SELECT 1 WHERE changes() > 0', params: [] }),
    ];
  }

  /**
   * The compare-and-set that runs a proposal, for the batch of its effect. When the row is no longer open, has
   * expired, the item moved past the binding or the confirming message was not written by this request, the state
   * becomes NULL, which the guard refuses: the whole batch, effect included, then writes nothing.
   */
  executeStatement(execution: ChatActionExecution): D1PreparedStatement {
    return this.db
      .prepare(
        `UPDATE chat_actions SET
           state = CASE WHEN state = 'proposed' AND created_at > ?3
             AND (?7 IS NULL OR (SELECT version FROM items WHERE project_slug = ?8 AND number = ?9) = ?7)
             AND (?10 IS NULL OR EXISTS (SELECT 1 FROM chat_messages WHERE id = ?10 AND project_slug = ?2))
             THEN 'executed' ELSE NULL END,
           confirmed_by_message_id = ?4, confirmed_by_user_id = ?5, result_item_number = ?6,
           confirmed_at = ?11, ended_at = ?11, changed_at = ?11
         WHERE id = ?1 AND project_slug = ?2`,
      )
      .bind(
        execution.id,
        execution.projectSlug,
        execution.expiredAtOrBefore,
        execution.confirmedByMessageId,
        execution.confirmedByUserId,
        execution.resultItemNumber,
        execution.itemVersion?.version ?? null,
        execution.itemVersion?.projectSlug ?? null,
        execution.itemVersion?.number ?? null,
        execution.requireMessageId,
        execution.at,
      );
  }

  /** Ends an open proposal as `to` (stale or dismissed), with its audit row only when it moved. */
  endStatements(
    projectSlug: string,
    id: string,
    to: 'stale' | 'dismissed',
    at: string,
    audit: NewAuditEvent,
  ): D1PreparedStatement[] {
    return [
      this.db
        .prepare(
          `UPDATE chat_actions SET state = ?3, ended_at = ?4, changed_at = ?4
           WHERE id = ?1 AND project_slug = ?2 AND state = 'proposed'`,
        )
        .bind(id, projectSlug, to, at),
      auditEventStatement(this.db, audit, { exists: 'SELECT 1 WHERE changes() > 0', params: [] }),
    ];
  }

  /** Masks the PM's words of one row (RR15's scrub path): each text member becomes `[scrubbed]`, nothing else moves. */
  scrubTextStatement(projectSlug: string, id: string): D1PreparedStatement {
    return this.db
      .prepare(
        `UPDATE chat_actions SET text = (SELECT json_group_object(key, '[scrubbed]') FROM json_each(chat_actions.text))
         WHERE id = ?1 AND project_slug = ?2 AND text IS NOT NULL`,
      )
      .bind(id, projectSlug);
  }

  async find(projectSlug: string, id: string): Promise<ChatActionRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM chat_actions WHERE project_slug = ?1 AND id = ?2`)
      .bind(projectSlug, id)
      .first<ChatActionRow>();
    return row === null ? null : toRecord(row);
  }

  async findByClientKey(projectSlug: string, clientKey: string): Promise<ChatActionRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM chat_actions WHERE project_slug = ?1 AND client_key = ?2`)
      .bind(projectSlug, clientKey)
      .first<ChatActionRow>();
    return row === null ? null : toRecord(row);
  }

  /** The open proposal of `(kind, target)`, expired or not (expiry is derived by the caller). */
  async findOpen(
    projectSlug: string,
    kind: string,
    target: ChatActionTarget,
  ): Promise<ChatActionRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM chat_actions
         WHERE project_slug = ?1 AND kind = ?2 AND target = ?3 AND state = 'proposed'`,
      )
      .bind(projectSlug, kind, chatActionTargetText(target))
      .first<ChatActionRow>();
    return row === null ? null : toRecord(row);
  }

  /** The action a confirming send ran, if any. */
  async findConfirmedBy(projectSlug: string, messageId: string): Promise<ChatActionRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM chat_actions WHERE project_slug = ?1 AND confirmed_by_message_id = ?2`)
      .bind(projectSlug, messageId)
      .first<ChatActionRow>();
    return row === null ? null : toRecord(row);
  }

  /** The cards the messages `messageIds` carry (one page of the thread at most). */
  async carriedBy(projectSlug: string, messageIds: readonly string[]): Promise<ChatActionRecord[]> {
    if (messageIds.length === 0) {
      return [];
    }
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM chat_actions
         WHERE project_slug = ?1 AND message_id IN (SELECT value FROM json_each(?2))`,
      )
      .bind(projectSlug, JSON.stringify(messageIds))
      .all<ChatActionRow>();
    return results.map(toRecord);
  }

  /** Changes at or after `since` (every row when `null`), oldest change first. */
  async changedSince(projectSlug: string, since: string | null, limit: number): Promise<ChatActionRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM chat_actions
         WHERE project_slug = ?1 AND (?2 IS NULL OR changed_at >= ?2)
         ORDER BY changed_at, id LIMIT ?3`,
      )
      .bind(projectSlug, since, Math.min(Math.max(Math.trunc(limit), 1), CHAT_ACTIONS_PAGE_MAX))
      .all<ChatActionRow>();
    return results.map(toRecord);
  }

  async latestChangeOf(projectSlug: string): Promise<string | null> {
    const row = await this.db
      .prepare(`SELECT max(changed_at) AS at FROM chat_actions WHERE project_slug = ?1`)
      .bind(projectSlug)
      .first<{ at: string | null }>();
    return row?.at ?? null;
  }

  /** How many rows cite the message and the job: the route's early answer; the triggers are the binding check. */
  async countsOf(messageId: string, jobId: string): Promise<{ message: number; job: number }> {
    const row = await this.db
      .prepare(
        `SELECT (SELECT count(*) FROM chat_actions WHERE authorised_by_message_id = ?1) AS message,
                (SELECT count(*) FROM chat_actions WHERE job_id = ?2) AS job`,
      )
      .bind(messageId, jobId)
      .first<{ message: number; job: number }>();
    return { message: row?.message ?? 0, job: row?.job ?? 0 };
  }

  /** Whether a kind is one the schema knows, with its tier (the route's mirror of `chat_action_kinds`). */
  async tierOf(kind: string): Promise<string | null> {
    const row = await this.db
      .prepare(`SELECT tier FROM chat_action_kinds WHERE kind = ?1`)
      .bind(kind)
      .first<{ tier: string }>();
    return row?.tier ?? null;
  }
}
