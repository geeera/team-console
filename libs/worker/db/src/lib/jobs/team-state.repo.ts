import {
  BUDGET_PAUSER,
  PLAN_ENTITLEMENTS,
  TEAM_FAILURE_STREAK_PAUSE,
  entitlementsOf,
  isRunnerLimitReason,
  isRunnerSetupReason,
  type OrchestrationEndReason,
  type RunnerPlatform,
} from '@shared/contracts';
import { NO_WRAP, batchWrapped, type BatchWrap } from '../batch-wrap';
import { AccountsRepo } from '../accounts/accounts.repo';
import { auditEventStatement, auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';
import { ChatNoticesRepo } from '../chat/chat-notices.repo';
import { platformOfRow, type RunnerSystemRow } from './runner-system';

/** `team_state` (ADR 0006 "Report", migration 0022): the pause the claim honours and the three-failures stop. */
export interface TeamStateRecord {
  readonly projectSlug: string;
  readonly pausedAt: string | null;
  readonly pausedBy: string | null;
  readonly failedStreak: number;
}

interface TeamStateRow {
  project_slug: string;
  paused_at: string | null;
  paused_by: string | null;
  failed_streak: number;
}

/** A team the budget stopped (#684), for its Needs-you row. */
export interface BudgetStopRecord {
  readonly projectSlug: string;
  /** When the `system:budget` pause began; `null` while another pause (or none) holds and the month is at the budget. */
  readonly stoppedAt: string | null;
  /** The UTC month `YYYY-MM` the row is about (this month, or the one an older budget pause began in); `spentUsd` is its. */
  readonly month: string;
  readonly spentUsd: number;
  /** `budget.monthly_usd` now; `null` when the document no longer sets one. */
  readonly budgetUsd: number | null;
}

/**
 * A project's console run (#1039, migration 0045): `runId` is `null` while idle; `steps` counts the run's steps against
 * `ORCHESTRATE_MAX_STEPS`. `OrchestrationRepo` is the only writer of the two columns.
 */
export interface OrchestrationRunRecord {
  readonly runId: string | null;
  readonly steps: number;
  /** Set while a graceful stop lets the run's running jobs finish (#1035, migration 0054). */
  readonly stoppingAt: string | null;
  /** The team's pause, read from the same row (#1553 slice 3); `pausedBy` is `null` while not paused. */
  readonly pausedAt: string | null;
  readonly pausedBy: string | null;
}

/** How a project's last run ended (#1036, migration 0056). */
export interface OrchestrationLastRunRecord {
  readonly runId: string;
  readonly reason: OrchestrationEndReason;
  readonly endedAt: string;
  readonly steps: number;
}

/** Who paused on the failure streak, as `paused_by` records it. */
/** The pause a conditional resume expects to lift: exactly this one, still in force. */
export interface ExpectedPause {
  readonly pausedAt: string;
  readonly pausedBy: string | null;
}

export const FAILURE_STREAK_PAUSER = 'system:failure-streak';

/**
 * Whether `team_state` holds any pause, whoever by (#739): the one check both the status read
 * (`apps/api/src/team/console-team-state.ts`'s `teamStateOf`, which also names who) and a console-tracker project's
 * Needs-you row (`TrackerReads`, #434) make of the same record, kept here so neither re-derives it.
 */
export function isTeamStatePaused(record: Pick<TeamStateRecord, 'pausedAt'>): boolean {
  return record.pausedAt !== null;
}

/**
 * A pause that lapsed this recently still backs a limit failure (#596): a short `retryAt` can pass between the
 * runner's pause post and its finish, and the two clocks differ by seconds.
 */
export const RUNNER_PAUSE_GRACE_MS = 2 * 60 * 1000;

/**
 * The floor of the exclusion budget per window (#658). A pause has no minimum length and the runner can lift it at
 * once, so the pause alone cannot stop a rogue runner from failing jobs "on a limit" for ever; past the budget its limit
 * failures count like any other. Sized above a legitimate burst: every job in flight when a quota is hit fails
 * together, so the budget grows to the in-flight bound when that is larger (#705).
 *
 * Two budgets hold at once (#701), both counted from the window's `job.streak-excluded` rows:
 * - per runner: `max(floor, min(declared maxConcurrency, entitled concurrency))` — the declaration is the runner's own
 *   word, so the account's entitlement caps it;
 * - per project: `max(floor, entitled concurrency)` — the account's runners together are entitled to that many jobs
 *   at once, so a well-behaved account stays under it however many runners it has, while a fresh runner id per job
 *   (Actions, #669) or many runners on one project no longer each bring a budget of their own.
 */
export const RUNNER_EXCLUSION_BUDGET = 5;
export const RUNNER_EXCLUSION_WINDOW_MS = 60 * 60 * 1000;

/**
 * A failure the runner puts down to a usage or rate limit (#571) or to its own setup (#1612): `reason` is
 * `metrics.reason` from its finish.
 */
export interface StreakLimitClaim {
  readonly reason: unknown;
  readonly runnerId: string;
  readonly accountId: string;
  /** Written when the failure is left out of the streak. */
  readonly audit: NewAuditEvent;
}

export interface StreakOutcome {
  readonly failedStreak: number;
  readonly paused: boolean;
  /** The streak left it out: a limit backed by the runner's pause, or a setup refusal, within the budget. */
  readonly excluded: boolean;
}

/**
 * The account's `job.streak-excluded` rows inside the window, narrowed by `scope`. `at` and `windowFrom` are both
 * `toISOString()` (fixed-width, UTC, `Z`-suffixed), so a plain string compare orders them exactly as `julianday`
 * would — and, unlike it, stays sargable: migration 0034's partial index covers `(account_id, at) WHERE kind =
 * 'job.streak-excluded'`, which only a column-direct range (not one wrapped in `julianday()`) can use (#726).
 */
const excludedInWindow = (accountId: string, windowFrom: string, scope: string): string =>
  `(SELECT COUNT(*) FROM audit_events WHERE account_id = ${accountId} AND kind = 'job.streak-excluded'
      AND at > ${windowFrom} AND ${scope})`;

/**
 * The finishing runner holds a pause in force, or one that lapsed inside the grace window (`needsPause` 0 skips this: a
 * setup refusal, #1612, has no pause to show), and neither it nor the
 * project has used up its exclusion budget (#658, #701, #705). The runner's declared concurrency is read from its own
 * row, never from the caller, and both counts are judged by the statement that writes, so two racing finishes cannot
 * both pass a read-then-write check.
 */
const heldPauseOf = (
  runnerId: string,
  accountId: string,
  graceFrom: string,
  windowFrom: string,
  projectSlug: string,
  entitledConcurrency: string,
  needsPause: string,
): string =>
  `SELECT 1 FROM runners WHERE id = ${runnerId} AND account_id = ${accountId} AND revoked_at IS NULL
     AND (${needsPause} = 0 OR (paused_until IS NOT NULL AND julianday(paused_until) > julianday(${graceFrom})))
     AND ${excludedInWindow(accountId, windowFrom, `actor_kind = 'runner' AND actor = ${runnerId}`)}
       < MAX(${RUNNER_EXCLUSION_BUDGET}, MIN(COALESCE(json_extract(capabilities, '$.maxConcurrency'), 1), ${entitledConcurrency}))
     AND ${excludedInWindow(accountId, windowFrom, `json_extract(details, '$.slug') = ${projectSlug}`)}
       < MAX(${RUNNER_EXCLUSION_BUDGET}, ${entitledConcurrency})`;

export class TeamStateRepo {
  constructor(private readonly db: D1Database) {}

  async get(projectSlug: string): Promise<TeamStateRecord> {
    const row = await this.db
      .prepare(
        `SELECT project_slug, paused_at, paused_by, failed_streak FROM team_state WHERE project_slug = ?1`,
      )
      .bind(projectSlug)
      .first<TeamStateRow>();
    return row === null
      ? { projectSlug, pausedAt: null, pausedBy: null, failedStreak: 0 }
      : { projectSlug, pausedAt: row.paused_at, pausedBy: row.paused_by, failedStreak: row.failed_streak };
  }

  /**
   * The failure that made the streak pause the team (#1612): the pause is written with that job's finish, so it is the
   * last failure up to then. `reason` is data to match against a closed list, never to show.
   */
  async streakFailureOf(
    projectSlug: string,
    pausedAt: string,
  ): Promise<{
    readonly kind: string;
    readonly reason: string | null;
    readonly platform: RunnerPlatform | null;
  } | null> {
    const row = await this.db
      .prepare(
        `SELECT kind, r.isolation, json_extract(r.host, '$.os') AS os, CASE WHEN json_valid(result) AND json_type(result, '$.metrics.reason') = 'text'
             THEN json_extract(result, '$.metrics.reason') END AS reason
         FROM jobs LEFT JOIN runners r ON r.id = jobs.runner_id
         WHERE project_slug = ?1 AND state IN ('failed', 'lost') AND finished_at <= ?2
         ORDER BY finished_at DESC, jobs.id DESC LIMIT 1`,
      )
      .bind(projectSlug, pausedAt)
      .first<{ kind: string; reason: string | null } & RunnerSystemRow>();
    return row === null ? null : { kind: row.kind, reason: row.reason, platform: platformOfRow(row) };
  }

  /** The run columns and the pause of one row; a project without a `team_state` row is idle and not paused. */
  async orchestrationOf(projectSlug: string): Promise<OrchestrationRunRecord> {
    const row = await this.db
      .prepare(
        `SELECT orchestrate_run_id, orchestrate_steps, orchestrate_stopping_at, paused_at, paused_by
         FROM team_state WHERE project_slug = ?1`,
      )
      .bind(projectSlug)
      .first<{
        orchestrate_run_id: string | null;
        orchestrate_steps: number;
        orchestrate_stopping_at: string | null;
        paused_at: string | null;
        paused_by: string | null;
      }>();
    return row === null
      ? { runId: null, steps: 0, stoppingAt: null, pausedAt: null, pausedBy: null }
      : {
          runId: row.orchestrate_run_id,
          steps: row.orchestrate_steps,
          stoppingAt: row.orchestrate_stopping_at,
          pausedAt: row.paused_at,
          pausedBy: row.paused_at === null ? null : row.paused_by,
        };
  }

  /**
   * How the project's last run ended (#1036, migration 0056); `null` before any run ended since 0056. Written by
   * `OrchestrationRepo.endStatements` alone, all four columns at once.
   */
  async lastRunOf(projectSlug: string): Promise<OrchestrationLastRunRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT orchestrate_last_run_id, orchestrate_last_reason, orchestrate_last_ended_at, orchestrate_last_steps
         FROM team_state WHERE project_slug = ?1 AND orchestrate_last_run_id IS NOT NULL`,
      )
      .bind(projectSlug)
      .first<{
        orchestrate_last_run_id: string;
        orchestrate_last_reason: OrchestrationEndReason;
        orchestrate_last_ended_at: string;
        orchestrate_last_steps: number;
      }>();
    return row === null
      ? null
      : {
          runId: row.orchestrate_last_run_id,
          reason: row.orchestrate_last_reason,
          endedAt: row.orchestrate_last_ended_at,
          steps: row.orchestrate_last_steps,
        };
  }

  /**
   * `false` when the project was already paused. The write is conditional on the state it changes (#492), so two
   * racing pauses cannot both pass a read-then-write check, and only the one that took effect writes its audit row.
   */
  async pause(
    projectSlug: string,
    by: string,
    now: string,
    audit: NewAuditEvent,
    wrap: BatchWrap = NO_WRAP,
  ): Promise<boolean> {
    const [write] = await batchWrapped(
      this.db,
      [
        ...auditedWrite(
          this.db,
          this.db
            .prepare(
              `INSERT INTO team_state (project_slug, paused_at, paused_by, failed_streak, updated_at) VALUES (?1, ?2, ?3, 0, ?2)
             ON CONFLICT (project_slug) DO UPDATE SET paused_at = excluded.paused_at, paused_by = excluded.paused_by,
               updated_at = excluded.updated_at
             WHERE team_state.paused_at IS NULL`,
            )
            .bind(projectSlug, now, by),
          audit,
        ),
      ],
      wrap,
    );
    return (write?.meta.changes ?? 0) === 1;
  }

  /**
   * Resuming also clears the failure streak, as `runlog resume` does. `false` when the project was not paused. A plain
   * resume never waives the budget (#733): a `system:budget` pause is lifted, but while the month's spend is at the
   * budget the claim still refuses and Needs you keeps the budget row, whose "Resume this month" asks first.
   */
  async resume(
    projectSlug: string,
    now: string,
    audit: NewAuditEvent,
    wrap: BatchWrap = NO_WRAP,
    expect?: ExpectedPause,
  ): Promise<boolean> {
    const [write] = await batchWrapped(this.db, this.resumeStatements(projectSlug, now, audit, expect), wrap);
    return (write?.meta.changes ?? 0) === 1;
  }

  /**
   * "Resume this month" (#684), after the owner confirmed that spending may exceed the budget: lifts any pause, as
   * `resume` does, and waives the budget for the UTC month of `now`, but only when that month's spend has reached it.
   * That is the month the budget row shows. A stop left over from an earlier month is lifted with no waiver, so the
   * new month runs under its budget from zero. The waiver writes its own `team.budget-waived` row (`waiveAudit`, with
   * `waivedMonth`) only if it took.
   */
  async resumeThisMonth(
    projectSlug: string,
    now: string,
    audit: NewAuditEvent,
    waiveAudit: NewAuditEvent,
  ): Promise<{ readonly resumed: boolean; readonly waivedMonth: string | null }> {
    const month = now.slice(0, 7);
    const [waiver, , resumed] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE project_spend SET waived_at = ?2
             WHERE project_slug = ?1 AND month = substr(?2, 1, 7) AND waived_at IS NULL
               AND spent_usd >= (SELECT json_extract(config, '$.budget.monthly_usd') FROM team_configs WHERE project_slug = ?1)`,
          )
          .bind(projectSlug, now),
        { ...waiveAudit, details: { ...waiveAudit.details, waivedMonth: month } },
      ),
      ...this.resumeStatements(projectSlug, now, audit),
    ]);
    return {
      resumed: (resumed?.meta.changes ?? 0) === 1,
      waivedMonth: (waiver?.meta.changes ?? 0) === 1 ? month : null,
    };
  }

  private resumeStatements(
    projectSlug: string,
    now: string,
    audit: NewAuditEvent,
    expect?: ExpectedPause,
  ): readonly D1PreparedStatement[] {
    // A resume from the chat lifts only the pause it judged, and never a budget pause (#1553 slice 3).
    const expected =
      expect === undefined
        ? ''
        : ` AND paused_at = ?3 AND paused_by IS ?4 AND paused_by IS NOT '${BUDGET_PAUSER}'`;
    return auditedWrite(
      this.db,
      this.db
        .prepare(
          `UPDATE team_state SET paused_at = NULL, paused_by = NULL, failed_streak = 0, updated_at = ?2
           WHERE project_slug = ?1 AND paused_at IS NOT NULL${expected}`,
        )
        .bind(projectSlug, now, ...(expect === undefined ? [] : [expect.pausedAt, expect.pausedBy])),
      audit,
    );
  }

  /**
   * The projects of `slugs` with a "Budget used up" row (#684), one each. A project shows it while the UTC month of
   * `now` has reached its budget unwaived, whoever paused it (an owner's pause is kept and never replaced), with that
   * month's figures; or while a `system:budget` pause from an earlier month is still on, with the figures of the
   * month it began in. The budget is the one configured now.
   */
  async budgetStopsOf(slugs: readonly string[], now: string): Promise<BudgetStopRecord[]> {
    if (slugs.length === 0) {
      return [];
    }
    const { results } = await this.db
      .prepare(
        `SELECT p.slug AS project_slug, t.paused_at, t.paused_by,
           json_extract(tc.config, '$.budget.monthly_usd') AS budget_usd,
           (cur.waived_at IS NULL AND cur.spent_usd >= json_extract(tc.config, '$.budget.monthly_usd')) AS current_reached,
           cur.spent_usd AS current_spent, COALESCE(began.spent_usd, 0) AS began_spent
         FROM projects p
         LEFT JOIN team_state t ON t.project_slug = p.slug
         LEFT JOIN team_configs tc ON tc.project_slug = p.slug
         LEFT JOIN project_spend cur ON cur.project_slug = p.slug AND cur.month = substr(?3, 1, 7)
         LEFT JOIN project_spend began ON began.project_slug = p.slug AND began.month = substr(t.paused_at, 1, 7)
         WHERE p.slug IN (SELECT value FROM json_each(?2))
           AND ((t.paused_by = ?1 AND t.paused_at IS NOT NULL)
             OR (cur.waived_at IS NULL AND cur.spent_usd >= json_extract(tc.config, '$.budget.monthly_usd')))
         ORDER BY p.slug`,
      )
      .bind(BUDGET_PAUSER, JSON.stringify(slugs), now)
      .all<{
        project_slug: string;
        paused_at: string | null;
        paused_by: string | null;
        budget_usd: number | null;
        current_reached: number | null;
        current_spent: number | null;
        began_spent: number;
      }>();
    return results.map((row) => {
      const isCurrent = row.current_reached === 1;
      const isBudgetPause = row.paused_by === BUDGET_PAUSER && row.paused_at !== null;
      return {
        projectSlug: row.project_slug,
        stoppedAt: isBudgetPause ? row.paused_at : null,
        month: isCurrent || row.paused_at === null ? now.slice(0, 7) : row.paused_at.slice(0, 7),
        spentUsd: isCurrent ? (row.current_spent ?? 0) : row.began_spent,
        budgetUsd: row.budget_usd,
      };
    });
  }

  /**
   * Records a job's outcome: a success resets the streak; a failure counts, and the third in a row pauses the project
   * (`paused_by = system:failure-streak`). A failure on a usage or rate limit (#571) is neither, but only while the
   * finishing runner holds a pause (#596): the reason is the runner's own word, so without its pause row to back it the
   * failure counts like any other. An excluded failure writes `limit.audit`, in the same batch. Returns the streak after
   * the outcome, whether this one paused it, and whether the streak left it out.
   */
  async recordOutcome(
    projectSlug: string,
    outcome: 'finished' | 'failed',
    now: string,
    /** The `team.paused` audit row written when this outcome pauses the project (#490 review). */
    pauseAudit?: NewAuditEvent,
    limit?: StreakLimitClaim,
    /** The job whose outcome this is, for the chat's `team.paused` notice (#1553 slice 5a); `null` when unknown. */
    jobId: string | null = null,
  ): Promise<StreakOutcome> {
    const failed = outcome === 'failed';
    const isSetup = isRunnerSetupReason(limit?.reason);
    const claim =
      failed && limit !== undefined && (isSetup || isRunnerLimitReason(limit.reason)) ? limit : null;
    // Read only for a limit claim. A plan change between this read and the write is harmless: the counts stay inside it.
    const entitledConcurrency =
      claim === null
        ? PLAN_ENTITLEMENTS.free.maxConcurrency
        : await this.entitledConcurrencyOf(claim.accountId);
    // A NULL runner (no limit claimed) makes the held-pause guards pass, so the outcome counts as before.
    const heldPause = [
      claim?.runnerId ?? null,
      claim?.accountId ?? null,
      new Date(Date.parse(now) - RUNNER_PAUSE_GRACE_MS).toISOString(),
      new Date(Date.parse(now) - RUNNER_EXCLUSION_WINDOW_MS).toISOString(),
      projectSlug,
      entitledConcurrency,
      isSetup ? 0 : 1,
    ] as const;
    const statements: D1PreparedStatement[] = [
      this.db
        .prepare(
          `INSERT INTO team_state (project_slug, paused_at, paused_by, failed_streak, updated_at)
           SELECT ?1, CASE WHEN ?2 >= ?3 THEN ?4 END, CASE WHEN ?2 >= ?3 THEN ?5 END, ?2, ?4
           WHERE ?6 IS NULL OR NOT EXISTS (${heldPauseOf('?6', '?7', '?8', '?9', '?10', '?11', '?12')})
           ON CONFLICT (project_slug) DO UPDATE SET
             failed_streak = CASE WHEN ?2 = 0 THEN 0 ELSE failed_streak + 1 END,
             paused_at = CASE WHEN ?2 <> 0 AND failed_streak + 1 >= ?3 AND paused_at IS NULL THEN ?4 ELSE paused_at END,
             paused_by = CASE WHEN ?2 <> 0 AND failed_streak + 1 >= ?3 AND paused_at IS NULL THEN ?5 ELSE paused_by END,
             updated_at = ?4
           RETURNING failed_streak, paused_at, paused_by`,
        )
        .bind(
          projectSlug,
          failed ? 1 : 0,
          TEAM_FAILURE_STREAK_PAUSE,
          now,
          FAILURE_STREAK_PAUSER,
          ...heldPause,
        ),
    ];
    // In the same batch (#492), and only when this outcome is the one that paused: the same test as `paused` below.
    if (failed && pauseAudit !== undefined) {
      statements.push(
        auditEventStatement(this.db, pauseAudit, {
          // ?1-?8 are the audit row's own values; the held-pause test reuses its parameters in several places.
          exists: `SELECT 1 FROM team_state WHERE project_slug = ?9 AND failed_streak = ?10 AND paused_by = ?11 AND paused_at = ?12
                   AND (?13 IS NULL OR NOT EXISTS (${heldPauseOf('?13', '?14', '?15', '?16', '?17', '?18', '?19')}))`,
          params: [projectSlug, TEAM_FAILURE_STREAK_PAUSE, FAILURE_STREAK_PAUSER, now, ...heldPause],
        }),
      );
    }
    let excludedIndex: number | null = null;
    if (claim !== null) {
      // The project budget counts `details.slug`, so the repo writes it rather than trusting the caller's details.
      const excludedAudit: NewAuditEvent = {
        ...claim.audit,
        details: { ...claim.audit.details, slug: projectSlug },
      };
      excludedIndex = statements.length;
      statements.push(
        auditEventStatement(this.db, excludedAudit, {
          exists: heldPauseOf('?9', '?10', '?11', '?12', '?13', '?14', '?15'),
          params: [...heldPause],
        }),
      );
    }
    if (failed) {
      // #1553 slice 5a: last, judged on the pause this outcome wrote, never on `changes()` (S1).
      statements.push(
        new ChatNoticesRepo(this.db).teamPausedStatement({
          slug: projectSlug,
          at: now,
          pausedBy: FAILURE_STREAK_PAUSER,
          jobId,
        }),
      );
    }
    const results = await this.db.batch<{
      failed_streak: number;
      paused_at: string | null;
      paused_by: string | null;
    }>(statements);
    const upsert = results[0];
    if (excludedIndex !== null && (results[excludedIndex]?.meta.changes ?? 0) === 1) {
      return { failedStreak: (await this.get(projectSlug)).failedStreak, paused: false, excluded: true };
    }
    const row = upsert?.results[0];
    const failedStreak = row?.failed_streak ?? 0;
    const paused =
      failed &&
      failedStreak === TEAM_FAILURE_STREAK_PAUSE &&
      row?.paused_by === FAILURE_STREAK_PAUSER &&
      row.paused_at === now;
    return { failedStreak, paused, excluded: false };
  }

  private async entitledConcurrencyOf(accountId: string): Promise<number> {
    const account = await new AccountsRepo(this.db).findById(accountId);
    // No account row: the free tier, as `entitlementsOf` itself fails closed.
    return (account === null ? PLAN_ENTITLEMENTS.free : entitlementsOf(account)).maxConcurrency;
  }
}
