import { localNumberOf } from '@console/shared/i18n';
import {
  GOAL_RULES,
  isGitHubPageUrl,
  itemKeyOf,
  type GoalBlockerDto,
  type GoalDiscrepancyDto,
  type GoalDto,
  type GoalItemDto,
  type GoalSource,
  type GoalSourceState,
  type OverviewGoalDto,
} from '@shared/contracts';

/**
 * A number as «До цели» may show it (UX spec §5.1): the number itself, «не меньше N» from a partial read, or no number
 * at all («не прочитано») from a failed one. A lower number is never shown as a total.
 */
export type GoalCount =
  | { readonly kind: 'exact'; readonly n: number }
  | { readonly kind: 'atLeast'; readonly n: number }
  | { readonly kind: 'unread' };

export function goalCountOf(n: number, state: GoalSourceState): GoalCount {
  switch (state) {
    case 'ok':
      return { kind: 'exact', n };
    case 'truncated':
      return { kind: 'atLeast', n };
    case 'failed':
      return { kind: 'unread' };
  }
}

/** A count in words, for the screen and its announcement: the number, «не меньше N», or «не прочитано». */
export function goalCountTextOf(
  count: GoalCount,
  translate: (key: string, params?: Record<string, unknown>) => string,
  lang: string,
): string {
  switch (count.kind) {
    case 'exact':
      return localNumberOf(count.n, lang);
    case 'atLeast':
      return translate('goal.count.atLeast', { n: localNumberOf(count.n, lang) });
    case 'unread':
      return translate('goal.count.unread');
  }
}

/** «Что мешает», in priority order: waits for you, waits outside the team, waits for another task. */
export const GOAL_GROUPS = ['owner', 'external', 'dependency'] as const;
export type GoalGroupKey = (typeof GOAL_GROUPS)[number];

export function sourceStateOf(goal: GoalDto, source: GoalSource): GoalSourceState {
  return goal.sources[source];
}

/** Any source not read in full: the stamp then says «прочитано не всё». */
export function isPartlyRead(goal: GoalDto): boolean {
  return Object.values(goal.sources).some((state) => state !== 'ok');
}

/**
 * How far one group's count can be trusted. The open items feed all three. The dependency group is the exception of
 * §5.1: its count comes from the list rows, so a blocker read that was cut or failed costs names, not the count; but a
 * group the rows could not count (no dependency summary) is a lower bound, and an empty one of those is «не прочитано».
 */
export function groupStateOf(goal: GoalDto, key: GoalGroupKey): GoalSourceState {
  const items = goal.sources.openItems;
  if (items !== 'ok') {
    return items;
  }
  const group = goal.inTheWay[key];
  if (key === 'dependency' && goal.sources.blockers !== 'ok') {
    return group.count > 0 ? 'ok' : 'failed';
  }
  if (group.complete) {
    return 'ok';
  }
  return key === 'dependency' && group.count === 0 ? 'failed' : 'truncated';
}

/** Blocker names are missing while the count stands: the group says why under its rows. */
export function areBlockersPartial(goal: GoalDto): boolean {
  return goal.sources.openItems === 'ok' && goal.sources.blockers !== 'ok';
}

function summedCount(counts: readonly GoalCount[]): GoalCount {
  const n = counts.reduce((sum, count) => sum + (count.kind === 'unread' ? 0 : count.n), 0);
  if (counts.some((count) => count.kind === 'unread')) {
    return n > 0 ? { kind: 'atLeast', n } : { kind: 'unread' };
  }
  return counts.some((count) => count.kind === 'atLeast') ? { kind: 'atLeast', n } : { kind: 'exact', n };
}

export function groupCountOf(goal: GoalDto, key: GoalGroupKey): GoalCount {
  return goalCountOf(goal.inTheWay[key].count, groupStateOf(goal, key));
}

/** Everything in the way, as the jump link and the Обновить announcement say it. */
export function inTheWayCountOf(goal: GoalDto): GoalCount {
  return summedCount(GOAL_GROUPS.map((key) => groupCountOf(goal, key)));
}

/** «Сейчас ничего не мешает.» only from a read that saw every group in full. */
export function isNothingInTheWay(goal: GoalDto): boolean {
  const count = inTheWayCountOf(goal);
  return count.kind === 'exact' && count.n === 0;
}

/** The discrepancies' total; an incomplete check with none found has no number to give. */
export function mismatchCountOf(goal: GoalDto): GoalCount {
  const { total, complete } = goal.discrepancies;
  if (complete) {
    return { kind: 'exact', n: total };
  }
  return total === 0 ? { kind: 'unread' } : { kind: 'atLeast', n: total };
}

export type GoalSprintState = 'failed' | 'none' | 'truncated' | 'ready';

export function sprintStateOf(goal: GoalDto): GoalSprintState {
  if (goal.sources.sprint === 'failed' || goal.sources.milestones === 'failed') {
    return 'failed';
  }
  if (goal.sprint === null) {
    return 'none';
  }
  return goal.sprint.complete ? 'ready' : 'truncated';
}

/** The rules in the order the block lists them; an id this build does not know sorts last. */
export function sortedDiscrepancies(items: readonly GoalDiscrepancyDto[]): GoalDiscrepancyDto[] {
  const rank = (rule: string): number => {
    const index = (GOAL_RULES as readonly string[]).indexOf(rule);
    return index === -1 ? GOAL_RULES.length : index;
  };
  return [...items].sort((a, b) => rank(a.rule) - rank(b.rule));
}

/** A rule id with its own copy; a later one (e.g. #1320's `session-stalled`) reads «Другое расхождение». */
export function isKnownRule(rule: string): boolean {
  return (GOAL_RULES as readonly string[]).includes(rule);
}

/** An in-app path to one of the console's own screens: `/p/…`, never a protocol-relative `//host`. */
function isSpacePath(value: string): boolean {
  return value.startsWith('/p/') && !value.startsWith('//');
}

/**
 * The only links the screen follows (§6): a github.com page or a same-origin `/p/` path. Anything else is shown as
 * text: the URL comes from the Worker, which built it from a number, and this keeps a bad one harmless.
 */
export function safeHrefOf(url: string | null): string | null {
  if (url === null) {
    return null;
  }
  return isGitHubPageUrl(url) || isSpacePath(url) ? url : null;
}

/** Where an item opens: its GitHub page, or on the console tracker its task (`/p/:slug/t/:n`). */
export function itemHrefOf(item: GoalItemDto, slug: string): string | null {
  return safeHrefOf(item.url ?? `/p/${encodeURIComponent(slug)}/t/${String(item.number)}`);
}

export function isNamedBlocker(blocker: GoalBlockerDto | undefined): blocker is GoalItemDto {
  return blocker !== undefined && blocker !== 'unread';
}

/** The project a «Сейчас» job's item is linked within: a job carries the item's number only. */
export interface GoalProjectRef {
  readonly slug: string;
  /** `owner/name`. */
  readonly repo: string;
  /** The console tracker's key prefix (`TC`); `null` on GitHub Issues. */
  readonly keyPrefix: string | null;
}

/** A job's item as a link built from its number: the GitHub issue, or the console task with its key. */
export function jobItemOf(number: number, project: GoalProjectRef): GoalItemDto {
  if (project.keyPrefix !== null) {
    return { number, key: itemKeyOf(project.keyPrefix, number), title: '', url: null };
  }
  return { number, key: null, title: '', url: `https://github.com/${project.repo}/issues/${String(number)}` };
}

/** The overview card's line (§2.2): a catalogue key and its count, if it carries one. */
export interface OverviewGoalLine {
  readonly key:
    | 'goal.overview.line'
    | 'goal.overview.lineAtLeast'
    | 'goal.overview.clear'
    | 'goal.overview.unread'
    | 'goal.overview.plain';
  readonly n: number | null;
  /** Something is in the way (the flag takes the warning tone); `false` also when it is not known. */
  readonly isBusy: boolean;
  /** Read in full and nothing in the way. */
  readonly isClear: boolean;
}

export function overviewGoalLineOf(goal: OverviewGoalDto): OverviewGoalLine {
  if (goal === null) {
    return { key: 'goal.overview.plain', n: null, isBusy: false, isClear: false };
  }
  if (goal.inTheWay > 0) {
    return {
      key: goal.complete ? 'goal.overview.line' : 'goal.overview.lineAtLeast',
      n: goal.inTheWay,
      isBusy: true,
      isClear: false,
    };
  }
  return goal.complete
    ? { key: 'goal.overview.clear', n: null, isBusy: false, isClear: true }
    : { key: 'goal.overview.unread', n: null, isBusy: false, isClear: false };
}
