import type {
  AnswerCommand,
  DecidedQuestion,
  DecisionLogChannel,
  DecisionLogCursor,
  DecisionLogForm,
  DecisionLogVia,
  OwnerCategory,
} from '@shared/contracts';
import { isOwnerCategory } from '@shared/owner-grammar';
import {
  decisionSearchTextOf,
  visibilitySqlOf,
  type DecisionLogEntry,
  type DecisionViewerScope,
} from '@worker/decision-log';
import { auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';
import { isConstraintError } from '../tracker/constraint-error';
import { chatMessageOfDecisionSql, questionsOf, storedQuestionsOf } from '../tracker/owner-decisions.repo';

/** What a stored entry reads back as (slice 2 adds the list and the DTO). Never the search text. */
export interface DecisionLogRecord {
  readonly id: number;
  readonly accountId: string;
  readonly projectSlug: string;
  readonly source: 'tracker' | 'github';
  readonly ownerDecisionId: number | null;
  readonly commentId: number | null;
  readonly commentUrl: string | null;
  readonly itemNumber: number;
  readonly itemKey: string | null;
  readonly itemTitle: string;
  readonly itemUrl: string | null;
  readonly epicNumber: number | null;
  readonly form: DecisionLogForm;
  readonly command: AnswerCommand;
  readonly ownerSaid: string;
  readonly text: string;
  readonly textTruncated: boolean;
  readonly questions: readonly DecidedQuestion[] | null;
  readonly revision: string | null;
  readonly categories: readonly OwnerCategory[];
  readonly kind: OwnerCategory | null;
  readonly decidedByKind: 'owner' | 'approver';
  readonly decidedBy: string;
  readonly decidedByUserId: string | null;
  readonly decidedAt: string;
  readonly via: DecisionLogVia;
  readonly channel: DecisionLogChannel | null;
  readonly recordedAt: string;
}

interface DecisionLogRow {
  id: number;
  account_id: string;
  project_slug: string;
  source: 'tracker' | 'github';
  owner_decision_id: number | null;
  comment_id: number | null;
  comment_url: string | null;
  item_number: number;
  item_key: string | null;
  item_title: string;
  item_url: string | null;
  epic_number: number | null;
  form: DecisionLogForm;
  command: AnswerCommand;
  owner_said: string;
  text: string;
  text_truncated: number;
  questions: string | null;
  revision: string | null;
  categories: string;
  kind: OwnerCategory | null;
  decided_by_kind: 'owner' | 'approver';
  decided_by: string;
  decided_by_user_id: string | null;
  decided_at: string;
  via: DecisionLogVia;
  channel: DecisionLogChannel | null;
  recorded_at: string;
}

const COLUMNS =
  'id, account_id, project_slug, source, owner_decision_id, comment_id, comment_url, item_number, item_key, ' +
  'item_title, item_url, epic_number, form, command, owner_said, text, text_truncated, questions, revision, ' +
  'categories, kind, decided_by_kind, decided_by, decided_by_user_id, decided_at, via, channel, recorded_at';

/** A JSON array of strings as SQLite built or 0068's CHECK admitted it. */
function stringsOf(stored: string): string[] {
  const parsed: unknown = JSON.parse(stored);
  return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
}

function categoriesOfStored(stored: string): OwnerCategory[] {
  return stringsOf(stored).filter(isOwnerCategory);
}

const toRecord = (row: DecisionLogRow): DecisionLogRecord => ({
  id: row.id,
  accountId: row.account_id,
  projectSlug: row.project_slug,
  source: row.source,
  ownerDecisionId: row.owner_decision_id,
  commentId: row.comment_id,
  commentUrl: row.comment_url,
  itemNumber: row.item_number,
  itemKey: row.item_key,
  itemTitle: row.item_title,
  itemUrl: row.item_url,
  epicNumber: row.epic_number,
  form: row.form,
  command: row.command,
  ownerSaid: row.owner_said,
  text: row.text,
  textTruncated: row.text_truncated === 1,
  questions: questionsOf(row.questions),
  revision: row.revision,
  categories: categoriesOfStored(row.categories),
  kind: row.kind,
  decidedByKind: row.decided_by_kind,
  decidedBy: row.decided_by,
  decidedByUserId: row.decided_by_user_id,
  decidedAt: row.decided_at,
  via: row.via,
  channel: row.channel,
  recordedAt: row.recorded_at,
});

const toVisibleRecord = (row: VisibleRow): VisibleDecisionLogRecord => ({
  ...toRecord(row),
  projectName: row.project_name,
  editedAfter: row.edited_after,
  chatMessageId: row.chat_message_id,
});

/** One choice of the epic filter (`epicsOf`). */
export interface DecisionLogEpicRecord {
  readonly projectSlug: string;
  readonly number: number;
  readonly key: string | null;
  readonly title: string | null;
}

/**
 * An entry as the read API lists it: the record, its project's display name and the last time its GitHub comment was
 * edited after it was recorded (`decision_log_edits`, 0069), if ever.
 */
export interface VisibleDecisionLogRecord extends DecisionLogRecord {
  readonly projectName: string;
  readonly editedAfter: string | null;
  /** The owner message behind a decision confirmed on a chat card (`chat_actions.decision_id`, 0082), else `null`. */
  readonly chatMessageId: string | null;
}

interface VisibleRow extends DecisionLogRow {
  project_name: string;
  edited_after: string | null;
  chat_message_id: string | null;
}

/** One read of the log as a caller may see it; every filter is ANDed with the caller's visibility. */
export interface DecisionLogPageFilter {
  readonly viewer: DecisionViewerScope;
  readonly project: string | null;
  /** An epic's number, or `'none'`: entries outside any epic. */
  readonly epic: number | 'none' | null;
  readonly item: number | null;
  /** A kind, or `'none'`: entries with no kind. */
  readonly kind: OwnerCategory | 'none' | null;
  /** An FTS5 `MATCH` string from `ftsQueryOf` (quoted terms only), bound as one parameter; `null`: no search. */
  readonly match: string | null;
  readonly after: DecisionLogCursor | null;
  /** The entries strictly newer than this position; never together with `after`. */
  readonly before: DecisionLogCursor | null;
  readonly limit: number;
}

/**
 * A «Заменено» link seen from entry `id`: `superseded-by` names the later entry, `supersedes` the earlier one;
 * `superseded-by-hidden` says a later entry the caller may not see replaces it, and names nothing of it (UX TD4).
 */
export type DecisionLogLinkRef =
  | {
      readonly id: number;
      readonly direction: 'superseded-by' | 'supersedes';
      readonly ref: { readonly id: number; readonly decidedAt: string; readonly ownerSaid: string };
    }
  | { readonly id: number; readonly direction: 'superseded-by-hidden' };

/** A stored «Заменено» link (`decision_log_links`, append-only). */
export interface DecisionLogLinkRecord {
  readonly id: number;
  readonly accountId: string;
  readonly decisionId: number;
  readonly supersededBy: number;
  readonly reason: string;
  readonly linkedBy: string;
  readonly linkedAt: string;
  readonly idempotencyKey: string | null;
}

interface LinkRow {
  id: number;
  account_id: string;
  decision_id: number;
  superseded_by: number;
  reason: string;
  linked_by: string;
  linked_at: string;
  idempotency_key: string | null;
}

const LINK_COLUMNS =
  'id, account_id, decision_id, superseded_by, reason, linked_by, linked_at, idempotency_key';

const toLinkRecord = (row: LinkRow): DecisionLogLinkRecord => ({
  id: row.id,
  accountId: row.account_id,
  decisionId: row.decision_id,
  supersededBy: row.superseded_by,
  reason: row.reason,
  linkedBy: row.linked_by,
  linkedAt: row.linked_at,
  idempotencyKey: row.idempotency_key,
});

/** A «Заменено» mark to store; the caller checked both entries (same account and project, the later one newer). */
export interface NewDecisionLogLink {
  readonly accountId: string;
  readonly decisionId: number;
  readonly supersededBy: number;
  readonly reason: string;
  /** A `users.id`. */
  readonly linkedBy: string;
  readonly linkedAt: string;
  /** The caller-scoped `Idempotency-Key`; a second link under it is refused by 0068's trigger. */
  readonly idempotencyKey: string;
}

/**
 * - `linked` — the link and its audit row are written;
 * - `already-superseded` — the entry has a replacement already (one per entry, UX §7.1); nothing written;
 * - `exists` — 0068 refused the insert as a duplicate (the pair, the id or the idempotency key); nothing written.
 */
export type DecisionLogLinkOutcome =
  | { readonly kind: 'linked'; readonly link: DecisionLogLinkRecord }
  | { readonly kind: 'already-superseded' }
  | { readonly kind: 'exists' };

/**
 * Whether 0068's link triggers refused an insert as a duplicate (the pair, the id or the idempotency key), read from
 * their messages because a conflict clause (`OR IGNORE`, `ON CONFLICT`) is refused by the same triggers.
 */
export function decisionLogLinkDuplicateOf(error: unknown): boolean {
  return (
    isConstraintError(error, 'decision_log_links is append-only: the link exists') ||
    isConstraintError(error, 'UNIQUE constraint failed: decision_log_links.')
  );
}

const VISIBLE_COLUMNS = COLUMNS.split(', ')
  .map((column) => `d.${column}`)
  .join(', ');

/**
 * The entries of `d` a caller may read: its project's current account must be the row's (a row whose project moved
 * accounts is nobody's until a migration says otherwise: fail closed), and the row must pass `visibilitySqlOf`.
 */
const PROJECT_JOIN = 'JOIN projects p ON p.slug = d.project_slug AND p.account_id = d.account_id';

interface WhereClause {
  readonly terms: string[];
  readonly binds: (string | number)[];
  /** Binds one more value and returns its placeholder. */
  readonly bind: (value: string | number) => string;
}

/** Visibility and every filter of a read as one WHERE, so a page and its count can never disagree. */
function whereOf(filter: DecisionLogPageFilter): WhereClause {
  const visibility = visibilitySqlOf(filter.viewer, 1);
  const terms = [visibility.sql];
  const binds: (string | number)[] = [...visibility.binds];
  const bind = (value: string | number): string => {
    binds.push(value);
    return `?${String(binds.length)}`;
  };
  if (filter.project !== null) {
    terms.push(`d.project_slug = ${bind(filter.project)}`);
  }
  if (filter.epic === 'none') {
    terms.push('d.epic_number IS NULL');
  } else if (filter.epic !== null) {
    terms.push(`d.epic_number = ${bind(filter.epic)}`);
  }
  if (filter.item !== null) {
    terms.push(`d.item_number = ${bind(filter.item)}`);
  }
  if (filter.kind === 'none') {
    terms.push('d.kind IS NULL');
  } else if (filter.kind !== null) {
    terms.push(`d.kind = ${bind(filter.kind)}`);
  }
  if (filter.match !== null) {
    terms.push(
      `d.id IN (SELECT rowid FROM decision_log_fts WHERE decision_log_fts MATCH ${bind(filter.match)})`,
    );
  }
  if (filter.after !== null) {
    const at = bind(filter.after.decidedAt);
    terms.push(`(d.decided_at < ${at} OR (d.decided_at = ${at} AND d.id < ${bind(filter.after.id)}))`);
  }
  if (filter.before !== null) {
    const at = bind(filter.before.decidedAt);
    terms.push(`(d.decided_at > ${at} OR (d.decided_at = ${at} AND d.id > ${bind(filter.before.id)}))`);
  }
  return { terms, binds, bind };
}
const VISIBLE_FROM = `decision_log d ${PROJECT_JOIN}`;
/**
 * The read API's columns: the entry, its project's name, its newest edit marker (0069's unique index serves it) and the
 * owner message of the chat card that made the decision (0082's).
 */
const VISIBLE_SELECT =
  `${VISIBLE_COLUMNS}, p.display_name AS project_name, ` +
  '(SELECT MAX(e.edited_at) FROM decision_log_edits e WHERE e.decision_id = d.id) AS edited_after, ' +
  `${chatMessageOfDecisionSql('d.owner_decision_id')} AS chat_message_id`;

/** Why an append wrote nothing: the comment is in the log already, or its revision was decided first by another. */
export type DecisionLogDuplicate = 'duplicate' | 'duplicate-revision';

/**
 * Markers kept per entry (#1445 SECURITY): anyone who can write to the repository can edit the owner's comment, and
 * markers are never deleted, so edits past this many add no row: the newest marker moves to the later edit instead
 * (#1476), so «изменено» always names the latest one. 0070's update trigger holds the same number.
 */
export const DECISION_LOG_EDIT_MARKERS_MAX = 50;

/** 0069's `decision_log_edits_no_replace` message: the marker for this edit is already there. */
const DECISION_LOG_EDIT_EXISTS = 'decision_log_edits is append-only: the marker exists';

/**
 * Which of 0068's uniqueness rules refused a batch (its no-replace triggers, which fire before the UNIQUE indexes),
 * or `null` for any other failure. A tracker entry's
 * `owner_decision_id` counts as `duplicate`: that decision is in the log already.
 */
export function decisionLogDuplicateOf(error: unknown): DecisionLogDuplicate | null {
  if (
    isConstraintError(
      error,
      'UNIQUE constraint failed: decision_log.project_slug, decision_log.comment_id',
    ) ||
    isConstraintError(error, 'UNIQUE constraint failed: decision_log.owner_decision_id') ||
    isConstraintError(error, 'decision_log already holds this comment') ||
    isConstraintError(error, 'decision_log already holds this owner decision')
  ) {
    return 'duplicate';
  }
  if (
    isConstraintError(
      error,
      'UNIQUE constraint failed: decision_log.project_slug, decision_log.item_number, decision_log.revision',
    ) ||
    isConstraintError(error, 'decision_log already holds a decision on this revision')
  ) {
    return 'duplicate-revision';
  }
  return null;
}

// An ISO 8601 date-time that names its offset: `Z` or `±HH:MM`. Without one `Date.parse` reads local time.
const ZONED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

/**
 * `decided_at` as every row stores it: one fixed-width UTC instant with milliseconds (`YYYY-MM-DDTHH:MM:SS.mmmZ`,
 * 0069's insert trigger). GitHub sends `…:SSZ` and the console's clock `…:SS.mmmZ`; compared as text, `10:00:00Z`
 * sorts after `10:00:00.500Z`, so mixed rows would list out of order. Anything that is not an instant with a time zone
 * is a writer bug: thrown, never read as the Worker's local time.
 */
export function decidedAtOf(instant: string): string {
  const ms = ZONED_INSTANT.test(instant) ? Date.parse(instant) : Number.NaN;
  if (!Number.isFinite(ms)) {
    throw new Error('decision log entry has no valid decided_at');
  }
  return new Date(ms).toISOString();
}

/** A GitHub entry waiting for its epic lookup. */
export interface UncheckedEpic {
  readonly id: number;
  readonly projectSlug: string;
  readonly repo: string;
  readonly itemNumber: number;
}

/** A console-tracker decision with no log entry yet (written before 0068), with what its entry needs. */
export interface UnloggedTrackerDecision {
  readonly id: number;
  readonly accountId: string;
  readonly projectSlug: string;
  readonly keyPrefix: string | null;
  readonly itemNumber: number;
  readonly itemTitle: string;
  readonly parentNumber: number | null;
  readonly command: AnswerCommand;
  readonly text: string;
  readonly questions: readonly DecidedQuestion[] | null;
  readonly revision: string | null;
  readonly decidedAt: string;
  readonly via: 'web' | 'push';
  /** The row's category, else the answered ask's (the order `trackerCategoriesOf` reads them in). */
  readonly askCategory: OwnerCategory | null;
  readonly labels: readonly string[];
}

interface UnloggedRow {
  id: number;
  account_id: string;
  project_slug: string;
  key_prefix: string | null;
  item_number: number;
  item_title: string;
  parent_number: number | null;
  command: AnswerCommand;
  text: string;
  questions: string | null;
  revision: string | null;
  decided_at: string;
  via: 'web' | 'push';
  ask_category: OwnerCategory | null;
  labels: string;
}

/**
 * The decision log (#1327, migration 0068): append-only, never trimmed; triggers refuse every UPDATE and DELETE but
 * the epic's one-time fill. The only writer of `decision_log`, and of the `import_map` row a GitHub entry is mapped
 * by (ADR 0006 "Amendment (#1327)"). It derives the search text from the entry itself, so no caller can store one
 * that disagrees with the query side. Nothing reads the log to authorise anything.
 */
export class DecisionLogRepo {
  constructor(private readonly db: D1Database) {}

  /**
   * The entry and, for a GitHub one, its `import_map` row (`comment` → `decision_log`; an identical row is skipped
   * by 0015's trigger, so #437's tracker import finds the comment already taken), for the caller's batch. A tracker
   * entry named by `newestOfItem` must share its batch with the `owner_decisions` insert.
   */
  appendStatements(entry: DecisionLogEntry, recordedAt: string): D1PreparedStatement[] {
    const { origin } = entry;
    // `?28` is bound in every case (NULL for a GitHub entry): D1 refuses a value no placeholder takes.
    const ownerDecision =
      origin.source === 'tracker' && !('id' in origin.ownerDecision)
        ? '(SELECT MAX(id) FROM owner_decisions WHERE item_id = ?28)'
        : '?28';
    const ownerDecisionRef =
      origin.source !== 'tracker'
        ? null
        : 'id' in origin.ownerDecision
          ? origin.ownerDecision.id
          : origin.ownerDecision.newestOfItem;
    const statements = [
      this.db
        .prepare(
          `INSERT INTO decision_log (account_id, project_slug, source, owner_decision_id, comment_id, comment_url,
             item_number, item_key, item_title, item_url, epic_number, epic_checked_at, form, command, owner_said, text,
             text_truncated, questions, revision, categories, kind, decided_by_kind, decided_by, decided_by_user_id,
             decided_at, via, channel, search_text, recorded_at)
           VALUES (?1, ?2, ?3, ${ownerDecision}, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18,
             ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?29)`,
        )
        .bind(
          entry.accountId,
          entry.projectSlug,
          origin.source,
          origin.source === 'github' ? origin.commentId : null,
          origin.source === 'github' ? origin.commentUrl : null,
          entry.item.number,
          entry.item.key,
          entry.item.title,
          entry.item.url,
          entry.epicNumber,
          // The tracker reads its parent in the writer's request, so its answer is final; a GitHub entry's epic is
          // looked up once by the backfill unless the writer knew it.
          entry.epicNumber !== null || origin.source === 'tracker' ? recordedAt : null,
          entry.form,
          entry.command,
          entry.ownerSaid,
          entry.text,
          entry.textTruncated ? 1 : 0,
          entry.questions === null ? null : storedQuestionsOf(entry.questions),
          entry.revision,
          JSON.stringify(entry.categories),
          entry.kind,
          entry.decidedBy.kind,
          entry.decidedBy.login,
          entry.decidedBy.userId,
          decidedAtOf(entry.decidedAt),
          entry.via,
          entry.channel,
          decisionSearchTextOf(entry),
          ownerDecisionRef,
          recordedAt,
        ),
    ];
    if (origin.source === 'github') {
      statements.push(
        this.db
          .prepare(
            `INSERT INTO import_map (project_slug, source_kind, source_id, target_table, target_id)
             SELECT ?1, 'comment', ?2, 'decision_log', CAST(id AS TEXT) FROM decision_log
             WHERE project_slug = ?1 AND comment_id = ?3`,
          )
          .bind(entry.projectSlug, String(origin.commentId), origin.commentId),
      );
    }
    return statements;
  }

  /**
   * Appends a GitHub entry on its own: `appended`, or which UNIQUE index made it a duplicate (nothing written). Any
   * other failure is thrown.
   */
  async append(entry: DecisionLogEntry, recordedAt: string): Promise<'appended' | DecisionLogDuplicate> {
    try {
      await this.db.batch(this.appendStatements(entry, recordedAt));
      return 'appended';
    } catch (error: unknown) {
      const duplicate = decisionLogDuplicateOf(error);
      if (duplicate === null) {
        throw error;
      }
      return duplicate;
    }
  }

  async find(id: number): Promise<DecisionLogRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM decision_log WHERE id = ?1`)
      .bind(id)
      .first<DecisionLogRow>();
    return row === null ? null : toRecord(row);
  }

  async findByComment(slug: string, commentId: number): Promise<DecisionLogRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM decision_log WHERE project_slug = ?1 AND comment_id = ?2`)
      .bind(slug, commentId)
      .first<DecisionLogRow>();
    return row === null ? null : toRecord(row);
  }

  async findByOwnerDecision(ownerDecisionId: number): Promise<DecisionLogRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM decision_log WHERE owner_decision_id = ?1`)
      .bind(ownerDecisionId)
      .first<DecisionLogRow>();
    return row === null ? null : toRecord(row);
  }

  /**
   * One page of the entries the caller may see, newest first (`decided_at DESC, id DESC`), strictly after `after`, at
   * most `limit + 1` rows so the caller knows whether a next page exists. Visibility and every filter are terms of the
   * one WHERE before LIMIT, so a hidden row can neither appear nor shift a page.
   */
  async page(filter: DecisionLogPageFilter): Promise<VisibleDecisionLogRecord[]> {
    const where = whereOf(filter);
    const limit = where.bind(filter.limit + 1);
    // `before` reads upwards from its position (the nearest newer entries), then lists them newest first like any page.
    const newer = filter.before !== null;
    const order = newer ? 'ASC' : 'DESC';
    const { results } = await this.db
      .prepare(
        `SELECT ${VISIBLE_SELECT} FROM ${VISIBLE_FROM}
         WHERE ${where.terms.join(' AND ')}
         ORDER BY d.decided_at ${order}, d.id ${order} LIMIT ${limit}`,
      )
      .bind(...where.binds)
      .all<VisibleRow>();
    if (!newer) {
      return results.map(toVisibleRecord);
    }
    // The extra row (the one past `limit`) stays last, so the caller's "is there more" check reads the same way.
    const page = results.slice(0, filter.limit).reverse();
    return [...page, ...results.slice(filter.limit)].map(toVisibleRecord);
  }

  /**
   * How many entries the caller sees that are newer than `entry`, unfiltered, counted up to `cap` only (a focused
   * read needs to know whether the first page of `cap` entries holds it, nothing more).
   */
  async newerCount(
    viewer: DecisionViewerScope,
    entry: { readonly id: number; readonly decidedAt: string },
    cap: number,
  ): Promise<number> {
    const where = whereOf({
      viewer,
      project: null,
      epic: null,
      item: null,
      kind: null,
      match: null,
      after: null,
      before: entry,
      limit: cap,
    });
    const limit = where.bind(cap);
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${VISIBLE_FROM} WHERE ${where.terms.join(' AND ')} LIMIT ${limit})`,
      )
      .bind(...where.binds)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /** How many entries `filter` matches for the caller across every page (`after` and `limit` are ignored). */
  async count(filter: DecisionLogPageFilter): Promise<number> {
    const where = whereOf({ ...filter, after: null, before: null });
    const row = await this.db
      .prepare(`SELECT COUNT(*) AS n FROM ${VISIBLE_FROM} WHERE ${where.terms.join(' AND ')}`)
      .bind(...where.binds)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /**
   * The epic filter's choices (#1445): the distinct epics of the entries the caller sees (of `project` alone when
   * given), project then number, at most `limit`. The name comes from the console tracker's item, else from the
   * newest log entry about the epic itself, of the project's own account, that the caller also sees, so a hidden entry
   * never lends its title.
   */
  async epicsOf(
    viewer: DecisionViewerScope,
    project: string | null,
    limit: number,
  ): Promise<DecisionLogEpicRecord[]> {
    const where = whereOf({
      viewer,
      project,
      epic: null,
      item: null,
      kind: null,
      match: null,
      after: null,
      before: null,
      limit,
    });
    const own = visibilitySqlOf(viewer, where.binds.length + 1, 'x');
    const binds = [...where.binds, ...own.binds, limit];
    const { results } = await this.db
      .prepare(
        `SELECT e.project_slug, e.epic_number,
           CASE WHEN i.number IS NOT NULL AND p.key_prefix IS NOT NULL THEN p.key_prefix || '-' || i.number
             ELSE (SELECT x.item_key FROM decision_log x WHERE x.project_slug = e.project_slug
               AND x.item_number = e.epic_number AND x.account_id = p.account_id AND ${own.sql} ORDER BY x.id DESC LIMIT 1) END AS epic_key,
           COALESCE(i.title, (SELECT NULLIF(x.item_title, '') FROM decision_log x WHERE x.project_slug = e.project_slug
               AND x.item_number = e.epic_number AND x.account_id = p.account_id AND ${own.sql} ORDER BY x.id DESC LIMIT 1)) AS epic_title
         FROM (SELECT DISTINCT d.project_slug, d.epic_number FROM ${VISIBLE_FROM}
               WHERE ${where.terms.join(' AND ')} AND d.epic_number IS NOT NULL) e
         JOIN projects p ON p.slug = e.project_slug
         LEFT JOIN items i ON i.project_slug = e.project_slug AND i.number = e.epic_number
         ORDER BY e.project_slug, e.epic_number LIMIT ?${String(binds.length)}`,
      )
      .bind(...binds)
      .all<{
        project_slug: string;
        epic_number: number;
        epic_key: string | null;
        epic_title: string | null;
      }>();
    return results.map((row) => ({
      projectSlug: row.project_slug,
      number: row.epic_number,
      key: row.epic_key,
      title: row.epic_title,
    }));
  }

  /** The entry `id` if the caller may see it; a hidden entry and a missing one are the same `null`. */
  async findVisible(id: number, viewer: DecisionViewerScope): Promise<VisibleDecisionLogRecord | null> {
    const visibility = visibilitySqlOf(viewer, 2);
    const row = await this.db
      .prepare(`SELECT ${VISIBLE_SELECT} FROM ${VISIBLE_FROM} WHERE d.id = ?1 AND ${visibility.sql}`)
      .bind(id, ...visibility.binds)
      .first<VisibleRow>();
    return row === null ? null : toVisibleRecord(row);
  }

  /**
   * The «Заменено» links of `ids`, each naming the other entry only when the caller may see it, oldest linked entry
   * first. An entry replaced by a later one the caller may not see gets one `superseded-by-hidden` ref instead, with
   * nothing of the hidden entry (#1327 UX TD4); a hidden earlier entry is simply absent.
   */
  async linksOf(ids: readonly number[], viewer: DecisionViewerScope): Promise<DecisionLogLinkRef[]> {
    if (ids.length === 0) {
      return [];
    }
    const visibility = visibilitySqlOf(viewer, 2);
    const { results } = await this.db
      .prepare(
        `SELECT l.decision_id AS id, 'superseded-by' AS direction, d.id AS ref_id, d.decided_at AS ref_at, d.owner_said AS ref_said
         FROM decision_log_links l JOIN decision_log d ON d.id = l.superseded_by ${PROJECT_JOIN}
         WHERE l.decision_id IN (SELECT value FROM json_each(?1)) AND ${visibility.sql}
         UNION ALL
         SELECT l.superseded_by AS id, 'supersedes' AS direction, d.id AS ref_id, d.decided_at AS ref_at, d.owner_said AS ref_said
         FROM decision_log_links l JOIN decision_log d ON d.id = l.decision_id ${PROJECT_JOIN}
         WHERE l.superseded_by IN (SELECT value FROM json_each(?1)) AND ${visibility.sql}
         UNION ALL
         SELECT DISTINCT l.decision_id AS id, 'superseded-by-hidden' AS direction, NULL AS ref_id, NULL AS ref_at, NULL AS ref_said
         FROM decision_log_links l
         WHERE l.decision_id IN (SELECT value FROM json_each(?1))
           AND NOT EXISTS (
             SELECT 1 FROM decision_log d ${PROJECT_JOIN} WHERE d.id = l.superseded_by AND ${visibility.sql}
           )
         ORDER BY ref_at, ref_id`,
      )
      .bind(JSON.stringify(ids), ...visibility.binds)
      .all<
        | {
            id: number;
            direction: 'superseded-by' | 'supersedes';
            ref_id: number;
            ref_at: string;
            ref_said: string;
          }
        | { id: number; direction: 'superseded-by-hidden'; ref_id: null; ref_at: null; ref_said: null }
      >();
    return results.map((row): DecisionLogLinkRef =>
      row.direction === 'superseded-by-hidden'
        ? { id: row.id, direction: row.direction }
        : {
            id: row.id,
            direction: row.direction,
            ref: { id: row.ref_id, decidedAt: row.ref_at, ownerSaid: row.ref_said },
          },
    );
  }

  /** The link stored under a caller-scoped idempotency key, if any. */
  async linkByKey(idempotencyKey: string): Promise<DecisionLogLinkRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${LINK_COLUMNS} FROM decision_log_links WHERE idempotency_key = ?1`)
      .bind(idempotencyKey)
      .first<LinkRow>();
    return row === null ? null : toLinkRecord(row);
  }

  /** The link that replaces entry `decisionId` (the first, should a row from before slice 5 hold two), if any. */
  async replacementOf(decisionId: number): Promise<DecisionLogLinkRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${LINK_COLUMNS} FROM decision_log_links WHERE decision_id = ?1 ORDER BY id LIMIT 1`)
      .bind(decisionId)
      .first<LinkRow>();
    return row === null ? null : toLinkRecord(row);
  }

  /**
   * Stores a «Заменено» link with its audit row in one batch, never touching either entry (#1327 AC6). The insert is
   * conditional on the entry having no replacement yet, judged in the statement itself, so of two marks racing on one
   * entry only one lands; a duplicate pair or key is refused by 0068's triggers and read from their messages.
   */
  async supersede(link: NewDecisionLogLink, audit: NewAuditEvent): Promise<DecisionLogLinkOutcome> {
    try {
      const [write] = await this.db.batch<LinkRow>([
        ...auditedWrite(
          this.db,
          this.db
            .prepare(
              `INSERT INTO decision_log_links
                 (account_id, decision_id, superseded_by, reason, linked_by, linked_at, idempotency_key)
               SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
               WHERE NOT EXISTS (SELECT 1 FROM decision_log_links WHERE decision_id = ?2)
               RETURNING ${LINK_COLUMNS}`,
            )
            .bind(
              link.accountId,
              link.decisionId,
              link.supersededBy,
              link.reason,
              link.linkedBy,
              link.linkedAt,
              link.idempotencyKey,
            ),
          audit,
        ),
      ]);
      const row = write?.results[0];
      return row === undefined ? { kind: 'already-superseded' } : { kind: 'linked', link: toLinkRecord(row) };
    } catch (error: unknown) {
      if (decisionLogLinkDuplicateOf(error)) {
        return { kind: 'exists' };
      }
      throw error;
    }
  }

  /**
   * Marks the GitHub entry of comment `commentId` as edited at `editedAt` (#1445, 0069's `decision_log_edits`): one
   * marker row per edit GitHub reports, the entry itself untouched. An entry already at the cap gets no more rows; its
   * newest marker moves to a later edit (#1476). `false` when the comment is not in the log (or not as a GitHub entry),
   * or this edit is marked already or, at the cap, is not the newest; nothing is written then.
   */
  async markEdited(slug: string, commentId: number, editedAt: string, recordedAt: string): Promise<boolean> {
    const at = decidedAtOf(editedAt);
    try {
      const results = await this.db.batch([
        this.db
          .prepare(
            `INSERT INTO decision_log_edits (decision_id, edited_at, recorded_at)
             SELECT d.id, ?3, ?4 FROM decision_log d
             WHERE d.project_slug = ?1 AND d.comment_id = ?2 AND d.source = 'github'
               AND NOT EXISTS (SELECT 1 FROM decision_log_edits e WHERE e.decision_id = d.id AND e.edited_at = ?3)
               AND (SELECT COUNT(*) FROM decision_log_edits e WHERE e.decision_id = d.id) < ?5`,
          )
          .bind(slug, commentId, at, recordedAt, DECISION_LOG_EDIT_MARKERS_MAX),
        // After an insert this finds nothing older than `at` to move, so one edit is never counted twice.
        this.db
          .prepare(
            `UPDATE decision_log_edits SET edited_at = ?3, recorded_at = ?4
             WHERE id = (SELECT e.id FROM decision_log_edits e JOIN decision_log d ON d.id = e.decision_id
                         WHERE d.project_slug = ?1 AND d.comment_id = ?2 ORDER BY e.edited_at DESC LIMIT 1)
               AND edited_at < ?3
               AND (SELECT COUNT(*) FROM decision_log_edits n WHERE n.decision_id = decision_log_edits.decision_id) >= ?5`,
          )
          .bind(slug, commentId, at, recordedAt, DECISION_LOG_EDIT_MARKERS_MAX),
      ]);
      return results.some((result) => result.meta.changes === 1);
    } catch (error: unknown) {
      // Two deliveries of one edit raced past the NOT EXISTS: the other one marked it.
      if (
        isConstraintError(error, DECISION_LOG_EDIT_EXISTS) ||
        isConstraintError(error, 'UNIQUE constraint failed: decision_log_edits.')
      ) {
        return false;
      }
      throw error;
    }
  }

  /**
   * GitHub entries whose epic was never looked up, oldest first, with their project's repository (#1327 S4: the
   * Cron's backfill reads each item's parent once).
   */
  async uncheckedEpics(limit: number): Promise<UncheckedEpic[]> {
    const { results } = await this.db
      .prepare(
        `SELECT d.id, d.project_slug, p.repo, d.item_number FROM decision_log d JOIN projects p ON p.slug = d.project_slug
         WHERE d.source = 'github' AND d.epic_checked_at IS NULL ORDER BY d.id LIMIT ?1`,
      )
      .bind(limit)
      .all<{ id: number; project_slug: string; repo: string; item_number: number }>();
    return results.map((row) => ({
      id: row.id,
      projectSlug: row.project_slug,
      repo: row.repo,
      itemNumber: row.item_number,
    }));
  }

  /** Sets an entry's epic once (0068's one permitted UPDATE); `null`: the item has no parent. `false`: already set. */
  async setEpic(id: number, epicNumber: number | null, checkedAt: string): Promise<boolean> {
    const result = await this.db
      .prepare(
        'UPDATE decision_log SET epic_number = ?2, epic_checked_at = ?3 WHERE id = ?1 AND epic_checked_at IS NULL',
      )
      .bind(id, epicNumber, checkedAt)
      .run();
    return result.meta.changes === 1;
  }

  /**
   * Console-tracker decisions with no entry, oldest first, after decision `afterId`, at most `limit` (the Cron's
   * backfill of rows written before 0068; `afterId` lets it read past rows that keep failing, #1445). Imported ones
   * are #437's (ADR 0006 "Amendment (#1327)"): they never get an entry here.
   */
  async unloggedTrackerDecisions(limit: number, afterId = 0): Promise<UnloggedTrackerDecision[]> {
    const { results } = await this.db
      .prepare(
        `SELECT d.id, p.account_id, d.project_slug, p.key_prefix, i.number AS item_number, i.title AS item_title,
           (SELECT t.number FROM item_links l JOIN items t ON t.id = l.target_id
             WHERE l.item_id = i.id AND l.kind = 'parent') AS parent_number,
           d.command, d.text, d.questions, d.revision, d.decided_at, d.via,
           COALESCE(d.category, (SELECT a.category FROM asks a WHERE a.answered_by_decision_id = d.id)) AS ask_category,
           (SELECT json_group_array(name) FROM item_labels WHERE item_id = i.id) AS labels
         FROM owner_decisions d
         JOIN items i ON i.id = d.item_id
         JOIN projects p ON p.slug = d.project_slug
         WHERE d.via IN ('web', 'push') AND d.command <> 'resume'
           AND NOT EXISTS (SELECT 1 FROM decision_log l WHERE l.owner_decision_id = d.id)
           AND d.id > ?2
         ORDER BY d.id LIMIT ?1`,
      )
      .bind(limit, afterId)
      .all<UnloggedRow>();
    return results.map((row) => ({
      id: row.id,
      accountId: row.account_id,
      projectSlug: row.project_slug,
      keyPrefix: row.key_prefix,
      itemNumber: row.item_number,
      itemTitle: row.item_title,
      parentNumber: row.parent_number,
      command: row.command,
      text: row.text,
      questions: questionsOf(row.questions),
      revision: row.revision,
      decidedAt: row.decided_at,
      via: row.via,
      askCategory: row.ask_category,
      labels: stringsOf(row.labels),
    }));
  }
}
