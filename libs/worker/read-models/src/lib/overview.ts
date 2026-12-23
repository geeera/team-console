import type {
  ConsoleTeamDto,
  InboxDto,
  OverviewGoalDto,
  OverviewProjectReadDto,
  OverviewSprintDto,
  OverviewTeamState,
  SnoozeDto,
  SprintListsDto,
} from '@shared/contracts';
import { withoutInvisibles } from '@shared/plain-text';

export interface OverviewRowInput {
  readonly slug: string;
  readonly name: string;
  readonly team: OverviewTeamState;
  readonly inbox: InboxDto;
  /** The board's read model; its pull requests are not part of the row. */
  readonly sprint: SprintListsDto;
  /** From the registry row (D1), not GitHub. */
  readonly snooze: SnoozeDto;
  /** The «До цели» line (#1324), counted by the caller from the open issues the inbox read. */
  readonly goal: OverviewGoalDto;
}

/**
 * One overview row (#27) from the read models the other screens use, so its numbers are the board's and the inbox's:
 * the sprint as `backlog sprint current` picks it, done / total as `sprint-metrics` counts the work items of
 * `backlog list --milestone current`, and the inbox's items as "Needs you" lists them.
 */
export function buildOverviewRow(input: OverviewRowInput): OverviewProjectReadDto {
  const { milestone } = input.sprint;
  return {
    kind: 'read',
    slug: input.slug,
    name: input.name,
    team: input.team,
    sprint:
      milestone === null
        ? null
        : {
            number: milestone.number,
            // The sprint DTO already strips the title; every title-bearing builder strips its own (#287 guard).
            title: withoutInvisibles(milestone.title),
            dueOn: milestone.dueOn,
            planned: input.sprint.planned,
            shipped: input.sprint.shipped,
          },
    needsYou: input.inbox.items.map((item) => item.number),
    setup: input.inbox.setup,
    setupUrl: input.inbox.setupUrl,
    snooze: input.snooze,
    goal: input.goal,
  };
}

export interface TrackerOverviewRowInput {
  readonly slug: string;
  readonly name: string;
  /** `team_state` as a run state: unpaused `running`, the owner's or the budget's pause `paused`, the streak `failing`. */
  readonly team: OverviewTeamState;
  readonly consoleTeam: ConsoleTeamDto;
  /** The tracker's inbox (`TrackerReads`), the one Needs you lists, so both screens agree on setup and items. */
  readonly inbox: InboxDto;
  /** The tracker's current sprint with its work items counted as the board counts them; `null` without one. */
  readonly sprint: OverviewSprintDto | null;
  readonly snooze: SnoozeDto;
}

/**
 * One overview row of a console-tracker project (#1545) from D1 alone: the board's sprint, `team_state` and the run
 * lock, and the tracker's inbox, so the card, the hero, the board and the Commands pane say one state. No «До цели»
 * count: the tracker's items are not the open issues that line counts.
 */
export function buildTrackerOverviewRow(input: TrackerOverviewRowInput): OverviewProjectReadDto {
  return {
    kind: 'read',
    slug: input.slug,
    name: input.name,
    team: input.team,
    sprint: input.sprint === null ? null : { ...input.sprint, title: withoutInvisibles(input.sprint.title) },
    needsYou: input.inbox.items.map((item) => item.number),
    setup: input.inbox.setup,
    setupUrl: input.inbox.setupUrl,
    snooze: input.snooze,
    goal: null,
    consoleTeam: input.consoleTeam,
  };
}
