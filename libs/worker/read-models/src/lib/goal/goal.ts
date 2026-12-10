import {
  GOAL_DISCREPANCIES_MAX,
  GOAL_GROUP_ITEMS_MAX,
  GOAL_IDLE_HOURS,
  GOAL_NEXT_ITEMS_MAX,
  type GoalDiscrepancyDto,
  type GoalDto,
  type GoalEpicDto,
  type GoalGroupDto,
  type GoalItemDto,
  type GoalWaitingItemDto,
} from '@shared/contracts';
import { withoutInvisibles } from '@shared/plain-text';
import { sprintSummary } from '../sprint';
import type { GoalFactItem, GoalFacts } from './goal-facts';
import { nextItemsOf } from './next-items';

/** The labels the three «В пути» groups and the rules read (Q2 of #1324: `blocked:external`, set by the team). */
export const OWNER_LABEL = 'needs:owner';
export const EXTERNAL_LABEL = 'blocked:external';
export const EPIC_LABEL = 'epic';
const DESIGN_AWAITING = 'design:awaiting-approval';
const DESIGN_APPROVED = 'design:approved';

type Group = 'owner' | 'external' | 'dependency';

function itemOf(item: GoalItemDto): GoalItemDto {
  // Titles come from any author (#287); the readers clean them too, and cleaning is idempotent.
  return { number: item.number, key: item.key, title: withoutInvisibles(item.title), url: item.url };
}

function statusOf(item: GoalFactItem): string | null {
  const label = item.labels.find((name) => name.startsWith('status:'));
  return label === undefined ? null : label.slice('status:'.length);
}

type GroupedItem = Pick<GoalFactItem, 'labels' | 'openBlockers'>;

/** One group per item, in the issue's priority: waits for you, waits outside, waits for another task. */
function groupOf(item: GroupedItem): Group | null {
  if (item.labels.includes(OWNER_LABEL)) {
    return 'owner';
  }
  if (item.labels.includes(EXTERNAL_LABEL)) {
    return 'external';
  }
  return item.openBlockers !== null && item.openBlockers > 0 ? 'dependency' : null;
}

/**
 * The overview card's line (#1324 §9): how many open items are in the way, by the screen's own grouping, and whether
 * that is the whole count. Blockers are counted from the list rows' summaries, never named, so it costs no read.
 */
export function goalLineOf(
  openItems: readonly GroupedItem[],
  complete: boolean,
): { readonly inTheWay: number; readonly complete: boolean } {
  return {
    inTheWay: openItems.filter((item) => groupOf(item) !== null).length,
    complete: complete && openItems.every((item) => item.openBlockers !== null),
  };
}

function groupDto(items: readonly GoalWaitingItemDto[], complete: boolean): GoalGroupDto {
  return { count: items.length, complete, items: items.slice(0, GOAL_GROUP_ITEMS_MAX) };
}

function isIdle(item: GoalFactItem, facts: GoalFacts, liveItems: ReadonlySet<number>): boolean {
  if (
    statusOf(item) !== 'in-progress' ||
    liveItems.has(item.number) ||
    facts.openPullItems.has(item.number)
  ) {
    return false;
  }
  const last = facts.lastJobActivity.get(item.number) ?? item.updatedAt;
  const lastMs = last === null ? Number.NaN : Date.parse(last);
  return Number.isFinite(lastMs) && facts.nowMs - lastMs >= GOAL_IDLE_HOURS * 3_600_000;
}

function discrepanciesOf(
  facts: GoalFacts,
  groups: ReadonlyMap<number, Group>,
  liveItems: ReadonlySet<number>,
): GoalDiscrepancyDto[] {
  const found: GoalDiscrepancyDto[] = [];
  const add = (rule: GoalDiscrepancyDto['rule'], item: GoalFactItem): void => {
    found.push({ rule, item: itemOf(item), sprint: null });
  };
  for (const item of facts.openItems) {
    const awaiting = item.labels.includes(DESIGN_AWAITING);
    if (awaiting && (item.labels.includes(DESIGN_APPROVED) || item.designApproved)) {
      add('design-approved-awaiting', item);
    }
    if (item.labels.includes(OWNER_LABEL) && !item.hasQuestion) {
      add('owner-no-question', item);
    }
    // Without the jobs read, every item in progress would look idle: the rule waits for it.
    if (facts.sources.jobs === 'ok' && isIdle(item, facts, liveItems)) {
      add('in-progress-idle', item);
    }
    if (item.epic && item.children !== null && item.children.total === 0) {
      add('epic-unlinked', item);
    }
    // An item whose dependencies were not read may be waiting for one: never flagged on a guess.
    if (statusOf(item) === 'blocked' && !groups.has(item.number) && item.openBlockers !== null) {
      add('blocked-no-reason', item);
    }
  }
  for (const sprint of facts.closedSprints) {
    if (sprint.open > 0) {
      found.push({
        rule: 'closed-sprint-open',
        item: null,
        sprint: { ...sprint, title: withoutInvisibles(sprint.title) },
      });
    }
  }
  return found;
}

/**
 * «До цели» from its facts: pure, so every rule is unit-tested without GitHub or D1. A part fed by a source that was
 * not read in full is `complete: false`; the screen then says so next to its number.
 */
export function goalOf(facts: GoalFacts): GoalDto {
  const ok = (source: keyof GoalFacts['sources']): boolean => facts.sources[source] === 'ok';
  const itemsComplete = ok('openItems');

  const groups = new Map<number, Group>();
  const waiting: Record<Group, GoalWaitingItemDto[]> = { owner: [], external: [], dependency: [] };
  for (const item of [...facts.openItems].sort((a, b) => a.number - b.number)) {
    const group = groupOf(item);
    if (group === null) {
      continue;
    }
    groups.set(item.number, group);
    waiting[group].push(
      group === 'dependency'
        ? { ...itemOf(item), blocker: facts.blockers.get(item.number) ?? 'unread' }
        : itemOf(item),
    );
  }
  // Dependencies are known only as far as the list rows carried their summary.
  const dependencyComplete =
    itemsComplete && ok('blockers') && facts.openItems.every((item) => item.openBlockers !== null);

  const epics: GoalEpicDto[] = facts.openItems
    .filter((item) => item.epic)
    .sort((a, b) => a.number - b.number)
    .map((item) => ({
      ...itemOf(item),
      done: item.children?.done ?? 0,
      total: item.children?.total ?? 0,
    }));

  const liveItems = new Set(facts.jobs.flatMap((job) => (job.item === null ? [] : [job.item])));
  const discrepancies = discrepanciesOf(facts, groups, liveItems);
  const summary = facts.sprint === null ? null : sprintSummary(facts.sprint.items);
  const next = nextItemsOf(facts.openItems, facts.sprint?.number ?? null, facts.freeze);

  return {
    readAt: facts.readAt,
    sources: facts.sources,
    sprint:
      facts.sprint === null || summary === null
        ? null
        : {
            number: facts.sprint.number,
            title: withoutInvisibles(facts.sprint.title),
            dueOn: facts.sprint.dueOn,
            planned: summary.planned,
            shipped: summary.shipped,
            complete: ok('sprint'),
          },
    epics: {
      items: epics,
      complete: itemsComplete && facts.openItems.every((item) => !item.epic || item.children !== null),
    },
    inTheWay: {
      owner: groupDto(waiting.owner, itemsComplete),
      external: groupDto(waiting.external, itemsComplete),
      dependency: groupDto(waiting.dependency, dependencyComplete),
    },
    now: { run: facts.run, jobs: facts.jobs, complete: ok('jobs') },
    next: {
      items: next.slice(0, GOAL_NEXT_ITEMS_MAX).map(({ item, reason }) => ({ ...itemOf(item), reason })),
      mode: facts.freeze ? 'freeze' : 'normal',
      complete: itemsComplete && ok('sprint'),
    },
    discrepancies: {
      total: discrepancies.length,
      complete: itemsComplete && ok('milestones') && ok('jobs'),
      items: discrepancies.slice(0, GOAL_DISCREPANCIES_MAX),
    },
  };
}
