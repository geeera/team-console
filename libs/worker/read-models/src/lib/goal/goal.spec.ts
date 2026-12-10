import { GOAL_GROUP_ITEMS_MAX, isGoalDto, type GoalSource, type GoalSourceState } from '@shared/contracts';
import { describe, expect, it } from 'vitest';
import { goalLineOf, goalOf } from './goal';
import type { GoalFactItem, GoalFacts } from './goal-facts';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const HOUR = 3_600_000;

function item(number: number, labels: readonly string[], extra: Partial<GoalFactItem> = {}): GoalFactItem {
  return {
    number,
    key: null,
    title: `Item ${number}`,
    url: `https://github.com/o/r/issues/${number}`,
    state: 'open',
    labels,
    sprint: null,
    queue: number,
    updatedAt: new Date(NOW - HOUR).toISOString(),
    hasQuestion: false,
    designApproved: false,
    epic: false,
    children: null,
    openBlockers: 0,
    ...extra,
  };
}

const ALL_OK: Record<GoalSource, GoalSourceState> = {
  sprint: 'ok',
  openItems: 'ok',
  milestones: 'ok',
  blockers: 'ok',
  jobs: 'ok',
};

function facts(extra: Partial<GoalFacts> = {}): GoalFacts {
  return {
    readAt: new Date(NOW).toISOString(),
    nowMs: NOW,
    sources: ALL_OK,
    sprint: null,
    freeze: false,
    openItems: [],
    closedSprints: [],
    blockers: new Map(),
    run: null,
    jobs: [],
    lastJobActivity: new Map(),
    openPullItems: new Set(),
    ...extra,
  };
}

describe('goalOf (#1324)', () => {
  it('counts the sprint as the board does and answers a valid DTO', () => {
    const goal = goalOf(
      facts({
        sprint: {
          number: 7,
          title: 'Sprint 07',
          dueOn: '2026-12-16',
          items: [
            { labels: ['kind:feature', 'status:done'], state: 'closed' },
            { labels: ['kind:bug', 'status:approved'], state: 'open' },
            { labels: ['kind:question'], state: 'closed' },
            { labels: ['kind:chore', 'status:qa'], state: 'closed' },
          ],
        },
      }),
    );
    expect(goal.sprint).toEqual({
      number: 7,
      title: 'Sprint 07',
      dueOn: '2026-12-16',
      planned: 3,
      shipped: 1,
      complete: true,
    });
    expect(isGoalDto(goal)).toBe(true);
  });

  it('says no sprint and still lists the epics, an unlinked one with total 0', () => {
    const goal = goalOf(
      facts({
        openItems: [
          item(5, ['epic'], { epic: true, children: { done: 2, total: 5 } }),
          item(3, ['epic'], { epic: true, children: { done: 0, total: 0 } }),
        ],
      }),
    );
    expect(goal.sprint).toBeNull();
    expect(goal.epics.items.map(({ number, done, total }) => [number, done, total])).toEqual([
      [3, 0, 0],
      [5, 2, 5],
    ]);
    expect(goal.discrepancies.items.map(({ rule, item: it }) => [rule, it?.number])).toEqual([
      ['epic-unlinked', 3],
    ]);
  });

  it('puts every item in one group by priority and names a dependency’s blocker', () => {
    const blocker = { number: 40, key: null, title: 'Blocker', url: 'https://github.com/o/r/issues/40' };
    const goal = goalOf(
      facts({
        openItems: [
          item(1, ['needs:owner', 'blocked:external'], { hasQuestion: true, openBlockers: 1 }),
          item(2, ['blocked:external'], { openBlockers: 2 }),
          item(3, [], { openBlockers: 1 }),
          item(4, [], { openBlockers: 1 }),
          item(5, []),
        ],
        blockers: new Map([[3, blocker]]),
      }),
    );
    expect(goal.inTheWay.owner.items.map(({ number }) => number)).toEqual([1]);
    expect(goal.inTheWay.external.items.map(({ number }) => number)).toEqual([2]);
    expect(goal.inTheWay.dependency.items).toEqual([
      { number: 3, key: null, title: 'Item 3', url: 'https://github.com/o/r/issues/3', blocker },
      { number: 4, key: null, title: 'Item 4', url: 'https://github.com/o/r/issues/4', blocker: 'unread' },
    ]);
    expect(goal.inTheWay.dependency.complete).toBe(true);
  });

  it('keeps counts exact past the listed items', () => {
    const many = Array.from({ length: GOAL_GROUP_ITEMS_MAX + 3 }, (_, index) =>
      item(index + 1, ['blocked:external']),
    );
    const goal = goalOf(facts({ openItems: many }));
    expect(goal.inTheWay.external.count).toBe(GOAL_GROUP_ITEMS_MAX + 3);
    expect(goal.inTheWay.external.items).toHaveLength(GOAL_GROUP_ITEMS_MAX);
  });

  it('marks what an incomplete source fed, never a silent lower number', () => {
    const goal = goalOf(
      facts({
        sources: { ...ALL_OK, openItems: 'truncated', blockers: 'failed', jobs: 'failed' },
        openItems: [item(1, ['status:in-progress'], { updatedAt: new Date(NOW - 48 * HOUR).toISOString() })],
      }),
    );
    expect(goal.inTheWay.owner.complete).toBe(false);
    expect(goal.inTheWay.dependency.complete).toBe(false);
    expect(goal.now.complete).toBe(false);
    expect(goal.discrepancies.complete).toBe(false);
    // Without the jobs read an item in progress is never called idle.
    expect(goal.discrepancies.total).toBe(0);
  });

  it('says dependencies were not read in full when a list row carried no summary', () => {
    const goal = goalOf(facts({ openItems: [item(1, [], { openBlockers: null })] }));
    expect(goal.inTheWay.dependency).toEqual({ count: 0, complete: false, items: [] });
  });

  it('flags each discrepancy rule', () => {
    const old = new Date(NOW - 30 * HOUR).toISOString();
    const goal = goalOf(
      facts({
        openItems: [
          item(1, ['design:awaiting-approval', 'design:approved']),
          item(2, ['design:awaiting-approval'], { designApproved: true }),
          item(3, ['needs:owner']),
          item(4, ['status:in-progress'], { updatedAt: old }),
          item(5, ['status:in-progress'], { updatedAt: old }),
          item(6, ['status:in-progress'], { updatedAt: old }),
          item(7, ['status:in-progress'], { updatedAt: old }),
          item(8, ['status:blocked']),
          item(9, ['status:blocked', 'blocked:external']),
          item(10, ['status:blocked'], { openBlockers: null }),
          item(11, ['needs:owner'], { hasQuestion: true }),
        ],
        jobs: [{ role: 'dev', kind: 'task', state: 'running', item: 5 }],
        openPullItems: new Set([6]),
        lastJobActivity: new Map([[7, new Date(NOW - HOUR).toISOString()]]),
        closedSprints: [
          { number: 5, title: 'Sprint 05', open: 2, url: 'https://github.com/o/r/milestone/5' },
          { number: 4, title: 'Sprint 04', open: 0, url: null },
        ],
      }),
    );
    expect(
      goal.discrepancies.items.map(({ rule, item: it, sprint }) => [rule, it?.number ?? sprint?.number]),
    ).toEqual([
      ['design-approved-awaiting', 1],
      ['design-approved-awaiting', 2],
      ['owner-no-question', 3],
      ['in-progress-idle', 4],
      ['blocked-no-reason', 8],
      ['closed-sprint-open', 5],
    ]);
    expect(goal.discrepancies.total).toBe(6);
  });

  it('lists the live jobs and the run, and the next items in the team’s order', () => {
    const goal = goalOf(
      facts({
        sprint: { number: 7, title: 'Sprint 07', dueOn: null, items: [] },
        openItems: [
          item(2, ['status:approved', 'kind:feature'], { sprint: 7 }),
          item(1, ['status:approved', 'kind:bug', 'sev:critical']),
        ],
        run: { since: '2026-12-10T10:00:00.000Z', steps: 3 },
        jobs: [{ role: 'orchestrate', kind: 'orchestrate', state: 'running', item: null }],
      }),
    );
    expect(goal.now).toEqual({
      run: { since: '2026-12-10T10:00:00.000Z', steps: 3 },
      jobs: [{ role: 'orchestrate', kind: 'orchestrate', state: 'running', item: null }],
      complete: true,
    });
    expect(goal.next.items.map(({ number, reason }) => [number, reason])).toEqual([
      [1, 'urgent'],
      [2, 'planned'],
    ]);
    expect(goal.next.mode).toBe('normal');
  });

  it('cleans invisible characters out of titles', () => {
    const goal = goalOf(
      facts({ openItems: [item(1, ['needs:owner'], { title: 'a‮b', hasQuestion: true })] }),
    );
    expect(goal.inTheWay.owner.items[0]?.title).toBe('ab');
  });
});

describe('goalLineOf (#1324 §9, the overview card line)', () => {
  it('counts each item in the way once, by the screen’s grouping', () => {
    const line = goalLineOf(
      [
        item(1, ['needs:owner']),
        item(2, ['blocked:external']),
        item(3, [], { openBlockers: 2 }),
        item(4, ['needs:owner', 'blocked:external'], { openBlockers: 1 }),
        item(5, ['status:approved']),
      ],
      true,
    );
    expect(line).toEqual({ inTheWay: 4, complete: true });
  });

  it('is a lower bound when the list was cut or a row carried no dependency summary', () => {
    expect(goalLineOf([item(1, ['needs:owner'])], false)).toEqual({ inTheWay: 1, complete: false });
    expect(goalLineOf([item(1, []), item(2, [], { openBlockers: null })], true)).toEqual({
      inTheWay: 0,
      complete: false,
    });
  });
});
