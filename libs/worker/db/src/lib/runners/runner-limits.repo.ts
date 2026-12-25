import {
  LIMIT_READING_DEDUPE_SECONDS,
  LIMIT_READINGS_MAX_PER_RUNNER,
  LIMIT_READINGS_RETENTION_DAYS,
  effectiveLimitPolicyOf,
  isLimitStatus,
  isLimitWindow,
  limitCapOf,
  type LimitCap,
  type LimitStatus,
  type LimitTrendDayDto,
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

/** The CHECKs hold window and status; a row that slipped past them is left out rather than trusted. */
function readingOf(row: ReadingRow): RunnerLimitReadingDto | null {
  return isLimitWindow(row.limit_window) && isLimitStatus(row.status)
    ? {
        window: row.limit_window,
        status: row.status,
        utilization: row.utilization,
        resetsAt: row.resets_at,
        limiting: row.limiting === 1,
        observedAt: row.observed_at,
      }
    : null;
}

export interface LimitTrendRow {
  readonly runner_id: string;
  readonly limit_window: string;
  readonly status: string;
  readonly utilization: number | null;
  readonly observed_at: string;
}

export interface RunnerLiveJobs {
  /** Claimed and running jobs by runner id. */
  readonly running: ReadonlyMap<string, number>;
  /** Every claimed and running job of the account (a dispatched Actions job has no runner yet). */
  readonly total: number;
  /** Queued pull jobs. */
  readonly queued: number;
}

const STATUS_RANK: Readonly<Record<LimitStatus, number>> = { allowed: 0, allowed_warning: 1, rejected: 2 };

/** Folds reading rows into per-runner days: the day a reading falls in is the last start at or before it. */
export function trendDaysOf(
  rows: readonly LimitTrendRow[],
  dayStarts: readonly string[],
): Map<string, LimitTrendDayDto[]> {
  const byRunner = new Map<string, LimitTrendDayDto[]>();
  const empty = (): LimitTrendDayDto[] =>
    dayStarts.map((from) => ({ from, fiveHour: null, sevenDay: null, worst: null }));
  const peak = (before: number | null, value: number | null): number | null =>
    value === null ? before : before === null ? value : Math.max(before, value);
  for (const row of rows) {
    if (!isLimitStatus(row.status)) {
      continue;
    }
    const index = dayStarts.filter((start) => start <= row.observed_at).length - 1;
    const days = byRunner.get(row.runner_id) ?? empty();
    const day = days[index];
    if (day === undefined) {
      continue;
    }
    days[index] = {
      from: day.from,
      fiveHour: row.limit_window === 'five_hour' ? peak(day.fiveHour, row.utilization) : day.fiveHour,
      sevenDay: row.limit_window === 'seven_day' ? peak(day.sevenDay, row.utilization) : day.sevenDay,
      worst: day.worst === null || STATUS_RANK[row.status] > STATUS_RANK[day.worst] ? row.status : day.worst,
    };
    byRunner.set(row.runner_id, days);
  }
  return byRunner;
}

export interface WeeklyReading {
  readonly utilization: number;
  readonly resets_at: string | null;
  readonly observed_at: string;
}

export interface RunnerJobSpan {
  readonly claimed_at: string;
  readonly finished_at: string | null;
}

/** Two resets closer than this name one week: the CLI's instant may move by seconds between events. */
const SAME_RESET_MS = 60 * 60 * 1000;
/** Past this, a reading before the claim says little of the job: the subscription is also used outside the console. */
const START_READING_MAX_AGE_MS = 60 * 60 * 1000;
/** `jobs.limit_share`'s CHECK, which a sum of fractions may pass by a rounding error. */
const MAX_LIMIT_SHARE = 10;

function isSameWeek(before: WeeklyReading, after: WeeklyReading): boolean {
  // A fall can only be a reset, whatever the instants say.
  return (
    after.utilization >= before.utilization &&
    (before.resets_at === null ||
      after.resets_at === null ||
      Math.abs(Date.parse(after.resets_at) - Date.parse(before.resets_at)) < SAME_RESET_MS)
  );
}

/**
 * The part of the weekly rise that is one job's (#1562): each rise between two of `readings` (oldest first) is split
 * evenly among the runner's jobs live at the later one, which showed it. So overlapping jobs never count a rise twice.
 * A running neighbour has no cost yet, so the split cannot weigh by cost. `null` is unknown: no reading to start from
 * at the claim, none since a start too old to stand for the job's own, or a reset.
 */
export function weeklyShareOf(
  claimedAt: string,
  readings: readonly WeeklyReading[],
  spans: readonly RunnerJobSpan[],
): number | null {
  const [start] = readings;
  if (start === undefined || start.observed_at > claimedAt) {
    return null;
  }
  // The job's own first reading writes no row when it repeats a start this fresh, so silence is a known zero.
  const isFresh =
    Date.parse(claimedAt) - Date.parse(start.observed_at) <= LIMIT_READING_DEDUPE_SECONDS * 1000;
  if (readings.length === 1 && !isFresh) {
    return null;
  }
  let share = 0;
  for (const [index, after] of readings.entries()) {
    const before = readings[index - 1];
    if (before === undefined) {
      continue;
    }
    if (!isSameWeek(before, after)) {
      return null;
    }
    const at = after.observed_at;
    const live = spans.filter(
      (span) => span.claimed_at <= at && (span.finished_at === null || span.finished_at >= at),
    ).length;
    share += (after.utilization - before.utilization) / Math.max(1, live);
  }
  return Math.min(share, MAX_LIMIT_SHARE);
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

  /** The newest reading of each window of every runner of the account (#1326 S2, «Лимиты»), by runner id. */
  async latestOfAccount(accountId: string): Promise<Map<string, RunnerLimitReadingDto[]>> {
    const { results } = await this.db
      .prepare(
        `SELECT runner_id, limit_window, status, utilization, resets_at, limiting, observed_at FROM (
           SELECT r.*, ROW_NUMBER() OVER (PARTITION BY runner_id, limit_window ORDER BY observed_at DESC, id DESC) AS n
           FROM runner_limit_readings r WHERE account_id = ?1
         ) WHERE n = 1 ORDER BY runner_id, limit_window`,
      )
      .bind(accountId)
      .all<ReadingRow & { runner_id: string }>();
    const byRunner = new Map<string, RunnerLimitReadingDto[]>();
    for (const row of results) {
      const reading = readingOf(row);
      if (reading !== null) {
        byRunner.set(row.runner_id, [...(byRunner.get(row.runner_id) ?? []), reading]);
      }
    }
    return byRunner;
  }

  /**
   * Each runner's trend (#1326 S2): per local day of `dayStarts` (oldest first, `localDayStartsOf`), the peak of the
   * 5-hour and weekly windows and the worst status of any window. A day without a reading is all `null` — a gap,
   * never a zero.
   */
  async trendOf(accountId: string, dayStarts: readonly string[]): Promise<Map<string, LimitTrendDayDto[]>> {
    const [first] = dayStarts;
    if (first === undefined) {
      return new Map();
    }
    const { results } = await this.db
      .prepare(
        `SELECT runner_id, limit_window, status, utilization, observed_at FROM runner_limit_readings
          WHERE account_id = ?1 AND observed_at >= ?2`,
      )
      .bind(accountId, first)
      .all<LimitTrendRow>();
    return trendDaysOf(results, dayStarts);
  }

  /**
   * The share of the runner's weekly limit a job claimed at `claimedAt` and ending `now` took (`weeklyShareOf`). It
   * starts from the last reading before the claim, up to an hour old.
   */
  async weeklyShareOf(runnerId: string, claimedAt: string, now: string): Promise<number | null> {
    const from = new Date(Date.parse(claimedAt) - START_READING_MAX_AGE_MS).toISOString();
    const [readings, spans] = await this.db.batch([
      this.db
        .prepare(
          `SELECT utilization, resets_at, observed_at FROM (
             SELECT id, utilization, resets_at, observed_at,
                    MAX(CASE WHEN observed_at <= ?2 THEN observed_at END) OVER () AS start
               FROM runner_limit_readings
              WHERE runner_id = ?1 AND limit_window = 'seven_day' AND utilization IS NOT NULL
                AND observed_at >= ?3 AND observed_at <= ?4)
            WHERE start IS NULL OR observed_at >= start
            ORDER BY observed_at, id`,
        )
        .bind(runnerId, claimedAt, from, now),
      this.db
        .prepare(
          `SELECT claimed_at, finished_at FROM jobs
            WHERE runner_id = ?1 AND claimed_at IS NOT NULL AND claimed_at <= ?3
              AND (finished_at >= ?2 OR (finished_at IS NULL AND state IN ('claimed', 'running')))`,
        )
        .bind(runnerId, claimedAt, now),
    ]);
    return weeklyShareOf(
      claimedAt,
      (readings?.results ?? []) as unknown as WeeklyReading[],
      (spans?.results ?? []) as unknown as RunnerJobSpan[],
    );
  }

  /** The account's claimed and running jobs by runner, and its queued pull jobs (#1326 S2, the hero). */
  async liveJobsOf(accountId: string): Promise<RunnerLiveJobs> {
    const { results } = await this.db
      .prepare(
        `SELECT runner_id, state, COUNT(*) AS n FROM jobs
          WHERE account_id = ?1 AND state IN ('queued', 'claimed', 'running')
            AND (state <> 'queued' OR dispatch = 'pull')
          GROUP BY runner_id, state`,
      )
      .bind(accountId)
      .all<{ runner_id: string | null; state: string; n: number }>();
    const running = new Map<string, number>();
    let queued = 0;
    let total = 0;
    for (const row of results) {
      if (row.state === 'queued') {
        queued += row.n;
        continue;
      }
      total += row.n;
      if (row.runner_id !== null) {
        running.set(row.runner_id, (running.get(row.runner_id) ?? 0) + row.n);
      }
    }
    return { running, total, queued };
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
