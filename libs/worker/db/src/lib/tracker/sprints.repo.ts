import { sprintTitleKeyOf, sprintTitleOf, type SprintState } from '@shared/contracts';
import { isConstraintError } from './constraint-error';
import { SCRUBBED_TEXT } from './item-events.repo';

export interface SprintRecord {
  readonly id: number;
  readonly number: number;
  readonly title: string;
  /** YYYY-MM-DD, the demo day; `null` when none was set. */
  readonly dueOn: string | null;
  readonly state: SprintState;
  readonly description: string;
  readonly createdAt: string;
  readonly closedAt: string | null;
}

export interface NewSprint {
  readonly dueOn: string | null;
  readonly description: string;
  /** The owner's name (#457); `null` (or absent) titles it `Sprint NN`. */
  readonly title?: string | null;
  readonly at: string;
}

/** `create`'s answer: written, or nothing written because another sprint holds the number or the title (0026). */
export type SprintCreateResult = 'created' | 'number-taken' | 'title-taken';

/** `update`'s fields; an absent key leaves the column as it is. */
export interface SprintChanges {
  readonly dueOn?: string | null;
  readonly description?: string;
  readonly state?: SprintState;
}

interface SprintRow {
  id: number;
  number: number;
  title: string;
  due_on: string | null;
  state: SprintState;
  description: string;
  created_at: string;
  closed_at: string | null;
}

const COLUMNS = 'id, number, title, due_on, state, description, created_at, closed_at';

const toRecord = (row: SprintRow): SprintRecord => ({
  id: row.id,
  number: row.number,
  title: row.title,
  dueOn: row.due_on,
  state: row.state,
  description: row.description,
  createdAt: row.created_at,
  closedAt: row.closed_at,
});

/** Open items per sprint id and the open items in no sprint. */
export interface OpenItemCounts {
  readonly bySprintId: ReadonlyMap<number, number>;
  readonly backlog: number;
}

/** A sprint's work items (`kind:feature|bug|chore|finding`) and those of them closed as done, as the board counts them. */
export interface SprintWorkCounts {
  readonly planned: number;
  readonly shipped: number;
}

/** A project's sprints (migration 0013), numbered per project like `backlog sprint create`'s `Sprint NN`. */
export class SprintsRepo {
  constructor(private readonly db: D1Database) {}

  /** In number order; `state` filters. */
  async list(slug: string, state: SprintState | 'all'): Promise<SprintRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM sprints WHERE project_slug = ?1 AND (?2 = 'all' OR state = ?2) ORDER BY number`,
      )
      .bind(slug, state)
      .all<SprintRow>();
    return results.map(toRecord);
  }

  /** One grouped query over the project's open items (`closed_at IS NULL`); a sprint without open items is absent. */
  async openItemCounts(slug: string): Promise<OpenItemCounts> {
    const { results } = await this.db
      .prepare(
        `SELECT sprint_id, COUNT(*) AS open_count FROM items
         WHERE project_slug = ?1 AND closed_at IS NULL GROUP BY sprint_id`,
      )
      .bind(slug)
      .all<{ sprint_id: number | null; open_count: number }>();
    const bySprintId = new Map<number, number>();
    let backlog = 0;
    for (const row of results) {
      if (row.sprint_id === null) {
        backlog = row.open_count;
      } else {
        bySprintId.set(row.sprint_id, row.open_count);
      }
    }
    return { bySprintId, backlog };
  }

  /**
   * One sprint's work counts (#1545: the overview and the status card), counted as the console board counts the
   * tracker sprint (`trackerSprintPartOf`): work kinds only, `shipped` closed with status `done`.
   */
  async workCountsOf(slug: string, sprintId: number): Promise<SprintWorkCounts> {
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS planned,
                COALESCE(SUM(CASE WHEN closed_at IS NOT NULL AND status = 'done' THEN 1 ELSE 0 END), 0) AS shipped
         FROM items WHERE project_slug = ?1 AND sprint_id = ?2 AND kind IN ('feature', 'bug', 'chore', 'finding')`,
      )
      .bind(slug, sprintId)
      .first<{ planned: number; shipped: number }>();
    return { planned: row?.planned ?? 0, shipped: row?.shipped ?? 0 };
  }

  async findByNumber(slug: string, number: number): Promise<SprintRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM sprints WHERE project_slug = ?1 AND number = ?2`)
      .bind(slug, number)
      .first<SprintRow>();
    return row === null ? null : toRecord(row);
  }

  /** The sprint titled `title` ignoring case (0026's key); older repeats keep no key, so at most one matches. */
  async findByTitle(slug: string, title: string): Promise<SprintRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM sprints WHERE project_slug = ?1 AND title_key = ?2`)
      .bind(slug, sprintTitleKeyOf(title))
      .first<SprintRow>();
    return row === null ? null : toRecord(row);
  }

  /** The number the next sprint of the project gets: one above the highest, open or closed. */
  async nextNumber(slug: string): Promise<number> {
    const row = await this.db
      .prepare('SELECT COALESCE(MAX(number), 0) + 1 AS next FROM sprints WHERE project_slug = ?1')
      .bind(slug)
      .first<{ next: number }>();
    return row?.next ?? 1;
  }

  /** `Sprint NN` from `number` up to the first one no sprint of the project holds, ignoring case (#554). */
  private async freeDefaultTitle(slug: string, number: number): Promise<string> {
    for (let candidate = number; ; candidate += 1) {
      const title = sprintTitleOf(candidate);
      if ((await this.findByTitle(slug, title)) === null) {
        return title;
      }
    }
  }

  /**
   * Sprint `number` (from `nextNumber`) titled `sprint.title`, or the next free `Sprint NN` when none is given, with
   * `extra` in the same batch. When another request took that number or an explicit title first, the batch writes
   * nothing and the answer says which. A default title that lost a race is picked again, so it never answers
   * `title-taken`.
   */
  async create(
    slug: string,
    number: number,
    sprint: NewSprint,
    extra: readonly D1PreparedStatement[] = [],
  ): Promise<SprintCreateResult> {
    const isDefaultTitle = sprint.title == null;
    for (;;) {
      const title = sprint.title ?? (await this.freeDefaultTitle(slug, number));
      try {
        await this.db.batch([
          this.db
            .prepare(
              `INSERT INTO sprints (project_slug, number, title, title_key, due_on, state, description, created_at)
               VALUES (?1, ?2, ?3, ?4, ?5, 'open', ?6, ?7)`,
            )
            .bind(slug, number, title, sprintTitleKeyOf(title), sprint.dueOn, sprint.description, sprint.at),
          ...extra,
        ]);
        return 'created';
      } catch (error: unknown) {
        if (!isConstraintError(error, 'UNIQUE constraint failed: sprints.')) {
          throw error;
        }
        // SQLite names only the first index that failed; a lost number race with the same default title trips the
        // title index too. The number decides, so that race stays a retryable `number-taken`.
        if ((await this.findByNumber(slug, number)) !== null) {
          return 'number-taken';
        }
        if (!isDefaultTitle) {
          return 'title-taken';
        }
      }
    }
  }

  /**
   * The owner's scrub of a sprint's text (#477): the named fields become the marker, with `extra` in the same batch.
   * A masked title is `[scrubbed] <number>`, since a project's titles are unique (0026), and its key follows it
   * (0030). Number, dates and state are not in the statement. `title-taken` when another sprint already holds that
   * very title: nothing of the batch was written.
   */
  async scrub(
    slug: string,
    number: number,
    fields: readonly ('title' | 'description')[],
    extra: readonly D1PreparedStatement[] = [],
  ): Promise<'scrubbed' | 'title-taken'> {
    const title = `${SCRUBBED_TEXT} ${String(number)}`;
    try {
      await this.db.batch([
        this.db
          .prepare(
            `UPDATE sprints SET
               title = CASE WHEN ?3 THEN ?4 ELSE title END,
               title_key = CASE WHEN ?3 THEN ?5 ELSE title_key END,
               description = CASE WHEN ?6 THEN ?7 ELSE description END
             WHERE project_slug = ?1 AND number = ?2`,
          )
          .bind(
            slug,
            number,
            fields.includes('title') ? 1 : 0,
            title,
            sprintTitleKeyOf(title),
            fields.includes('description') ? 1 : 0,
            SCRUBBED_TEXT,
          ),
        ...extra,
      ]);
      return 'scrubbed';
    } catch (error: unknown) {
      if (isConstraintError(error, 'UNIQUE constraint failed: sprints.')) {
        return 'title-taken';
      }
      throw error;
    }
  }

  /** Applies `changes`; closing sets `closed_at`, reopening clears it. The row after, or `null` for an unknown one. */
  async update(
    slug: string,
    number: number,
    changes: SprintChanges,
    at: string,
    extra: readonly D1PreparedStatement[] = [],
  ): Promise<SprintRecord | null> {
    const [updated] = await this.db.batch([
      this.db
        .prepare(
          `UPDATE sprints SET
             due_on = CASE WHEN ?3 THEN ?4 ELSE due_on END,
             description = CASE WHEN ?5 THEN ?6 ELSE description END,
             state = COALESCE(?7, state),
             closed_at = CASE WHEN ?7 = 'closed' THEN COALESCE(closed_at, ?8) WHEN ?7 = 'open' THEN NULL
                              ELSE closed_at END
           WHERE project_slug = ?1 AND number = ?2
           RETURNING ${COLUMNS}`,
        )
        .bind(
          slug,
          number,
          changes.dueOn !== undefined ? 1 : 0,
          changes.dueOn ?? null,
          changes.description !== undefined ? 1 : 0,
          changes.description ?? null,
          changes.state ?? null,
          at,
        ),
      ...extra,
    ]);
    const row = (updated?.results as SprintRow[] | undefined)?.[0];
    return row === undefined ? null : toRecord(row);
  }
}
