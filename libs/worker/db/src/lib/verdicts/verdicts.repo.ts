import type { ReviewJobRole, SprintCiState, Verdict } from '@shared/contracts';
import { auditEventStatement, type NewAuditEvent } from '../accounts/audit.repo';
import { isConstraintError } from '../tracker/constraint-error';
import { verdictsInForceSql } from './verdict-in-force';

/**
 * Review verdicts (#1102, Phase 2-C S1; migration 0055): the only reader and writer of `verdicts`. A row is written
 * once, by `record`, after the route verified the signature; the head and the job are judged again inside the INSERT,
 * and the key and the nonce by 0055's triggers, so a move between the route's reads and the write records nothing.
 */

/** The pull request a verdict is about, as the console mirrors it. */
export interface VerdictTargetRecord {
  readonly id: number;
  readonly state: 'open' | 'closed' | 'merged';
  readonly headSha: string;
  readonly baseRef: string;
  /** `null` until a delivery or a sync recorded where the head comes from. */
  readonly headFork: boolean | null;
}

export interface NewVerdict {
  readonly id: string;
  readonly accountId: string;
  readonly projectSlug: string;
  readonly pullRequestId: number;
  readonly prNumber: number;
  readonly headSha: string;
  /** The base branch the console gave the review job. */
  readonly baseRef: string;
  readonly role: ReviewJobRole;
  readonly verdict: Verdict;
  readonly body: string;
  readonly bodySha256: string;
  readonly jobId: string;
  readonly runnerId: string;
  readonly roleKeyId: number;
  readonly payload: string;
  readonly signature: string;
  readonly nonce: string;
  readonly env: string;
  readonly issuedAt: string;
  readonly createdAt: string;
}

export interface VerdictRecord extends Omit<
  NewVerdict,
  'accountId' | 'projectSlug' | 'pullRequestId' | 'baseRef'
> {
  readonly pullRequestId: number;
  /** `null` on a row written before migration 0080: such an approval never counts as current. */
  readonly baseRef: string | null;
}

/**
 * Whether a verdict counts for the pull request as it stands: given for this head and, unless it asks for changes,
 * onto this base. "Changes requested" holds on its commit whatever the base (#1567).
 */
export function isVerdictCurrent(
  verdict: Pick<VerdictRecord, 'headSha' | 'baseRef' | 'verdict'>,
  target: { readonly headSha: string; readonly baseRef: string },
): boolean {
  return (
    verdict.headSha === target.headSha &&
    (verdict.verdict === 'changes-requested' || verdict.baseRef === target.baseRef)
  );
}

/**
 * What `record` did: `recorded`; `given` the job gave its verdict before;
 * `replay` the nonce was used before; `key` the role key is no longer the runner's live
 * key for the role; `stale` the head or the base moved, or the pull request closed; `binding` the job is no longer running on its
 * runner. Nothing is written on any but `recorded`, the audit row included.
 */
export type VerdictWrite = 'recorded' | 'given' | 'replay' | 'key' | 'stale' | 'binding';

/** A role's verdict in force on one pull request, without its text or signer (#1153). */
export interface VerdictInForceRecord {
  readonly role: ReviewJobRole;
  readonly verdict: Verdict;
  /** `isVerdictCurrent` for the pull request now. */
  readonly current: boolean;
  readonly createdAt: string;
}

/** A pull request of the team graph with each role's verdict in force. */
export interface GraphPullRequestRecord {
  readonly state: 'open' | 'closed' | 'merged';
  readonly ciState: SprintCiState;
  readonly verdicts: readonly VerdictInForceRecord[];
}

/** An ancestor of a job, nearest first. */
export interface JobAncestorRecord {
  readonly id: string;
  readonly kind: string;
}

/** Deeper than any lineage the console mints (a run's step → a review); a longer chain is refused as unknown. */
export const JOB_LINEAGE_MAX_DEPTH = 16;

interface VerdictRow {
  id: string;
  pull_request_id: number;
  pr_number: number;
  head_sha: string;
  base_ref: string | null;
  role: ReviewJobRole;
  verdict: Verdict;
  body: string;
  body_sha256: string;
  job_id: string;
  runner_id: string;
  role_key_id: number;
  payload: string;
  signature: string;
  nonce: string;
  env: string;
  issued_at: string;
  created_at: string;
}

const COLUMNS =
  'id, pull_request_id, pr_number, head_sha, base_ref, role, verdict, body, body_sha256, job_id, runner_id, role_key_id, ' +
  'payload, signature, nonce, env, issued_at, created_at';

function toRecord(row: VerdictRow): VerdictRecord {
  return {
    id: row.id,
    pullRequestId: row.pull_request_id,
    prNumber: row.pr_number,
    headSha: row.head_sha,
    baseRef: row.base_ref,
    role: row.role,
    verdict: row.verdict,
    body: row.body,
    bodySha256: row.body_sha256,
    jobId: row.job_id,
    runnerId: row.runner_id,
    roleKeyId: row.role_key_id,
    payload: row.payload,
    signature: row.signature,
    nonce: row.nonce,
    env: row.env,
    issuedAt: row.issued_at,
    createdAt: row.created_at,
  };
}

export class VerdictsRepo {
  constructor(private readonly db: D1Database) {}

  async targetOf(slug: string, number: number): Promise<VerdictTargetRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT id, state, head_sha, base_ref, head_fork FROM pull_requests WHERE project_slug = ?1 AND number = ?2`,
      )
      .bind(slug, number)
      .first<{
        id: number;
        state: VerdictTargetRecord['state'];
        head_sha: string;
        base_ref: string;
        head_fork: number | null;
      }>();
    return row === null
      ? null
      : {
          id: row.id,
          state: row.state,
          headSha: row.head_sha,
          baseRef: row.base_ref,
          headFork: row.head_fork === null ? null : row.head_fork === 1,
        };
  }

  /**
   * The job's ancestors by `parent_job_id`, nearest first, within its project, at most `JOB_LINEAGE_MAX_DEPTH + 1`
   * (one past the bound, so the caller can tell a chain that is too long from one that ends).
   */
  async ancestorsOf(slug: string, jobId: string): Promise<JobAncestorRecord[]> {
    const { results } = await this.db
      .prepare(
        `WITH RECURSIVE lineage (id, kind, parent, depth) AS (
           SELECT p.id, p.kind, p.parent_job_id, 1 FROM jobs j JOIN jobs p ON p.id = j.parent_job_id
           WHERE j.id = ?2 AND j.project_slug = ?1
           UNION ALL
           SELECT p.id, p.kind, p.parent_job_id, lineage.depth + 1 FROM lineage JOIN jobs p ON p.id = lineage.parent
           WHERE lineage.depth <= ?3
         )
         SELECT id, kind FROM lineage ORDER BY depth`,
      )
      .bind(slug, jobId, JOB_LINEAGE_MAX_DEPTH)
      .all<JobAncestorRecord>();
    return results;
  }

  /**
   * Writes the verdict and its audit row in one batch. The INSERT happens only while the pull request is open on the
   * signed head and the reviewed base and the job is running on the runner that signed, under the token that asked (#580's in-batch
   * re-judgement: a cancel or revoke since authentication wins); the audit row only when the INSERT did.
   */
  async record(verdict: NewVerdict, jobTokenHash: string, audit: NewAuditEvent): Promise<VerdictWrite> {
    const insert = this.db
      .prepare(
        `INSERT INTO verdicts (id, account_id, project_slug, pull_request_id, pr_number, head_sha, role, verdict, body,
           body_sha256, job_id, runner_id, role_key_id, payload, signature, nonce, env, issued_at, created_at, base_ref)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?21
         WHERE EXISTS (
             SELECT 1 FROM pull_requests
             WHERE id = ?4 AND project_slug = ?3 AND head_sha = ?6 AND base_ref = ?21 AND state = 'open'
               AND head_fork IS NOT 1)
           AND EXISTS (
             SELECT 1 FROM jobs
             WHERE id = ?11 AND project_slug = ?3 AND kind = 'review' AND state = 'running' AND runner_id = ?12
               AND token_hash = ?20)`,
      )
      .bind(
        verdict.id,
        verdict.accountId,
        verdict.projectSlug,
        verdict.pullRequestId,
        verdict.prNumber,
        verdict.headSha,
        verdict.role,
        verdict.verdict,
        verdict.body,
        verdict.bodySha256,
        verdict.jobId,
        verdict.runnerId,
        verdict.roleKeyId,
        verdict.payload,
        verdict.signature,
        verdict.nonce,
        verdict.env,
        verdict.issuedAt,
        verdict.createdAt,
        jobTokenHash,
        verdict.baseRef,
      );
    let inserted: number;
    try {
      const [write] = await this.db.batch([
        insert,
        auditEventStatement(this.db, audit, {
          exists: 'SELECT 1 FROM verdicts WHERE id = ?9',
          params: [verdict.id],
        }),
      ]);
      inserted = write?.meta.changes ?? 0;
    } catch (error: unknown) {
      if (isConstraintError(error, 'a review job gives one verdict')) {
        return 'given';
      }
      if (
        isConstraintError(error, 'a verdict nonce is used once') ||
        isConstraintError(error, 'UNIQUE constraint failed: verdicts.nonce')
      ) {
        return 'replay';
      }
      if (isConstraintError(error, 'a verdict needs a live role key')) {
        return 'key';
      }
      throw error;
    }
    if (inserted > 0) {
      return 'recorded';
    }
    // Nothing was written: tell a moved pull request from a job that stopped running, for the caller's refusal.
    const target = await this.db
      .prepare(
        `SELECT 1 AS hit FROM pull_requests WHERE id = ?1 AND head_sha = ?2 AND base_ref = ?3 AND state = 'open'`,
      )
      .bind(verdict.pullRequestId, verdict.headSha, verdict.baseRef)
      .first<{ hit: number }>();
    return target === null ? 'stale' : 'binding';
  }

  async findById(id: string): Promise<VerdictRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM verdicts WHERE id = ?1`)
      .bind(id)
      .first<VerdictRow>();
    return row === null ? null : toRecord(row);
  }

  /** The verdict of the pull request recorded last, on whatever head: by insertion, as clocks of two Workers may differ. */
  async newestIdOf(slug: string, number: number): Promise<string | null> {
    const row = await this.db
      .prepare(
        `SELECT v.id FROM verdicts v JOIN pull_requests p ON p.id = v.pull_request_id
         WHERE p.project_slug = ?1 AND p.number = ?2 ORDER BY v.rowid DESC LIMIT 1`,
      )
      .bind(slug, number)
      .first<{ id: string }>();
    return row?.id ?? null;
  }

  /** The verdict a review job gave (one since 0080; the first of an older job that gave more), or `null`. */
  async findByJob(jobId: string): Promise<VerdictRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM verdicts WHERE job_id = ?1 ORDER BY id LIMIT 1`)
      .bind(jobId)
      .first<VerdictRow>();
    return row === null ? null : toRecord(row);
  }

  /**
   * The verdict of each role in force on one pull request (the gate, #1103; `verdictInForceSql`), over the
   * `verdicts_latest` and `verdicts_commit` indexes. "Changes requested" may come from another pull request of the
   * project with the same head (#1567); whether it counts for the current head and base is the caller's to ask
   * (`isVerdictCurrent`).
   */
  async inForcePerRole(pullRequestId: number): Promise<VerdictRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM verdicts v
         WHERE v.id IN (
           SELECT f.id FROM pull_requests p CROSS JOIN verdicts f ON f.id IN ${verdictsInForceSql('p')} WHERE p.id = ?1)
         ORDER BY v.role`,
      )
      .bind(pullRequestId)
      .all<VerdictRow>();
    return results.map(toRecord);
  }

  /**
   * The team graph's pull requests (#1153): every open one and those merged or closed since `since`, each with the
   * verdict of each role in force (`inForcePerRole`'s choice), in one read for the project, never one per pull request. Enums and instants only: no body, runner or key.
   */
  async inForcePerRoleOfProject(slug: string, since: string): Promise<GraphPullRequestRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.id, p.state, p.ci_state, v.role, v.verdict, v.created_at,
           v.head_sha = p.head_sha AND (v.verdict = 'changes-requested' OR v.base_ref = p.base_ref) AS current
         FROM pull_requests p
         LEFT JOIN verdicts v ON v.id IN ${verdictsInForceSql('p')}
         WHERE p.project_slug = ?1
           AND (p.state = 'open' OR (p.state IN ('merged', 'closed') AND p.updated_at >= ?2))
         ORDER BY p.id, v.role`,
      )
      .bind(slug, since)
      .all<{
        id: number;
        state: GraphPullRequestRecord['state'];
        ci_state: SprintCiState;
        role: ReviewJobRole | null;
        verdict: Verdict | null;
        current: number | null;
        created_at: string | null;
      }>();
    const pulls = new Map<
      number,
      { state: GraphPullRequestRecord['state']; ciState: SprintCiState; verdicts: VerdictInForceRecord[] }
    >();
    for (const row of results) {
      const pull = pulls.get(row.id) ?? { state: row.state, ciState: row.ci_state, verdicts: [] };
      pulls.set(row.id, pull);
      if (row.role !== null && row.verdict !== null && row.created_at !== null) {
        pull.verdicts.push({
          role: row.role,
          verdict: row.verdict,
          current: row.current === 1,
          createdAt: row.created_at,
        });
      }
    }
    return [...pulls.values()];
  }

  /** One role's verdicts on one pull request, on whatever commit, newest first, at most `limit`. */
  async listOfRole(pullRequestId: number, role: ReviewJobRole, limit: number): Promise<VerdictRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM verdicts WHERE pull_request_id = ?1 AND role = ?2
         ORDER BY created_at DESC, id DESC LIMIT ?3`,
      )
      .bind(pullRequestId, role, limit)
      .all<VerdictRow>();
    return results.map(toRecord);
  }

  /** Every verdict on one pull request, newest first: the audit's read. */
  async listForPullRequest(pullRequestId: number): Promise<VerdictRecord[]> {
    const { results } = await this.db
      .prepare(`SELECT ${COLUMNS} FROM verdicts WHERE pull_request_id = ?1 ORDER BY created_at DESC, id DESC`)
      .bind(pullRequestId)
      .all<VerdictRow>();
    return results.map(toRecord);
  }
}
