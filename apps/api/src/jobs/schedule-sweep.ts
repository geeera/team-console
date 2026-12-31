import { dueSlotOf, type ScheduleOutcome } from '@shared/contracts';
import {
  AccountStopsRepo,
  RunnersRepo,
  SchedulesRepo,
  TeamStateRepo,
  type NewAuditEvent,
  type ScheduleRecord,
} from '@worker/db';
import type { DispatchDeps } from '../actions/dispatch';
import { startOrchestrationRun } from './orchestration-start';

/** Enabled schedules one tick reads, longest unacted first, so the rest come in the next ticks. */
export const SCHEDULE_SCAN_MAX = 500;
/** Due slots one tick acts on, starts and skips alike: each costs a few D1 reads and one batch. */
export const SCHEDULE_SLOTS_PER_TICK = 25;
/** Runs one tick starts; the rest wait 5 minutes (≪ 30 late). Skips do not count, so a pile-up of skips at a shared
 * slot never makes another account's schedule late. */
export const SCHEDULE_FIRES_PER_TICK = 5;

export const scheduleRequesterOf = (slug: string): string => `schedule:${slug}`;

function systemAudit(
  accountId: string,
  at: string,
  kind: NewAuditEvent['kind'],
  target: string,
  details: Readonly<Record<string, unknown>>,
): NewAuditEvent {
  return { accountId, at, actorKind: 'system', actor: 'schedule', kind, target, details, ipCountry: null };
}

/**
 * Why the slot starts nothing, or `null` when it may start (Q3): never over a live run, never through a stop of the
 * account's work (#1559) or a pause (a schedule never lifts one), and only with a runner online now (ready, or held by
 * the limits policy until a reset), so a sleeping Mac does not collect a stale run.
 */
async function skipReasonOf(
  deps: DispatchDeps,
  { projectSlug: slug, accountId }: ScheduleRecord,
  now: Date,
): Promise<Exclude<ScheduleOutcome, 'started'> | null> {
  const teamState = new TeamStateRepo(deps.env.DB);
  const [stop, state, run, availability] = await Promise.all([
    new AccountStopsRepo(deps.env.DB).openOf(accountId),
    teamState.get(slug),
    teamState.orchestrationOf(slug),
    new RunnersRepo(deps.env.DB).availabilityOf(slug, now.toISOString()),
  ]);
  if (stop !== null) {
    return 'account-stopped';
  }
  if (state.pausedAt !== null || availability === 'team-paused') {
    return 'paused';
  }
  if (run.runId !== null) {
    return 'run-active';
  }
  // #1326: a runner the limits policy holds at zero is online, like a busy one: the run starts and its step waits in
  // the queue for the reset, so the slot is not lost. `no-runner` is for no runner online at all.
  return availability === 'ready' || availability === 'limited' ? null : 'no-runner';
}

async function fire(
  deps: DispatchDeps,
  schedule: ScheduleRecord,
  late: boolean,
  now: Date,
): Promise<{ readonly outcome: ScheduleOutcome; readonly runId: string | null }> {
  if (late) {
    return { outcome: 'late', runId: null };
  }
  const skip = await skipReasonOf(deps, schedule, now);
  if (skip !== null) {
    return { outcome: skip, runId: null };
  }
  const started = await startOrchestrationRun({
    deps,
    project: { slug: schedule.projectSlug, accountId: schedule.accountId },
    requestedBy: scheduleRequesterOf(schedule.projectSlug),
    now,
    auditOf: (at, kind, target, details) => systemAudit(schedule.accountId, at, kind, target, details),
    via: 'schedule',
  });
  switch (started.outcome) {
    case 'started':
      return { outcome: 'started', runId: started.runId };
    // A run or a slot job of the orchestrator took the lock between the read and the batch.
    case 'orchestration-active':
    case 'job-exists':
      return { outcome: 'run-active', runId: null };
    // Both below: committed after `skipReasonOf` read them.
    case 'team-paused':
      return { outcome: 'paused', runId: null };
    case 'account-stopped':
      return { outcome: 'account-stopped', runId: null };
    case 'access-source-hosted':
      return { outcome: 'access-source-hosted', runId: null };
    case 'kind-not-run':
      return { outcome: 'kind-not-run', runId: null };
  }
}

/**
 * The Cron's scheduled starts (#1037, #633 slice 4): for each enabled schedule, the newest slot not yet acted on and
 * not older than its last save (`dueSlotOf`), claimed once (`SchedulesRepo.claimSlot`) and then started or skipped,
 * the outcome recorded with a `schedule.fired` audit row. A slot is never retried: a tick that throws leaves it
 * `error`. Returns the runs started.
 */
export async function sweepSchedules(deps: DispatchDeps, now: Date): Promise<number> {
  const repo = new SchedulesRepo(deps.env.DB);
  let acted = 0;
  let started = 0;
  for (const schedule of await repo.enabled(SCHEDULE_SCAN_MAX)) {
    if (acted >= SCHEDULE_SLOTS_PER_TICK || started >= SCHEDULE_FIRES_PER_TICK) {
      break;
    }
    const since =
      schedule.lastSlotAt !== null && schedule.lastSlotAt > schedule.updatedAt
        ? schedule.lastSlotAt
        : schedule.updatedAt;
    const due = dueSlotOf(schedule.entries, schedule.timezone, new Date(since), now);
    if (due === null) {
      continue;
    }
    const slotAt = due.slotAt.toISOString();
    if (!(await repo.claimSlot(schedule.projectSlug, slotAt, now.toISOString()))) {
      continue;
    }
    acted += 1;
    try {
      const result = await fire(deps, schedule, due.late, now);
      await repo.recordOutcome(
        schedule.projectSlug,
        slotAt,
        result.outcome,
        systemAudit(schedule.accountId, now.toISOString(), 'schedule.fired', schedule.projectSlug, {
          slot: slotAt,
          outcome: result.outcome,
          ...(result.runId === null ? {} : { run: result.runId }),
        }),
      );
      deps.logger.info('schedule fired', {
        slug: schedule.projectSlug,
        slot: slotAt,
        outcome: result.outcome,
      });
      if (result.outcome === 'started') {
        started += 1;
      }
    } catch (error: unknown) {
      // The slot stays claimed with `error`; the next schedule still gets its turn in this tick.
      deps.logger.error('schedule fire failed', {
        slug: schedule.projectSlug,
        slot: slotAt,
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
  return started;
}
