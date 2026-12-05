import { readFileSync, writeFileSync } from 'node:fs';
import { isAnalyticsDto, isAnalyticsItemsDto } from '@shared/contracts';
import type { AnalyticsFacts, AnalyticsJobRecord } from '@worker/db';
import {
  analyticsOf,
  analyticsRowsOf,
  deriveAnalytics,
  familyOfRole,
  memberRowsOf,
  memberViewOf,
  type AnalyticsScopeProject,
} from './analytics.model';
import { analyticsPeriodOf } from './period';

const NOW = new Date('2026-12-03T12:00:00.000Z');
const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5';

const TC: AnalyticsScopeProject = {
  slug: 'tc',
  name: 'Team Console',
  tracker: 'console',
  accessSource: 'api_key',
  keyPrefix: 'TC',
};
const GH: AnalyticsScopeProject = {
  slug: 'gh',
  name: 'Ledger',
  tracker: 'github',
  accessSource: 'subscription',
  keyPrefix: null,
};

function job(
  partial: Partial<AnalyticsJobRecord> & Pick<AnalyticsJobRecord, 'project' | 'kind' | 'role'>,
): AnalyticsJobRecord {
  return {
    state: 'finished',
    createdAt: '2026-12-01T09:00:00.000Z',
    startedAt: '2026-12-01T09:05:00.000Z',
    finishedAt: '2026-12-01T09:35:00.000Z',
    runnerId: null,
    cost: null,
    model: OPUS,
    prNumber: null,
    itemNumber: null,
    ...partial,
  };
}

/** One project on the console tracker, one on GitHub; a week now and the week before it. */
function seededFacts(overrides: Partial<AnalyticsFacts> = {}): AnalyticsFacts {
  return {
    loadedAt: NOW.toISOString(),
    jobs: [
      job({
        project: 'tc',
        kind: 'task',
        role: 'dev',
        itemNumber: 12,
        cost: 4,
        createdAt: '2026-11-30T09:00:00.000Z',
        startedAt: '2026-11-30T09:10:00.000Z',
        finishedAt: '2026-11-30T11:10:00.000Z',
        runnerId: 'R1',
      }),
      job({
        project: 'tc',
        kind: 'review',
        role: 'qa',
        prNumber: 31,
        cost: 1,
        createdAt: '2026-12-01T11:00:00.000Z',
        startedAt: '2026-12-01T11:30:00.000Z',
        finishedAt: '2026-12-01T12:00:00.000Z',
        runnerId: 'R1',
      }),
      job({
        project: 'tc',
        kind: 'orchestrate',
        role: 'orchestrator',
        cost: 2,
        finishedAt: '2026-12-02T10:00:00.000Z',
        runnerId: 'R2',
        createdAt: '2026-12-02T09:00:00.000Z',
        startedAt: '2026-12-02T09:00:00.000Z',
      }),
      job({
        project: 'gh',
        kind: 'review',
        role: 'reviewer',
        model: SONNET,
        prNumber: 7,
        cost: 0.5,
        finishedAt: '2026-12-02T12:00:00.000Z',
        state: 'failed',
      }),
      job({
        project: 'tc',
        kind: 'task',
        role: 'dev',
        itemNumber: 10,
        cost: 3,
        createdAt: '2026-11-22T08:00:00.000Z',
        startedAt: '2026-11-22T08:20:00.000Z',
        finishedAt: '2026-11-22T10:00:00.000Z',
      }),
    ],
    pulls: [
      {
        project: 'tc',
        number: 31,
        title: 'Run schedule',
        openedAt: '2026-11-30T20:00:00.000Z',
        mergedAt: '2026-12-01T15:00:00.000Z',
        itemNumber: 12,
        itemKind: 'feature',
        itemTier: 'standard',
        linkedAt: '2026-11-30T20:05:00.000Z',
      },
      {
        project: 'gh',
        number: 7,
        title: 'Fix rounding',
        openedAt: '2026-12-01T10:00:00.000Z',
        mergedAt: '2026-12-02T10:00:00.000Z',
        itemNumber: null,
        itemKind: null,
        itemTier: null,
        linkedAt: null,
      },
      {
        project: 'tc',
        number: 30,
        title: 'Older',
        openedAt: '2026-11-22T11:00:00.000Z',
        mergedAt: '2026-11-22T15:00:00.000Z',
        itemNumber: 10,
        itemKind: 'bug',
        itemTier: 'light',
        linkedAt: null,
      },
    ],
    verdicts: [
      {
        project: 'tc',
        prNumber: 31,
        role: 'qa',
        verdict: 'changes-requested',
        headSha: 'a',
        createdAt: '2026-12-01T12:00:00.000Z',
      },
      {
        project: 'tc',
        prNumber: 31,
        role: 'qa',
        verdict: 'approved',
        headSha: 'b',
        createdAt: '2026-12-01T14:00:00.000Z',
      },
      {
        project: 'tc',
        prNumber: 31,
        role: 'reviewer',
        verdict: 'approved',
        headSha: 'b',
        createdAt: '2026-12-01T14:10:00.000Z',
      },
      {
        project: 'gh',
        prNumber: 7,
        role: 'reviewer',
        verdict: 'approved',
        headSha: 'c',
        createdAt: '2026-12-02T09:00:00.000Z',
      },
      {
        project: 'tc',
        prNumber: 30,
        role: 'qa',
        verdict: 'approved',
        headSha: 'd',
        createdAt: '2026-11-22T14:00:00.000Z',
      },
    ],
    items: [
      {
        project: 'tc',
        number: 12,
        title: 'Run schedule',
        kind: 'feature',
        tier: 'standard',
        approvedAt: '2026-11-29T12:00:00.000Z',
        createdAt: '2026-11-28T12:00:00.000Z',
        startedAt: '2026-11-30T09:00:00.000Z',
        closedAt: '2026-12-01T16:00:00.000Z',
        prNumber: 31,
        linkedAt: '2026-11-30T20:05:00.000Z',
      },
      {
        project: 'tc',
        number: 10,
        title: 'Older',
        kind: 'bug',
        tier: 'light',
        approvedAt: '2026-11-21T12:00:00.000Z',
        createdAt: '2026-11-21T10:00:00.000Z',
        startedAt: null,
        closedAt: '2026-11-22T16:00:00.000Z',
        prNumber: 30,
        linkedAt: null,
      },
    ],
    sprints: [
      {
        project: 'tc',
        number: 4,
        title: 'Sprint 4',
        createdAt: '2026-11-10T09:00:00.000Z',
        closedAt: '2026-11-23T18:00:00.000Z',
        doneKinds: ['bug'],
        carried: 2,
      },
      {
        project: 'tc',
        number: 5,
        title: 'Sprint 5',
        createdAt: '2026-11-24T09:00:00.000Z',
        closedAt: null,
        doneKinds: ['feature', 'question'],
        carried: 0,
      },
    ],
    runnerNames: { R1: 'mac-mini', R2: 'linux-box' },
    accessSources: { tc: 'api_key', gh: 'subscription' },
    historyFrom: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

function dtoOf(
  facts = seededFacts(),
  projects: readonly AnalyticsScopeProject[] = [TC, GH],
  scopeProject: string | null = null,
) {
  const period = analyticsPeriodOf({ range: '7d', timezone: 'UTC', now: NOW });
  const derived = deriveAnalytics({ facts, period, projects, scopeProject });
  return { derived, dto: analyticsOf(derived) };
}

describe('analyticsOf', () => {
  it('answers a DTO its guard accepts', () => {
    expect(isAnalyticsDto(dtoOf().dto)).toBe(true);
  });

  it('M1: spend now and in the previous week, with the delta; shared jobs apart', () => {
    const { dto } = dtoOf();
    expect(dto.kpis.spend).toMatchObject({ value: 7.5, previous: 3, delta: 4.5 });
    expect(dto.kpis.spend?.spark).toEqual([0, 0, 0, 4, 1, 2.5, 0]);
    expect(dto.cost?.sharedUsd).toBe(2);
    expect(dto.cost?.byProject.map((row) => [row.key, row.value])).toEqual([
      ['tc', 7],
      ['gh', 0.5],
    ]);
    expect(dto.cost?.byModel.map((row) => [row.key, row.value, row.count])).toEqual([
      [OPUS, 7, 3],
      [SONNET, 0.5, 1],
    ]);
    expect(dto.cost?.families.map((row) => row.key)).toEqual(['build', 'plan', 'check']);
    expect(dto.cost?.byFamily[3]).toEqual({ build: 4, check: 0, plan: 0, other: 0 });
    expect(dto.accessSources).toBe('mixed');
  });

  it('M2: cost per merged PR ties the task and its reviews, top items by cost', () => {
    const { dto } = dtoOf();
    // #31: its review 1 + its item's task 4; #7: its review 0.5.
    expect(dto.cost?.costPerItem.value).toBe(2.75);
    expect(dto.cost?.costPerItem.previous).toBe(3);
    expect(dto.cost?.topItems.map((row) => [row.key, row.cost, row.model])).toEqual([
      ['TC-12', 5, OPUS],
      ['#7', 0.5, null],
    ]);
  });

  it('M3: lead time by stage, from approval to the merge', () => {
    const { dto } = dtoOf();
    // TC-12: approved 29 Nov 12:00 → in progress 30 Nov 09:00 → PR 20:00 → merged 1 Dec 15:00.
    expect(dto.kpis.leadTimeHours).toMatchObject({ value: 51, previous: 27 });
    expect(dto.delivery?.leadTime[4]).toEqual({ waitHours: 21, buildHours: 11, reviewHours: 19, items: 1 });
    expect(dto.delivery?.medianHours).toBe(51);
    expect(dto.delivery?.p85Hours).toBe(51);
  });

  it('M4: throughput per sprint, by kind, carried-over items, the open sprint current', () => {
    const { dto } = dtoOf();
    expect(dto.delivery?.sprints).toEqual([
      expect.objectContaining({ number: 4, done: 1, carried: 2, isCurrent: false }),
      expect.objectContaining({
        number: 5,
        done: 2,
        carried: 0,
        isCurrent: true,
        byKind: { feature: 1, bug: 0, chore: 0, finding: 0, other: 1 },
      }),
    ]);
  });

  it('M5: rework rate, rounds and who sent work back', () => {
    const { dto } = dtoOf();
    expect(dto.kpis.rework).toMatchObject({ value: 0.5, previous: 0, delta: 0.5 });
    expect(dto.quality.reworkByRole).toEqual({ qa: 0.5, reviewer: 0, security: 0 });
    expect(dto.quality.rounds).toEqual([1, 1, 0, 0]);
    expect(dto.quality.since).toBe('2026-11-22T14:00:00.000Z');
  });

  it('M6: first-pass QA, by the developer model', () => {
    const { dto } = dtoOf();
    expect(dto.quality.firstPassQa).toMatchObject({ value: 0, previous: 1, delta: -1 });
    expect(dto.quality.firstPassByModel).toEqual([{ key: OPUS, value: 0, share: 1, count: 1 }]);
  });

  it('M7: queue time, outcomes, runner load by Monday-first local hour and peak', () => {
    const { dto } = dtoOf();
    expect(dto.capacity.queueMedianMinutes).toMatchObject({ value: 7.5, previous: 20 });
    expect(dto.capacity.outcomes).toEqual({ finished: 3, failed: 1, lost: 0, cancelled: 0 });
    const [busiest, second] = dto.capacity.runners;
    expect(busiest).toMatchObject({ key: 'r1', name: 'mac-mini', peak: 1 });
    // Monday 30 November 09:10–11:10 UTC: 50 minutes in hour 9, 60 in 10, 10 in 11 — one Monday in the week.
    expect(busiest?.busyMinutes[0]?.slice(9, 12)).toEqual([50, 60, 10]);
    // Wednesday 2 December 09:00–10:00 on the other runner.
    expect(second?.busyMinutes[2]?.[9]).toBe(60);
    expect(dto.capacity.peak).toBe(1);
  });

  it('averages the load over how often the hour occurs in the period', () => {
    const period = analyticsPeriodOf({ range: '30d', timezone: 'UTC', now: NOW });
    const facts = seededFacts();
    const dto = analyticsOf(deriveAnalytics({ facts, period, projects: [TC, GH], scopeProject: null }));
    // 30 days from 4 November: Mondays 9, 16, 23, 30 November — four of them.
    expect(dto.capacity.runners[0]?.busyMinutes[0]?.[10]).toBe(15);
  });

  it('a GitHub-tracker project: no delivery, spend and quality present', () => {
    const { dto } = dtoOf(seededFacts(), [GH], 'gh');
    expect(dto.delivery).toBeNull();
    expect(dto.kpis.leadTimeHours).toBeNull();
    expect(dto.kpis.rework.value).not.toBeNull();
    expect(dto.kpis.spend?.value).not.toBeNull();
    expect(dto.accessSources).toBe('subscription');
  });

  it('an empty project: zeros and nulls, never a failure', () => {
    const empty = seededFacts({
      jobs: [],
      pulls: [],
      verdicts: [],
      items: [],
      sprints: [],
      runnerNames: {},
      historyFrom: null,
    });
    const { dto } = dtoOf(empty, [TC], 'tc');
    expect(isAnalyticsDto(dto)).toBe(true);
    expect(dto.shortHistory).toBe(true);
    expect(dto.kpis.merged).toMatchObject({ value: 0, previous: null, delta: null });
    expect(dto.kpis.rework.value).toBeNull();
    expect(dto.kpis.leadTimeHours?.value).toBeNull();
    expect(dto.quality.since).toBeNull();
    expect(dto.capacity.runners).toEqual([]);
    expect(dto.cost?.costPerItem.value).toBeNull();
  });

  it('history under two weeks: numbers, but no previous and no delta', () => {
    const { dto } = dtoOf(seededFacts({ historyFrom: '2026-11-25T00:00:00.000Z' }));
    expect(dto.shortHistory).toBe(true);
    expect(dto.kpis.spend).toMatchObject({ value: 7.5, previous: null, delta: null });
    expect(dto.kpis.merged).toMatchObject({ value: 2, previous: null, delta: null });
  });

  it('history that does not cover the previous period is not compared either', () => {
    const period = analyticsPeriodOf({ range: '30d', timezone: 'UTC', now: NOW });
    const facts = seededFacts({ historyFrom: '2026-11-01T00:00:00.000Z' });
    const dto = analyticsOf(deriveAnalytics({ facts, period, projects: [TC, GH], scopeProject: null }));
    expect(dto.shortHistory).toBe(false);
    expect(dto.kpis.spend).toMatchObject({ value: 10.5, previous: null, delta: null });
  });
});

describe('memberViewOf', () => {
  it('carries no money and no runner name', () => {
    const member = memberViewOf(dtoOf().dto);
    expect(isAnalyticsDto(member)).toBe(true);
    expect(member.costVisible).toBe(false);
    expect(member.kpis.spend).toBeNull();
    expect(member.cost).toBeNull();
    expect(member.capacity.runners.every((runner) => runner.name === null)).toBe(true);
    const json = JSON.stringify(member);
    expect(json).not.toContain('mac-mini');
    expect(json).not.toContain('linux-box');
    expect(json).not.toMatch(/"(byModel|byProject|costPerItem|topItems|sharedUsd)"/);
  });
});

describe('analyticsRowsOf', () => {
  it('lists the merged PRs of the period, newest first, paged', () => {
    const { derived } = dtoOf();
    const first = analyticsRowsOf(derived, { metric: 'merged', bucket: null, offset: 0, limit: 1 });
    expect(isAnalyticsItemsDto(first)).toBe(true);
    expect(first.rows.map((row) => row.key)).toEqual(['#7']);
    expect(first.next).toBe('1');
    const second = analyticsRowsOf(derived, { metric: 'merged', bucket: null, offset: 1, limit: 1 });
    expect(second.rows.map((row) => row.key)).toEqual(['TC-12']);
    expect(second.next).toBeNull();
  });

  it("lists one bucket's items with their stages", () => {
    const { derived } = dtoOf();
    const rows = analyticsRowsOf(derived, { metric: 'lead-time', bucket: 4, offset: 0, limit: 50 });
    expect(rows.rows).toEqual([
      expect.objectContaining({
        kind: 'item',
        key: 'TC-12',
        prNumber: 31,
        stageHours: { wait: 21, build: 11, review: 19 },
        rounds: 1,
        firstQaApproved: false,
        cost: 5,
      }),
    ]);
    expect(analyticsRowsOf(derived, { metric: 'lead-time', bucket: 3, offset: 0, limit: 50 }).rows).toEqual(
      [],
    );
  });

  it('orders rework by rounds and cost by money', () => {
    const { derived } = dtoOf();
    const rework = analyticsRowsOf(derived, { metric: 'rework', bucket: null, offset: 0, limit: 50 });
    expect(rework.rows.map((row) => [row.key, row.rounds])).toEqual([
      ['TC-12', 1],
      ['#7', 0],
    ]);
    const cost = analyticsRowsOf(derived, { metric: 'cost', bucket: null, offset: 0, limit: 50 });
    expect(cost.rows.map((row) => row.cost)).toEqual([5, 0.5]);
    const firstPass = analyticsRowsOf(derived, {
      metric: 'first-pass-qa',
      bucket: null,
      offset: 0,
      limit: 50,
    });
    expect(firstPass.rows.map((row) => row.key)).toEqual(['TC-12']);
  });

  it("a member's rows carry no cost", () => {
    const { derived } = dtoOf();
    const rows = memberRowsOf(
      analyticsRowsOf(derived, { metric: 'merged', bucket: null, offset: 0, limit: 50 }),
    );
    expect(rows.costVisible).toBe(false);
    expect(rows.rows.every((row) => row.cost === null)).toBe(true);
  });
});

describe('familyOfRole', () => {
  it('groups the roles as the team graph does, the rest as other', () => {
    expect(['dev-heavy', 'qa', 'orchestrator', 'scribe', 'unknown'].map(familyOfRole)).toEqual([
      'build',
      'check',
      'plan',
      'other',
      'other',
    ]);
  });
});

// The console's specs (#783 S3/S4) read these: the seeded week as the owner, a member and the drill-down see it.
// A failure prints the actual body; `UPDATE_FIXTURES=1` rewrites them after a deliberate contract change.
describe('fixtures', () => {
  const fixtures = {
    'analytics.owner.json': () => dtoOf().dto,
    'analytics.member.json': () => memberViewOf(dtoOf().dto),
    'analytics.items.json': () =>
      analyticsRowsOf(dtoOf().derived, { metric: 'lead-time', bucket: null, offset: 0, limit: 50 }),
  } as const;

  it.each(Object.keys(fixtures) as (keyof typeof fixtures)[])('%s matches the model', (name) => {
    const path = new URL(`../../fixtures/${name}`, import.meta.url);
    const actual = JSON.parse(JSON.stringify(fixtures[name]())) as unknown;
    if (process.env['UPDATE_FIXTURES'] === '1') {
      writeFileSync(path, `${JSON.stringify(actual, null, 2)}\n`);
    }
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(actual);
  });
});
