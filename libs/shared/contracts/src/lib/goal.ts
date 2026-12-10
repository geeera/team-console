import { isCount, isNullable, isString, isTimestamp } from './guards';
import { isRecord } from './tracker/inputs';

/**
 * «До цели» (#1324): `GET …/goal`, how far the project is from its current goal and what is in the way, computed from
 * the tracker alone. Numbers, enums, instants, item titles (untrusted: plain text only) and URLs built from numbers;
 * never money, a runner, a comment or a body, since members read it too. A part fed by a source that was not read in
 * full says so (`complete: false`) instead of showing a lower number.
 */

/** How a source was read: in full, only in part (a page cap or the blocker cap), or not at all. */
export const GOAL_SOURCE_STATES = ['ok', 'truncated', 'failed'] as const;
export type GoalSourceState = (typeof GOAL_SOURCE_STATES)[number];

export const GOAL_SOURCES = ['sprint', 'openItems', 'milestones', 'blockers', 'jobs'] as const;
export type GoalSource = (typeof GOAL_SOURCES)[number];

/** Blocker names one goal read may fetch (one GitHub read each); the rest of the group says «не прочитано». */
export const GOAL_BLOCKER_READS = 12;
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
  readonly sprint: {
    readonly number: number;
    readonly title: string;
    readonly open: number;
    readonly url: string | null;
  } | null;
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

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

function isGoalItemDto(value: unknown): value is GoalItemDto {
  return (
    isRecord(value) &&
    isCount(value['number']) &&
    isNullable(value['key'], isString) &&
    isString(value['title']) &&
    isNullable(value['url'], isString)
  );
}

function isGoalWaitingItemDto(value: unknown): value is GoalWaitingItemDto {
  if (!isRecord(value) || !isGoalItemDto(value)) {
    return false;
  }
  const blocker = value['blocker'];
  return blocker === undefined || blocker === 'unread' || isGoalItemDto(blocker);
}

function isGoalGroupDto(value: unknown): value is GoalGroupDto {
  return (
    isRecord(value) &&
    isCount(value['count']) &&
    isBoolean(value['complete']) &&
    Array.isArray(value['items']) &&
    value['items'].every(isGoalWaitingItemDto) &&
    value['items'].length <= value['count']
  );
}

function isGoalSprintDto(value: unknown): value is GoalSprintDto {
  return (
    isRecord(value) &&
    isCount(value['number']) &&
    isString(value['title']) &&
    isNullable(value['dueOn'], isString) &&
    isCount(value['planned']) &&
    isCount(value['shipped']) &&
    value['shipped'] <= value['planned'] &&
    isBoolean(value['complete'])
  );
}

function isGoalEpicDto(value: unknown): value is GoalEpicDto {
  return (
    isRecord(value) &&
    isGoalItemDto(value) &&
    isCount(value['done']) &&
    isCount(value['total']) &&
    value['done'] <= value['total']
  );
}

function isGoalJobDto(value: unknown): value is GoalJobDto {
  return (
    isRecord(value) &&
    isString(value['role']) &&
    isString(value['kind']) &&
    isOneOf(GOAL_JOB_STATES, value['state']) &&
    isNullable(value['item'], isCount)
  );
}

function isGoalNowDto(value: unknown): value is GoalNowDto {
  const run = isRecord(value) ? value['run'] : undefined;
  return (
    isRecord(value) &&
    (run === null || (isRecord(run) && isTimestamp(run['since']) && isCount(run['steps']))) &&
    Array.isArray(value['jobs']) &&
    value['jobs'].every(isGoalJobDto) &&
    isBoolean(value['complete'])
  );
}

function isGoalNextDto(value: unknown): value is GoalNextDto {
  return (
    isRecord(value) &&
    Array.isArray(value['items']) &&
    value['items'].every(
      (item) => isRecord(item) && isGoalItemDto(item) && isOneOf(GOAL_NEXT_REASONS, item['reason']),
    ) &&
    (value['mode'] === 'normal' || value['mode'] === 'freeze') &&
    isBoolean(value['complete'])
  );
}

function isGoalDiscrepancyDto(value: unknown): value is GoalDiscrepancyDto {
  if (!isRecord(value) || !isOneOf(GOAL_RULES, value['rule'])) {
    return false;
  }
  const sprint = value['sprint'];
  return (
    isNullable(value['item'], isGoalItemDto) &&
    (sprint === null ||
      (isRecord(sprint) &&
        isCount(sprint['number']) &&
        isString(sprint['title']) &&
        isCount(sprint['open']) &&
        isNullable(sprint['url'], isString)))
  );
}

export function isGoalDto(value: unknown): value is GoalDto {
  if (!isRecord(value)) {
    return false;
  }
  const { sources, epics, inTheWay, discrepancies } = value;
  return (
    isTimestamp(value['readAt']) &&
    isRecord(sources) &&
    GOAL_SOURCES.every((source) => isOneOf(GOAL_SOURCE_STATES, sources[source])) &&
    isNullable(value['sprint'], isGoalSprintDto) &&
    isRecord(epics) &&
    Array.isArray(epics['items']) &&
    epics['items'].every(isGoalEpicDto) &&
    isBoolean(epics['complete']) &&
    isRecord(inTheWay) &&
    isGoalGroupDto(inTheWay['owner']) &&
    isGoalGroupDto(inTheWay['external']) &&
    isGoalGroupDto(inTheWay['dependency']) &&
    isGoalNowDto(value['now']) &&
    isGoalNextDto(value['next']) &&
    isRecord(discrepancies) &&
    isCount(discrepancies['total']) &&
    isBoolean(discrepancies['complete']) &&
    Array.isArray(discrepancies['items']) &&
    discrepancies['items'].every(isGoalDiscrepancyDto) &&
    discrepancies['items'].length <= discrepancies['total']
  );
}
