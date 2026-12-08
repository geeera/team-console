import type {
  DesignOp,
  DesignRevisionComment,
  DesignRevisionOutcome,
  DesignRevisionState,
} from '@shared/contracts';
import { auditEventStatement, type NewAuditEvent } from '../accounts/audit.repo';
import { isConstraintError } from '../tracker/constraint-error';

/**
 * Design revisions (#1171, #780 S6; migration 0060): the only reader and writer of `design_revisions`. The owner
 * creates and withdraws one, the project's `ui-designer` job answers it; the triggers keep everything else of a row
 * as it was written, and a closed row as it closed. Every write goes in one batch with its audit row, which is
 * written only when the row changed.
 */

export interface NewDesignRevision {
  readonly id: string;
  readonly accountId: string;
  readonly projectSlug: string;
  readonly issue: number;
  readonly round: string;
  readonly baseSha: string;
  readonly ops: readonly DesignOp[];
  readonly comments: readonly DesignRevisionComment[];
  readonly note: string | null;
  readonly words: readonly string[];
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface DesignRevisionRecord extends Omit<NewDesignRevision, 'accountId'> {
  readonly accountId: string;
  readonly state: DesignRevisionState;
  readonly outcomeCommit: string | null;
  readonly outcomeText: string | null;
  readonly outcomeJobId: string | null;
  readonly requestCommentId: number | null;
  readonly requestUrl: string | null;
  readonly closedAt: string | null;
}

/** `open-exists`: the issue has an open revision already (0060's partial unique index); nothing was written. */
export type DesignRevisionCreate = 'created' | 'open-exists';

/** `not-open`: answered or withdrawn already; `job-not-live`: the answering job stopped running. */
export type DesignRevisionClose = 'closed' | 'not-found' | 'not-open' | 'job-not-live';

interface DesignRevisionRow {
  id: string;
  account_id: string;
  project_slug: string;
  issue: number;
  round: string;
  base_sha: string;
  ops: string;
  comments: string;
  note: string | null;
  words: string;
  state: DesignRevisionState;
  outcome_commit: string | null;
  outcome_text: string | null;
  outcome_job_id: string | null;
  request_comment_id: number | null;
  request_url: string | null;
  created_by: string;
  created_at: string;
  closed_at: string | null;
}

const COLUMNS =
  'id, account_id, project_slug, issue, round, base_sha, ops, comments, note, words, state, outcome_commit, ' +
  'outcome_text, outcome_job_id, request_comment_id, request_url, created_by, created_at, closed_at';

// The JSON columns are CHECKed as arrays and written only by this repo from checked input.
function toRecord(row: DesignRevisionRow): DesignRevisionRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    projectSlug: row.project_slug,
    issue: row.issue,
    round: row.round,
    baseSha: row.base_sha,
    ops: JSON.parse(row.ops) as DesignOp[],
    comments: JSON.parse(row.comments) as DesignRevisionComment[],
    note: row.note,
    words: JSON.parse(row.words) as string[],
    state: row.state,
    outcomeCommit: row.outcome_commit,
    outcomeText: row.outcome_text,
    outcomeJobId: row.outcome_job_id,
    requestCommentId: row.request_comment_id,
    requestUrl: row.request_url,
    createdBy: row.created_by,
    createdAt: row.created_at,
    closedAt: row.closed_at,
  };
}

const OPEN_TRIGGER = 'a design revision is open for this issue';
const OPEN_INDEX = 'UNIQUE constraint failed: design_revisions.project_slug, design_revisions.issue';

export class DesignRevisionsRepo {
  constructor(private readonly db: D1Database) {}

  async create(revision: NewDesignRevision, audit: NewAuditEvent): Promise<DesignRevisionCreate> {
    try {
      await this.db.batch([
        this.db
          .prepare(
            `INSERT INTO design_revisions (id, account_id, project_slug, issue, round, base_sha, ops, comments, note,
               words, created_by, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
          )
          .bind(
            revision.id,
            revision.accountId,
            revision.projectSlug,
            revision.issue,
            revision.round,
            revision.baseSha,
            JSON.stringify(revision.ops),
            JSON.stringify(revision.comments),
            revision.note,
            JSON.stringify(revision.words),
            revision.createdBy,
            revision.createdAt,
          ),
        auditEventStatement(this.db, audit),
      ]);
    } catch (error: unknown) {
      if (isConstraintError(error, OPEN_TRIGGER) || isConstraintError(error, OPEN_INDEX)) {
        return 'open-exists';
      }
      throw error;
    }
    return 'created';
  }

  /** The request comment the route posted for the revision; a second, different one is refused by 0060. */
  async recordRequest(id: string, commentId: number, url: string): Promise<void> {
    await this.db
      .prepare(
        `UPDATE design_revisions SET request_comment_id = ?2, request_url = ?3
         WHERE id = ?1 AND request_comment_id IS NULL`,
      )
      .bind(id, commentId, url)
      .run();
  }

  async find(slug: string, issue: number, id: string): Promise<DesignRevisionRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM design_revisions WHERE id = ?1 AND project_slug = ?2 AND issue = ?3`)
      .bind(id, slug, issue)
      .first<DesignRevisionRow>();
    return row === null ? null : toRecord(row);
  }

  /** The issue's revisions, newest first. */
  async listFor(slug: string, issue: number, limit: number): Promise<DesignRevisionRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM design_revisions WHERE project_slug = ?1 AND issue = ?2
         ORDER BY created_at DESC, id DESC LIMIT ?3`,
      )
      .bind(slug, issue, limit)
      .all<DesignRevisionRow>();
    return results.map(toRecord);
  }

  /** The owner takes an open revision back. */
  async withdraw(
    slug: string,
    issue: number,
    id: string,
    at: string,
    audit: NewAuditEvent,
  ): Promise<DesignRevisionClose> {
    return this.close(
      { slug, issue, id, at, state: 'withdrawn', commit: null, text: null, job: null },
      audit,
    );
  }

  /**
   * The `ui-designer` job's answer. Judged again inside the batch: the revision is still open and the job is still a
   * running `ui-designer` job of the project under the token that asked, so a cancel or a withdrawal since the route read wins.
   */
  async answer(
    slug: string,
    issue: number,
    id: string,
    outcome: DesignRevisionOutcome,
    /** `tokenHash` is `null` only for the local stand-in job, which `trackerAccess` admits on the local bypass alone. */
    job: { readonly id: string; readonly tokenHash: string | null },
    at: string,
    audit: NewAuditEvent,
  ): Promise<DesignRevisionClose> {
    const applied = 'applied' in outcome;
    return this.close(
      {
        slug,
        issue,
        id,
        at,
        state: applied ? 'applied' : 'question',
        commit: applied ? outcome.applied.commit : null,
        text: applied ? null : outcome.question.text,
        job,
      },
      audit,
    );
  }

  private async close(change: CloseChange, audit: NewAuditEvent): Promise<DesignRevisionClose> {
    // One condition gates both statements; the audit row goes first so it sees the row before the UPDATE closes it,
    // and the batch is one transaction, so both see the same row.
    // `p` is the first of the gate's five parameters: id, slug, issue, the job id and its token hash.
    const gateFrom = (p: number): string =>
      `FROM design_revisions
       WHERE id = ?${p} AND project_slug = ?${p + 1} AND issue = ?${p + 2} AND state = 'open'
         AND (?${p + 3} IS NULL OR EXISTS (
           SELECT 1 FROM jobs
           WHERE id = ?${p + 3} AND project_slug = ?${p + 1} AND role = 'ui-designer' AND state = 'running'
             AND (?${p + 4} IS NULL OR token_hash = ?${p + 4})))`;
    const gateParams = [
      change.id,
      change.slug,
      change.issue,
      change.job?.id ?? null,
      change.job?.tokenHash ?? null,
    ];
    // The audit statement binds its own eight values first, so its gate starts at ?9.
    const [, write] = await this.db.batch([
      auditEventStatement(this.db, audit, { exists: `SELECT 1 ${gateFrom(9)}`, params: gateParams }),
      this.db
        .prepare(
          `UPDATE design_revisions
           SET state = ?6, outcome_commit = ?7, outcome_text = ?8, outcome_job_id = ?4, closed_at = ?9
           WHERE id IN (SELECT id ${gateFrom(1)})`,
        )
        .bind(...gateParams, change.state, change.commit, change.text, change.at),
    ]);
    if ((write?.meta.changes ?? 0) > 0) {
      return 'closed';
    }
    const current = await this.find(change.slug, change.issue, change.id);
    if (current === null) {
      return 'not-found';
    }
    if (current.state !== 'open') {
      return 'not-open';
    }
    return change.job === null ? 'not-open' : 'job-not-live';
  }
}

interface CloseChange {
  readonly slug: string;
  readonly issue: number;
  readonly id: string;
  readonly at: string;
  readonly state: Exclude<DesignRevisionState, 'open'>;
  readonly commit: string | null;
  readonly text: string | null;
  readonly job: { readonly id: string; readonly tokenHash: string | null } | null;
}
