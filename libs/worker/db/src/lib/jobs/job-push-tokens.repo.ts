import {
  JOB_PUSH_PENDING_SECONDS,
  JOB_PUSH_SETTLE_GRACE_SECONDS,
  JOB_PUSH_TOKENS_PER_HOUR,
  JOB_PUSH_UNKNOWN_TOKENS_MAX,
  type ChildBase,
  type ItemStatus,
  type JobPushOutcome,
  type TrackerMode,
} from '@shared/contracts';
import { auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';
import { operatorStopSelectSql } from '../operator-stops.repo';
import { accountNotStoppedSql } from '../team-config/claim-admission';
import { RUNNER_STILL_ALLOWS_SQL } from './jobs.repo';

/**
 * Push tokens of `task` jobs (#1371 token slice 1, migrations 0076 and 0079). The only reader and writer of `job_push_branches`
 * and `job_push_tokens`. No token, hash or part of one is ever passed in: a row records the request, whether a token
 * was handed out, its expiry and its runner's report.
 *
 * The rules that must hold when two requests race are judged inside the INSERT itself, never by a read before it:
 * the runner still holds the live `task` job, its account has no open stop (#1559), its run is the project's live run and not stopping, its item is still
 * workable, no token of the job is live, fewer than `JOB_PUSH_UNKNOWN_TOKENS_MAX` lost ones can still be used, and the job asked
 * for fewer than `JOB_PUSH_TOKENS_PER_HOUR` in the last hour.
 * D1 runs one statement at a time, so of two concurrent requests one inserts and the other finds its row.
 */

/** The item statuses a push may be made for: worked on, approved by the owner, open. Not `blocked`, not `done`. */
export const PUSH_WORKABLE_STATUSES: readonly ItemStatus[] = Object.freeze(['approved', 'in-progress', 'qa']);

/**
 * Why a token row withheld its token: the scoped mint's failure, the job ended before it was handed out, or the
 * operator's `job-push-token` stop or the owner's stop of the account (#1559) was set while GitHub minted.
 */
export type JobPushFailure =
  | 'write-disabled'
  | 'permission-missing'
  | 'installation-missing'
  | 'scope-mismatch'
  | 'github-auth'
  | 'github-unavailable'
  | 'github-error'
  | 'internal'
  | 'job-ended'
  | 'stopped'
  | 'account-stopped';

/** What the route judges before the insert, read in one statement from the console's own rows. */
export interface JobPushFactsRecord {
  readonly repo: string;
  readonly repoId: number | null;
  readonly defaultBranch: string | null;
  readonly tracker: TrackerMode;
  /** The project's installation only while it is linked to the project's own account and not suspended. */
  readonly linkedInstallationId: number | null;
  /** The account has an open stop (#1559, "Stop everything"). */
  readonly accountStopped: boolean;
  readonly liveRunId: string | null;
  readonly stoppingAt: string | null;
  readonly item: {
    readonly status: ItemStatus;
    readonly closedAt: string | null;
    readonly approvedAt: string | null;
  } | null;
  /** The branch already stored for the job, if any. */
  readonly branch: { readonly branch: string; readonly repoId: number; readonly base: ChildBase } | null;
}

export interface JobPushRequest {
  readonly tokenId: string;
  readonly jobId: string;
  readonly accountId: string;
  readonly projectSlug: string;
  readonly runnerId: string;
  readonly installationId: number;
  readonly repoId: number;
  readonly itemNumber: number;
  readonly run: string;
  readonly base: ChildBase;
  /** The branch the console decided; stored once, so a later request answers the stored one. */
  readonly branch: string;
  readonly now: string;
}

export type JobPushRequestOutcome =
  /** `expectedHead` as the insert stored it: `absent`, or the sha of the job's latest reported push to its branch. */
  | { readonly kind: 'pending'; readonly branch: string; readonly expectedHead: string }
  /**
   * A token of the job is still live (asked for, neither settled nor expired), or too many settled `unknown` have not
   * expired yet. `tokenId` names it only when it was
   * issued to this same runner, which holds the job: a hand-over it never received can then be settled `unknown`.
   */
  | { readonly kind: 'live'; readonly until: string; readonly tokenId: string | null }
  /** The job asked for `JOB_PUSH_TOKENS_PER_HOUR` tokens in the last hour; `retryAt` is when the oldest leaves it. */
  | { readonly kind: 'rate'; readonly retryAt: string }
  /** The stored branch is another repository's (the project moved) or another job holds the branch name. */
  | { readonly kind: 'branch-conflict' }
  /** The job, its run or its item no longer admits a push: the route re-reads them to say which. */
  | { readonly kind: 'not-admitted' };

export interface JobPushTokenRecord {
  readonly id: string;
  readonly jobId: string;
  readonly accountId: string;
  readonly runnerId: string;
  readonly repoId: number;
  readonly branch: string;
  readonly expectedHead: string;
  readonly status: 'pending' | 'issued' | 'withheld';
  readonly expiresAt: string;
  readonly failure: JobPushFailure | null;
  readonly outcome: JobPushOutcome | null;
  readonly pushedSha: string | null;
  readonly revoked: boolean | null;
  readonly settledAt: string | null;
}

export interface JobPushSettle {
  readonly tokenId: string;
  readonly jobId: string;
  readonly runnerId: string;
  readonly outcome: JobPushOutcome;
  readonly sha: string | null;
  readonly revoked: boolean;
  readonly now: string;
  readonly audit: NewAuditEvent;
}

export type JobPushSettleOutcome =
  | { readonly kind: 'settled'; readonly record: JobPushTokenRecord }
  /** The same report again: answered from the stored row, nothing written. */
  | { readonly kind: 'replayed'; readonly record: JobPushTokenRecord }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'not-issued' }
  | { readonly kind: 'late' }
  | { readonly kind: 'conflict'; readonly record: JobPushTokenRecord };

interface TokenRow {
  id: string;
  job_id: string;
  account_id: string;
  runner_id: string;
  repo_id: number;
  branch: string;
  expected_head: string;
  status: 'pending' | 'issued' | 'withheld';
  expires_at: string;
  failure: JobPushFailure | null;
  outcome: JobPushOutcome | null;
  pushed_sha: string | null;
  revoked: number | null;
  settled_at: string | null;
}

const TOKEN_COLUMNS = `id, job_id, account_id, runner_id, repo_id, branch, expected_head, status, expires_at, failure,
  outcome, pushed_sha, revoked, settled_at`;

function tokenRecordOf(row: TokenRow): JobPushTokenRecord {
  return {
    id: row.id,
    jobId: row.job_id,
    accountId: row.account_id,
    runnerId: row.runner_id,
    repoId: row.repo_id,
    branch: row.branch,
    expectedHead: row.expected_head,
    status: row.status,
    expiresAt: row.expires_at,
    failure: row.failure,
    outcome: row.outcome,
    pushedSha: row.pushed_sha,
    revoked: row.revoked === null ? null : row.revoked === 1,
    settledAt: row.settled_at,
  };
}

const plusSeconds = (iso: string, seconds: number): string =>
  new Date(Date.parse(iso) + seconds * 1000).toISOString();

const WORKABLE_LIST = PUSH_WORKABLE_STATUSES.map((status) => `'${status}'`).join(', ');

/** Over `jobs`: its project is not archived. Push tokens follow the archived state, as read tokens do. */
const PROJECT_ACTIVE_SQL = `EXISTS (
    SELECT 1 FROM projects p WHERE p.slug = jobs.project_slug AND p.archived_at IS NULL)`;

/**
 * The terms a token request needs at its insert, over the request's placeholders: ?1 job, ?2 runner, ?3 now,
 * ?4 project, ?5 run, ?6 item number. The job is this runner's live `task` job inside its lease under its stored scope,
 * of an account with no open stop and a project not archived, its run is the project's live run and not stopping, its
 * item is open, approved and workable.
 */
const ADMITTED_SQL = `EXISTS (
    SELECT 1 FROM jobs
    WHERE jobs.id = ?1 AND jobs.runner_id = ?2 AND jobs.kind = 'task' AND jobs.state IN ('claimed', 'running')
      AND jobs.lease_until >= ?3 AND jobs.project_slug = ?4 AND ${RUNNER_STILL_ALLOWS_SQL}
      AND ${accountNotStoppedSql('jobs.account_id')} AND ${PROJECT_ACTIVE_SQL})
  AND EXISTS (
    SELECT 1 FROM team_state ts
    WHERE ts.project_slug = ?4 AND ts.orchestrate_run_id = ?5 AND ts.orchestrate_stopping_at IS NULL)
  AND EXISTS (
    SELECT 1 FROM items i
    WHERE i.project_slug = ?4 AND i.number = ?6 AND i.closed_at IS NULL AND i.approved_at IS NOT NULL
      AND i.status IN (${WORKABLE_LIST}))`;

/**
 * The head the next push of a job expects, over the branch row `b`: the sha of the job's latest settled `pushed` row on
 * its stored branch and repository, else `absent`. Only this job's own reports count. A push whose report never arrived,
 * or whose token was settled `unknown` (possibly used), leaves the earlier expectation in place, so GitHub's lease
 * refuses the next push instead of overwriting it.
 */
const EXPECTED_HEAD_SQL = `COALESCE((
    SELECT p.pushed_sha FROM job_push_tokens p
    WHERE p.job_id = b.job_id AND p.repo_id = b.repo_id AND p.branch = b.branch AND p.outcome = 'pushed'
    ORDER BY p.requested_at DESC, p.id DESC LIMIT 1), 'absent')`;

/** The operator's stop of this path (migration 0076 admits the name); re-judged where a token is handed out. */
const NOT_STOPPED_SQL = `NOT EXISTS (${operatorStopSelectSql('job-push-token')})`;

export class JobPushTokensRepo {
  constructor(private readonly db: D1Database) {}

  /** The project, run, item and stored branch of a job, in one read; `null` when the project is gone or archived. */
  async factsOf(job: {
    readonly id: string;
    readonly projectSlug: string;
    readonly itemNumber: number;
  }): Promise<JobPushFactsRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT p.repo, p.repo_id, p.default_branch, p.tracker,
           (SELECT CAST(inst.installation_id AS INTEGER) FROM installations inst
            WHERE inst.provider = p.provider AND inst.installation_id = CAST(p.installation_id AS TEXT)
              AND inst.account_id = p.account_id AND inst.unlinked_at IS NULL AND inst.suspended_at IS NULL)
             AS linked_installation_id,
           ${accountNotStoppedSql('p.account_id')} AS account_running,
           ts.orchestrate_run_id, ts.orchestrate_stopping_at,
           i.status AS item_status, i.closed_at AS item_closed_at, i.approved_at AS item_approved_at,
           b.branch AS stored_branch, b.repo_id AS stored_repo_id, b.base AS stored_base
         FROM projects p
         LEFT JOIN team_state ts ON ts.project_slug = p.slug
         LEFT JOIN items i ON i.project_slug = p.slug AND i.number = ?3
         LEFT JOIN job_push_branches b ON b.job_id = ?2
         WHERE p.slug = ?1 AND p.archived_at IS NULL`,
      )
      .bind(job.projectSlug, job.id, job.itemNumber)
      .first<{
        repo: string;
        repo_id: number | null;
        default_branch: string | null;
        tracker: TrackerMode;
        linked_installation_id: number | null;
        account_running: number;
        orchestrate_run_id: string | null;
        orchestrate_stopping_at: string | null;
        item_status: ItemStatus | null;
        item_closed_at: string | null;
        item_approved_at: string | null;
        stored_branch: string | null;
        stored_repo_id: number | null;
        stored_base: ChildBase | null;
      }>();
    if (row === null) {
      return null;
    }
    return {
      repo: row.repo,
      repoId: row.repo_id,
      defaultBranch: row.default_branch,
      tracker: row.tracker,
      linkedInstallationId: row.linked_installation_id,
      accountStopped: row.account_running !== 1,
      liveRunId: row.orchestrate_run_id,
      stoppingAt: row.orchestrate_stopping_at,
      item:
        row.item_status === null
          ? null
          : { status: row.item_status, closedAt: row.item_closed_at, approvedAt: row.item_approved_at },
      branch:
        row.stored_branch === null || row.stored_repo_id === null || row.stored_base === null
          ? null
          : { branch: row.stored_branch, repoId: row.stored_repo_id, base: row.stored_base },
    };
  }

  /**
   * Stores the job's branch (first request only) and a `pending` token row, in one batch whose INSERTs judge every
   * rule that a concurrent request or a cancel could break. The row's `expires_at` is the mint's deadline until
   * `markIssued` replaces it with GitHub's expiry.
   */
  async request(request: JobPushRequest): Promise<JobPushRequestOutcome> {
    const hourAgo = plusSeconds(request.now, -3600);
    const pendingUntil = plusSeconds(request.now, JOB_PUSH_PENDING_SECONDS);
    const common = [
      request.jobId,
      request.runnerId,
      request.now,
      request.projectSlug,
      request.run,
      request.itemNumber,
    ] as const;
    try {
      const [, inserted] = await this.db.batch([
        this.db
          .prepare(
            `INSERT INTO job_push_branches (job_id, account_id, project_slug, repo_id, item_number, kind, base, branch,
               created_at)
             SELECT ?1, ?7, ?4, ?8, ?6, 'new', ?9, ?10, ?3
             WHERE NOT EXISTS (SELECT 1 FROM job_push_branches WHERE job_id = ?1) AND ${ADMITTED_SQL}`,
          )
          .bind(...common, request.accountId, request.repoId, request.base, request.branch),
        this.db
          .prepare(
            `INSERT INTO job_push_tokens (id, job_id, account_id, runner_id, installation_id, repo_id, branch,
               expected_head, requested_at, status, expires_at)
             SELECT ?7, b.job_id, ?8, ?2, ?9, b.repo_id, b.branch, ${EXPECTED_HEAD_SQL}, ?3, 'pending', ?10
             FROM job_push_branches b
             WHERE b.job_id = ?1 AND b.repo_id = ?11 AND b.account_id = ?8 AND ${ADMITTED_SQL}
               AND NOT EXISTS (
                 SELECT 1 FROM job_push_tokens t WHERE t.job_id = ?1 AND t.settled_at IS NULL AND t.expires_at > ?3)
               AND (SELECT COUNT(*) FROM job_push_tokens t
                 WHERE t.job_id = ?1 AND t.outcome = 'unknown' AND t.expires_at > ?3) < ?14
               AND (SELECT COUNT(*) FROM job_push_tokens t WHERE t.job_id = ?1 AND t.requested_at > ?12) < ?13`,
          )
          .bind(
            ...common,
            request.tokenId,
            request.accountId,
            request.installationId,
            pendingUntil,
            request.repoId,
            hourAgo,
            JOB_PUSH_TOKENS_PER_HOUR,
            JOB_PUSH_UNKNOWN_TOKENS_MAX,
          ),
      ]);
      if (inserted?.meta.changes === 1) {
        const stored = await this.findToken(request.tokenId);
        if (stored === null) {
          throw new Error('the inserted push token row is missing');
        }
        return { kind: 'pending', branch: stored.branch, expectedHead: stored.expectedHead };
      }
    } catch (error: unknown) {
      // Another job holds this branch name in the repository (0076's unique index): nothing was written.
      if (error instanceof Error && /UNIQUE constraint failed: job_push_branches/.test(error.message)) {
        return { kind: 'branch-conflict' };
      }
      throw error;
    }
    return this.refusalOf(request, hourAgo);
  }

  /** Which term of the insert held, read only after it wrote nothing. */
  private async refusalOf(request: JobPushRequest, hourAgo: string): Promise<JobPushRequestOutcome> {
    const row = await this.db
      .prepare(
        `SELECT
           ${ADMITTED_SQL} AS admitted,
           (SELECT repo_id FROM job_push_branches WHERE job_id = ?1) AS stored_repo_id,
           (SELECT MAX(expires_at) FROM job_push_tokens t WHERE t.job_id = ?1 AND t.settled_at IS NULL
              AND t.expires_at > ?3) AS live_until,
           (SELECT t.id FROM job_push_tokens t WHERE t.job_id = ?1 AND t.runner_id = ?2 AND t.status = 'issued'
              AND t.settled_at IS NULL AND t.expires_at > ?3 ORDER BY t.requested_at DESC LIMIT 1) AS live_issued_id,
           (SELECT COUNT(*) FROM job_push_tokens t WHERE t.job_id = ?1 AND t.outcome = 'unknown'
              AND t.expires_at > ?3) AS unknown_unexpired,
           (SELECT MIN(expires_at) FROM job_push_tokens t WHERE t.job_id = ?1 AND t.outcome = 'unknown'
              AND t.expires_at > ?3) AS unknown_until,
           (SELECT COUNT(*) FROM job_push_tokens t WHERE t.job_id = ?1 AND t.requested_at > ?7) AS recent,
           (SELECT MIN(requested_at) FROM job_push_tokens t WHERE t.job_id = ?1 AND t.requested_at > ?7) AS oldest`,
      )
      .bind(
        request.jobId,
        request.runnerId,
        request.now,
        request.projectSlug,
        request.run,
        request.itemNumber,
        hourAgo,
      )
      .first<{
        admitted: number;
        stored_repo_id: number | null;
        live_until: string | null;
        live_issued_id: string | null;
        unknown_unexpired: number;
        unknown_until: string | null;
        recent: number;
        oldest: string | null;
      }>();
    if (row === null || row.admitted !== 1) {
      return { kind: 'not-admitted' };
    }
    if (row.stored_repo_id !== null && row.stored_repo_id !== request.repoId) {
      return { kind: 'branch-conflict' };
    }
    if (row.live_until !== null) {
      // `admitted` above: the asking runner holds the job now, so naming its own issued token reveals nothing new.
      return { kind: 'live', until: row.live_until, tokenId: row.live_issued_id };
    }
    if (row.unknown_unexpired >= JOB_PUSH_UNKNOWN_TOKENS_MAX && row.unknown_until !== null) {
      return { kind: 'live', until: row.unknown_until, tokenId: null };
    }
    if (row.recent >= JOB_PUSH_TOKENS_PER_HOUR && row.oldest !== null) {
      return { kind: 'rate', retryAt: plusSeconds(row.oldest, 3600) };
    }
    return { kind: 'not-admitted' };
  }

  /**
   * The pending row becomes `issued` with GitHub's expiry, and its audit row lands with it, only while the job is
   * still the runner's live `task` job, the mint's deadline has not passed and neither the operator's stop nor a stop of
   * the account is set. `false`: the caller revokes the token and withholds it.
   */
  async markIssued(tokenId: string, expiresAt: string, now: string, audit: NewAuditEvent): Promise<boolean> {
    const [update] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE job_push_tokens SET status = 'issued', expires_at = ?2
             WHERE id = ?1 AND status = 'pending' AND expires_at >= ?3
               AND EXISTS (
                 SELECT 1 FROM jobs
                 WHERE jobs.id = job_push_tokens.job_id AND jobs.runner_id = job_push_tokens.runner_id
                   AND jobs.state IN ('claimed', 'running') AND jobs.lease_until >= ?3 AND ${RUNNER_STILL_ALLOWS_SQL}
                   AND ${accountNotStoppedSql('jobs.account_id')} AND ${PROJECT_ACTIVE_SQL})
               AND ${NOT_STOPPED_SQL}`,
          )
          .bind(tokenId, expiresAt, now),
        audit,
      ),
    ]);
    return update?.meta.changes === 1;
  }

  /** No token reached the runner: the row is settled at once as `withheld`, so the job is not blocked by it. */
  async withhold(
    tokenId: string,
    failure: JobPushFailure,
    now: string,
    audit: NewAuditEvent,
  ): Promise<boolean> {
    const [update] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE job_push_tokens SET status = 'withheld', failure = ?2, settled_at = ?3
             WHERE id = ?1 AND status IN ('pending', 'issued') AND settled_at IS NULL`,
          )
          .bind(tokenId, failure, now),
        audit,
      ),
    ]);
    return update?.meta.changes === 1;
  }

  async findToken(tokenId: string): Promise<JobPushTokenRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${TOKEN_COLUMNS} FROM job_push_tokens WHERE id = ?1`)
      .bind(tokenId)
      .first<TokenRow>();
    return row === null ? null : tokenRecordOf(row);
  }

  /**
   * The runner's report of one issued token: taken once, from the token's own runner, until
   * `JOB_PUSH_SETTLE_GRACE_SECONDS` after the token's expiry, whether or not it still holds the job. The same report
   * again answers the stored row; a different one is a conflict.
   */
  async settle(settle: JobPushSettle): Promise<JobPushSettleOutcome> {
    const lateFrom = plusSeconds(settle.now, -JOB_PUSH_SETTLE_GRACE_SECONDS);
    const [update] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE job_push_tokens SET outcome = ?4, pushed_sha = ?5, revoked = ?6, settled_at = ?7
             WHERE id = ?1 AND job_id = ?2 AND runner_id = ?3 AND status = 'issued' AND outcome IS NULL
               AND expires_at >= ?8`,
          )
          .bind(
            settle.tokenId,
            settle.jobId,
            settle.runnerId,
            settle.outcome,
            settle.sha,
            settle.revoked ? 1 : 0,
            settle.now,
            lateFrom,
          ),
        settle.audit,
      ),
    ]);
    const stored = await this.findToken(settle.tokenId);
    if (stored === null || stored.jobId !== settle.jobId || stored.runnerId !== settle.runnerId) {
      return { kind: 'not-found' };
    }
    if (update?.meta.changes === 1) {
      return { kind: 'settled', record: stored };
    }
    if (stored.status !== 'issued') {
      return { kind: 'not-issued' };
    }
    if (stored.outcome === null) {
      return { kind: 'late' };
    }
    const same =
      stored.outcome === settle.outcome &&
      stored.pushedSha === settle.sha &&
      stored.revoked === settle.revoked;
    return same ? { kind: 'replayed', record: stored } : { kind: 'conflict', record: stored };
  }
}
