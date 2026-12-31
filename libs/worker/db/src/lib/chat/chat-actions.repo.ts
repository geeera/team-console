import {
  CHAT_ACTIONS_PAGE_MAX,
  type ChatActionBinding,
  type ChatActionChange,
  type ChatActionState,
  type ChatActionTarget,
  type ChatActionText,
  type ChatLiftedPause,
} from '@shared/contracts';
import {
  AUDITED_WRITE_HAPPENED_SQL,
  auditEventStatement,
  auditedWrite,
  type NewAuditEvent,
} from '../accounts/audit.repo';
import { itemFilesTextSql } from '../attachments/attachments.repo';
import { isConstraintError } from '../tracker/constraint-error';
import { itemLinksTextSql } from '../tracker/item-links.repo';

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
  /** An executed `team.resume`: whose pause it lifted, and whether the account's work stayed stopped (0077). */
  readonly liftedPause: ChatLiftedPause | null;
  readonly liftedWhileAccountStopped: boolean;
  /** The turn that proposed it saw attached files (0088): a tap alone confirms it. */
  readonly fromFiles: boolean;
}

/** What a resume lifts, judged by the request and stored with its receipt as it runs. */
export interface ChatResumeLift {
  readonly pause: ChatLiftedPause;
  readonly accountStopped: boolean;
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
  /** The cited message carries files, or the job has read some (#1555): only ever with `proposed`. */
  readonly fromFiles: boolean;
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
  /** A run or team kind's effect, which must have taken in the same batch for the transition to happen. */
  readonly proof?: ChatRunEffectProof;
  /** A `team.resume`'s lift, stored as the row runs. */
  readonly lifted?: ChatResumeLift;
  /**
   * A decision card (#1553 slice 4), after its decision in the batch: the item has no open question left and the same
   * files and links as judged (`itemExtrasOf`), and the row names the decision written under `chatDecisionKeyOf`.
   */
  readonly decision?: { readonly itemId: number; readonly extras: string };
}

/** The `Idempotency-Key` of the owner decision a card makes: the row and its decision name each other. */
export const chatDecisionKeyOf = (actionId: string): string => `chat:${actionId}`;

/** What of an item a decision card binds although it moves no version: the item's own files and links. */
const itemExtrasSql = (itemId: string): string =>
  `json_object('files', json(${itemFilesTextSql(itemId)}), 'links', json(${itemLinksTextSql(itemId)}))`;

/**
 * What a run or team effect leaves behind when it took (#1553 slice 3), read in the same batch right after it: the
 * run's first step, the stopping mark with this request's time, the pause with this request's time and actor, or the
 * resume's `updated_at`. Each names this request's own values, so another request's effect never proves this one's. A
 * pause, a resume and a graceful stop are also tied to their own write: their last statement is the audit row written
 * only when the write changed a row, and the receipt's statement follows it directly, so `changes()` is that row's
 * count; two requests at the same instant cannot both prove one write.
 */
export type ChatRunEffectProof =
  | { readonly kind: 'run-started'; readonly stepId: string }
  | { readonly kind: 'run-stopping'; readonly runId: string; readonly at: string }
  | { readonly kind: 'team-paused'; readonly at: string; readonly by: string }
  | { readonly kind: 'team-resumed'; readonly at: string };

/** The proof as a condition over `team_state` or `jobs`, its parameters numbered from `first`. */
function proofSqlOf(
  projectSlug: string,
  proof: ChatRunEffectProof,
  first: number,
): { readonly sql: string; readonly params: readonly string[] } {
  const p = (offset: number): string => `?${String(first + offset)}`;
  switch (proof.kind) {
    case 'run-started':
      return {
        sql: `EXISTS (SELECT 1 FROM jobs WHERE id = ${p(0)} AND project_slug = ${p(1)})`,
        params: [proof.stepId, projectSlug],
      };
    case 'run-stopping':
      return {
        sql: `${AUDITED_WRITE_HAPPENED_SQL} AND EXISTS (SELECT 1 FROM team_state WHERE project_slug = ${p(0)}
          AND orchestrate_run_id = ${p(1)} AND orchestrate_stopping_at = ${p(2)})`,
        params: [projectSlug, proof.runId, proof.at],
      };
    case 'team-paused':
      return {
        sql: `${AUDITED_WRITE_HAPPENED_SQL} AND EXISTS (SELECT 1 FROM team_state WHERE project_slug = ${p(0)} AND paused_at = ${p(1)}
          AND paused_by = ${p(2)})`,
        params: [projectSlug, proof.at, proof.by],
      };
    case 'team-resumed':
      return {
        sql: `${AUDITED_WRITE_HAPPENED_SQL} AND EXISTS (SELECT 1 FROM team_state WHERE project_slug = ${p(0)} AND paused_at IS NULL
          AND updated_at = ${p(1)})`,
        params: [projectSlug, proof.at],
      };
  }
}

/** The owner's own command word (d.9, slice 3): a row with no job, carried and confirmed by the message itself. */
export interface NewChatCommand {
  readonly id: string;
  readonly accountId: string;
  readonly projectSlug: string;
  readonly messageId: string;
  readonly kind: string;
  readonly binding: ChatActionBinding;
  readonly matchedWord: string;
  readonly confirmedByUserId: string;
  readonly at: string;
  readonly proof: ChatRunEffectProof;
  /** A `team.resume`'s lift, stored on the row. */
  readonly lifted?: ChatResumeLift;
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
  lifted_pause: ChatLiftedPause | null;
  lifted_while_account_stopped: number | null;
  from_files: number;
}

const COLUMNS = `id, account_id, project_slug, job_id, message_id, authorised_by_message_id, kind, target, binding,
  change, text, matched_word, state, confirmed_by_message_id, confirmed_by_user_id, result_item_number, client_key,
  created_at, confirmed_at, ended_at, changed_at, lifted_pause, lifted_while_account_stopped, from_files`;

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
    change: changeOf(row.change),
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
    liftedPause: row.lifted_pause,
    liftedWhileAccountStopped: row.lifted_while_account_stopped === 1,
    fromFiles: row.from_files === 1,
  };
}

/** The stored form of a target: one canonical text, so the one-open-proposal index compares like with like. */
export function chatActionTargetText(target: ChatActionTarget): string {
  return target.item === undefined ? '{}' : JSON.stringify({ item: target.item });
}

/** The stored form of a change: an option card's choices in one short text (`1a2c`), so 20 fit the column's bound. */
function changeText(change: ChatActionChange): string {
  const { choices, ...rest } = change;
  return JSON.stringify(
    choices === undefined
      ? rest
      : { ...rest, choices: choices.map((choice) => `${String(choice.number)}${choice.letter}`).join('') },
  );
}

function changeOf(stored: string): ChatActionChange {
  const { choices, ...rest } = objectOf<Omit<ChatActionChange, 'choices'> & { readonly choices?: string }>(
    stored,
  );
  return choices === undefined
    ? rest
    : {
        ...rest,
        choices: [...choices.matchAll(/(\d+)([a-h])/g)].map(([, number, letter = '']) => ({
          number: Number(number),
          letter,
        })),
      };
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
  // 0082: a decision card's own guard speaks first when its state is NULL.
  ['a chat decision names the owner decision it made', 'state'],
];

/** Which chat action guard refused a failed batch. */
export function chatActionRefusalOf(error: unknown): ChatActionRefusal | null {
  return REFUSALS.find(([marker]) => isConstraintError(error, marker))?.[1] ?? null;
}

/**
 * Whether a run or team command's batch was refused by its own row (#1553 slice 3): the row's state is NULL when the
 * message is not this request's or the effect did not take, which the insert guard refuses. Kept apart from
 * `chatActionRefusalOf`, whose `state` is a proposal's own forward move.
 */
export function isChatCommandNotTaken(error: unknown): boolean {
  return isConstraintError(error, 'a chat action starts as a proposal or a permitted run');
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
             changed_at, from_files)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?16, ?18)`,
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
          changeText(action.change),
          action.text === null ? null : JSON.stringify(action.text),
          action.matchedWord,
          action.state,
          action.resultItemNumber,
          action.clientKey,
          action.at,
          action.state === 'executed' ? action.at : null,
          action.fromFiles ? 1 : 0,
        ),
      // An INSERT that fails aborts the batch, so these rows exist exactly when the action does.
      ...audits.map((audit) => auditEventStatement(this.db, audit)),
    ];
  }

  /**
   * The row of the owner's command word, for the batch of its effect, after the message and the effect. When the
   * message is not this request's (a concurrent send of the same key) or the effect did not take, the state is NULL,
   * which the schema refuses: the whole batch, the effect and the message included, then writes nothing, and the caller
   * re-reads to answer. Its audit rows follow only when it was written.
   */
  commandStatements(command: NewChatCommand, audits: readonly NewAuditEvent[]): D1PreparedStatement[] {
    const proof = proofSqlOf(command.projectSlug, command.proof, 12);
    return [
      this.db
        .prepare(
          `INSERT INTO chat_actions (id, account_id, project_slug, job_id, message_id, authorised_by_message_id, kind,
             target, binding, change, text, matched_word, state, confirmed_by_message_id, confirmed_by_user_id,
             result_item_number, client_key, created_at, confirmed_at, ended_at, changed_at, lifted_pause,
             lifted_while_account_stopped)
           SELECT ?1, ?2, ?3, NULL, ?4, ?4, ?5, '{}', ?6, '{}', NULL, ?7,
             CASE WHEN EXISTS (SELECT 1 FROM chat_messages WHERE id = ?4 AND project_slug = ?3 AND author_kind = 'owner')
               AND ${proof.sql} THEN 'executed' ELSE NULL END,
             ?4, ?8, NULL, NULL, ?9, NULL, ?9, ?9, ?10, ?11`,
        )
        .bind(
          command.id,
          command.accountId,
          command.projectSlug,
          command.messageId,
          command.kind,
          JSON.stringify(command.binding),
          command.matchedWord,
          command.confirmedByUserId,
          command.at,
          command.lifted?.pause ?? null,
          command.lifted?.accountStopped === true ? 1 : null,
          ...proof.params,
        ),
      ...audits.map((audit) =>
        auditEventStatement(this.db, audit, {
          exists: 'SELECT 1 FROM chat_actions WHERE id = ?',
          params: [command.id],
        }),
      ),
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
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE chat_actions SET state = 'stale', ended_at = ?4, changed_at = ?4
           WHERE project_slug = ?1 AND kind = ?2 AND target = ?3 AND state = 'proposed'`,
          )
          .bind(projectSlug, kind, chatActionTargetText(target), at),
        audit,
      ),
    ];
  }

  /**
   * The compare-and-set that runs a proposal, for the batch of its effect. When the row is no longer open, has
   * expired, the item moved past the binding or the confirming message was not written by this request, the state
   * becomes NULL, which the guard refuses: the whole batch, effect included, then writes nothing.
   */
  executeStatement(execution: ChatActionExecution): D1PreparedStatement {
    const proof =
      execution.proof === undefined ? null : proofSqlOf(execution.projectSlug, execution.proof, 14);
    const { decision } = execution;
    const p = (offset: number): string => `?${String(14 + (proof?.params.length ?? 0) + offset)}`;
    return this.db
      .prepare(
        `UPDATE chat_actions SET
           state = CASE WHEN state = 'proposed' AND created_at > ?3
             AND (?7 IS NULL OR (SELECT version FROM items WHERE project_slug = ?8 AND number = ?9) = ?7)
             AND (?10 IS NULL OR EXISTS (SELECT 1 FROM chat_messages WHERE id = ?10 AND project_slug = ?2))
             ${proof === null ? '' : `AND ${proof.sql}`}
             ${
               decision === undefined
                 ? ''
                 : `AND ${itemExtrasSql(p(0))} = ${p(1)} AND NOT EXISTS (
                      SELECT 1 FROM asks
                      WHERE item_id = ${p(0)} AND answered_by_decision_id IS NULL AND withdrawn_at IS NULL)`
             }
             THEN 'executed' ELSE NULL END,
           confirmed_by_message_id = ?4, confirmed_by_user_id = ?5, result_item_number = ?6,
           confirmed_at = ?11, ended_at = ?11, changed_at = ?11,
           lifted_pause = COALESCE(?12, lifted_pause),
           lifted_while_account_stopped = COALESCE(?13, lifted_while_account_stopped)
           ${
             decision === undefined
               ? ''
               : `, decision_id = (SELECT id FROM owner_decisions WHERE idempotency_key = ${p(2)})`
           }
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
        execution.lifted?.pause ?? null,
        execution.lifted?.accountStopped === true ? 1 : null,
        ...(proof?.params ?? []),
        ...(decision === undefined
          ? []
          : [decision.itemId, decision.extras, chatDecisionKeyOf(execution.id)]),
      );
  }

  /** The item's files and links as a decision card binds them, one canonical text (`itemExtrasSql`). */
  async itemExtrasOf(itemId: number): Promise<string> {
    const row = await this.db
      .prepare(`SELECT ${itemExtrasSql('?1')} AS extras`)
      .bind(itemId)
      .first<{ extras: string }>();
    return row?.extras ?? '';
  }

  /** Whether an action of the chat made the item. */
  async isChatMadeItem(projectSlug: string, number: number): Promise<boolean> {
    const row = await this.db
      .prepare(
        `SELECT 1 AS made FROM chat_actions
         WHERE project_slug = ?1 AND result_item_number = ?2 AND kind = 'item.create' LIMIT 1`,
      )
      .bind(projectSlug, number)
      .first<{ made: number }>();
    return row !== null;
  }

  /** The project's decision cards still open: created after `expiredAtOrBefore`. */
  async openDecisionCount(projectSlug: string, expiredAtOrBefore: string): Promise<number> {
    const row = await this.db
      .prepare(
        `SELECT count(*) AS open FROM chat_actions
         WHERE project_slug = ?1 AND kind GLOB 'decision.*' AND state = 'proposed' AND created_at > ?2`,
      )
      .bind(projectSlug, expiredAtOrBefore)
      .first<{ open: number }>();
    return row?.open ?? 0;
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
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE chat_actions SET state = ?3, ended_at = ?4, changed_at = ?4
           WHERE id = ?1 AND project_slug = ?2 AND state = 'proposed'`,
          )
          .bind(id, projectSlug, to, at),
        audit,
      ),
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
