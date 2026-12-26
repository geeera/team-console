import { auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';
import { JOB_COLUMNS, jobRecordOf, type JobRecord, type JobRow } from './jobs.repo';
import { CANCEL_SET, cancelledResult } from './orchestration.repo';

/**
 * A live review whose pull request no longer has the head or the base the job was given (#1567). `IS NOT`, so a job
 * queued before reviews named a base counts as moved: it could not record a verdict either.
 */
const REVIEW_MOVED = `kind = 'review' AND state IN ('queued', 'claimed', 'running') AND EXISTS (
  SELECT 1 FROM pull_requests p
  WHERE p.project_slug = jobs.project_slug AND p.number = json_extract(jobs.payload, '$.pr')
    AND (p.head_sha IS NOT json_extract(jobs.payload, '$.head_sha')
      OR p.base_ref IS NOT json_extract(jobs.payload, '$.base_ref')))`;

/** The `review` jobs of a project against its pull requests as `pull_requests` holds them now (#1567). */
export class ReviewJobsRepo {
  constructor(private readonly db: D1Database) {}

  /** Through the account's live jobs (`jobs_account_live`), which are few, not the project's whole history. */
  async moved(projectSlug: string): Promise<JobRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${JOB_COLUMNS} FROM jobs
         WHERE account_id = (SELECT account_id FROM projects WHERE slug = ?1) AND project_slug = ?1 AND ${REVIEW_MOVED}
         ORDER BY id`,
      )
      .bind(projectSlug)
      .all<JobRow>();
    return results.map(jobRecordOf);
  }

  /** Cancels the job only while it is still live and still moved, judged in the UPDATE; `false`: nothing written. */
  async cancelMoved(projectSlug: string, jobId: string, now: string, audit: NewAuditEvent): Promise<boolean> {
    const [job] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(`UPDATE jobs SET ${CANCEL_SET} WHERE project_slug = ?1 AND id = ?2 AND ${REVIEW_MOVED}`)
          .bind(projectSlug, jobId, now, cancelledResult('review-target-moved')),
        audit,
      ),
    ]);
    return (job?.meta.changes ?? 0) === 1;
  }
}
