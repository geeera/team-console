import type { AccessSource, ScheduleEntry, ScheduleOutcome } from '@shared/contracts';
import { auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';

/** A project's schedule (migration 0057, #1037). `entries` is what `checkScheduleInput` accepted when it was saved. */
export interface ScheduleRecord {
  readonly projectSlug: string;
  readonly accountId: string;
  readonly enabled: boolean;
  readonly timezone: string;
  readonly entries: readonly ScheduleEntry[];
  readonly acceptedRiskAt: string | null;
  readonly updatedAt: string;
  readonly updatedBy: string;
  readonly lastSlotAt: string | null;
  readonly lastFiredAt: string | null;
  readonly lastOutcome: ScheduleOutcome | null;
}

export interface ScheduleWrite {
  readonly projectSlug: string;
  readonly accountId: string;
  readonly enabled: boolean;
  readonly timezone: string;
  readonly entries: readonly ScheduleEntry[];
  /** The owner ticked the unattended-use consent with this save (Q4). */
  readonly acceptUnattendedRisk: boolean;
  readonly at: string;
  readonly by: string;
  readonly audit: NewAuditEvent;
}

/** `consent-required`: the save would switch the schedule on under `subscription` without the owner's consent. */
export type ScheduleSaveOutcome = 'saved' | 'consent-required';

interface ScheduleRow {
  project_slug: string;
  account_id: string;
  enabled: number;
  timezone: string;
  entries: string;
  accepted_risk_at: string | null;
  updated_at: string;
  updated_by: string;
  last_slot_at: string | null;
  last_fired_at: string | null;
  last_outcome: ScheduleOutcome | null;
}

const COLUMNS = `s.project_slug, s.account_id, s.enabled, s.timezone, s.entries, s.accepted_risk_at, s.updated_at,
  s.updated_by, s.last_slot_at, s.last_fired_at, s.last_outcome`;

function toRecord(row: ScheduleRow): ScheduleRecord {
  return {
    projectSlug: row.project_slug,
    accountId: row.account_id,
    enabled: row.enabled === 1,
    timezone: row.timezone,
    entries: JSON.parse(row.entries) as ScheduleEntry[],
    acceptedRiskAt: row.accepted_risk_at,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
    lastSlotAt: row.last_slot_at,
    lastFiredAt: row.last_fired_at,
    lastOutcome: row.last_outcome,
  };
}

/**
 * Whether a schedule may be on: under `api_key` always; under `subscription` only with the owner's consent — given with
 * this save (`?risk`), or already held by a schedule that is on (an edit of a running schedule does not ask again,
 * switching it on does). Judged inside the write, against `projects.access_source` as it is then.
 */
const MAY_BE_ON = `(
  (SELECT access_source FROM projects WHERE slug = ?1) = 'api_key'
  OR ?7 = 1
  OR (schedules.enabled = 1 AND schedules.accepted_risk_at IS NOT NULL)
)`;

/**
 * `schedules` (migration 0057, #1037): the only reader and writer. The owner's save, the Team settings save's
 * consent rule (`accessSourceStatements`, in that save's batch) and the Cron's slot claim and outcome.
 */
export class SchedulesRepo {
  constructor(private readonly db: D1Database) {}

  async find(projectSlug: string): Promise<ScheduleRecord | null> {
    const row = await this.db
      .prepare(`SELECT ${COLUMNS} FROM schedules s WHERE s.project_slug = ?1`)
      .bind(projectSlug)
      .first<ScheduleRow>();
    return row === null ? null : toRecord(row);
  }

  /**
   * The owner's save: the row is created off on first use, then updated only if `MAY_BE_ON` holds for an enabled
   * schedule; the audit row follows the update. A consent given under `subscription` is stamped; one ticked under
   * `api_key` is not kept, since there is nothing to consent to.
   */
  async save(write: ScheduleWrite): Promise<ScheduleSaveOutcome> {
    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO schedules (project_slug, account_id, enabled, timezone, entries, updated_at, updated_by)
           SELECT ?1, ?2, 0, ?3, '[]', ?4, ?5 WHERE NOT EXISTS (SELECT 1 FROM schedules WHERE project_slug = ?1)`,
        )
        .bind(write.projectSlug, write.accountId, write.timezone, write.at, write.by),
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE schedules SET enabled = ?6, timezone = ?2, entries = ?3, updated_at = ?4, updated_by = ?5,
               accepted_risk_at = CASE
                 WHEN ?7 = 1 AND (SELECT access_source FROM projects WHERE slug = ?1) = 'subscription' THEN ?4
                 ELSE accepted_risk_at END
             WHERE project_slug = ?1 AND (?6 = 0 OR ${MAY_BE_ON})`,
          )
          .bind(
            write.projectSlug,
            write.timezone,
            JSON.stringify(write.entries),
            write.at,
            write.by,
            write.enabled ? 1 : 0,
            write.acceptUnattendedRisk ? 1 : 0,
          ),
        write.audit,
      ),
    ]);
    return results[1]?.meta.changes === 1 ? 'saved' : 'consent-required';
  }

  /**
   * The Team settings save's part (Q4), for its batch, each statement guarded by `saved` (the save took): a project
   * now on `subscription` with a schedule on and no consent has it switched off (audited); a project now on `api_key`
   * loses the consent, so the next move to `subscription` asks again. `?1` the slug, `?2` the saved access source,
   * `?3` the time; `saved` may read further parameters its caller binds after these.
   */
  accessSourceStatements(
    projectSlug: string,
    accessSource: AccessSource,
    at: string,
    saved: { readonly sql: string; readonly params: readonly unknown[] },
    audit: NewAuditEvent,
  ): D1PreparedStatement[] {
    return [
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE schedules SET enabled = 0, updated_at = ?3
             WHERE project_slug = ?1 AND ?2 = 'subscription' AND enabled = 1 AND accepted_risk_at IS NULL
               AND ${saved.sql}`,
          )
          .bind(projectSlug, accessSource, at, ...saved.params),
        audit,
      ),
      this.db
        .prepare(
          `UPDATE schedules SET accepted_risk_at = NULL
           WHERE project_slug = ?1 AND ?2 = 'api_key' AND accepted_risk_at IS NOT NULL AND ${saved.sql}`,
        )
        .bind(projectSlug, accessSource, at, ...saved.params),
    ];
  }

  /**
   * Enabled schedules of active projects of unsuspended accounts, the longest unacted first (the last slot acted on,
   * else the last save), so a bounded tick reaches every one in turn and a schedule just acted on goes to the back.
   * Which of them is due is the caller's (`dueSlotOf`).
   */
  async enabled(limit: number): Promise<ScheduleRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM schedules s
         JOIN projects p ON p.slug = s.project_slug
         JOIN accounts a ON a.id = s.account_id
         WHERE s.enabled = 1 AND p.archived_at IS NULL AND a.suspended_at IS NULL
         ORDER BY coalesce(s.last_slot_at, s.updated_at) LIMIT ?1`,
      )
      .bind(limit)
      .all<ScheduleRow>();
    return results.map(toRecord);
  }

  /**
   * Claims `slotAt` for this tick: true for exactly one caller per slot, since `last_slot_at` only moves forward. The
   * outcome reads `error` until `recordOutcome` replaces it, so a tick that dies in between is not taken for a start.
   * The consent rule is judged again here (SECURITY follow-up on #1147): a schedule that is on under `subscription`
   * without consent claims nothing, whatever a Team settings save has not switched off yet.
   */
  async claimSlot(projectSlug: string, slotAt: string, now: string): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE schedules SET last_slot_at = ?2, last_fired_at = ?3, last_outcome = 'error'
         WHERE project_slug = ?1 AND enabled = 1 AND (last_slot_at IS NULL OR last_slot_at < ?2)
           AND (accepted_risk_at IS NOT NULL
             OR (SELECT access_source FROM projects WHERE slug = ?1) = 'api_key')`,
      )
      .bind(projectSlug, slotAt, now)
      .run();
    return result.meta.changes === 1;
  }

  async recordOutcome(
    projectSlug: string,
    slotAt: string,
    outcome: ScheduleOutcome,
    audit: NewAuditEvent,
  ): Promise<void> {
    await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(`UPDATE schedules SET last_outcome = ?3 WHERE project_slug = ?1 AND last_slot_at = ?2`)
          .bind(projectSlug, slotAt, outcome),
        audit,
      ),
    ]);
  }
}
