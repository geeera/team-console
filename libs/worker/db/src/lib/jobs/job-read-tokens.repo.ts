import {
  JOB_READ_PENDING_SECONDS,
  JOB_READ_SETTLE_GRACE_SECONDS,
  JOB_READ_TOKENS_PER_HOUR,
  JOB_READ_UNKNOWN_TOKENS_MAX,
  type JobReadOutcome,
} from '@shared/contracts';
import { auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';
import { operatorStopSelectSql } from '../operator-stops.repo';
import { accountNotStoppedSql } from '../team-config/claim-admission';
import { RUNNER_STILL_ALLOWS_SQL } from './jobs.repo';

/**
 * Read tokens for a runner's git (#1695, migration 0084). The only reader and writer of `job_read_tokens`. No token,
 * hash or part of one is ever passed in.
 *
 * As for push tokens, every rule two racing requests could break is judged inside the INSERT: the runner still holds
 * the live job, its account has no open stop, the project still has this repository on a linked installation, the
 * attempt has not had its token, none is live, and the job is under its caps.
 */

/** Why a token row withheld its token: the mint's failure, or what changed while GitHub minted. */
export type JobReadFailure =
  | 'switched-off'
  | 'permission-missing'
  | 'installation-missing'
  | 'scope-mismatch'
  | 'github-auth'
  | 'github-unavailable'
  | 'github-error'
  | 'internal'
  | 'job-ended'
  | 'repository-changed'
  | 'stopped'
  | 'account-stopped';

export interface JobReadFactsRecord {
  readonly repo: string;
  readonly repoId: number | null;
  /** The project's installation only while it is linked to the project's own account and not suspended. */
  readonly linkedInstallationId: number | null;
  readonly accountStopped: boolean;
}

export interface JobReadRequest {
  readonly tokenId: string;
  readonly jobId: string;
  readonly attempt: number;
  readonly accountId: string;
  readonly projectSlug: string;
  readonly runnerId: string;
  readonly installationId: number;
  readonly repoId: number;
  readonly now: string;
}

export type JobReadRequestOutcome =
  | { readonly kind: 'pending' }
  /**
   * A token of the job is still live, or too many settled `unknown` have not expired. `tokenId` only when it was issued
   * to this same runner, which holds the job: a hand-over it never received can then be settled `unknown`.
   */
  | { readonly kind: 'live'; readonly until: string; readonly tokenId: string | null }
  | { readonly kind: 'used' }
  | { readonly kind: 'rate'; readonly retryAt: string }
  /** The job, its account or its repository no longer admits a token: the caller re-reads them to say which. */
  | { readonly kind: 'not-admitted' };

export interface JobReadTokenRecord {
  readonly id: string;
  readonly jobId: string;
  readonly accountId: string;
  readonly runnerId: string;
  readonly repoId: number;
  readonly status: 'pending' | 'issued' | 'withheld';
  readonly expiresAt: string;
  readonly failure: JobReadFailure | null;
  readonly outcome: JobReadOutcome | null;
  readonly revoked: boolean | null;
  readonly settledAt: string | null;
}

export interface JobReadSettle {
  readonly tokenId: string;
  readonly jobId: string;
  readonly runnerId: string;
  readonly outcome: JobReadOutcome;
  readonly revoked: boolean;
  readonly now: string;
  readonly audit: NewAuditEvent;
}

export type JobReadSettleOutcome =
  | { readonly kind: 'settled'; readonly record: JobReadTokenRecord }
  /** The same report again: answered from the stored row, nothing written. */
  | { readonly kind: 'replayed'; readonly record: JobReadTokenRecord }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'not-issued' }
  | { readonly kind: 'late' }
  | { readonly kind: 'conflict'; readonly record: JobReadTokenRecord };

interface TokenRow {
  id: string;
  job_id: string;
  account_id: string;
  runner_id: string;
  repo_id: number;
  status: 'pending' | 'issued' | 'withheld';
  expires_at: string;
  failure: JobReadFailure | null;
  outcome: JobReadOutcome | null;
  revoked: number | null;
  settled_at: string | null;
}

function tokenRecordOf(row: TokenRow): JobReadTokenRecord {
  return {
    id: row.id,
    jobId: row.job_id,
    accountId: row.account_id,
    runnerId: row.runner_id,
    repoId: row.repo_id,
    status: row.status,
    expiresAt: row.expires_at,
    failure: row.failure,
    outcome: row.outcome,
    revoked: row.revoked === null ? null : row.revoked === 1,
    settledAt: row.settled_at,
  };
}

const plusSeconds = (iso: string, seconds: number): string =>
  new Date(Date.parse(iso) + seconds * 1000).toISOString();

/** Over `projects p`: its installation while linked to its own account and not suspended, else NULL. */
const LINKED_INSTALLATION_SQL = `(SELECT CAST(inst.installation_id AS INTEGER) FROM installations inst
    WHERE inst.provider = p.provider AND inst.installation_id = CAST(p.installation_id AS TEXT)
      AND inst.account_id = p.account_id AND inst.unlinked_at IS NULL AND inst.suspended_at IS NULL)`;

/**
 * Over `jobs`: its project, in its account and not archived, still has the repository and the linked installation of these
 * terms. Archiving a project ends no live job, so it is judged here.
 */
const repositoryHoldsSql = (repoId: string, installationId: string): string => `EXISTS (
    SELECT 1 FROM projects p
    WHERE p.slug = jobs.project_slug AND p.account_id = jobs.account_id AND p.archived_at IS NULL
      AND p.repo_id = ${repoId}
      AND ${LINKED_INSTALLATION_SQL} = ${installationId})`;

/** ?1 job, ?2 runner, ?3 now, ?4 attempt, ?5 repository, ?6 installation. */
const ADMITTED_SQL = `EXISTS (
    SELECT 1 FROM jobs
    WHERE jobs.id = ?1 AND jobs.runner_id = ?2 AND jobs.state IN ('claimed', 'running') AND jobs.lease_until >= ?3
      AND jobs.attempt = ?4 AND ${RUNNER_STILL_ALLOWS_SQL} AND ${accountNotStoppedSql('jobs.account_id')}
      AND ${repositoryHoldsSql('?5', '?6')})`;

/**
 * The attempt had a token its runner held: one that was withheld or lost on the way does not count. One never reported
 * counts from its expiry; until then it is the live token.
 */
const USED_SQL = `EXISTS (
    SELECT 1 FROM job_read_tokens t
    WHERE t.job_id = ?1 AND t.attempt = ?4 
      AND ((t.outcome IS NOT NULL AND t.outcome <> 'unknown')
        OR (t.status = 'issued' AND t.settled_at IS NULL AND t.expires_at <= ?3)))`;

const NOT_STOPPED_SQL = `NOT EXISTS (${operatorStopSelectSql('job-read-token')})`;

export class JobReadTokensRepo {
  constructor(private readonly db: D1Database) {}

  /** `null` when the account has no such active project. */
  async factsOf(accountId: string, projectSlug: string): Promise<JobReadFactsRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT p.repo, p.repo_id, ${LINKED_INSTALLATION_SQL} AS linked_installation_id,
           ${accountNotStoppedSql('p.account_id')} AS account_running
         FROM projects p WHERE p.slug = ?1 AND p.account_id = ?2 AND p.archived_at IS NULL`,
      )
      .bind(projectSlug, accountId)
      .first<{
        repo: string;
        repo_id: number | null;
        linked_installation_id: number | null;
        account_running: number;
      }>();
    return row === null
      ? null
      : {
          repo: row.repo,
          repoId: row.repo_id,
          linkedInstallationId: row.linked_installation_id,
          accountStopped: row.account_running !== 1,
        };
  }

  /** Stores a `pending` row, or says why not. Its `expires_at` is the mint's deadline until `markIssued`. */
  async request(request: JobReadRequest): Promise<JobReadRequestOutcome> {
    const hourAgo = plusSeconds(request.now, -3600);
    const terms = [
      request.jobId,
      request.runnerId,
      request.now,
      request.attempt,
      request.repoId,
      request.installationId,
    ] as const;
    const inserted = await this.db
      .prepare(
        `INSERT INTO job_read_tokens (id, job_id, attempt, account_id, runner_id, installation_id, repo_id,
           requested_at, status, expires_at)
         SELECT ?7, ?1, ?4, ?8, ?2, ?6, ?5, ?3, 'pending', ?9
         WHERE ${ADMITTED_SQL} AND NOT ${USED_SQL}
           AND NOT EXISTS (
             SELECT 1 FROM job_read_tokens t WHERE t.job_id = ?1 AND t.settled_at IS NULL AND t.expires_at > ?3)
           AND (SELECT COUNT(*) FROM job_read_tokens t
             WHERE t.job_id = ?1 AND t.outcome = 'unknown' AND t.expires_at > ?3) < ?10
           AND (SELECT COUNT(*) FROM job_read_tokens t WHERE t.job_id = ?1 AND t.requested_at > ?11) < ?12`,
      )
      .bind(
        ...terms,
        request.tokenId,
        request.accountId,
        plusSeconds(request.now, JOB_READ_PENDING_SECONDS),
        JOB_READ_UNKNOWN_TOKENS_MAX,
        hourAgo,
        JOB_READ_TOKENS_PER_HOUR,
      )
      .run();
    return inserted.meta.changes === 1 ? { kind: 'pending' } : this.refusalOf(terms, hourAgo);
  }

  /** Which term of the insert held, read only after it wrote nothing. */
  private async refusalOf(
    terms: readonly [string, string, string, number, number, number],
    hourAgo: string,
  ): Promise<JobReadRequestOutcome> {
    const row = await this.db
      .prepare(
        `SELECT ${ADMITTED_SQL} AS admitted, ${USED_SQL} AS used,
           (SELECT MAX(t.expires_at) FROM job_read_tokens t WHERE t.job_id = ?1 AND t.settled_at IS NULL
              AND t.expires_at > ?3) AS live_until,
           (SELECT t.id FROM job_read_tokens t WHERE t.job_id = ?1 AND t.runner_id = ?2 AND t.status = 'issued'
              AND t.settled_at IS NULL AND t.expires_at > ?3 ORDER BY t.requested_at DESC LIMIT 1) AS live_issued_id,
           (SELECT COUNT(*) FROM job_read_tokens t WHERE t.job_id = ?1 AND t.outcome = 'unknown'
              AND t.expires_at > ?3) AS unknown_unexpired,
           (SELECT MIN(t.expires_at) FROM job_read_tokens t WHERE t.job_id = ?1 AND t.outcome = 'unknown'
              AND t.expires_at > ?3) AS unknown_until,
           (SELECT COUNT(*) FROM job_read_tokens t WHERE t.job_id = ?1 AND t.requested_at > ?7) AS recent,
           (SELECT MIN(t.requested_at) FROM job_read_tokens t WHERE t.job_id = ?1 AND t.requested_at > ?7) AS oldest`,
      )
      .bind(...terms, hourAgo)
      .first<{
        admitted: number;
        used: number;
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
    if (row.used === 1) {
      return { kind: 'used' };
    }
    if (row.live_until !== null) {
      // `admitted` above: the asking runner holds the job now, so naming its own issued token reveals nothing new.
      return { kind: 'live', until: row.live_until, tokenId: row.live_issued_id };
    }
    if (row.unknown_unexpired >= JOB_READ_UNKNOWN_TOKENS_MAX && row.unknown_until !== null) {
      return { kind: 'live', until: row.unknown_until, tokenId: null };
    }
    if (row.recent >= JOB_READ_TOKENS_PER_HOUR && row.oldest !== null) {
      return { kind: 'rate', retryAt: plusSeconds(row.oldest, 3600) };
    }
    return { kind: 'not-admitted' };
  }

  /**
   * The pending row becomes `issued` with GitHub's expiry, and its audit row lands with it, only while everything the
   * request was admitted for still holds, the mint's deadline has not passed and the operator's stop is not set.
   * `false`: the caller revokes the token and withholds it.
   */
  async markIssued(tokenId: string, expiresAt: string, now: string, audit: NewAuditEvent): Promise<boolean> {
    const [update] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE job_read_tokens SET status = 'issued', expires_at = ?2
             WHERE id = ?1 AND status = 'pending' AND expires_at >= ?3
               AND EXISTS (
                 SELECT 1 FROM jobs
                 WHERE jobs.id = job_read_tokens.job_id AND jobs.runner_id = job_read_tokens.runner_id
                   AND jobs.attempt = job_read_tokens.attempt AND jobs.state IN ('claimed', 'running')
                   AND jobs.lease_until >= ?3 AND ${RUNNER_STILL_ALLOWS_SQL}
                   AND ${accountNotStoppedSql('jobs.account_id')}
                   AND ${repositoryHoldsSql('job_read_tokens.repo_id', 'job_read_tokens.installation_id')})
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
    failure: JobReadFailure,
    now: string,
    audit: NewAuditEvent,
  ): Promise<boolean> {
    const [update] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE job_read_tokens SET status = 'withheld', failure = ?2, settled_at = ?3
             WHERE id = ?1 AND status IN ('pending', 'issued') AND settled_at IS NULL`,
          )
          .bind(tokenId, failure, now),
        audit,
      ),
    ]);
    return update?.meta.changes === 1;
  }

  async findToken(tokenId: string): Promise<JobReadTokenRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT id, job_id, account_id, runner_id, repo_id, status, expires_at, failure, outcome, revoked, settled_at
         FROM job_read_tokens WHERE id = ?1`,
      )
      .bind(tokenId)
      .first<TokenRow>();
    return row === null ? null : tokenRecordOf(row);
  }

  /**
   * The runner's report of one issued token: taken once, from the token's own runner, until
   * `JOB_READ_SETTLE_GRACE_SECONDS` after its expiry, whether or not it still holds the job.
   */
  async settle(settle: JobReadSettle): Promise<JobReadSettleOutcome> {
    const [update] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE job_read_tokens SET outcome = ?4, revoked = ?5, settled_at = ?6
             WHERE id = ?1 AND job_id = ?2 AND runner_id = ?3 AND status = 'issued' AND outcome IS NULL
               AND expires_at >= ?7`,
          )
          .bind(
            settle.tokenId,
            settle.jobId,
            settle.runnerId,
            settle.outcome,
            settle.revoked ? 1 : 0,
            settle.now,
            plusSeconds(settle.now, -JOB_READ_SETTLE_GRACE_SECONDS),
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
    return stored.outcome === settle.outcome && stored.revoked === settle.revoked
      ? { kind: 'replayed', record: stored }
      : { kind: 'conflict', record: stored };
  }
}
