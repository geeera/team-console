import {
  CHILD_NEW_WORK_STATUS,
  CHILD_OWNER_WAIT_LABEL,
  CHILD_REWORK_STATUS,
  ORCHESTRATE_MAX_STEPS,
  isChildItemRefusal,
  isItemStatus,
  type ChildItemRefusal,
  type ItemStatus,
  type JobState,
  type OrchestrationChildCounts,
  type OrchestrationEndReason,
} from '@shared/contracts';
import { NO_WRAP, batchWrapped, type BatchWrap } from '../batch-wrap';
import {
  AUDITED_WRITE_HAPPENED_SQL,
  auditEventStatement,
  auditedWrite,
  auditedWriteAll,
  type NewAuditEvent,
} from '../accounts/audit.repo';
import { ChatNoticesRepo } from '../chat/chat-notices.repo';
import { accountNotStoppedSql } from '../team-config/claim-admission';
import {
  JOB_COLUMNS,
  JOB_INSERT_EXTRA_FIRST,
  enqueueOutcomeOf,
  jobInsertGuardOf,
  jobInsertStatement,
  jobRecordOf,
  jobTokenHoldCondition,
  jobTokenStillHolds,
  type EnqueueOutcome,
  type JobInsertCondition,
  type JobTokenHold,
  type JobRecord,
  type JobRow,
  type NewJob,
} from './jobs.repo';

/**
 * Console-driven orchestration (#1039, ADR 0010 decisions 1–3, migration 0045): the run lock in `team_state` and the
 * job writes that move with it, each in one batch so a run and its jobs never disagree. The only writer of
 * `team_state.orchestrate_run_id` and `orchestrate_steps`. The claim is untouched: a step and a child are ordinary jobs,
 * and one live orchestrator per project is the 0022 dedupe index (`<slug>:orchestrator`), not a claim term.
 */

const LIVE = `('queued', 'claimed', 'running')`;

/**
 * The jobs of run `?2` in project `?1`: its steps and children carry `payload.run`; a `review` job a step requested
 * (#612) carries none, so it belongs to the run through its parent.
 */
const OF_RUN = `project_slug = ?1 AND (json_extract(payload, '$.run') = ?2
  OR parent_job_id IN (SELECT id FROM jobs WHERE project_slug = ?1 AND json_extract(payload, '$.run') = ?2))`;

/** The live run's row is still `runId` (placeholders numbered from the insert's first extra one), its account not stopped. */
const RUN_HOLDS = `EXISTS (SELECT 1 FROM team_state WHERE project_slug = ?3 AND orchestrate_run_id = ?${String(JOB_INSERT_EXTRA_FIRST)})
  AND ${accountNotStoppedSql('?2')}`;

/**
 * Under the step cap too (`orchestrate_steps` counts the steps already enqueued), and not stopping (#1035): a graceful
 * stop that commits between a wake's read and its insert still takes no step. Nor does a stopped account's run (#1559).
 */
const RUN_HOLDS_UNDER_CAP = `EXISTS (SELECT 1 FROM team_state WHERE project_slug = ?3
  AND orchestrate_run_id = ?${String(JOB_INSERT_EXTRA_FIRST)} AND orchestrate_steps < ?${String(JOB_INSERT_EXTRA_FIRST + 1)}
  AND orchestrate_stopping_at IS NULL) AND ${accountNotStoppedSql('?2')}`;

/**
 * The run's `task` children so far, every state counted, plus the `adding` of this batch stay within `max` (#1127):
 * placeholders run id, adding, max. Judged once, on the batch's first insert: D1 runs one batch at a time, so no other
 * write lands between that count and the batch's last insert. The count seeks `jobs_project_payload_run` (0061); the
 * module exports it, outside the barrel, for the spec that asks the planner so.
 */
export const runChildrenFit = (runId: string, adding: number, max: number): JobInsertCondition => ({
  sql: (first) => `(SELECT COUNT(*) FROM jobs WHERE project_slug = ?3 AND kind = 'task'
    AND json_extract(payload, '$.run') = ?${String(first)}) + ?${String(first + 1)} <= ?${String(first + 2)}`,
  extra: [runId, adding, max],
});

/** A run's children request past its run-wide cap (#1127): what the run already holds, nothing written. */
export interface RunChildrenCapped {
  readonly kind: 'run-children-cap';
  readonly used: number;
}

/** A run's children request after the run stopped taking new jobs (a graceful stop, #1131): nothing written. */
export interface RunStopping {
  readonly kind: 'run-stopping';
}

/**
 * The run is still `runId` and not stopping (#1131): the route refuses a stopping run's children first, and a request
 * that races a graceful stop past that check is refused here, in its own insert. Placeholder: run id.
 */
const runTakesChildren = (runId: string): JobInsertCondition => ({
  sql: (first) => `EXISTS (SELECT 1 FROM team_state WHERE project_slug = ?3
    AND orchestrate_run_id = ?${String(first)} AND orchestrate_stopping_at IS NULL)`,
  extra: [runId],
});

/**
 * The items a children request names, and its `pr`, judged on a project whose items are console rows (#1567): a child
 * is accepted only for an item approved for work (`CHILD_ITEM_REFUSALS` of `@shared/contracts`).
 */
export interface ChildItemsCheck {
  readonly items: readonly number[];
  readonly pr: ChildPrCheck | null;
}

/**
 * The request's pull request as the console holds it (#1567): its number, the head branch of its `pull_requests` row
 * (`null` without one) and the request's items that branch names (`branchNamesItem`). A head branch never changes for
 * a pull request, so the names are judged before the batch; the row's state and head repository inside it.
 */
export interface ChildPrCheck {
  readonly number: number;
  readonly headRef: string | null;
  readonly namedItems: readonly number[];
}

/** The placeholders of a `ChildPrCheck` in one statement. */
interface ChildPrPlaceholders {
  readonly number: string;
  readonly headRef: string;
  readonly namedItems: string;
}

const prPlaceholdersFrom = (first: number): ChildPrPlaceholders => ({
  number: `?${String(first)}`,
  headRef: `?${String(first + 1)}`,
  namedItems: `?${String(first + 2)}`,
});

/** A `ChildPrCheck` bound in its placeholders' order; no head branch binds one no row has. */
const prValuesOf = (pr: ChildPrCheck): (string | number)[] => [
  pr.number,
  pr.headRef ?? '',
  JSON.stringify(pr.namedItems),
];

/** The first item of a children request that takes no child (#1567): nothing written. */
export interface ChildItemRefused {
  readonly kind: 'child-item';
  readonly item: number;
  readonly reason: ChildItemRefusal;
  /** The item's status; `null` for an unknown item. */
  readonly status: ItemStatus | null;
}

/**
 * Why item `item` of project `slug` takes no child, as a `ChildItemRefusal`, or `'ok'`: one SQL expression over the
 * given placeholders, so the insert guard and the refusal's diagnosis cannot judge an item differently.
 */
function childItemVerdictSql(slug: string, item: string, pr: ChildPrPlaceholders | null): string {
  // With a pull request: linked to the item, open with its head in the project's own repository as the console's
  // row last saw it (a webhook delivery or a sync), and its head branch naming the item.
  const prCase =
    pr === null
      ? `WHEN i.status = '${CHILD_REWORK_STATUS}' THEN 'rework-without-pr'`
      : `WHEN NOT EXISTS (SELECT 1 FROM item_events e WHERE e.item_id = i.id AND e.kind = 'pr-linked'
          AND e.duplicate_of IS NULL AND json_extract(e.after, '$.number') = ${pr.number}) THEN 'pr-not-linked'
      WHEN NOT EXISTS (SELECT 1 FROM pull_requests p WHERE p.project_slug = ${slug} AND p.number = ${pr.number}
          AND p.state = 'open' AND p.head_fork = 0 AND p.head_ref = ${pr.headRef}) THEN 'pr-not-open'
      WHEN NOT EXISTS (SELECT 1 FROM json_each(${pr.namedItems}) AS named WHERE named.value = i.number)
        THEN 'pr-not-item'`;
  return `COALESCE((SELECT CASE
      WHEN i.closed_at IS NOT NULL THEN 'closed'
      WHEN i.approved_at IS NULL OR i.status NOT IN ('${CHILD_NEW_WORK_STATUS}', '${CHILD_REWORK_STATUS}') THEN 'status'
      WHEN EXISTS (SELECT 1 FROM item_labels l WHERE l.item_id = i.id AND l.name = '${CHILD_OWNER_WAIT_LABEL}')
        THEN 'needs-owner'
      ${prCase}
      ELSE 'ok' END
    FROM items i WHERE i.project_slug = ${slug} AND i.number = ${item}), 'unknown')`;
}

/**
 * Every item of the request takes a child (#1567): placeholders items (a JSON array), then the `ChildPrCheck`'s.
 * Judged once, on the batch's first insert, like `runChildrenFit`, so a status change that commits before the batch
 * refuses it and one after it finds the children already queued.
 */
const childItemsFit = (check: ChildItemsCheck): JobInsertCondition => ({
  sql: (first) => `NOT EXISTS (SELECT 1 FROM json_each(?${String(first)}) AS asked
    WHERE ${childItemVerdictSql('?3', 'asked.value', check.pr === null ? null : prPlaceholdersFrom(first + 1))} <> 'ok')`,
  extra: [JSON.stringify(check.items), ...(check.pr === null ? [] : prValuesOf(check.pr))],
});

/** Why a job ended without its runner's finish, as `result.reason` records it. */
export type JobCancelReason =
  | 'orchestration-stopped'
  | 'owner-cancelled'
  | 'parent-cancelled'
  | 'revision-withdrawn'
  | 'account-stopped'
  | 'review-target-moved';

export const cancelledResult = (reason: JobCancelReason): string => JSON.stringify({ reason });

/**
 * A cancel as every cancel of the queue writes it (`cancelForRunnerStatements`): the job leaves the live states, so
 * 0022's CHECK no longer asks for a runner, a lease and a token, and the token dies in the same statement.
 */
export const CANCEL_SET = `state = 'cancelled', finished_at = ?3, result = ?4, token_hash = NULL, lease_until = NULL`;

/** Why the lock was not taken: a run holds it, the team is paused, or the account's work is stopped (#1559). */
export type StartRefusal = 'orchestration-active' | 'team-paused' | 'account-stopped';
export type StartOutcome = 'started' | StartRefusal | Exclude<EnqueueOutcome, 'ok'>;
export type WakeOutcome = 'enqueued' | 'run-moved' | Exclude<EnqueueOutcome, 'ok'>;

/** A run's `task` children by outcome, for the last run's card (#1036). */
export interface OrchestrationChildTally {
  readonly finished: number;
  readonly failed: number;
  readonly cancelled: number;
}

/** One run of the history (#1242). */
export interface OrchestrationRunSummary {
  readonly runId: string;
  readonly startedAt: string;
  readonly steps: number;
}

export interface ChildrenFilter {
  readonly state?: JobState;
  /** The last child id of the previous page (children are listed oldest first). */
  readonly after?: string | null;
  readonly limit: number;
}

export class OrchestrationRepo {
  constructor(private readonly db: D1Database) {}

  /**
   * Takes the lock where it is free, the team is not paused and the account's work is not stopped (judged here, so a
   * pause or a stop that commits after the caller's read still wins), and enqueues the run's first step, all or nothing: the lock and its
   * `orchestration.started` row, then the step only while the lock is this run's, then the step's own audit row. A taken
   * lock writes nothing; a live orchestrator job holding `<slug>:orchestrator` fails the batch as a whole.
   */
  startStatements(
    projectSlug: string,
    runId: string,
    firstStep: NewJob,
    startAudit: NewAuditEvent,
    stepAudit: NewAuditEvent,
  ): D1PreparedStatement[] {
    return [
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `INSERT INTO team_state (project_slug, failed_streak, updated_at, orchestrate_run_id, orchestrate_steps)
             SELECT ?1, 0, ?2, ?3, 1 WHERE ${accountNotStoppedSql('?4')}
             ON CONFLICT (project_slug) DO UPDATE SET orchestrate_run_id = excluded.orchestrate_run_id,
               orchestrate_steps = 1, updated_at = excluded.updated_at
             WHERE team_state.orchestrate_run_id IS NULL AND team_state.paused_at IS NULL`,
          )
          .bind(projectSlug, firstStep.at, runId, firstStep.accountId),
        startAudit,
      ),
      jobInsertStatement(this.db, firstStep, { where: RUN_HOLDS, extra: [runId] }),
      auditEventStatement(this.db, stepAudit, {
        exists: 'SELECT 1 FROM jobs WHERE id = ?',
        params: [firstStep.id],
      }),
    ];
  }

  async start(
    projectSlug: string,
    runId: string,
    firstStep: NewJob,
    startAudit: NewAuditEvent,
    stepAudit: NewAuditEvent,
    wrap: BatchWrap = NO_WRAP,
  ): Promise<StartOutcome> {
    let locked = false;
    const outcome = await enqueueOutcomeOf(async () => {
      const [lock] = await batchWrapped(
        this.db,
        this.startStatements(projectSlug, runId, firstStep, startAudit, stepAudit),
        wrap,
      );
      locked = (lock?.meta.changes ?? 0) === 1;
    });
    if (outcome !== 'ok') {
      return outcome;
    }
    return locked ? 'started' : this.startRefusalOf(projectSlug, firstStep.accountId);
  }

  /** Read only after a refused start, to say why. */
  private async startRefusalOf(projectSlug: string, accountId: string): Promise<StartRefusal> {
    const row = await this.db
      .prepare(
        `SELECT ${accountNotStoppedSql('?2')} AS account_running,
           EXISTS (SELECT 1 FROM team_state WHERE project_slug = ?1 AND paused_at IS NOT NULL) AS paused`,
      )
      .bind(projectSlug, accountId)
      .first<{ account_running: number; paused: number }>();
    if (row?.account_running === 0) {
      return 'account-stopped';
    }
    return row?.paused === 1 ? 'team-paused' : 'orchestration-active';
  }

  /**
   * Stop (a hard cancel, owner decision 2026-11-26): clears the run and, only when that took, cancels every queued,
   * claimed or running job of it in the same batch — its token cleared, `result.reason = orchestration-stopped`.
   * `AUDITED_WRITE_HAPPENED_SQL` reads the `orchestration.stopped` row, so the cancel must follow the pair directly.
   */
  stopStatements(
    projectSlug: string,
    runId: string,
    now: string,
    audit: NewAuditEvent,
  ): D1PreparedStatement[] {
    return [
      ...this.endStatements(projectSlug, runId, now, 'stopped', audit),
      this.db
        .prepare(
          `UPDATE jobs SET ${CANCEL_SET} WHERE ${OF_RUN} AND state IN ${LIVE} AND ${AUDITED_WRITE_HAPPENED_SQL}`,
        )
        .bind(projectSlug, runId, now, cancelledResult('orchestration-stopped')),
    ];
  }

  /**
   * The graceful stop (#1035, owner decision 2026-11-30): marks the run stopping and, only when that takes, cancels its
   * queued jobs in the same batch; claimed and running ones finish, and the wake ends the run once nothing is live.
   * A run already stopping writes nothing (`stopping: false`), so a second press is not a second audit row. The cancel
   * comes first, on the mark's own terms, so the audit row is the batch's last statement and a statement after it reads
   * through `changes()` whether this stop's own write took (a chat receipt, #1553).
   */
  gracefulStopStatements(
    projectSlug: string,
    runId: string,
    now: string,
    audit: NewAuditEvent,
  ): D1PreparedStatement[] {
    return [
      this.cancelQueuedStatement(
        projectSlug,
        runId,
        now,
        `EXISTS (SELECT 1 FROM team_state WHERE project_slug = ?1 AND orchestrate_run_id = ?2
           AND orchestrate_stopping_at IS NULL)`,
      ),
      ...auditedWrite(
        this.db,
        this.db
          .prepare(
            `UPDATE team_state SET orchestrate_stopping_at = ?3, updated_at = ?3
             WHERE project_slug = ?1 AND orchestrate_run_id = ?2 AND orchestrate_stopping_at IS NULL`,
          )
          .bind(projectSlug, runId, now),
        audit,
      ),
    ];
  }

  async stopGracefully(
    projectSlug: string,
    runId: string,
    now: string,
    audit: NewAuditEvent,
    wrap: BatchWrap = NO_WRAP,
  ): Promise<{ readonly stopping: boolean; readonly cancelled: number }> {
    const [cancel, marked] = await batchWrapped(
      this.db,
      this.gracefulStopStatements(projectSlug, runId, now, audit),
      wrap,
    );
    return { stopping: (marked?.meta.changes ?? 0) === 1, cancelled: cancel?.meta.changes ?? 0 };
  }

  /**
   * The queued jobs of a stopping run, cancelled by the wake (#1035): a child or review a running step asked for
   * after the stop never starts. Only while the run is still `runId` and stopping.
   */
  async cancelQueuedOfStopping(projectSlug: string, runId: string, now: string): Promise<number> {
    const result = await this.cancelQueuedStatement(
      projectSlug,
      runId,
      now,
      `EXISTS (SELECT 1 FROM team_state WHERE project_slug = ?1 AND orchestrate_run_id = ?2
         AND orchestrate_stopping_at IS NOT NULL)`,
    ).run();
    return result.meta.changes ?? 0;
  }

  private cancelQueuedStatement(projectSlug: string, runId: string, now: string, condition: string) {
    return this.db
      .prepare(`UPDATE jobs SET ${CANCEL_SET} WHERE ${OF_RUN} AND state = 'queued' AND ${condition}`)
      .bind(projectSlug, runId, now, cancelledResult('orchestration-stopped'));
  }

  /** `stopped: false` when the run was no longer `runId` (ended or stopped since the read); nothing written then. */
  async stop(
    projectSlug: string,
    runId: string,
    now: string,
    audit: NewAuditEvent,
  ): Promise<{ readonly stopped: boolean; readonly cancelled: number }> {
    const [cleared, , cancel] = await this.db.batch(this.stopStatements(projectSlug, runId, now, audit));
    return { stopped: (cleared?.meta.changes ?? 0) === 1, cancelled: cancel?.meta.changes ?? 0 };
  }

  /**
   * The run ends (`done`, the step cap, or Stop): the lock is cleared and the step count reset, with its audit row. The
   * same statement records how it ended (#1036, migration 0056), so the last run never disagrees with the lock.
   */
  endStatements(
    projectSlug: string,
    runId: string,
    now: string,
    reason: OrchestrationEndReason,
    audit: NewAuditEvent,
    causeAudit?: NewAuditEvent,
  ): readonly D1PreparedStatement[] {
    // The owner's act that ended the run (Continue, #1131) is audited before the system's end, and only with it.
    return auditedWriteAll(
      this.db,
      this.db
        .prepare(
          `UPDATE team_state SET orchestrate_last_run_id = orchestrate_run_id, orchestrate_last_reason = ?4,
             orchestrate_last_ended_at = ?3, orchestrate_last_steps = orchestrate_steps,
             orchestrate_run_id = NULL, orchestrate_steps = 0, orchestrate_stopping_at = NULL, updated_at = ?3
           WHERE project_slug = ?1 AND orchestrate_run_id = ?2`,
        )
        .bind(projectSlug, runId, now, reason),
      causeAudit === undefined ? [audit] : [causeAudit, audit],
    );
  }

  async end(
    projectSlug: string,
    runId: string,
    now: string,
    reason: OrchestrationEndReason,
    audit: NewAuditEvent,
    causeAudit?: NewAuditEvent,
  ): Promise<boolean> {
    const [cleared] = await this.db.batch([
      ...this.endStatements(projectSlug, runId, now, reason, audit, causeAudit),
      // #1553 slice 5a: after the whole `changes()` chain, judged on the columns it wrote (S1). `stopped` is the end
      // of the owner's own graceful stop, which the owner needs no line about (S13); the hard stop never comes here.
      ...(reason === 'stopped'
        ? []
        : [new ChatNoticesRepo(this.db).runEndedStatement({ slug: projectSlug, runId, reason, at: now })]),
    ]);
    return (cleared?.meta.changes ?? 0) === 1;
  }

  /**
   * The next step of a run: inserted only while the run is still `runId` and under `ORCHESTRATE_MAX_STEPS`, its audit
   * row only when the insert took (`auditedWrite`), and the step count raised only when that row was written, directly
   * after the pair. Two wakes racing meet at the dedupe index: the loser's batch fails whole, its count included.
   */
  wakeStatements(
    projectSlug: string,
    runId: string,
    step: NewJob,
    audit: NewAuditEvent,
    causeAudit?: NewAuditEvent,
  ): D1PreparedStatement[] {
    const countStep = this.db
      .prepare(
        `UPDATE team_state SET orchestrate_steps = orchestrate_steps + 1, updated_at = ?3
         WHERE project_slug = ?1 AND orchestrate_run_id = ?2 AND ${AUDITED_WRITE_HAPPENED_SQL}`,
      )
      .bind(projectSlug, runId, step.at);
    return [
      ...auditedWrite(
        this.db,
        jobInsertStatement(this.db, step, {
          where: RUN_HOLDS_UNDER_CAP,
          extra: [runId, ORCHESTRATE_MAX_STEPS],
        }),
        audit,
      ),
      // The owner's act that caused the wake (Continue, #1131) is audited only when it took a step: the count moves
      // only then.
      ...(causeAudit === undefined ? [countStep] : auditedWrite(this.db, countStep, causeAudit)),
    ];
  }

  async wake(
    projectSlug: string,
    runId: string,
    step: NewJob,
    audit: NewAuditEvent,
    causeAudit?: NewAuditEvent,
  ): Promise<WakeOutcome> {
    let inserted = false;
    const outcome = await enqueueOutcomeOf(async () => {
      const [insert] = await this.db.batch(this.wakeStatements(projectSlug, runId, step, audit, causeAudit));
      inserted = (insert?.meta.changes ?? 0) === 1;
    });
    if (outcome !== 'ok') {
      return outcome;
    }
    return inserted ? 'enqueued' : 'run-moved';
  }

  /**
   * The owner's cancel of one live job (#1039): its token dies in the statement, and its queued children are cancelled
   * with it, only when the cancel took (the `job.cancelled` row is the statement before). A claimed or running child
   * keeps going: it holds its own token and lease, and the owner cancels it by its own id.
   */
  cancelStatements(
    projectSlug: string,
    jobId: string,
    now: string,
    audit: NewAuditEvent,
  ): D1PreparedStatement[] {
    return [
      ...auditedWrite(
        this.db,
        this.db
          .prepare(`UPDATE jobs SET ${CANCEL_SET} WHERE project_slug = ?1 AND id = ?2 AND state IN ${LIVE}`)
          .bind(projectSlug, jobId, now, cancelledResult('owner-cancelled')),
        audit,
      ),
      this.db
        .prepare(
          `UPDATE jobs SET ${CANCEL_SET}
           WHERE project_slug = ?1 AND parent_job_id = ?2 AND state = 'queued' AND ${AUDITED_WRITE_HAPPENED_SQL}`,
        )
        .bind(projectSlug, jobId, now, cancelledResult('parent-cancelled')),
    ];
  }

  /**
   * Cancels the job only while it is still `queued`, judged in the UPDATE itself (#1263): a job a runner claimed since
   * the caller's read keeps its token and lease. `false` when nothing was written, audit row included.
   */
  async cancelQueued(
    projectSlug: string,
    jobId: string,
    now: string,
    reason: JobCancelReason,
    audit: NewAuditEvent,
  ): Promise<boolean> {
    const [job] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(`UPDATE jobs SET ${CANCEL_SET} WHERE project_slug = ?1 AND id = ?2 AND state = 'queued'`)
          .bind(projectSlug, jobId, now, cancelledResult(reason)),
        audit,
      ),
    ]);
    return (job?.meta.changes ?? 0) === 1;
  }

  /** `cancelled: false` when the job was not live (finished, or another cancel won); nothing written then. */
  async cancel(
    projectSlug: string,
    jobId: string,
    now: string,
    audit: NewAuditEvent,
  ): Promise<{ readonly cancelled: boolean; readonly children: number }> {
    const [job, , children] = await this.db.batch(this.cancelStatements(projectSlug, jobId, now, audit));
    return { cancelled: (job?.meta.changes ?? 0) === 1, children: children?.meta.changes ?? 0 };
  }

  /** The queued, claimed or running jobs of the run (steps, children and the reviews its steps asked for). */
  async liveOfRun(projectSlug: string, runId: string): Promise<JobRecord[]> {
    const { results } = await this.db
      .prepare(`SELECT ${JOB_COLUMNS} FROM jobs WHERE ${OF_RUN} AND state IN ${LIVE} ORDER BY id`)
      .bind(projectSlug, runId)
      .all<JobRow>();
    return results.map(jobRecordOf);
  }

  /** The run's newest step, live or ended; `null` before its first. */
  async lastStepOf(projectSlug: string, runId: string): Promise<JobRecord | null> {
    return (await this.lastStepsOf(projectSlug, runId, 1))[0] ?? null;
  }

  /**
   * The run's `limit` newest steps, newest first (#1035): the wait reasons read the two newest, so a step lost twice
   * in a row is told from one lost once without any stored counter.
   */
  async lastStepsOf(projectSlug: string, runId: string, limit: number): Promise<JobRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${JOB_COLUMNS} FROM jobs
         WHERE project_slug = ?1 AND kind = 'orchestrate' AND json_extract(payload, '$.run') = ?2
         ORDER BY id DESC LIMIT ?3`,
      )
      .bind(projectSlug, runId, limit)
      .all<JobRow>();
    return results.map(jobRecordOf);
  }

  /**
   * The recovery sweep's candidates (#1035): projects whose run holds the lock with no job of it live, while the team
   * is not paused (a pause holds the run and its resume wakes it) and the account not stopped (#1559). In random order, so runs that wait for the owner
   * (which a wake leaves untouched) cannot keep a stalled run out of a bounded sweep tick after tick.
   */
  async stalledRunsOf(limit: number): Promise<{ readonly projectSlug: string; readonly runId: string }[]> {
    const { results } = await this.db
      .prepare(
        `SELECT t.project_slug, t.orchestrate_run_id FROM team_state t JOIN projects pr ON pr.slug = t.project_slug
         WHERE t.orchestrate_run_id IS NOT NULL AND t.paused_at IS NULL AND ${accountNotStoppedSql('pr.account_id')}
           AND NOT EXISTS (
             SELECT 1 FROM jobs j WHERE j.project_slug = t.project_slug AND j.state IN ${LIVE}
               AND (json_extract(j.payload, '$.run') = t.orchestrate_run_id
                 OR j.parent_job_id IN (SELECT p.id FROM jobs p WHERE p.project_slug = t.project_slug
                   AND json_extract(p.payload, '$.run') = t.orchestrate_run_id)))
         ORDER BY random() LIMIT ?1`,
      )
      .bind(limit)
      .all<{ project_slug: string; orchestrate_run_id: string }>();
    return results.map((row) => ({ projectSlug: row.project_slug, runId: row.orchestrate_run_id }));
  }

  /** The account's active projects whose run holds the lock, by slug (#1559: what a resume of the account wakes). */
  async runProjectsOfAccount(accountId: string, limit: number): Promise<string[]> {
    const { results } = await this.db
      .prepare(
        `SELECT t.project_slug FROM team_state t JOIN projects pr ON pr.slug = t.project_slug
         WHERE pr.account_id = ?1 AND pr.archived_at IS NULL AND t.orchestrate_run_id IS NOT NULL
         ORDER BY t.project_slug LIMIT ?2`,
      )
      .bind(accountId, limit)
      .all<{ project_slug: string }>();
    return results.map((row) => row.project_slug);
  }

  /**
   * Each project's newest job on its orchestrator dedupe key (#1320 S2, the Needs-you `stalledJob` row): `keys` pairs a
   * slug with that key. One query; each lookup walks `jobs_project` back from the newest row of the project. A job of
   * any kind and state counts, so a Run now or a Start after an escalated job hides it.
   */
  async newestOnDedupeKeysOf(
    keys: readonly { readonly projectSlug: string; readonly dedupeKey: string }[],
  ): Promise<JobRecord[]> {
    if (keys.length === 0) {
      return [];
    }
    const { results } = await this.db
      .prepare(
        `SELECT ${JOB_COLUMNS} FROM jobs WHERE id IN (
           SELECT (SELECT n.id FROM jobs n
                   WHERE n.project_slug = json_extract(p.value, '$[0]') AND n.dedupe_key = json_extract(p.value, '$[1]')
                   ORDER BY n.created_at DESC, n.id DESC LIMIT 1)
           FROM json_each(?1) p)`,
      )
      .bind(JSON.stringify(keys.map((key) => [key.projectSlug, key.dedupeKey])))
      .all<JobRow>();
    return results.map(jobRecordOf);
  }

  /** The projects of `slugs` whose run holds the lock while the team is not paused (#1035, the Needs-you rows). */
  async unpausedRunsOf(
    slugs: readonly string[],
  ): Promise<{ readonly projectSlug: string; readonly runId: string; readonly steps: number }[]> {
    if (slugs.length === 0) {
      return [];
    }
    const { results } = await this.db
      .prepare(
        `SELECT project_slug, orchestrate_run_id, orchestrate_steps FROM team_state
         WHERE orchestrate_run_id IS NOT NULL AND paused_at IS NULL AND orchestrate_stopping_at IS NULL
           AND project_slug IN (SELECT value FROM json_each(?1))`,
      )
      .bind(JSON.stringify(slugs))
      .all<{ project_slug: string; orchestrate_run_id: string; orchestrate_steps: number }>();
    return results.map((row) => ({
      projectSlug: row.project_slug,
      runId: row.orchestrate_run_id,
      steps: row.orchestrate_steps,
    }));
  }

  /**
   * The owner commented on GitHub on the project at `at`, when the comment was written rather than received (#1131,
   * #1211): kept as the latest such time, so a comment written while a step is live still counts as an answer when
   * that step finishes waiting for the owner. Only a project with a `team_state` row, which every project with a run
   * has.
   */
  async recordOwnerComment(projectSlug: string, at: string): Promise<void> {
    await this.db
      .prepare(
        `UPDATE team_state SET owner_commented_at = ?2
         WHERE project_slug = ?1 AND (owner_commented_at IS NULL OR julianday(owner_commented_at) < julianday(?2))`,
      )
      .bind(projectSlug, at)
      .run();
  }

  /**
   * Whether the owner answered anything in the project after `since` (#1035): a console-tracker decision, an answer
   * the console posted to the project's GitHub repository, or the owner's own comment on GitHub (#1131, migration 0061).
   * A run whose step finished `next: owner` after such an answer would otherwise wait for an answer already given.
   */
  async ownerAnsweredSince(projectSlug: string, repo: string, since: string): Promise<boolean> {
    const row = await this.db
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM owner_decisions WHERE project_slug = ?1 AND via != 'import'
             AND julianday(decided_at) > julianday(?3))
           OR EXISTS (SELECT 1 FROM own_writes WHERE repo = ?2 AND kind = 'answer'
             AND julianday(created_at) > julianday(?3))
           OR EXISTS (SELECT 1 FROM team_state WHERE project_slug = ?1
             AND julianday(owner_commented_at) > julianday(?3)) AS answered`,
      )
      .bind(projectSlug, repo, since)
      .first<{ answered: number }>();
    return row?.answered === 1;
  }

  /**
   * A step's `task` children for run `runId`, all or none in one batch (#1127): like `JobsRepo.enqueueAll`, and the
   * first insert also judges the run's `task` children so far plus this batch against `max`, so two calls racing past
   * one read cannot both fit. A batch refused that way answers what the run holds now; a lost token hold, and any
   * other failure, is rethrown for the caller to map (`withJobTokenHold`), even when the run is also full. With
   * `itemsCheck` the first insert also judges every named item (#1567); a refusal names the first item that failed.
   */
  async enqueueChildren(
    entries: readonly { readonly job: NewJob; readonly audit: NewAuditEvent }[],
    run: { readonly runId: string; readonly max: number },
    hold?: JobTokenHold,
    itemsCheck?: ChildItemsCheck,
  ): Promise<EnqueueOutcome | RunChildrenCapped | RunStopping | ChildItemRefused> {
    const first = entries[0];
    if (first === undefined) {
      return 'ok';
    }
    const holds = hold === undefined ? [] : [jobTokenHoldCondition(hold)];
    const firstGuard = jobInsertGuardOf([
      ...holds,
      runTakesChildren(run.runId),
      runChildrenFit(run.runId, entries.length, run.max),
      ...(itemsCheck === undefined ? [] : [childItemsFit(itemsCheck)]),
    ]);
    const guard = jobInsertGuardOf(holds);
    try {
      return await enqueueOutcomeOf(() =>
        this.db.batch(
          entries.flatMap(({ job, audit }, index) => [
            jobInsertStatement(this.db, job, index === 0 ? firstGuard : guard),
            auditEventStatement(this.db, audit),
          ]),
        ),
      );
    } catch (error: unknown) {
      if (hold !== undefined && !(await jobTokenStillHolds(this.db, hold))) {
        throw error;
      }
      if (!(await this.takesChildren(first.job.projectSlug, run.runId))) {
        return { kind: 'run-stopping' };
      }
      const refused =
        itemsCheck === undefined ? null : await this.childItemRefusalOf(first.job.projectSlug, itemsCheck);
      if (refused !== null) {
        return refused;
      }
      const used = await this.taskChildrenOf(first.job.projectSlug, run.runId);
      if (used + entries.length > run.max) {
        return { kind: 'run-children-cap', used };
      }
      throw error;
    }
  }

  /** The first item, in request order, that `childItemsFit` refuses now, or `null` when every one takes a child. */
  async childItemRefusalOf(projectSlug: string, check: ChildItemsCheck): Promise<ChildItemRefused | null> {
    const verdict = childItemVerdictSql(
      '?1',
      'asked.value',
      check.pr === null ? null : prPlaceholdersFrom(3),
    );
    const { results } = await this.db
      .prepare(
        `SELECT asked.value AS item, ${verdict} AS verdict,
           (SELECT status FROM items WHERE project_slug = ?1 AND number = asked.value) AS status
         FROM json_each(?2) AS asked ORDER BY asked.key`,
      )
      .bind(projectSlug, JSON.stringify(check.items), ...(check.pr === null ? [] : prValuesOf(check.pr)))
      .all<{ item: number; verdict: string; status: string | null }>();
    for (const row of results) {
      if (row.verdict === 'ok') {
        continue;
      }
      const status = row.status === null || isItemStatus(row.status) ? row.status : undefined;
      if (!isChildItemRefusal(row.verdict) || status === undefined) {
        // Both come from this module's SQL and the schema's CHECK; anything else is a bug here, not input.
        throw new Error('a child item verdict outside CHILD_ITEM_REFUSALS');
      }
      return { kind: 'child-item', item: row.item, reason: row.verdict, status };
    }
    return null;
  }

  /** Whether run `runId` is the project's run and not stopping: what `runTakesChildren` judged in the insert. */
  private async takesChildren(projectSlug: string, runId: string): Promise<boolean> {
    const row = await this.db
      .prepare(
        `SELECT 1 AS open FROM team_state
         WHERE project_slug = ?1 AND orchestrate_run_id = ?2 AND orchestrate_stopping_at IS NULL`,
      )
      .bind(projectSlug, runId)
      .first<{ open: number }>();
    return row !== null;
  }

  /** How many `task` children run `runId` has minted, in every state (#1127's run-wide cap counts them all). */
  async taskChildrenOf(projectSlug: string, runId: string): Promise<number> {
    const counts = await this.childCountsOf(projectSlug, runId);
    return counts.queued + counts.running + counts.finished + counts.failed;
  }

  /** The run's `task` children by state (`running` with claimed, `failed` with lost and cancelled). */
  async childCountsOf(projectSlug: string, runId: string): Promise<OrchestrationChildCounts> {
    const row = await this.db
      .prepare(
        `SELECT COALESCE(SUM(state = 'queued'), 0) AS queued,
           COALESCE(SUM(state IN ('claimed', 'running')), 0) AS running,
           COALESCE(SUM(state = 'finished'), 0) AS finished,
           COALESCE(SUM(state IN ('failed', 'lost', 'cancelled')), 0) AS failed
         FROM jobs WHERE project_slug = ?1 AND kind = 'task' AND json_extract(payload, '$.run') = ?2`,
      )
      .bind(projectSlug, runId)
      .first<OrchestrationChildCounts>();
    return row ?? { queued: 0, running: 0, finished: 0, failed: 0 };
  }

  /** A job's children in its project, oldest first, at most `limit + 1` so the caller sees the next page. */
  async childrenOf(projectSlug: string, parentId: string, filter: ChildrenFilter): Promise<JobRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${JOB_COLUMNS} FROM jobs
         WHERE project_slug = ?1 AND parent_job_id = ?2 AND (?3 IS NULL OR state = ?3) AND (?4 IS NULL OR id > ?4)
         ORDER BY id LIMIT ?5`,
      )
      .bind(projectSlug, parentId, filter.state ?? null, filter.after ?? null, filter.limit + 1)
      .all<JobRow>();
    return results.map(jobRecordOf);
  }

  /**
   * The run's steps, newest first (#1036): at most `ORCHESTRATE_MAX_STEPS`, which the step count already bounds, so a
   * run's whole story is one read.
   */
  async stepsOfRun(projectSlug: string, runId: string): Promise<JobRecord[]> {
    return this.lastStepsOf(projectSlug, runId, ORCHESTRATE_MAX_STEPS);
  }

  /**
   * The children of `stepIds` (tasks and the reviews a step asked for), oldest first per step, at most `perStep + 1`
   * each so the caller can tell a step that has more (#1036). One read for the whole run.
   */
  async childrenOfSteps(
    projectSlug: string,
    stepIds: readonly string[],
    perStep: number,
  ): Promise<JobRecord[]> {
    if (stepIds.length === 0) {
      return [];
    }
    const { results } = await this.db
      .prepare(
        `SELECT ${JOB_COLUMNS} FROM (
           SELECT *, ROW_NUMBER() OVER (PARTITION BY parent_job_id ORDER BY id) AS place FROM jobs
           WHERE project_slug = ?1 AND parent_job_id IN (SELECT value FROM json_each(?2))
         ) WHERE place <= ?3 ORDER BY parent_job_id, id`,
      )
      .bind(projectSlug, JSON.stringify(stepIds), perStep + 1)
      .all<JobRow>();
    return results.map(jobRecordOf);
  }

  /**
   * The newest moment anything of the run moved (#1036): a job of it enqueued, claimed, started or ended. `null` for
   * a run with no job. The run view's «nothing moved for 10 minutes» reads it.
   */
  async lastMovedAtOf(projectSlug: string, runId: string): Promise<string | null> {
    const row = await this.db
      .prepare(
        `SELECT MAX(MAX(created_at, COALESCE(claimed_at, ''), COALESCE(started_at, ''), COALESCE(finished_at, '')))
           AS moved
         FROM jobs WHERE ${OF_RUN}`,
      )
      .bind(projectSlug, runId)
      .first<{ moved: string | null }>();
    return row?.moved ?? null;
  }

  /**
   * The project's runs, newest first (#1242): each run's first step and its step count, from the `orchestrate` jobs
   * that carry `payload.run`. Seeks `jobs_project_payload_run` (0061) rather than a table of runs, which none keeps.
   */
  async runHistoryOf(projectSlug: string, limit: number): Promise<OrchestrationRunSummary[]> {
    const { results } = await this.db
      .prepare(
        `SELECT json_extract(payload, '$.run') AS run_id, MIN(created_at) AS started_at, COUNT(*) AS steps
         FROM jobs
         WHERE project_slug = ?1 AND kind = 'orchestrate' AND json_extract(payload, '$.run') IS NOT NULL
         GROUP BY json_extract(payload, '$.run')
         ORDER BY started_at DESC, run_id DESC LIMIT ?2`,
      )
      .bind(projectSlug, limit)
      .all<{ run_id: unknown; started_at: string; steps: number }>();
    return results.flatMap((row) =>
      typeof row.run_id === 'string'
        ? [{ runId: row.run_id, startedAt: row.started_at, steps: row.steps }]
        : [],
    );
  }

  /** A run's `task` children by how they ended or stand (#1036, the last run's card): cancelled apart from failed. */
  async childTallyOf(projectSlug: string, runId: string): Promise<OrchestrationChildTally> {
    const row = await this.db
      .prepare(
        `SELECT COALESCE(SUM(state = 'finished'), 0) AS finished,
           COALESCE(SUM(state IN ('failed', 'lost')), 0) AS failed,
           COALESCE(SUM(state = 'cancelled'), 0) AS cancelled
         FROM jobs WHERE project_slug = ?1 AND kind = 'task' AND json_extract(payload, '$.run') = ?2`,
      )
      .bind(projectSlug, runId)
      .first<OrchestrationChildTally>();
    return row ?? { finished: 0, failed: 0, cancelled: 0 };
  }

  /**
   * The pull request each of `jobIds` linked through `POST …/items/:key/pr-links` with its own token (#1036): the
   * newest unmarked `pr-linked` event a job wrote, for the items of this project only.
   */
  async linkedPullRequestsOf(projectSlug: string, jobIds: readonly string[]): Promise<Map<string, number>> {
    const links = new Map<string, number>();
    if (jobIds.length === 0) {
      return links;
    }
    const { results } = await this.db
      .prepare(
        `SELECT e.job_id AS job_id, json_extract(e.after, '$.number') AS number
         FROM item_events e JOIN items i ON i.id = e.item_id
         WHERE i.project_slug = ?1 AND e.kind = 'pr-linked' AND e.duplicate_of IS NULL
           AND e.job_id IN (SELECT value FROM json_each(?2))
         ORDER BY e.id`,
      )
      .bind(projectSlug, JSON.stringify(jobIds))
      .all<{ job_id: string; number: unknown }>();
    for (const row of results) {
      if (typeof row.number === 'number' && Number.isSafeInteger(row.number) && row.number >= 1) {
        links.set(row.job_id, row.number);
      }
    }
    return links;
  }
}
