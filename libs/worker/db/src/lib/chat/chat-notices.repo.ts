import {
  CHAT_NOTICE_GROUP_MINUTES,
  CHAT_NOTICE_LIST_MAX,
  CHAT_NOTICES_PER_HOUR,
  CHAT_NOTICES_PER_PAGE,
  isChatNoticeMode,
  type ChatNoticeEndReason,
  type ChatNoticeKind,
  type ChatNoticeMode,
  type ChatNoticePauser,
  type OrchestrationWaitReason,
  type UnknownChatNoticeDto,
} from '@shared/contracts';
import { newUlid } from '@worker/core';
import { auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';
import { accountNotStoppedSql } from '../team-config/claim-admission';

/**
 * The team's own lines in the PM chat (#1553 slice 5a, ADR 0011 "As built (slice 5a)", migration 0089): the only
 * reader and writer of `chat_notices` and of `projects.chat_notices`. Every notice is one statement that rides at the
 * end of its event's own batch and is judged on the event's own row (an EXISTS on `team_state` or the ask), never on
 * `changes()`, so it changes no host statement's outcome (S1). It can never raise there either (S2): account and
 * project come from `projects` inside the statement (S5), and its WHERE restates every CHECK of 0089 and the
 * `never_replaced` trigger's test, so a notice that would not fit, a muted project, a capped hour or an unknown
 * project is simply not written. There is no DELETE: a notice goes only with its account (S12).
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** 0089's CHECKs on the candidate row `n`, so the INSERT selects nothing rather than failing its host batch. */
const FITS_SQL = `length(n.id) = 26 AND n.id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'
  AND length(n.group_key) BETWEEN 1 AND 128 AND n.group_key NOT GLOB '*[^A-Za-z0-9:_.-]*'
  AND n.payload IS NOT NULL AND json_valid(n.payload) AND json_type(n.payload) = 'object'
  AND length(CAST(n.payload AS BLOB)) <= 4096
  AND strftime('%Y-%m-%dT%H:%M:%S', n.at) IS substr(n.at, 1, 19) AND substr(n.at, -1) = 'Z'
  AND EXISTS (SELECT 1 FROM chat_notice_kinds k WHERE k.kind = n.kind)
  AND NOT EXISTS (SELECT 1 FROM chat_notices c
    WHERE c.id = n.id OR (c.project_slug = n.project_slug AND c.group_key = n.group_key))`;

/** The item numbers of `itemsSql` (one `item` column), ascending, at most `CHAT_NOTICE_LIST_MAX`, as a JSON array. */
const itemListSql = (itemsSql: string): string =>
  `json((SELECT json_group_array(item) FROM (SELECT item FROM (${itemsSql}) ORDER BY item LIMIT ${String(CHAT_NOTICE_LIST_MAX)})))`;
const itemCountSql = (itemsSql: string): string => `(SELECT count(*) FROM (${itemsSql}))`;

interface InsertParts {
  readonly kind: ChatNoticeKind;
  readonly slug: string;
  readonly at: string;
  readonly groupKey: string;
  /** Reads `p` (the project) and `t` (its `team_state`, LEFT JOINed) and placeholders from ?5. */
  readonly payloadSql: string;
  /** The event's own row, on the same terms; `1` for none. */
  readonly conditionSql: string;
  readonly extra: readonly (string | number | null)[];
  /** The project slug as SQL, `?2` unless the caller names it through another row (a job's). */
  readonly slugSql?: string;
  /** The group key as SQL, `?4` unless it is read from the event's own row. */
  readonly groupKeySql?: string;
}

export interface RunEndedNotice {
  readonly slug: string;
  readonly runId: string;
  readonly reason: ChatNoticeEndReason;
  /** The instant `endStatements` stamped as `orchestrate_last_ended_at`. */
  readonly at: string;
}

export interface RunWaitingNotice {
  readonly slug: string;
  readonly runId: string;
  /** The run's newest step: one notice per wait (correction 1), a repeated wake of it writes nothing. */
  readonly step: number;
  readonly reason: OrchestrationWaitReason;
  readonly at: string;
}

export interface TeamPausedNotice {
  /** The pause's own instant, as the host wrote it into `team_state.paused_at`. */
  readonly at: string;
  readonly pausedBy: ChatNoticePauser;
  /** The job whose outcome paused the team; `null` when none is known. */
  readonly jobId: string | null;
  /** The project; without it, the job's. */
  readonly slug?: string;
}

export interface QuestionOpenedNotice {
  readonly slug: string;
  /** The item the ask was written on, in the same batch, just before these statements. */
  readonly itemId: number;
  readonly at: string;
}

export interface ChatNoticeStatus {
  readonly mode: ChatNoticeMode;
  readonly latestNoticeId: string | null;
  readonly latestNoticeChangedAt: string | null;
}

export interface ChatNoticeWindow {
  /** Newer than this id, oldest first. */
  readonly after?: string;
  /** Older than this id. */
  readonly before?: string;
  /** No older than this id (the page's oldest message); `null` from the start of the thread. */
  readonly from?: string | null;
  /** No newer than this id (a full tail page's newest message). */
  readonly through?: string | null;
}

interface NoticeRow {
  id: string;
  kind: string;
  payload: string;
  created_at: string;
  updated_at: string;
}

const NOTICE_COLUMNS = 'id, kind, payload, created_at, updated_at';
/**
 * Above every ULID: an open bound is this constant rather than `?n IS NULL OR …`, which the planner cannot turn into a
 * range of `chat_notices_thread`, so a page would read every older notice of the project.
 */
const ID_CEILING = '~';

function dtoOf(row: NoticeRow): UnknownChatNoticeDto | null {
  // 0089 CHECKs a JSON object, so a parse never fails on a stored row.
  const payload: unknown = JSON.parse(row.payload);
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return null;
  }
  return {
    id: row.id,
    kind: row.kind,
    payload: payload as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class ChatNoticesRepo {
  constructor(private readonly db: D1Database) {}

  private insertStatement(parts: InsertParts): D1PreparedStatement {
    const slugSql = parts.slugSql ?? '?2';
    return this.db
      .prepare(
        `INSERT INTO chat_notices (id, account_id, project_slug, kind, group_key, payload, created_at, updated_at)
         SELECT n.id, n.account_id, n.project_slug, n.kind, n.group_key, n.payload, n.at, n.at FROM (
           SELECT ?1 AS id, p.account_id AS account_id, p.slug AS project_slug, ?3 AS kind,
             ${parts.groupKeySql ?? '?4'} AS group_key,
             ${parts.payloadSql} AS payload, ?${String(5 + parts.extra.length)} AS at
           FROM projects p LEFT JOIN team_state t ON t.project_slug = p.slug
           WHERE p.slug = ${slugSql} AND p.chat_notices <> 'off' AND (${parts.conditionSql})
         ) n
         WHERE ${FITS_SQL}`,
      )
      .bind(newUlid(Date.parse(parts.at)), parts.slug, parts.kind, parts.groupKey, ...parts.extra, parts.at);
  }

  /**
   * `run.ended`, after `OrchestrationRepo.endStatements` in the wake's own batch: only when that batch ended this run
   * at this instant with this reason, read from the columns it wrote. The items are the run's finished tasks, taken in
   * the same statement (correction 2). A Stop of the owner's writes none: its caller never asks, since only the owner's
   * graceful stop ends a run `stopped` (S13); a run that ends while its account is stopped writes none either.
   */
  runEndedStatement(notice: RunEndedNotice): D1PreparedStatement {
    // ?5 run, ?6 reason; ?2 the slug.
    const tasks = `SELECT DISTINCT json_extract(j.payload, '$.items[0]') AS item FROM jobs j
      WHERE j.project_slug = ?2 AND json_extract(j.payload, '$.run') = ?5 AND j.kind = 'task' AND j.state = 'finished'
        AND json_type(j.payload, '$.items[0]') = 'integer' AND json_extract(j.payload, '$.items[0]') > 0`;
    return this.insertStatement({
      kind: 'run.ended',
      slug: notice.slug,
      at: notice.at,
      groupKey: `run-ended:${notice.runId}`,
      payloadSql: `json_object('run', ?5, 'reason', ?6, 'steps', t.orchestrate_last_steps,
        'items', ${itemListSql(tasks)}, 'itemCount', ${itemCountSql(tasks)})`,
      conditionSql: `t.orchestrate_last_run_id = ?5 AND t.orchestrate_last_ended_at = ?7
        AND t.orchestrate_last_reason = ?6 AND t.orchestrate_run_id IS NULL AND ${accountNotStoppedSql('p.account_id')}`,
      extra: [notice.runId, notice.reason],
    });
  }

  /**
   * `run.waiting`, its own statement after the wake judged `wait-owner` (S3): only while the run still holds the lock
   * at that step, unpaused, not stopping, its account not stopped. The items are those with an open question, for an
   * owner or a blocked wait.
   */
  runWaitingStatement(notice: RunWaitingNotice): D1PreparedStatement {
    const asksItems = notice.reason === 'owner' || notice.reason === 'item-not-workable' ? 1 : 0;
    // ?5 run, ?6 step, ?7 reason, ?8 whether items are listed; ?2 the slug.
    const items = `SELECT i.number AS item FROM items i
      WHERE ?8 = 1 AND i.project_slug = ?2 AND i.closed_at IS NULL AND EXISTS (SELECT 1 FROM asks a
        WHERE a.item_id = i.id AND a.answered_by_decision_id IS NULL AND a.withdrawn_at IS NULL)`;
    return this.insertStatement({
      kind: 'run.waiting',
      slug: notice.slug,
      at: notice.at,
      groupKey: `run-waiting:${notice.runId}:${String(notice.step)}`,
      payloadSql: `json_object('run', ?5, 'step', CAST(?6 AS INTEGER), 'reason', ?7,
        'items', ${itemListSql(items)}, 'itemCount', ${itemCountSql(items)})`,
      conditionSql: `t.orchestrate_run_id = ?5 AND t.orchestrate_steps = ?6 AND t.paused_at IS NULL
        AND t.orchestrate_stopping_at IS NULL AND ${accountNotStoppedSql('p.account_id')}`,
      extra: [notice.runId, notice.step, notice.reason, asksItems],
    });
  }

  /** Writes `run.waiting` on its own; `false` when nothing was written (a repeated wake, a moved run, `off`). */
  async recordRunWaiting(notice: RunWaitingNotice): Promise<boolean> {
    const result = await this.runWaitingStatement(notice).run();
    return (result.meta.changes ?? 0) === 1;
  }

  /**
   * `team.paused`, last in the batch that paused the team (`recordOutcome`, the budget stop of `finish` and
   * `reportStopped`): only when `team_state` holds a pause by this pauser at this very instant. The owner's own
   * pause has no caller here (S13).
   */
  teamPausedStatement(notice: TeamPausedNotice): D1PreparedStatement {
    // ?5 pauser, ?6 job; ?2 the slug, or the job's project.
    return this.insertStatement({
      kind: 'team.paused',
      slug: notice.slug ?? '',
      at: notice.at,
      groupKey: `team-paused:${notice.at}`,
      payloadSql: `json_object('pausedBy', ?5, 'pausedAt', ?7, 'job', ?6)`,
      conditionSql: `t.paused_at = ?7 AND t.paused_by = ?5`,
      extra: [notice.pausedBy, notice.jobId],
      slugSql: `COALESCE(NULLIF(?2, ''), (SELECT project_slug FROM jobs WHERE id = ?6))`,
    });
  }

  /**
   * `question.opened`, the two last statements of the ask's batch (correction 3): the newest group of the window
   * (`CHAT_NOTICE_GROUP_MINUTES` from its first question) takes the ask — its event while it lists fewer than
   * `CHAT_NOTICE_LIST_MAX`, its count always — else a new group starts under `CHAT_NOTICES_PER_HOUR`. Both judge the
   * same open group, so exactly one of them writes; neither while a run is on (its wait tells the questions), on
   * `off`, or on a stopped account.
   */
  questionOpenedStatements(notice: QuestionOpenedNotice): readonly D1PreparedStatement[] {
    const since = new Date(Date.parse(notice.at) - CHAT_NOTICE_GROUP_MINUTES * MINUTE_MS).toISOString();
    const hourAgo = new Date(Date.parse(notice.at) - HOUR_MS).toISOString();
    // ?1 slug, ?2 at, ?3 window start, ?4 item id. The ask is the item's newest, written just before.
    const event = `(SELECT json_object('at', ?2, 'item', i.number, 'ask', a.id, 'category', a.category)
      FROM asks a JOIN items i ON i.id = a.item_id WHERE a.item_id = ?4 ORDER BY a.id DESC LIMIT 1)`;
    const askId = `(SELECT max(id) FROM asks WHERE item_id = ?4)`;
    const openGroup = `SELECT id FROM chat_notices
      WHERE project_slug = ?1 AND kind = 'question.opened' AND created_at > ?3 ORDER BY created_at DESC, id DESC LIMIT 1`;
    const allowed = `EXISTS (SELECT 1 FROM projects p WHERE p.slug = ?1 AND p.chat_notices <> 'off'
        AND ${accountNotStoppedSql('p.account_id')})
      AND NOT EXISTS (SELECT 1 FROM team_state t WHERE t.project_slug = ?1 AND t.orchestrate_run_id IS NOT NULL)
      AND EXISTS (SELECT 1 FROM asks a JOIN items i ON i.id = a.item_id
        WHERE a.item_id = ?4 AND i.project_slug = ?1 AND a.created_at = ?2)`;
    const grow = this.db
      .prepare(
        `UPDATE chat_notices SET updated_at = ?2, payload = CASE
           WHEN json_array_length(payload, '$.events') < ${String(CHAT_NOTICE_LIST_MAX)}
           THEN json_set(json_insert(payload, '$.events[#]', json(${event})), '$.count', json_extract(payload, '$.count') + 1)
           ELSE json_set(payload, '$.count', json_extract(payload, '$.count') + 1) END
         WHERE id = (${openGroup}) AND ${allowed}
           AND json_type(payload, '$.events') = 'array' AND json_type(payload, '$.count') = 'integer'
           AND ${event} IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM json_each(chat_notices.payload, '$.events') e
             WHERE json_extract(e.value, '$.ask') = ${askId})`,
      )
      .bind(notice.slug, notice.at, since, notice.itemId);
    const start = this.insertStatement({
      kind: 'question.opened',
      slug: notice.slug,
      at: notice.at,
      groupKey: 'question:',
      // ?5 item id, ?6 window start, ?7 an hour ago, ?8 at.
      payloadSql: `json_object('events', json_array(json((SELECT json_object('at', ?8, 'item', i.number, 'ask', a.id,
        'category', a.category) FROM asks a JOIN items i ON i.id = a.item_id WHERE a.item_id = ?5
        ORDER BY a.id DESC LIMIT 1))), 'count', 1)`,
      conditionSql: `${accountNotStoppedSql('p.account_id')}
        AND (t.project_slug IS NULL OR t.orchestrate_run_id IS NULL)
        AND EXISTS (SELECT 1 FROM asks a JOIN items i ON i.id = a.item_id
          WHERE a.item_id = ?5 AND i.project_slug = p.slug AND a.created_at = ?8)
        AND NOT EXISTS (SELECT 1 FROM chat_notices g
          WHERE g.project_slug = p.slug AND g.kind = 'question.opened' AND g.created_at > ?6)
        AND (SELECT count(*) FROM chat_notices h
          WHERE h.project_slug = p.slug AND h.kind = 'question.opened' AND h.created_at > ?7) < ${String(CHAT_NOTICES_PER_HOUR)}`,
      extra: [notice.itemId, since, hourAgo],
      groupKeySql: `?4 || (SELECT max(id) FROM asks WHERE item_id = ?5)`,
    });
    return [grow, start];
  }

  /** The notices of one page's window of the thread, as `ChatPageDto.notices` carries them. */
  async pageOf(slug: string, window: ChatNoticeWindow): Promise<UnknownChatNoticeDto[]> {
    const statement =
      window.after !== undefined
        ? this.db
            .prepare(
              `SELECT ${NOTICE_COLUMNS} FROM chat_notices
               WHERE project_slug = ?1 AND id > ?2 AND id <= COALESCE(?3, '${ID_CEILING}') ORDER BY id ASC LIMIT ?4`,
            )
            .bind(slug, window.after, window.through ?? null, CHAT_NOTICES_PER_PAGE)
        : this.db
            .prepare(
              `SELECT ${NOTICE_COLUMNS} FROM chat_notices
               WHERE project_slug = ?1 AND id < COALESCE(?2, '${ID_CEILING}') AND id >= COALESCE(?3, '')
               ORDER BY id DESC LIMIT ?4`,
            )
            .bind(slug, window.before ?? null, window.from ?? null, CHAT_NOTICES_PER_PAGE);
    const { results } = await statement.all<NoticeRow>();
    return results.map(dtoOf).filter((dto): dto is UnknownChatNoticeDto => dto !== null);
  }

  /** The owner's switch and the thread's newest notice and change, for `GET …/chat/status`; `null` without the project. */
  async statusOf(slug: string): Promise<ChatNoticeStatus | null> {
    const row = await this.db
      .prepare(
        `SELECT p.chat_notices AS mode,
           (SELECT id FROM chat_notices WHERE project_slug = ?1 ORDER BY id DESC LIMIT 1) AS latest_id,
           (SELECT updated_at FROM chat_notices WHERE project_slug = ?1 ORDER BY updated_at DESC LIMIT 1) AS changed_at
         FROM projects p WHERE p.slug = ?1`,
      )
      .bind(slug)
      .first<{ mode: string; latest_id: string | null; changed_at: string | null }>();
    if (row === null) {
      return null;
    }
    return {
      mode: isChatNoticeMode(row.mode) ? row.mode : 'on',
      latestNoticeId: row.latest_id,
      latestNoticeChangedAt: row.changed_at,
    };
  }

  /**
   * The owner's switch (S9): written, with its audit row in the same batch, only when it changes the stored mode of an
   * active project. `changed: false` writes and audits nothing; `mode` is what the project holds after the call,
   * `null` when it is not an active project.
   */
  async setMode(
    slug: string,
    mode: ChatNoticeMode,
    audit: NewAuditEvent,
  ): Promise<{ readonly changed: boolean; readonly mode: ChatNoticeMode | null }> {
    const [write] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE projects SET chat_notices = ?2 WHERE slug = ?1 AND archived_at IS NULL AND chat_notices <> ?2`,
          )
          .bind(slug, mode),
        audit,
      ),
    ]);
    const changed = (write?.meta.changes ?? 0) === 1;
    const row = await this.db
      .prepare(`SELECT chat_notices FROM projects WHERE slug = ?1 AND archived_at IS NULL`)
      .bind(slug)
      .first<{ chat_notices: string }>();
    return { changed, mode: row !== null && isChatNoticeMode(row.chat_notices) ? row.chat_notices : null };
  }
}
