import { MERGE_EVIDENCE_MIN_MERGES, type GateMergeEvidenceDto } from '@shared/contracts';
import { auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';
import { changesRequestedHoldsSql } from '../verdicts/verdict-in-force';

/**
 * "Changes requested" recorded after the verdict `newest` holds on the commit, on whichever pull request of the project
 * (#1567). The arguments are SQL expressions.
 */
const refusedSinceSql = (slug: string, headSha: string, newest: string): string => `EXISTS (
  SELECT 1 FROM verdicts h WHERE h.project_slug = ${slug} AND h.head_sha = ${headSha}
    AND h.rowid > (SELECT n.rowid FROM verdicts n WHERE n.id = ${newest}) AND ${changesRequestedHoldsSql('h')})`;

export interface NewGateRehearsal {
  readonly id: string;
  readonly projectSlug: string;
  readonly rehearsalSlug: string;
  readonly at: string;
  readonly by: string;
}

export interface NewGateConfirmation {
  readonly id: string;
  readonly projectSlug: string;
  readonly pullRequestId: number;
  readonly headSha: string;
  readonly baseRef: string;
  readonly verdictIds: readonly string[];
  readonly neededSecurity: boolean;
  /** Canonical JSON of what the settings required, compared as text when the row is read. */
  readonly requiredRule: string;
  /** The newest verdict of the pull request the judgement saw: one recorded since refuses the row. */
  readonly newestVerdictId: string;
  readonly at: string;
  readonly by: string;
}

/**
 * Neither `revoked_at` column holds its writers to one format, so instants are compared, not texts; one that cannot be
 * read counts as revoked since.
 */
const revokedSince = (table: 'k' | 'r'): string =>
  `(${table}.revoked_at IS NOT NULL AND ifnull(julianday(${table}.revoked_at) >= julianday(c.created_at), 1))`;

/** A merge that counts, as it is read now. */
export interface ConfirmedMergeRecord {
  readonly pr: number;
  readonly at: string;
  readonly neededSecurity: boolean;
  /** A verdict given before the confirmation asked for changes. */
  readonly wasSentBack: boolean;
}

export interface GateRehearsalRecord {
  readonly projectSlug: string;
  readonly at: string;
}

/**
 * The owner's evidence for the switch to the console gate (#1567, migration 0085): append-only rows, judged when read.
 * Read and written for the owner's routes only; nothing here authorises a merge.
 */
export class GateEvidenceRepo {
  constructor(private readonly db: D1Database) {}

  /**
   * Whether a rehearsal can have taken place on `rehearsalSlug`: another live project of the same account where a
   * finished review job's approval counted for the head that was merged, and where a review asked for changes. It shows
   * that the parts worked together there, not that the rehearsal was thorough: that is the owner's to say.
   */
  async isRehearsed(projectSlug: string, rehearsalSlug: string): Promise<boolean> {
    const row = await this.db
      .prepare(
        `SELECT 1 AS hit FROM projects p JOIN projects r ON r.account_id = p.account_id
         WHERE p.slug = ?1 AND r.slug = ?2 AND r.slug <> p.slug AND r.archived_at IS NULL
           AND EXISTS (
             SELECT 1 FROM verdicts v JOIN jobs j ON j.id = v.job_id JOIN pull_requests pr ON pr.id = v.pull_request_id
             WHERE v.project_slug = r.slug AND v.verdict = 'approved' AND j.kind = 'review' AND j.state = 'finished'
               AND pr.state = 'merged' AND v.head_sha = pr.head_sha AND v.base_ref = pr.base_ref)
           AND EXISTS (
             SELECT 1 FROM verdicts v JOIN jobs j ON j.id = v.job_id
             WHERE v.project_slug = r.slug AND v.verdict = 'changes-requested' AND j.kind = 'review')`,
      )
      .bind(projectSlug, rehearsalSlug)
      .first<{ hit: number }>();
    return row !== null;
  }

  async recordRehearsal(rehearsal: NewGateRehearsal, audit: NewAuditEvent): Promise<void> {
    await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `INSERT INTO gate_rehearsals (id, project_slug, rehearsal_slug, created_at, created_by)
             VALUES (?1, ?2, ?3, ?4, ?5)`,
          )
          .bind(rehearsal.id, rehearsal.projectSlug, rehearsal.rehearsalSlug, rehearsal.at, rehearsal.by),
        audit,
      ),
    ]);
  }

  /** The first rehearsal recorded for the project: merges confirmed after it may count. */
  async rehearsalOf(slug: string): Promise<GateRehearsalRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT rehearsal_slug, created_at FROM gate_rehearsals WHERE project_slug = ?1
         ORDER BY created_at, id LIMIT 1`,
      )
      .bind(slug)
      .first<{ rehearsal_slug: string; created_at: string }>();
    return row === null ? null : { projectSlug: row.rehearsal_slug, at: row.created_at };
  }

  /**
   * Writes the confirmation only while the pull request is open on the judged head and base and no verdict was
   * recorded since the judgement; `false` when it moved.
   */
  async confirm(confirmation: NewGateConfirmation, audit: NewAuditEvent): Promise<boolean> {
    const [write] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `INSERT INTO gate_confirmations (id, project_slug, pull_request_id, head_sha, base_ref, verdict_ids,
               needed_security, required_rule, created_at, created_by, newest_verdict_id)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11
             WHERE EXISTS (
                 SELECT 1 FROM pull_requests
                 WHERE id = ?3 AND project_slug = ?2 AND head_sha = ?4 AND base_ref = ?5 AND state = 'open')
               AND (SELECT id FROM verdicts WHERE pull_request_id = ?3
                    ORDER BY rowid DESC LIMIT 1) IS ?11
               AND NOT ${refusedSinceSql('?2', '?4', '?11')}`,
          )
          .bind(
            confirmation.id,
            confirmation.projectSlug,
            confirmation.pullRequestId,
            confirmation.headSha,
            confirmation.baseRef,
            JSON.stringify(confirmation.verdictIds),
            confirmation.neededSecurity ? 1 : 0,
            confirmation.requiredRule,
            confirmation.at,
            confirmation.by,
            confirmation.newestVerdictId,
          ),
        audit,
      ),
    ]);
    return write?.meta.changes === 1;
  }

  /**
   * The merges that count now, one per pull request, newest first. A confirmation counts when it was made at or after
   * `since` and after the project's first rehearsal, under the same `requiredRule`; when the pull request was merged
   * after it at the confirmed head and base, with no other verdict in between; and when no role key that ever signed a
   * verdict of the project, nor its runner, was revoked after it. A key of an Actions job lives for that job only, so
   * its end says nothing unless the owner revoked it or its runner, which alone writes an audit row.
   * A merge instant the console does not know counts for nothing.
   */
  async confirmedMergesOf(
    slug: string,
    requiredRule: string,
    since: string,
  ): Promise<ConfirmedMergeRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT pr.number AS pr, MAX(c.created_at) AS at, c.needed_security,
           EXISTS (SELECT 1 FROM verdicts s WHERE s.pull_request_id = pr.id AND s.verdict = 'changes-requested'
                   AND s.created_at < c.created_at) AS was_sent_back
         FROM gate_confirmations c JOIN pull_requests pr ON pr.id = c.pull_request_id
         WHERE c.project_slug = ?1 AND c.required_rule = ?2 AND c.created_at >= ?3
           AND c.created_at > (SELECT MIN(created_at) FROM gate_rehearsals WHERE project_slug = ?1)
           AND pr.state = 'merged' AND pr.head_sha = c.head_sha AND pr.base_ref = c.base_ref
           AND pr.merged_at > c.created_at
           AND NOT EXISTS (
             SELECT 1 FROM verdicts v
             WHERE v.pull_request_id = pr.id
               AND v.rowid > (SELECT n.rowid FROM verdicts n WHERE n.id = c.newest_verdict_id))
           AND NOT ${refusedSinceSql('c.project_slug', 'c.head_sha', 'c.newest_verdict_id')}
           AND NOT EXISTS (
             SELECT 1 FROM verdicts v JOIN role_keys k ON k.id = v.role_key_id JOIN runners r ON r.id = k.runner_id
             WHERE v.project_slug = ?1
               AND (r.isolation <> 'actions-ephemeral' OR r.id IN (
                 SELECT target FROM audit_events WHERE kind IN ('runner.revoked', 'runner.role-key-revoked')
                   AND account_id = (SELECT account_id FROM projects WHERE slug = ?1)))
               AND (${revokedSince('k')} OR ${revokedSince('r')}))
         GROUP BY pr.id ORDER BY at DESC, pr.number DESC`,
      )
      .bind(slug, requiredRule, since)
      .all<{ pr: number; at: string; needed_security: number; was_sent_back: number }>();
    return results.map((row) => ({
      pr: row.pr,
      at: row.at,
      neededSecurity: row.needed_security === 1,
      wasSentBack: row.was_sent_back === 1,
    }));
  }
}

/** Enough merges, and among them one that needed SECURITY and one that was sent back. */
export function mergeEvidenceOf(
  rehearsal: GateRehearsalRecord | null,
  merges: readonly ConfirmedMergeRecord[],
): GateMergeEvidenceDto {
  const hasSecurityMerge = merges.some((merge) => merge.neededSecurity);
  const hasSentBackMerge = merges.some((merge) => merge.wasSentBack);
  return {
    rehearsal,
    confirmedMerges: merges.length,
    hasSecurityMerge,
    hasSentBackMerge,
    met:
      rehearsal !== null &&
      merges.length >= MERGE_EVIDENCE_MIN_MERGES &&
      hasSecurityMerge &&
      hasSentBackMerge,
  };
}
