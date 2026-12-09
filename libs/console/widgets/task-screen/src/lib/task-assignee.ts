import type { HistoryEntry } from '@console/entities/item';
import { isTeamRole, type JobDto, type JobState, type TeamRole } from '@shared/contracts';

/** The role the «Исполнитель» row names (#1259), and whether it is at work on the task right now. */
export interface TaskAssignee {
  readonly role: TeamRole;
  readonly isWorking: boolean;
}

/** A job a runner holds: the role is on the task now. A queued job has not started, so nobody works it yet. */
const WORKING: ReadonlySet<JobState> = new Set<JobState>(['claimed', 'running']);

interface Touch {
  readonly role: TeamRole;
  readonly at: string;
}

const newestOf = (touches: readonly Touch[]): Touch | null =>
  touches.reduce<Touch | null>(
    (newest, touch) => (newest === null || touch.at > newest.at ? touch : newest),
    null,
  );

/**
 * Who works the task, derived from data the console already has (owner decision 2026-12-09: no stored assignee).
 * Rule: a job naming the task that a runner holds now gives its role, working (the newest such if several). Otherwise
 * the last role that touched it: the newer of a job naming the task that started, and a History row a team role
 * wrote. A queued job never counts, since no role has picked the task up yet. `null` when no role has touched it.
 * `jobs` is the project's newest page, so a task last touched long ago falls back to its History alone.
 */
export function assigneeOf(
  number: number,
  jobs: readonly JobDto[],
  history: readonly HistoryEntry[],
): TaskAssignee | null {
  const own = jobs.filter(
    (job): job is JobDto & { readonly role: TeamRole } => job.items.includes(number) && isTeamRole(job.role),
  );
  const working = newestOf(
    own
      .filter((job) => WORKING.has(job.state))
      .map((job) => ({ role: job.role, at: job.startedAt ?? job.claimedAt ?? job.createdAt })),
  );
  if (working !== null) {
    return { role: working.role, isWorking: true };
  }
  const last = newestOf([
    ...own.flatMap((job) =>
      job.startedAt === null ? [] : [{ role: job.role, at: job.finishedAt ?? job.startedAt }],
    ),
    ...history.flatMap((entry) =>
      entry.actor.kind === 'job' && isTeamRole(entry.actor.name)
        ? [{ role: entry.actor.name, at: entry.at }]
        : [],
    ),
  ]);
  return last === null ? null : { role: last.role, isWorking: false };
}
