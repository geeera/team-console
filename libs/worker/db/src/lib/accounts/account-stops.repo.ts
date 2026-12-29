import type { JobDispatch, JobKind, TrackerMode } from '@shared/contracts';
import { CANCEL_SET, cancelledResult } from '../jobs/orchestration.repo';
import { AUDITED_WRITE_HAPPENED_SQL, auditedWrite, type NewAuditEvent } from './audit.repo';
import { unansweredSql } from '../chat/chat-messages.repo';

export interface NewAccountStop {
  readonly id: string;
  readonly accountId: string;
  readonly at: string;
  /** The audit actor's name (`auditActorOf`), never a substitute owner. */
  readonly by: string;
}

export interface AccountStopRecord {
  readonly id: string;
  readonly accountId: string;
  readonly stoppedAt: string;
  readonly stoppedBy: string;
}

export interface AccountStopOutcome {
  readonly stop: AccountStopRecord;
  /** `false` when a stop was already open: this request joined it. */
  readonly opened: boolean;
  readonly cancelled: number;
}

/** The account's newest stop, open or lifted. */
export interface AccountStopHistoryRecord extends AccountStopRecord {
  readonly resumedAt: string | null;
  readonly resumedBy: string | null;
}

/** A job a stop cancelled, with the computer that held it. */
export interface StoppedJobDetailRecord {
  readonly id: string;
  readonly projectSlug: string;
  readonly repo: string;
  readonly kind: JobKind;
  readonly role: string;
  readonly items: readonly number[];
  readonly dispatch: JobDispatch;
  readonly maxMinutes: number;
  readonly claimedAt: string | null;
  readonly startedAt: string | null;
  readonly confirmedAt: string | null;
  readonly costUsd: number | null;
  readonly actionsRunId: string | null;
  readonly runner: { readonly id: string; readonly name: string; readonly lastSeenAt: string | null } | null;
}

/** What an active project of the account holds while its work is stopped. */
export interface HeldProjectRecord {
  readonly slug: string;
  readonly tracker: TrackerMode;
  readonly isPaused: boolean;
  /** `null` without a schedule. */
  readonly isScheduleOn: boolean | null;
  readonly queuedJobs: number;
  /** Unanswered owner messages whose PM turn waits in the queue or was cut off by the stop. */
  readonly pmMessages: number;
  /** The newest claude.ai session Run now started there, while `slot_requests` keeps it. */
  readonly lastRoutineAt: string | null;
}

export interface CutOffChatRecord {
  readonly slug: string;
  readonly jobId: string;
}

/** `already-resumed`: that stop is closed and none is open; `stop-superseded`: another stop is the open one. */
export type AccountResumeOutcome =
  | { readonly kind: 'resumed'; readonly stop: AccountStopRecord }
  | { readonly kind: 'already-resumed'; readonly resumedAt: string }
  | { readonly kind: 'stop-superseded' | 'stop-not-found' };

/** Who asked for the stop or the resume; the audit rows' kind, target and details are the repo's. */
export type AccountStopActor = Pick<NewAuditEvent, 'actorKind' | 'ipCountry'>;

interface AccountStopRow {
  readonly id: string;
  readonly account_id: string;
  readonly stopped_at: string;
  readonly stopped_by: string;
}

const recordOf = (row: AccountStopRow): AccountStopRecord => ({
  id: row.id,
  accountId: row.account_id,
  stoppedAt: row.stopped_at,
  stoppedBy: row.stopped_by,
});

interface AccountStopHistoryRow extends AccountStopRow {
  readonly resumed_at: string | null;
  readonly resumed_by: string | null;
}

const historyOf = (row: AccountStopHistoryRow): AccountStopHistoryRecord => ({
  ...recordOf(row),
  resumedAt: row.resumed_at,
  resumedBy: row.resumed_by,
});

interface StoppedJobRow {
  readonly id: string;
  readonly project_slug: string;
  readonly repo: string;
  readonly kind: JobKind;
  readonly role: string;
  readonly dispatch: JobDispatch;
  readonly max_minutes: number;
  readonly claimed_at: string | null;
  readonly started_at: string | null;
  readonly stop_confirmed_at: string | null;
  readonly actions_run_id: string | number | null;
  readonly items: string | null;
  readonly cost_usd: number | null;
  readonly runner_id: string | null;
  readonly runner_name: string | null;
  readonly last_seen_at: string | null;
  readonly total: number;
}

interface HeldProjectRow {
  readonly slug: string;
  readonly tracker: TrackerMode;
  readonly paused: number;
  readonly schedule_on: number | null;
  readonly queued_jobs: number;
  readonly pm_messages: number;
  readonly last_routine_at: string | null;
}

function itemsOf(json: string | null): readonly number[] {
  const items: unknown = json === null ? [] : JSON.parse(json);
  return Array.isArray(items) ? items.filter((item): item is number => typeof item === 'number') : [];
}

const toStoppedJob = (row: StoppedJobRow): StoppedJobDetailRecord => ({
  id: row.id,
  projectSlug: row.project_slug,
  repo: row.repo,
  kind: row.kind,
  role: row.role,
  items: itemsOf(row.items),
  dispatch: row.dispatch,
  maxMinutes: row.max_minutes,
  claimedAt: row.claimed_at,
  startedAt: row.started_at,
  confirmedAt: row.stop_confirmed_at,
  costUsd: row.cost_usd,
  actionsRunId: row.actions_run_id === null ? null : String(row.actions_run_id),
  runner:
    row.runner_id === null || row.runner_name === null
      ? null
      : { id: row.runner_id, name: row.runner_name, lastSeenAt: row.last_seen_at },
});

/** Work under way: a runner holds the job, or GitHub was asked to run it. */
const UNDER_WAY = `(state IN ('claimed', 'running')
  OR (state = 'queued' AND dispatch = 'actions' AND dispatched_at IS NOT NULL))`;

/** Owner messages of project `p` after the PM's last reply. */
const UNANSWERED_SQL = `(SELECT COUNT(*) FROM chat_messages WHERE ${unansweredSql('p.slug')})`;

/** The newest PM turn of project `p`: an older one says nothing about whether its messages get an answer. */
const NEWEST_CHAT_JOB_SQL = `(SELECT MAX(id) FROM jobs WHERE project_slug = p.slug AND kind = 'chat')`;

/** A resume between the two statements of `stop` lets the next round open a new stop; more rounds than this is a bug. */
const STOP_ROUNDS = 3;

/** "Stop everything" (#1559): the only writer of `account_stops` and `jobs.stop_id`. */
export class AccountStopsRepo {
  constructor(private readonly db: D1Database) {}

  async openOf(accountId: string): Promise<AccountStopRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT id, account_id, stopped_at, stopped_by FROM account_stops
         WHERE account_id = ?1 AND resumed_at IS NULL`,
      )
      .bind(accountId)
      .first<AccountStopRow>();
    return row === null ? null : recordOf(row);
  }

  /** Since when each of these accounts is stopped, by id; an account without an open stop is absent. */
  async openSinceOf(accountIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const { results } = await this.db
      .prepare(
        `SELECT account_id, stopped_at FROM account_stops
         WHERE resumed_at IS NULL AND account_id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(JSON.stringify(accountIds))
      .all<Pick<AccountStopRow, 'account_id' | 'stopped_at'>>();
    return new Map(results.map((row) => [row.account_id, row.stopped_at]));
  }

  /** The newest stop of the account, whether open or lifted; ULIDs sort by time. */
  async latestOf(accountId: string): Promise<AccountStopHistoryRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT id, account_id, stopped_at, stopped_by, resumed_at, resumed_by FROM account_stops
         WHERE account_id = ?1 ORDER BY resumed_at IS NULL DESC, id DESC LIMIT 1`,
      )
      .bind(accountId)
      .first<AccountStopHistoryRow>();
    return row === null ? null : historyOf(row);
  }

  /** The jobs the stop cancelled: `count` of all, `jobs` at most `limit`, those not reported ended first. */
  async jobsOf(
    accountId: string,
    stopId: string,
    limit: number,
  ): Promise<{ readonly count: number; readonly jobs: readonly StoppedJobDetailRecord[] }> {
    const { results } = await this.db
      .prepare(
        `SELECT j.id, j.project_slug, p.repo, j.kind, j.role, j.dispatch, j.max_minutes, j.claimed_at, j.started_at,
           j.stop_confirmed_at, j.actions_run_id, json_extract(j.payload, '$.items') AS items,
           json_extract(j.result, '$.metrics.total_cost_usd') AS cost_usd,
           r.id AS runner_id, r.name AS runner_name, r.last_seen_at, COUNT(*) OVER () AS total
         FROM jobs j JOIN projects p ON p.slug = j.project_slug LEFT JOIN runners r ON r.id = j.runner_id
         WHERE j.stop_id = ?2 AND j.account_id = ?1
         ORDER BY j.stop_confirmed_at IS NOT NULL, j.stop_confirmed_at DESC, j.id LIMIT ?3`,
      )
      .bind(accountId, stopId, limit)
      .all<StoppedJobRow>();
    return { count: results[0]?.total ?? 0, jobs: results.map(toStoppedJob) };
  }

  /**
   * The account's active projects by slug, with what each holds under the stop: the facts behind the preview of a resume.
   * Messages of a PM turn that failed before the stop are left out: they wait for the owner's own Retry.
   */
  async heldProjectsOf(accountId: string, stopId: string): Promise<HeldProjectRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.slug, p.tracker, t.paused_at IS NOT NULL AS paused, s.enabled AS schedule_on,
           (SELECT COUNT(*) FROM jobs j WHERE j.project_slug = p.slug AND j.state = 'queued') AS queued_jobs,
           CASE WHEN EXISTS (SELECT 1 FROM jobs c WHERE c.id = ${NEWEST_CHAT_JOB_SQL}
               AND (c.state = 'queued' OR c.stop_id = ?2))
             THEN ${UNANSWERED_SQL} ELSE 0 END AS pm_messages,
           (SELECT MAX(q.requested_at) FROM slot_requests q WHERE q.slug = p.slug) AS last_routine_at
         FROM projects p
         LEFT JOIN team_state t ON t.project_slug = p.slug
         LEFT JOIN schedules s ON s.project_slug = p.slug
         WHERE p.account_id = ?1 AND p.archived_at IS NULL ORDER BY p.slug`,
      )
      .bind(accountId, stopId)
      .all<HeldProjectRow>();
    return results.map((row) => ({
      slug: row.slug,
      tracker: row.tracker,
      isPaused: row.paused === 1,
      isScheduleOn: row.schedule_on === null ? null : row.schedule_on === 1,
      queuedJobs: row.queued_jobs,
      pmMessages: row.pm_messages,
      lastRoutineAt: row.last_routine_at,
    }));
  }

  /** The PM turns the stop cut off that still owe an answer: the newest `chat` job of each such active project. */
  async chatsCutOffBy(accountId: string, stopId: string, limit: number): Promise<CutOffChatRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT p.slug, c.id AS job_id FROM projects p JOIN jobs c ON c.id = ${NEWEST_CHAT_JOB_SQL}
         WHERE p.account_id = ?1 AND p.archived_at IS NULL AND c.stop_id = ?2 AND ${UNANSWERED_SQL} > 0
         ORDER BY p.slug LIMIT ?3`,
      )
      .bind(accountId, stopId, limit)
      .all<{ readonly slug: string; readonly job_id: string }>();
    return results.map((row) => ({ slug: row.slug, jobId: row.job_id }));
  }

  /**
   * Opens the account's stop and cancels its work under way in one batch. With a stop already open (a repeat, or
   * another owner's press that won the race) it cancels again whatever is under way and answers that stop, with an
   * audit row only when it cancelled something.
   */
  async stop(stop: NewAccountStop, actor: AccountStopActor): Promise<AccountStopOutcome> {
    const audit = (details: Readonly<Record<string, unknown>>): NewAuditEvent => ({
      ...actor,
      accountId: stop.accountId,
      at: stop.at,
      actor: stop.by,
      kind: 'account.stopped',
      target: stop.accountId,
      details,
    });
    for (let round = 0; round < STOP_ROUNDS; round += 1) {
      const [opened, , cancelled] = await this.db.batch([
        ...auditedWrite(
          this.db,
          this.db
            .prepare(
              `INSERT INTO account_stops (id, account_id, stopped_at, stopped_by)
               SELECT ?1, ?2, ?3, ?4
               WHERE NOT EXISTS (SELECT 1 FROM account_stops WHERE account_id = ?2 AND resumed_at IS NULL)`,
            )
            .bind(stop.id, stop.accountId, stop.at, stop.by),
          audit({ stopId: stop.id }),
        ),
        this.cancelStatement(stop.accountId, stop.id, stop.at, AUDITED_WRITE_HAPPENED_SQL),
      ]);
      if (opened?.meta.changes === 1) {
        return {
          stop: { id: stop.id, accountId: stop.accountId, stoppedAt: stop.at, stoppedBy: stop.by },
          opened: true,
          cancelled: cancelled?.meta.changes ?? 0,
        };
      }
      const open = await this.openOf(stop.accountId);
      if (open !== null) {
        const [again] = await this.db.batch([
          ...auditedWrite(
            this.db,
            this.cancelStatement(
              stop.accountId,
              open.id,
              stop.at,
              `EXISTS (SELECT 1 FROM account_stops WHERE id = ?2 AND resumed_at IS NULL)`,
            ),
            audit({ stopId: open.id, again: true }),
          ),
        ]);
        // Closed since the read: this press must still stop the account, so the next round opens a new stop.
        if ((await this.openOf(stop.accountId))?.id === open.id) {
          return { stop: open, opened: false, cancelled: again?.meta.changes ?? 0 };
        }
      }
    }
    throw new Error('the account was resumed while it was being stopped');
  }

  /**
   * Closes exactly the stop `stopId` of the account (compare-and-set), with its audit row. It lifts nothing else: a
   * project's pause, a budget stop and a runner's pause stay, and no cancelled job returns to the queue.
   */
  async resume(
    resume: { readonly accountId: string; readonly stopId: string; readonly at: string; readonly by: string },
    actor: AccountStopActor,
  ): Promise<AccountResumeOutcome> {
    const { accountId, stopId, at, by } = resume;
    const [closed] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE account_stops SET resumed_at = ?3, resumed_by = ?4
             WHERE id = ?1 AND account_id = ?2 AND resumed_at IS NULL`,
          )
          .bind(stopId, accountId, at, by),
        {
          ...actor,
          accountId,
          at,
          actor: by,
          kind: 'account.resumed',
          target: accountId,
          details: { stopId },
        },
      ),
    ]);
    const stop = await this.findIn(accountId, stopId);
    if (stop === null) {
      return { kind: 'stop-not-found' };
    }
    if (closed?.meta.changes === 1) {
      return { kind: 'resumed', stop };
    }
    // `resumedAt` is set here: this write changed nothing, so the stop was closed before it.
    return stop.resumedAt !== null && (await this.openOf(accountId)) === null
      ? { kind: 'already-resumed', resumedAt: stop.resumedAt }
      : { kind: 'stop-superseded' };
  }

  private async findIn(accountId: string, stopId: string): Promise<AccountStopHistoryRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT id, account_id, stopped_at, stopped_by, resumed_at, resumed_by FROM account_stops
         WHERE id = ?1 AND account_id = ?2`,
      )
      .bind(stopId, accountId)
      .first<AccountStopHistoryRow>();
    return row === null ? null : historyOf(row);
  }

  /**
   * Cancels the account's work under way and the queued children of it, as the owner's cancel of one job does; every
   * other queued job stays queued and is held. The token dies in the same statement (`CANCEL_SET`).
   */
  private cancelStatement(
    accountId: string,
    stopId: string,
    at: string,
    condition: string,
  ): D1PreparedStatement {
    return this.db
      .prepare(
        `UPDATE jobs SET ${CANCEL_SET}, stop_id = ?2
         WHERE account_id = ?1 AND ${condition}
           AND (${UNDER_WAY}
             OR (state = 'queued' AND parent_job_id IN (SELECT id FROM jobs WHERE account_id = ?1 AND ${UNDER_WAY})))`,
      )
      .bind(accountId, stopId, at, cancelledResult('account-stopped'));
  }
}
