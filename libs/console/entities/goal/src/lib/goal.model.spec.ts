import type { GoalDto } from '@shared/contracts';
import { clearGoal, fullGoal, partialGoal, unreadGoal } from './goal.fixture';
import {
  areBlockersPartial,
  goalCountOf,
  groupStateOf,
  inTheWayCountOf,
  isNothingInTheWay,
  isPartlyRead,
  itemHrefOf,
  jobItemOf,
  mismatchCountOf,
  overviewGoalLineOf,
  safeHrefOf,
  sortedDiscrepancies,
  sprintStateOf,
} from './goal.model';

const withSources = (goal: GoalDto, sources: Partial<GoalDto['sources']>): GoalDto => ({
  ...goal,
  sources: { ...goal.sources, ...sources },
});

describe('goalCountOf (§5.1)', () => {
  it('shows the number from a full read, a lower bound from a partial one and no number from a failed one', () => {
    expect(goalCountOf(3, 'ok')).toEqual({ kind: 'exact', n: 3 });
    expect(goalCountOf(3, 'truncated')).toEqual({ kind: 'atLeast', n: 3 });
    expect(goalCountOf(3, 'failed')).toEqual({ kind: 'unread' });
  });
});

describe('groupStateOf', () => {
  it('follows the open items for every group', () => {
    const goal = withSources(fullGoal, { openItems: 'truncated' });
    expect(groupStateOf(goal, 'owner')).toBe('truncated');
    expect(groupStateOf(withSources(fullGoal, { openItems: 'failed' }), 'dependency')).toBe('failed');
  });

  it('keeps the dependency count exact when only blocker names are missing', () => {
    expect(groupStateOf(partialGoal, 'dependency')).toBe('ok');
    expect(areBlockersPartial(partialGoal)).toBe(true);
    expect(areBlockersPartial(fullGoal)).toBe(false);
  });

  it('never says 0 for dependencies the list rows could not count', () => {
    const unsummarised: GoalDto = {
      ...fullGoal,
      inTheWay: { ...fullGoal.inTheWay, dependency: { count: 0, complete: false, items: [] } },
    };
    expect(groupStateOf(unsummarised, 'dependency')).toBe('failed');
    const some: GoalDto = {
      ...fullGoal,
      inTheWay: { ...fullGoal.inTheWay, dependency: { ...fullGoal.inTheWay.dependency, complete: false } },
    };
    expect(groupStateOf(some, 'dependency')).toBe('truncated');
  });
});

describe('inTheWayCountOf and isNothingInTheWay', () => {
  it('sums the groups', () => {
    expect(inTheWayCountOf(fullGoal)).toEqual({ kind: 'exact', n: 5 });
    expect(isNothingInTheWay(fullGoal)).toBe(false);
  });

  it('says nothing is in the way only from a full read', () => {
    expect(isNothingInTheWay(clearGoal)).toBe(true);
    expect(isNothingInTheWay(unreadGoal)).toBe(false);
    expect(inTheWayCountOf(unreadGoal)).toEqual({ kind: 'unread' });
  });

  it('turns a sum with an unread group into a lower bound', () => {
    const goal: GoalDto = {
      ...fullGoal,
      inTheWay: { ...fullGoal.inTheWay, dependency: { count: 0, complete: false, items: [] } },
    };
    expect(inTheWayCountOf(goal)).toEqual({ kind: 'atLeast', n: 3 });
  });
});

describe('mismatchCountOf', () => {
  it('never claims none on a partial check', () => {
    expect(mismatchCountOf(fullGoal)).toEqual({ kind: 'exact', n: 4 });
    expect(mismatchCountOf(partialGoal)).toEqual({ kind: 'unread' });
    expect(mismatchCountOf(unreadGoal)).toEqual({ kind: 'atLeast', n: 1 });
  });
});

describe('sprintStateOf', () => {
  it('reads failed, none, truncated and ready', () => {
    expect(sprintStateOf(fullGoal)).toBe('ready');
    expect(sprintStateOf({ ...fullGoal, sprint: null })).toBe('none');
    expect(sprintStateOf(unreadGoal)).toBe('truncated');
    expect(sprintStateOf(withSources(fullGoal, { milestones: 'failed' }))).toBe('failed');
  });
});

describe('isPartlyRead', () => {
  it('is true when any source was not read in full', () => {
    expect(isPartlyRead(fullGoal)).toBe(false);
    expect(isPartlyRead(partialGoal)).toBe(true);
  });
});

describe('sortedDiscrepancies', () => {
  it('lists by rule order and puts an unknown future rule last', () => {
    const items = [
      { rule: 'epic-unlinked', item: null, sprint: null },
      { rule: 'session-stalled', item: null, sprint: null },
      { rule: 'design-approved-awaiting', item: null, sprint: null },
    ] as unknown as GoalDto['discrepancies']['items'];
    expect(sortedDiscrepancies(items).map((item) => item.rule)).toEqual([
      'design-approved-awaiting',
      'epic-unlinked',
      'session-stalled',
    ]);
  });
});

describe('links (§6)', () => {
  it('follows only github.com pages and same-origin /p/ paths', () => {
    expect(safeHrefOf('https://github.com/acme/shop/issues/1')).toBe('https://github.com/acme/shop/issues/1');
    expect(safeHrefOf('/p/shop/t/4')).toBe('/p/shop/t/4');
    expect(safeHrefOf('https://evil.example/issues/1')).toBeNull();
    expect(safeHrefOf('javascript:alert(1)')).toBeNull();
    expect(safeHrefOf('//evil.example/p/x')).toBeNull();
    expect(safeHrefOf('http://github.com/acme/shop/issues/1')).toBeNull();
    expect(safeHrefOf(null)).toBeNull();
  });

  it('opens a console-tracker item as its task', () => {
    expect(itemHrefOf({ number: 4, key: 'TC-4', title: 'x', url: null }, 'my shop')).toBe('/p/my%20shop/t/4');
  });

  it('builds a job’s item from its number', () => {
    expect(jobItemOf(12, { slug: 's', repo: 'acme/shop', keyPrefix: null })).toEqual({
      number: 12,
      key: null,
      title: '',
      url: 'https://github.com/acme/shop/issues/12',
    });
    expect(jobItemOf(12, { slug: 's', repo: 'acme/shop', keyPrefix: 'TC' })).toEqual({
      number: 12,
      key: 'TC-12',
      title: '',
      url: null,
    });
  });
});

describe('overviewGoalLineOf (§2.2)', () => {
  it.each([
    [{ inTheWay: 3, complete: true }, 'goal.overview.line', 3],
    [{ inTheWay: 0, complete: true }, 'goal.overview.clear', null],
    [{ inTheWay: 3, complete: false }, 'goal.overview.lineAtLeast', 3],
    [{ inTheWay: 0, complete: false }, 'goal.overview.unread', null],
    [null, 'goal.overview.plain', null],
  ] as const)('%j reads %s', (goal, key, n) => {
    expect(overviewGoalLineOf(goal)).toMatchObject({ key, n });
  });
});
