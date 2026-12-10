// Design prototype only (#1324, draft PR, not for merge): a verbatim copy of the types of
// libs/shared/contracts/src/lib/goal.ts on the dev branch (6e3df1d6), so the mock data is typed as GoalDto before the
// contract lands on dev. The dev slice imports the real contract from @shared/contracts and deletes this file.

/** How a source was read: in full, only in part (a page cap or the blocker cap), or not at all. */
export const GOAL_SOURCE_STATES = ['ok', 'truncated', 'failed'] as const;
export type GoalSourceState = (typeof GOAL_SOURCE_STATES)[number];

export const GOAL_SOURCES = ['sprint', 'openItems', 'milestones', 'blockers', 'jobs'] as const;
export type GoalSource = (typeof GOAL_SOURCES)[number];

/** Items listed per «В пути» group; the count stays exact. */
export const GOAL_GROUP_ITEMS_MAX = 20;
/** Items the «Дальше» block lists, in the order the team would take them. */
export const GOAL_NEXT_ITEMS_MAX = 5;
/** Discrepancies listed; `total` stays exact. */
export const GOAL_DISCREPANCIES_MAX = 30;
/** An item in progress this long without a live job or an open pull request is a discrepancy. */
export const GOAL_IDLE_HOURS = 24;

/** One tracker item as the screen links it: `key` is `TC-310` on the console tracker, `null` on GitHub Issues. */
export interface GoalItemDto {
  readonly number: number;
  readonly key: string | null;
  /** Untrusted: rendered as plain text only. */
  readonly title: string;
  /** The item on GitHub, built from its number; `null` on the console tracker, which links in the app. */
  readonly url: string | null;
}

export interface GoalSprintDto {
  readonly number: number;
  /** Untrusted milestone text. */
  readonly title: string;
  /** Demo day, `YYYY-MM-DD`; `null` for a sprint without one. */
  readonly dueOn: string | null;
  /** Work items of the sprint and those of them shipped, as the sprint board counts them. */
  readonly planned: number;
  readonly shipped: number;
  readonly complete: boolean;
}

export interface GoalEpicDto extends GoalItemDto {
  /** Linked tasks closed, and all linked tasks; `total` 0 is «Задачи не привязаны», never 0 %. */
  readonly done: number;
  readonly total: number;
}

/** The blocker a dependency names, or `unread` when its read was over the cap or failed. */
export type GoalBlockerDto = GoalItemDto | 'unread';

export interface GoalWaitingItemDto extends GoalItemDto {
  /** Only in the `dependency` group. */
  readonly blocker?: GoalBlockerDto;
}

export interface GoalGroupDto {
  readonly count: number;
  readonly complete: boolean;
  /** At most `GOAL_GROUP_ITEMS_MAX`, oldest number first. */
  readonly items: readonly GoalWaitingItemDto[];
}

export const GOAL_JOB_STATES = ['queued', 'running'] as const;
export type GoalJobState = (typeof GOAL_JOB_STATES)[number];

export interface GoalJobDto {
  readonly role: string;
  readonly kind: string;
  /** `claimed` reads as `running`: the team is on it either way. */
  readonly state: GoalJobState;
  readonly item: number | null;
}

export interface GoalNowDto {
  /** The console run, while one is on. */
  readonly run: { readonly since: string; readonly steps: number } | null;
  readonly jobs: readonly GoalJobDto[];
  readonly complete: boolean;
}

export const GOAL_NEXT_REASONS = ['urgent', 'rework', 'planned'] as const;
export type GoalNextReason = (typeof GOAL_NEXT_REASONS)[number];

export interface GoalNextItemDto extends GoalItemDto {
  readonly reason: GoalNextReason;
}

export interface GoalNextDto {
  readonly items: readonly GoalNextItemDto[];
  /** `freeze`: the sprint's freeze window, when only urgent fixes are taken. */
  readonly mode: 'normal' | 'freeze';
  readonly complete: boolean;
}

/** «Расхождения»: what the tracker says that cannot all be true, each with a fixed id. */
export const GOAL_RULES = [
  'design-approved-awaiting',
  'owner-no-question',
  'in-progress-idle',
  'closed-sprint-open',
  'epic-unlinked',
  'blocked-no-reason',
] as const;
export type GoalRule = (typeof GOAL_RULES)[number];

export interface GoalDiscrepancyDto {
  readonly rule: GoalRule;
  /** The item it is about; `null` for a sprint rule. */
  readonly item: GoalItemDto | null;
  /** The sprint it is about (`closed-sprint-open`), with its open items. */
  readonly sprint: { readonly number: number; readonly title: string; readonly open: number; readonly url: string | null } | null;
}

export interface GoalDto {
  /** When the Worker answered; lists may be up to a minute older (the shared read cache). */
  readonly readAt: string;
  readonly sources: Readonly<Record<GoalSource, GoalSourceState>>;
  /** `null`: no open sprint is due today or later; the screen then shows epics only. */
  readonly sprint: GoalSprintDto | null;
  readonly epics: { readonly items: readonly GoalEpicDto[]; readonly complete: boolean };
  readonly inTheWay: {
    readonly owner: GoalGroupDto;
    readonly external: GoalGroupDto;
    readonly dependency: GoalGroupDto;
  };
  readonly now: GoalNowDto;
  readonly next: GoalNextDto;
  readonly discrepancies: {
    readonly total: number;
    readonly complete: boolean;
    readonly items: readonly GoalDiscrepancyDto[];
  };
}

/** `OverviewProjectReadDto.goal` (architect note §1.9): the overview card's goal line. */
export type OverviewGoalDto = { readonly inTheWay: number; readonly complete: boolean } | null;
