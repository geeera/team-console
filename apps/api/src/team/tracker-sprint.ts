import type { OverviewSprintDto, SprintProgressDto } from '@shared/contracts';
import { withoutInvisibles } from '@shared/plain-text';
import { SprintsRepo } from '@worker/db';
import type { SprintStatus } from '../read-models/project-reads';
import { calendarOf, teamSprintOf, trackerSprintPlanOf, type SprintPlan } from './sprint-plan';

/** A console-tracker project's sprint as the overview and the status card read it (#1545), from D1 alone. */
export interface TrackerSprintRead {
  readonly plan: SprintPlan;
  readonly progress: SprintProgressDto | null;
}

/** Two D1 queries: the project's sprints, then the current one's work counts. */
export async function trackerSprintReadOf(
  db: D1Database,
  slug: string,
  today: string,
  freezeDays: number,
): Promise<TrackerSprintRead> {
  const repo = new SprintsRepo(db);
  const sprints = await repo.list(slug, 'all');
  const plan = trackerSprintPlanOf(
    sprints.map((sprint) => ({ ...sprint, title: withoutInvisibles(sprint.title) })),
    today,
    freezeDays,
  );
  const current =
    plan.current === null ? undefined : sprints.find((sprint) => sprint.number === plan.current?.number);
  if (current === undefined) {
    return { plan, progress: null };
  }
  const counts = await repo.workCountsOf(slug, current.id);
  return { plan, progress: { done: counts.shipped, total: counts.planned } };
}

/** The status card's sprint, progress and calendar, in the shape the GitHub tracker's `sprintStatus()` gives. */
export function trackerSprintStatusOf(read: TrackerSprintRead): SprintStatus {
  return { sprint: teamSprintOf(read.plan), progress: read.progress, calendar: calendarOf(read.plan) };
}

/** The overview card's sprint: the same current sprint and counts as the status card and the board. */
export function trackerOverviewSprintOf(read: TrackerSprintRead): OverviewSprintDto | null {
  const current = read.plan.current;
  return current === null
    ? null
    : {
        number: current.number,
        title: withoutInvisibles(current.title),
        dueOn: current.due,
        planned: read.progress?.total ?? 0,
        shipped: read.progress?.done ?? 0,
      };
}
