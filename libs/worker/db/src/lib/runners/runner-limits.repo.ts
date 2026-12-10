import {
  LIMIT_READING_DEDUPE_SECONDS,
  LIMIT_READINGS_MAX_PER_RUNNER,
  LIMIT_READINGS_RETENTION_DAYS,
  effectiveLimitPolicyOf,
  isLimitStatus,
  isLimitWindow,
  limitCapOf,
  type LimitCap,
  type RunnerLimitReadingDto,
  type RunnerLimitsReportDto,
} from '@shared/contracts';
import { AccountsRepo } from '../accounts/accounts.repo';

/**
 * `runner_limit_readings` (#1326 S1, migration 0066): the only reader and writer. A reading is written only from the
 * heartbeat of the runner that holds the job, with the runner and account taken from its JWT, never from a body.
 */

interface ReadingRow {
  limit_window: string;
  status: string;
  utilization: number | null;
  resets_at: string | null;
  limiting: number;
  observed_at: string;
}

export class RunnerLimitsRepo {
  constructor(private readonly db: D1Database) {}

  /**
   * One INSERT per reading, deduplicated inside the statement: nothing is written when the runner's latest row of that
   * window says the same (status, utilization to the percent, reset, limiting) and is younger than
   * `LIMIT_READING_DEDUPE_SECONDS`, so a runner beating every minute with unchanged windows writes nothing. A revoked
   * runner writes nothing either. `observedAt` is stored as `min(observedAt, now)`. Answers the rows written.
   */
  async record(
    runnerId: string,
    accountId: string,
    report: RunnerLimitsReportDto,
    now: Date,
  ): Promise<number> {
    if (report.readings.length === 0) {
      return 0;
    }
    const nowIso = now.toISOString();
    const fresh = new Date(now.getTime() - LIMIT_READING_DEDUPE_SECONDS * 1000).toISOString();
    const statements = report.readings.map((reading) => {
      const observedAt = reading.observedAt < nowIso ? reading.observedAt : nowIso;
      return this.db
        .prepare(
          `INSERT INTO runner_limit_readings
             (runner_id, account_id, limit_window, status, utilization, resets_at, limiting, observed_at, received_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
           WHERE EXISTS (SELECT 1 FROM runners WHERE id = ?1 AND account_id = ?2 AND revoked_at IS NULL)
             AND NOT EXISTS (
               SELECT 1 FROM (
                 SELECT status, utilization, resets_at, limiting, observed_at FROM runner_limit_readings
                 WHERE runner_id = ?1 AND limit_window = ?3
                 ORDER BY observed_at DESC, id DESC LIMIT 1
               ) latest
               WHERE latest.status = ?4
                 AND round(latest.utilization, 2) IS round(?5, 2)
                 AND latest.resets_at IS ?6
                 AND latest.limiting = ?7
                 AND latest.observed_at > ?10)`,
        )
        .bind(
          runnerId,
          accountId,
          reading.window,
          reading.status,
          reading.utilization,
          reading.resetsAt,
          reading.limiting ? 1 : 0,
          observedAt,
          nowIso,
          fresh,
        );
    });
    const results = await this.db.batch(statements);
    return results.reduce((sum, result) => sum + (result.meta.changes ?? 0), 0);
  }

  /** The runner's newest reading of each window (the claim's input in S3, the page's in S2). */
  async latestOf(runnerId: string): Promise<RunnerLimitReadingDto[]> {
    const { results } = await this.db
      .prepare(
        `SELECT limit_window, status, utilization, resets_at, limiting, observed_at FROM (
           SELECT r.*, ROW_NUMBER() OVER (PARTITION BY limit_window ORDER BY observed_at DESC, id DESC) AS n
           FROM runner_limit_readings r WHERE runner_id = ?1
         ) WHERE n = 1 ORDER BY limit_window`,
      )
      .bind(runnerId)
      .all<ReadingRow>();
    return results.flatMap((row): RunnerLimitReadingDto[] =>
      // The CHECKs hold both; a row that slipped past them is left out rather than trusted.
      isLimitWindow(row.limit_window) && isLimitStatus(row.status)
        ? [
            {
              window: row.limit_window,
              status: row.status,
              utilization: row.utilization,
              resetsAt: row.resets_at,
              limiting: row.limiting === 1,
              observedAt: row.observed_at,
            },
          ]
        : [],
    );
  }

  /**
   * The account's limits-policy cap per runner of `runnerIds` (#1326 §4.1), every runner of `accountId`'s: the
   * runners' latest readings, and the account's policy only when a reading exists (a runner with none is never capped,
   * §1.9). The caller passes the account the runners belong to (a JWT's, or the project's), never one from a body.
   */
  async capsOf(
    accountId: string,
    runnerIds: readonly string[],
    now: Date,
  ): Promise<ReadonlyMap<string, LimitCap>> {
    const readings = await this.latestOfRunners(runnerIds);
    const caps = new Map<string, LimitCap>();
    if (readings.size === 0) {
      return caps;
    }
    const stored = await new AccountsRepo(this.db).limitPolicyOf(accountId);
    const policy = effectiveLimitPolicyOf(stored?.policy ?? null);
    for (const [runnerId, runnerReadings] of readings) {
      caps.set(runnerId, limitCapOf(runnerReadings, policy, now));
    }
    return caps;
  }

  /**
   * The newest reading of each window per runner of `runnerIds` (#1326 S3: the hold reason and `limited`), one read;
   * a runner with no reading has no entry.
   */
  async latestOfRunners(
    runnerIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly RunnerLimitReadingDto[]>> {
    const byRunner = new Map<string, RunnerLimitReadingDto[]>();
    if (runnerIds.length === 0) {
      return byRunner;
    }
    const { results } = await this.db
      .prepare(
        `SELECT runner_id, limit_window, status, utilization, resets_at, limiting, observed_at FROM (
           SELECT r.*, ROW_NUMBER() OVER (
             PARTITION BY runner_id, limit_window ORDER BY observed_at DESC, id DESC) AS n
           FROM runner_limit_readings r WHERE runner_id IN (SELECT value FROM json_each(?1))
         ) WHERE n = 1 ORDER BY runner_id, limit_window`,
      )
      .bind(JSON.stringify(runnerIds))
      .all<ReadingRow & { runner_id: string }>();
    for (const row of results) {
      // The CHECKs hold both; a row that slipped past them is left out rather than trusted.
      if (!isLimitWindow(row.limit_window) || !isLimitStatus(row.status)) {
        continue;
      }
      const readings = byRunner.get(row.runner_id) ?? [];
      readings.push({
        window: row.limit_window,
        status: row.status,
        utilization: row.utilization,
        resetsAt: row.resets_at,
        limiting: row.limiting === 1,
        observedAt: row.observed_at,
      });
      byRunner.set(row.runner_id, readings);
    }
    return byRunner;
  }

  /**
   * Retention (the Cron): readings older than `retentionDays`, then each runner's beyond its newest `maxPerRunner`.
   * Answers the rows deleted.
   */
  async sweep(
    now: Date,
    retentionDays: number = LIMIT_READINGS_RETENTION_DAYS,
    maxPerRunner: number = LIMIT_READINGS_MAX_PER_RUNNER,
  ): Promise<number> {
    if (
      !Number.isInteger(retentionDays) ||
      retentionDays < 1 ||
      !Number.isInteger(maxPerRunner) ||
      maxPerRunner < 1
    ) {
      throw new Error(
        `limit reading retention and cap must be positive integers: ${String(retentionDays)}, ${String(maxPerRunner)}`,
      );
    }
    const before = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const [aged, capped] = await this.db.batch([
      this.db.prepare(`DELETE FROM runner_limit_readings WHERE observed_at < ?1`).bind(before),
      this.db
        .prepare(
          `DELETE FROM runner_limit_readings WHERE id IN (
             SELECT id FROM (
               SELECT id, ROW_NUMBER() OVER (PARTITION BY runner_id ORDER BY observed_at DESC, id DESC) AS n
               FROM runner_limit_readings
             ) WHERE n > ?1)`,
        )
        .bind(maxPerRunner),
    ]);
    return (aged?.meta.changes ?? 0) + (capped?.meta.changes ?? 0);
  }
}
