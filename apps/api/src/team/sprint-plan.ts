import {
  addDays,
  freezeOf,
  isInFreeze,
  sprintTitleOf,
  type MoveDemoRequest,
  type NextSprintRequest,
  type SprintCalendarDto,
  type SprintFreezeDto,
  type SprintRefDto,
  type TeamSprintDto,
} from '@shared/contracts';
import {
  demoDayOfMilestone,
  nextSprintNumber,
  pickCurrentSprint,
  pickNextSprint,
  type MilestoneRecord,
} from '@worker/read-models';

/**
 * The sprint calendar as the plugin will read it on its next run (#218): the current sprint
 * (`calendar.pick_current_sprint`), the one after it, the title a new sprint gets, and the freeze, all in Kyiv
 * days. Pure: the routes read the milestones live and decide here, so every refusal is unit-tested.
 */
export interface SprintPlan {
  readonly today: string;
  readonly freezeDays: number;
  readonly current: SprintRefDto | null;
  readonly next: SprintRefDto | null;
  readonly nextTitle: string;
}

function refOf(milestone: MilestoneRecord): SprintRefDto {
  return { number: milestone.number, title: milestone.title, due: demoDayOfMilestone(milestone) ?? '' };
}

/** `milestones`: every milestone, open and closed (`state=all`), so the next title never repeats a closed one. */
export function sprintPlanOf(
  milestones: readonly MilestoneRecord[],
  today: string,
  freezeDays: number,
): SprintPlan {
  const current = pickCurrentSprint(milestones, today);
  const next = current === null ? null : pickNextSprint(milestones, current);
  return {
    today,
    freezeDays,
    current: current === null ? null : refOf(current),
    next: next === null ? null : refOf(next),
    nextTitle: sprintTitleOf(nextSprintNumber(milestones)),
  };
}

/** A console-tracker sprint as the plan reads it (#1545); `dueOn` `null` when no demo day was set. */
export interface TrackerPlanSprint {
  readonly number: number;
  readonly title: string;
  readonly dueOn: string | null;
  readonly state: 'open' | 'closed';
}

/**
 * The console tracker's sprints as the status card plans them (#1545): the current sprint is the board's (the
 * earliest open one by number, `currentSprintOf`), the next one the open sprint with the earliest demo after it, and
 * the next title one above the highest number, open or closed, as `POST …/sprints` numbers it. A current sprint without
 * a demo day has no date to move or freeze, so the plan has none (the board still shows it).
 */
export function trackerSprintPlanOf(
  sprints: readonly TrackerPlanSprint[],
  today: string,
  freezeDays: number,
): SprintPlan {
  const open = sprints.filter((sprint) => sprint.state === 'open').sort((a, b) => a.number - b.number);
  const first = open[0];
  const current = first?.dueOn === null || first === undefined ? null : { ...first, dueOn: first.dueOn };
  const next =
    current === null
      ? null
      : (open
          .flatMap((sprint) =>
            sprint.number !== current.number && sprint.dueOn !== null && sprint.dueOn > current.dueOn
              ? [{ number: sprint.number, title: sprint.title, due: sprint.dueOn }]
              : [],
          )
          .sort((a, b) => a.due.localeCompare(b.due) || a.number - b.number)[0] ?? null);
  const highest = sprints.reduce((max, sprint) => Math.max(max, sprint.number), 0);
  return {
    today,
    freezeDays,
    current: current === null ? null : { number: current.number, title: current.title, due: current.dueOn },
    next,
    nextTitle: sprintTitleOf(highest + 1),
  };
}

export function freezeOfDue(plan: SprintPlan, due: string): SprintFreezeDto {
  return freezeOf(due, plan.freezeDays);
}

/** The status card's sprint (`TeamStatusDto.sprint`); `null` without a current sprint. */
export function teamSprintOf(plan: SprintPlan): TeamSprintDto | null {
  return plan.current === null
    ? null
    : { ...plan.current, freeze: freezeOfDue(plan, plan.current.due), next: plan.next };
}

export function calendarOf(plan: SprintPlan): SprintCalendarDto {
  return { today: plan.today, freezeDays: plan.freezeDays, nextTitle: plan.nextTitle };
}

export type MoveDemoRefusal =
  | { readonly type: 'sprint-none' }
  | { readonly type: 'sprint-changed'; readonly due: string }
  | { readonly type: 'sprint-unchanged' }
  | { readonly type: 'sprint-date-past'; readonly today: string }
  | { readonly type: 'sprint-date-after-next'; readonly next: SprintRefDto };

/**
 * Why the demo cannot move to `request.due`, in the order the architect note gives (#29 §1), or `null` when it can.
 * `request` has been validated: both days are calendar dates.
 */
export function moveDemoRefusal(plan: SprintPlan, request: MoveDemoRequest): MoveDemoRefusal | null {
  const current = plan.current;
  if (current === null) {
    return { type: 'sprint-none' };
  }
  if (request.expectedDue !== current.due) {
    return { type: 'sprint-changed', due: current.due };
  }
  if (request.due === current.due) {
    return { type: 'sprint-unchanged' };
  }
  if (request.due < plan.today) {
    return { type: 'sprint-date-past', today: plan.today };
  }
  if (plan.next !== null && request.due >= plan.next.due) {
    return { type: 'sprint-date-after-next', next: plan.next };
  }
  return null;
}

/** Today lands inside the freeze of the moved demo: the next run takes no new issues. */
export function freezeStartsNow(plan: SprintPlan, due: string): boolean {
  return isInFreeze(plan.today, freezeOfDue(plan, due));
}

export type NextSprintRefusal =
  | { readonly type: 'sprint-changed'; readonly current: SprintRefDto | null }
  | { readonly type: 'sprint-exists'; readonly title: string; readonly due: string | null }
  | { readonly type: 'sprint-date-early'; readonly after: string };

/** Why the next sprint cannot be created with `request.due` (#29 §2), or `null` when it can. */
export function nextSprintRefusal(plan: SprintPlan, request: NextSprintRequest): NextSprintRefusal | null {
  const current = plan.current;
  if ((current?.title ?? null) !== request.expectedCurrent) {
    return { type: 'sprint-changed', current };
  }
  if (plan.next !== null) {
    return { type: 'sprint-exists', title: plan.next.title, due: plan.next.due };
  }
  // With a current sprint the new demo must come after it; without one, any day from today on (it becomes current).
  const after = current === null ? addDays(plan.today, -1) : current.due;
  if (request.due <= after) {
    return { type: 'sprint-date-early', after };
  }
  return null;
}
