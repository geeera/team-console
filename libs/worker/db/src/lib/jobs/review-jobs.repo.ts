import {
  REVIEW_REFUSED_COMMITS_MAX,
  REVIEW_TRIES_PER_PULL_REQUEST_MAX,
  type ReviewJobRole,
} from '@shared/contracts';
import { auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';
import { askedByOwnerSinceSql, changesRequestedHoldsSql } from '../verdicts/verdict-in-force';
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

/** One review per head and role is live at a time; `endedWithoutVerdictSql` finds a pull request's reviews by the key's range. */
export const reviewDedupeKeyOf = (
  slug: string,
  number: number,
  headSha: string,
  role: ReviewJobRole,
): string => `${slug}:review:${String(number)}:${headSha}:${role}`;

/** SQL expressions naming a pull request by its project and number. */
interface PullRequestAt {
  readonly slug: string;
  readonly number: string;
}

/**
 * A verdict that answers a run's request for a review of `head` onto `base` (#1636, #1567): one given for both, or
 * "changes requested" that still holds on the head, on whichever pull request it was given. `role` and the rest are
 * SQL expressions.
 */
const answeredSql = (
  role: string,
  at: PullRequestAt & { readonly head: string; readonly base: string },
): string => `EXISTS (SELECT 1 FROM verdicts g
  WHERE g.project_slug = ${at.slug} AND g.head_sha = ${at.head} AND g.role = ${role}
    AND ((g.pr_number = ${at.number} AND g.base_ref = ${at.base}) OR ${changesRequestedHoldsSql('g')}))`;

/**
 * The pull request and every unmerged one from the same head branch: opening another one for the same work does not
 * start its counts over (#1567). A merged one is finished work, so a long-lived branch is not held by its past; a fork's
 * branch only shares the name.
 */
const sameWorkSql = (column: 'id' | 'number', at: PullRequestAt): string => `(
  SELECT q.${column} FROM pull_requests p CROSS JOIN pull_requests q INDEXED BY pull_requests_state
    ON q.project_slug = p.project_slug AND q.state IN ('open', 'closed') AND q.head_ref = p.head_ref
      AND (q.head_fork IS NOT 1 OR q.id = p.id)
  WHERE p.project_slug = ${at.slug} AND p.number = ${at.number})`;

/** A verdict of a review the owner asked for after `since` starts a role's counts over. */
const startedOverSql = (role: string, since: string, at: PullRequestAt): string => `EXISTS (
  SELECT 1 FROM verdicts o JOIN jobs oj ON oj.id = o.job_id
  WHERE o.pull_request_id IN ${sameWorkSql('id', at)} AND o.role = ${role} AND ${askedByOwnerSinceSql('oj', since)})`;

/** On how many commits the role asked for changes; one refused on two pull requests was two reviews. */
const refusedCommitsSql = (role: string, at: PullRequestAt): string => `(
  SELECT COUNT(DISTINCT r.pull_request_id || ':' || r.head_sha) FROM verdicts r
  WHERE r.pull_request_id IN ${sameWorkSql('id', at)} AND r.role = ${role} AND r.verdict = 'changes-requested'
    AND NOT ${startedOverSql(role, 'r.created_at', at)})`;

/**
 * How many reviews of the role ended by themselves without a verdict, on any commit. The index is named because the
 * planner else reads every ended job of the console.
 */
const endedWithoutVerdictSql = (role: string, at: PullRequestAt): string => `(
  SELECT COUNT(*) FROM ${sameWorkSql('number', at)} n CROSS JOIN jobs t INDEXED BY jobs_review_target
    ON t.kind = 'review' AND t.dedupe_key > ${at.slug} || ':review:' || n.number || ':'
      AND t.dedupe_key < ${at.slug} || ':review:' || n.number || ';'
  WHERE t.role = ${role} AND t.state IN ('finished', 'failed', 'lost')
    AND NOT EXISTS (SELECT 1 FROM verdicts tv WHERE tv.job_id = t.id)
    AND NOT ${startedOverSql(role, 't.created_at', at)})`;

/** Admits a run's review jobs only while each of `roles` may still be asked by a run, judged inside their insert. */
export const reviewsAskable = (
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
    const at = { slug, number, head, base };
    return `NOT EXISTS (SELECT 1 FROM json_each(${wanted}) w
      WHERE ${answeredSql('w.value', at)}
        OR ${refusedCommitsSql('w.value', at)} >= ${String(REVIEW_REFUSED_COMMITS_MAX)}
        OR ${endedWithoutVerdictSql('w.value', at)} >= ${String(REVIEW_TRIES_PER_PULL_REQUEST_MAX)})`;
  },
  extra: [target.projectSlug, target.number, target.headSha, target.baseRef, JSON.stringify(roles)],
});

/** What the reviews of one role came to (#1636): on one head and base, and across the pull request's commits (#1567). */
export interface ReviewHistoryRecord {
  /** The role's verdict on this head and base is recorded, whichever run asked for it, or its "changes requested" holds. */
  readonly hasVerdict: boolean;
  /** Reviews that ended by themselves; a cancelled one is somebody's stop or a moved pull request, not a try. */
  readonly ended: number;
  /** Commits on which the role asked for changes since the owner's last review of it. */
  readonly refusedCommits: number;
  /** Reviews on any commit that ended by themselves without a verdict since then. */
  readonly endedWithoutVerdict: number;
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

  /** The history of `role` on the pull request as it stands. */
  async historyOf(pull: ReviewTarget, role: ReviewJobRole): Promise<ReviewHistoryRecord> {
    const at = { slug: '?1', number: '?6', head: '?3', base: '?4' };
    const dedupeKey = reviewDedupeKeyOf(pull.projectSlug, pull.number, pull.headSha, role);
    const row = await this.db
      .prepare(
        `SELECT
           ${answeredSql('?2', at)} AS has_verdict,
           ${refusedCommitsSql('?2', at)} AS refused_commits,
           ${endedWithoutVerdictSql('?2', at)} AS ended_without_verdict,
           (SELECT COUNT(*) FROM jobs
             WHERE kind = 'review' AND dedupe_key = ?5 AND state IN ('finished', 'failed', 'lost')
               AND json_extract(payload, '$.base_ref') = ?4) AS ended`,
      )
      .bind(pull.projectSlug, role, pull.headSha, pull.baseRef, dedupeKey, pull.number)
      .first<{
        has_verdict: number;
        ended: number;
        refused_commits: number;
        ended_without_verdict: number;
      }>();
    return {
      hasVerdict: row?.has_verdict === 1,
      ended: row?.ended ?? 0,
      refusedCommits: row?.refused_commits ?? 0,
      endedWithoutVerdict: row?.ended_without_verdict ?? 0,
    };
  }
}
