import type { ReviewJobRole } from '@shared/contracts';
import { auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';
import { changesRequestedHoldsSql } from '../verdicts/verdict-in-force';
import { JOB_COLUMNS, jobRecordOf, type JobInsertCondition, type JobRecord, type JobRow } from './jobs.repo';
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

/** A pull request as a review of it is bound: its head and base now. */
export interface ReviewTarget {
  readonly projectSlug: string;
  readonly number: number;
  readonly headSha: string;
  readonly baseRef: string;
}

/**
 * A verdict that answers a run's request for a review of `head` onto `base` (#1636, #1567): one given for both, or
 * "changes requested" that still holds on the head. `roles` is what follows `role`; the rest are placeholders.
 */
const answeredSql = (
  roles: string,
  at: { readonly slug: string; readonly number: string; readonly head: string; readonly base: string },
): string => `EXISTS (SELECT 1 FROM verdicts g
  WHERE g.pull_request_id = (SELECT id FROM pull_requests WHERE project_slug = ${at.slug} AND number = ${at.number})
    AND g.role ${roles} AND g.head_sha = ${at.head}
    AND (g.base_ref = ${at.base} OR ${changesRequestedHoldsSql('g')}))`;

/** Admits a run's review jobs only while none of `roles` has answered, judged inside their insert. */
export const reviewsUnanswered = (
  target: ReviewTarget,
  roles: readonly ReviewJobRole[],
): JobInsertCondition => ({
  sql: (first) => {
    const [slug, number, head, base, wanted] = [0, 1, 2, 3, 4].map((n) => `?${String(first + n)}`) as [
      string,
      string,
      string,
      string,
      string,
    ];
    return `NOT ${answeredSql(`IN (SELECT value FROM json_each(${wanted}))`, { slug, number, head, base })}`;
  },
  extra: [target.projectSlug, target.number, target.headSha, target.baseRef, JSON.stringify(roles)],
});

/** What the reviews of one role on one head and base came to (#1636). */
export interface ReviewHistoryRecord {
  /** The role's verdict on this head and base is recorded, whichever run asked for it, or its "changes requested" holds. */
  readonly hasVerdict: boolean;
  /** Reviews that ended by themselves; a cancelled one is somebody's stop or a moved pull request, not a try. */
  readonly ended: number;
}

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

  /** The history of `role` on the pull request as it stands; `dedupeKey` names the project, number, head and role. */
  async historyOf(pull: ReviewTarget, role: ReviewJobRole, dedupeKey: string): Promise<ReviewHistoryRecord> {
    const row = await this.db
      .prepare(
        `SELECT
           ${answeredSql('= ?2', { slug: '?1', number: '?6', head: '?3', base: '?4' })} AS has_verdict,
           (SELECT COUNT(*) FROM jobs
             WHERE kind = 'review' AND dedupe_key = ?5 AND state IN ('finished', 'failed', 'lost')
               AND json_extract(payload, '$.base_ref') = ?4) AS ended`,
      )
      .bind(pull.projectSlug, role, pull.headSha, pull.baseRef, dedupeKey, pull.number)
      .first<{ has_verdict: number; ended: number }>();
    return { hasVerdict: row?.has_verdict === 1, ended: row?.ended ?? 0 };
  }
}
