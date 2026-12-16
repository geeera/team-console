import {
  emptyDecisionImportStats,
  isDecisionImportError,
  isDecisionImportStats,
  type DecisionImportError,
  type DecisionImportSample,
  type DecisionImportState,
  type DecisionImportStats,
} from '@shared/contracts';
import { isConstraintError } from '../tracker/constraint-error';

/**
 * Where a decision import stands on GitHub's repository-wide comment list (`imports.cursor`, ≤ 1 KiB): the `since`
 * lower bound, the page under it, the last comment already judged (ids grow with creation, so a re-read one is
 * passed over uncounted), after a rate limit the instant before which nothing is asked of GitHub, and how many ticks
 * in a row failed for a reason of the console's own (a run that keeps failing so is stopped, never retried forever).
 */
export interface DecisionImportCursor {
  readonly since: string | null;
  readonly page: number;
  readonly lastCommentId: number;
  readonly notBefore: string | null;
  readonly failedTicks: number;
}

export const START_CURSOR: DecisionImportCursor = Object.freeze({
  since: null,
  page: 1,
  lastCommentId: 0,
  notBefore: null,
  failedTicks: 0,
});

export interface DecisionImportRecord {
  readonly id: number;
  readonly projectSlug: string;
  readonly state: DecisionImportState;
  readonly requestedBy: string;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
  readonly cursor: DecisionImportCursor;
  readonly stats: DecisionImportStats;
  readonly error: DecisionImportError | null;
}

interface ImportRow {
  id: number;
  project_slug: string;
  state: DecisionImportState;
  requested_by: string;
  started_at: string;
  updated_at: string;
  finished_at: string | null;
  cursor: string | null;
  stats: string;
  error: string | null;
}

const COLUMNS =
  'id, project_slug, state, requested_by, started_at, updated_at, finished_at, cursor, stats, error';

const isRecordValue = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A stored cursor; anything unreadable starts over, which the import's idempotency makes safe. */
function cursorOf(stored: string | null): DecisionImportCursor {
  if (stored === null) {
    return START_CURSOR;
  }
  const parsed: unknown = JSON.parse(stored);
  if (!isRecordValue(parsed)) {
    return START_CURSOR;
  }
  const { since, page, lastCommentId, notBefore, failedTicks } = parsed;
  return {
    since: typeof since === 'string' ? since : null,
    page: Number.isSafeInteger(page) && Number(page) > 0 ? Number(page) : 1,
    lastCommentId: Number.isSafeInteger(lastCommentId) ? Number(lastCommentId) : 0,
    notBefore: typeof notBefore === 'string' ? notBefore : null,
    failedTicks: Number.isSafeInteger(failedTicks) && Number(failedTicks) > 0 ? Number(failedTicks) : 0,
  };
}

/**
 * `imports.stats` holds samples as `[issue, commentId, day]` triples: 2 × 50 of them in the DTO's object form would
 * not fit 0068's 4 KiB CHECK (the day, not the full timestamp, for the same reason).
 */
function storedStatsOf(stats: DecisionImportStats): string {
  const triples = (samples: readonly DecisionImportSample[]): (number | string)[][] =>
    samples.map((sample) => [sample.issue, sample.commentId, sample.day]);
  return JSON.stringify({
    ...stats,
    samples: { edited: triples(stats.samples.edited), invalid: triples(stats.samples.invalid) },
  });
}

function samplesOf(value: unknown): DecisionImportSample[] {
  return Array.isArray(value)
    ? value.flatMap((triple: unknown) =>
        Array.isArray(triple) &&
        Number.isSafeInteger(triple[0]) &&
        Number.isSafeInteger(triple[1]) &&
        typeof triple[2] === 'string'
          ? [{ issue: Number(triple[0]), commentId: Number(triple[1]), day: triple[2] }]
          : [],
      )
    : [];
}

function statsOf(stored: string): DecisionImportStats {
  const parsed: unknown = JSON.parse(stored);
  if (!isRecordValue(parsed)) {
    return emptyDecisionImportStats();
  }
  const samples = isRecordValue(parsed['samples']) ? parsed['samples'] : {};
  const stats: unknown = {
    ...parsed,
    samples: { edited: samplesOf(samples['edited']), invalid: samplesOf(samples['invalid']) },
  };
  return isDecisionImportStats(stats) ? stats : emptyDecisionImportStats();
}

const toRecord = (row: ImportRow): DecisionImportRecord => ({
  id: row.id,
  projectSlug: row.project_slug,
  state: row.state,
  requestedBy: row.requested_by,
  startedAt: row.started_at,
  updatedAt: row.updated_at,
  finishedAt: row.finished_at,
  cursor: cursorOf(row.cursor),
  stats: statsOf(row.stats),
  error: isDecisionImportError(row.error) ? row.error : null,
});

/**
 * The cursor a new run starts from: the start of the list, or the stopped run's place. A rate-limit wait still ahead
 * is kept (resuming must not hammer GitHub before its reset); the failed-tick streak starts over.
 */
function resumedCursorOf(resumes: DecisionImportRecord | null, now: string): DecisionImportCursor {
  if (resumes === null) {
    return START_CURSOR;
  }
  const { notBefore } = resumes.cursor;
  const isWaiting = notBefore !== null && Date.parse(notBefore) > Date.parse(now);
  return { ...resumes.cursor, notBefore: isWaiting ? notBefore : null, failedTicks: 0 };
}

/** What a run starts from: the start of the list, or a stopped run's cursor and counts (resumed, never restarted). */
export interface DecisionImportStart {
  readonly projectSlug: string;
  readonly requestedBy: string;
  readonly now: string;
  readonly resumes: DecisionImportRecord | null;
}

/** A tick's progress on a run: saved after every page, so a tick that dies loses one page at most. */
export interface DecisionImportProgress {
  readonly state: DecisionImportState;
  readonly cursor: DecisionImportCursor;
  readonly stats: DecisionImportStats;
  readonly error: DecisionImportError | null;
  readonly now: string;
}

/**
 * #1327 S4: the decision import's runs (`imports`, migration 0068; ADR 0006's table, `kind = 'decisions'`). Unlike
 * the log it is mutable: a run moves `queued → running → done | failed`, and `imports_active` keeps one live run per
 * project. Nothing here decides anything about a decision; it holds progress only.
 */
export class DecisionImportsRepo {
  constructor(private readonly db: D1Database) {}

  /** A new `queued` run, or `active` when the project already has one (`imports_active`). */
  async start(start: DecisionImportStart): Promise<DecisionImportRecord | 'active'> {
    const resumes = start.resumes;
    try {
      const row = await this.db
        .prepare(
          `INSERT INTO imports (project_slug, source, kind, state, requested_by, started_at, updated_at, cursor, stats)
           VALUES (?1, 'github', 'decisions', 'queued', ?2, ?3, ?3, ?4, ?5) RETURNING ${COLUMNS}`,
        )
        .bind(
          start.projectSlug,
          start.requestedBy,
          start.now,
          JSON.stringify(resumedCursorOf(resumes, start.now)),
          storedStatsOf(resumes?.stats ?? emptyDecisionImportStats()),
        )
        .first<ImportRow>();
      if (row === null) {
        throw new Error('imports insert returned no row');
      }
      return toRecord(row);
    } catch (error: unknown) {
      if (isConstraintError(error, 'UNIQUE constraint failed: imports.project_slug, imports.kind')) {
        return 'active';
      }
      throw error;
    }
  }

  async latest(projectSlug: string): Promise<DecisionImportRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM imports WHERE project_slug = ?1 AND kind = 'decisions' ORDER BY id DESC LIMIT 1`,
      )
      .bind(projectSlug)
      .first<ImportRow>();
    return row === null ? null : toRecord(row);
  }

  /** The latest run of each of `slugs` (the import screen lists every project at once). */
  async latestOf(slugs: readonly string[]): Promise<DecisionImportRecord[]> {
    if (slugs.length === 0) {
      return [];
    }
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM imports WHERE id IN (
           SELECT MAX(id) FROM imports WHERE kind = 'decisions'
             AND project_slug IN (SELECT value FROM json_each(?1)) GROUP BY project_slug)`,
      )
      .bind(JSON.stringify(slugs))
      .all<ImportRow>();
    return results.map(toRecord);
  }

  /** Live runs, the least recently advanced first: the Cron shares its budget among them in this order. */
  async due(limit: number): Promise<DecisionImportRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM imports WHERE kind = 'decisions' AND state IN ('queued', 'running')
         ORDER BY updated_at, id LIMIT ?1`,
      )
      .bind(limit)
      .all<ImportRow>();
    return results.map(toRecord);
  }

  /**
   * Saves a tick's progress while the run is still live; `false` when it no longer is (the owner stopped it in the
   * meantime), so a tick never revives a stopped run.
   */
  async save(id: number, progress: DecisionImportProgress): Promise<boolean> {
    const finished = progress.state === 'done' || progress.state === 'failed';
    const result = await this.db
      .prepare(
        `UPDATE imports SET state = ?2, cursor = ?3, stats = ?4, error = ?5, updated_at = ?6, finished_at = ?7
         WHERE id = ?1 AND state IN ('queued', 'running')`,
      )
      .bind(
        id,
        progress.state,
        JSON.stringify(progress.cursor),
        storedStatsOf(progress.stats),
        progress.error,
        progress.now,
        finished ? progress.now : null,
      )
      .run();
    return result.meta.changes === 1;
  }

  /**
   * The progress of a tick that the owner stopped while it ran (#1327 S4 QA): the comments it judged are counted and
   * passed by the cursor, so «Продолжить» neither counts them again nor reports their entries as duplicates. Only a
   * run stopped by the owner takes it; its state stays `failed` / `stopped`.
   */
  async keepStoppedProgress(
    id: number,
    progress: Pick<DecisionImportProgress, 'cursor' | 'stats' | 'now'>,
  ): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE imports SET cursor = ?2, stats = ?3, updated_at = ?4
         WHERE id = ?1 AND state = 'failed' AND error = 'stopped'`,
      )
      .bind(id, JSON.stringify(progress.cursor), storedStatsOf(progress.stats), progress.now)
      .run();
    return result.meta.changes === 1;
  }

  /** Whether the run is still `queued` or `running` (the owner may stop it while a tick works on it). */
  async isLive(id: number): Promise<boolean> {
    const row = await this.db
      .prepare(`SELECT 1 AS live FROM imports WHERE id = ?1 AND state IN ('queued', 'running')`)
      .bind(id)
      .first<{ live: number }>();
    return row !== null;
  }

  /** The owner's «Остановить»: the live run ends `failed` / `stopped`, its cursor kept for «Продолжить». */
  async stop(projectSlug: string, now: string): Promise<DecisionImportRecord | null> {
    const row = await this.db
      .prepare(
        `UPDATE imports SET state = 'failed', error = 'stopped', updated_at = ?2, finished_at = ?2
         WHERE project_slug = ?1 AND kind = 'decisions' AND state IN ('queued', 'running') RETURNING ${COLUMNS}`,
      )
      .bind(projectSlug, now)
      .first<ImportRow>();
    return row === null ? null : toRecord(row);
  }
}
