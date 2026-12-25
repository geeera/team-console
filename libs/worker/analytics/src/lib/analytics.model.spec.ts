import { readFileSync, writeFileSync } from 'node:fs';
import { isAnalyticsDto, isAnalyticsItemsDto } from '@shared/contracts';
import type { AnalyticsFacts, AnalyticsJobRecord } from '@worker/db';
import {
  analyticsOf,
  analyticsRowsOf,
  deriveAnalytics,
  familyOfRole,
  hasLoadRunner,
  memberRowsOf,
  memberViewOf,
  type AnalyticsScopeProject,
} from './analytics.model';
import { analyticsPeriodOf } from './period';

const NOW = new Date('2026-12-03T12:00:00.000Z');
const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5';
/** Console runs (ULIDs): the one the run view shows today, and an older one. */
const RUN_LATEST = '01JR0000000000000000000002';
const RUN_OLDER = '01JR0000000000000000000001';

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

let jobSeq = 0;

function job(
  partial: Partial<AnalyticsJobRecord> & Pick<AnalyticsJobRecord, 'project' | 'kind' | 'role'>,
): AnalyticsJobRecord {
  jobSeq += 1;
  return {
    id: `01JB${String(jobSeq).padStart(22, '0')}`,
    state: 'finished',
    createdAt: '2026-12-01T09:00:00.000Z',
    startedAt: '2026-12-01T09:05:00.000Z',
    finishedAt: '2026-12-01T09:35:00.000Z',
    runnerId: null,
    cost: null,
    model: OPUS,
    prNumber: null,
    itemNumber: null,
    pr: partial.prNumber ?? null,
    headSha: null,
    runId: null,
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
        runId: RUN_LATEST,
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
        runId: RUN_OLDER,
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
        sprint: 5,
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
        sprint: 4,
      },
      // Done early in sprint 4, before the previous period: read only because sprint 4 is on the chart.
      {
        project: 'tc',
        number: 8,
        title: 'Early fix',
        kind: 'chore',
        tier: null,
        approvedAt: '2026-11-10T10:00:00.000Z',
        createdAt: '2026-11-10T09:00:00.000Z',
        startedAt: '2026-11-10T12:00:00.000Z',
        closedAt: '2026-11-12T10:00:00.000Z',
        prNumber: null,
        linkedAt: null,
        sprint: 4,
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
    concurrencyLimit: 3,
    latestRuns: { tc: RUN_LATEST, gh: '01JR0000000000000000000009' },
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

  it('sums the tied spend by stage, a later head of a PR as rework, and counts what reported no cost (#1562)', () => {
    const base = seededFacts();
    const review = (cost: number | null, headSha: string, hour: number): AnalyticsJobRecord =>
      job({
        project: 'tc',
        kind: 'review',
        role: 'qa',
        prNumber: 31,
        headSha,
        cost,
        createdAt: `2026-12-01T${String(hour)}:00:00.000Z`,
      });
    const jobs = [
      job({ project: 'tc', kind: 'task', role: 'dev', itemNumber: 12, cost: 4 }),
      review(1, 'a', 10),
      review(2, 'b', 11),
      review(null, 'b', 12),
      job({ project: 'tc', kind: 'chat', role: 'pm', cost: 3 }),
      // Never started: nothing was spent.
      job({ project: 'tc', kind: 'task', role: 'dev', itemNumber: 12, startedAt: null, state: 'cancelled' }),
    ];
    const { dto } = dtoOf({ ...base, jobs });
    expect(dto.cost?.byStage).toEqual([
      { key: 'dev', value: 4, share: 0.571, count: 1, missing: 0 },
      { key: 'rework', value: 2, share: 0.286, count: 2, missing: 1 },
      { key: 'qa', value: 1, share: 0.143, count: 1, missing: 0 },
    ]);
    expect(dto.cost).toMatchObject({ sharedUsd: 3, missingJobs: 1, partialPrs: 1 });
    expect(dto.cost?.topItems.map((row) => [row.key, row.cost, row.costMissing])).toEqual([['TC-12', 7, 1]]);
  });

  it('charges a design revision to its task, not to the shared spend', () => {
    const jobs = [
      job({ project: 'tc', kind: 'task', role: 'dev', itemNumber: 12, cost: 4 }),
      job({ project: 'tc', kind: 'design-revision', role: 'ui-designer', itemNumber: 12, cost: 2 }),
    ];
    const { dto } = dtoOf({ ...seededFacts(), jobs });
    expect(dto.cost?.sharedUsd).toBe(0);
    expect(dto.cost?.topItems.map((row) => [row.key, row.cost])).toEqual([['TC-12', 6]]);
  });

  it('names a task once at its cost over all its PRs, and an unreported cost as unknown', () => {
    const base = seededFacts();
    const [pull] = base.pulls.filter((candidate) => candidate.number === 31);
    if (pull === undefined) {
      throw new Error('The seed has PR 31');
    }
    const pulls = [
      pull,
      { ...pull, number: 32, mergedAt: '2026-12-01T18:00:00.000Z' },
      { ...pull, number: 33, itemNumber: null },
    ];
    const check = (prNumber: number, cost: number | null): AnalyticsJobRecord =>
      job({ project: 'tc', kind: 'review', role: 'qa', prNumber, cost });
    const jobs = [
      job({ project: 'tc', kind: 'task', role: 'dev', itemNumber: 12, cost: 4 }),
      check(31, 1),
      check(32, 2),
      check(33, null),
    ];
    const rows = dtoOf({ ...base, pulls, jobs }).dto.cost?.topItems;
    expect(rows?.map((row) => [row.key, row.cost, row.costMissing])).toEqual([
      ['TC-12', 7, 0],
      ['#33', null, 1],
    ]);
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

  it("M7: the peak's limit is the scope's entitled concurrency, unknown without one", () => {
    expect(dtoOf().dto.capacity.limit).toBe(3);
    expect(dtoOf(seededFacts({ concurrencyLimit: null })).dto.capacity.limit).toBeNull();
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

  it('carries the run that built a row, marked when the run view shows it today', () => {
    const { derived } = dtoOf();
    const merged = analyticsRowsOf(derived, { metric: 'merged', bucket: null, offset: 0, limit: 50 });
    // TC-12's developer job ran in the latest run; #7 has only a review from an older run.
    expect(merged.rows.map((row) => [row.key, row.run])).toEqual([
      ['#7', { id: RUN_OLDER, isLatest: false }],
      ['TC-12', { id: RUN_LATEST, isLatest: true }],
    ]);
    const lead = analyticsRowsOf(derived, { metric: 'lead-time', bucket: null, offset: 0, limit: 50 });
    expect(lead.rows.map((row) => row.run?.id ?? null)).toEqual([RUN_LATEST]);
    expect(dtoOf().dto.cost?.topItems[0]?.run).toEqual({ id: RUN_LATEST, isLatest: true });
  });

  it("jobs: the queue chart's jobs, longest wait first, with what they worked on", () => {
    const { derived } = dtoOf();
    const jobs = analyticsRowsOf(derived, { metric: 'jobs', bucket: null, offset: 0, limit: 50 });
    expect(isAnalyticsItemsDto(jobs)).toBe(true);
    expect(
      jobs.rows.map((row) => [row.kind, row.key, row.title, row.job?.role, row.job?.queueMinutes, row.cost]),
    ).toEqual([
      ['job', 'TC-12', 'Run schedule', 'qa', 30, 1],
      ['job', 'TC-12', 'Run schedule', 'dev', 10, 4],
      ['job', '#7', 'Fix rounding', 'reviewer', 5, 0.5],
      ['job', '', '', 'orchestrator', 0, 2],
    ]);
    expect(jobs.rows[2]?.job).toMatchObject({ state: 'failed', runMinutes: 1615 });
    expect(jobs.rows.every((row) => row.stageHours === null && row.rounds === null)).toBe(true);
    // Bucket 3 is Monday 30 November: only the developer's job was queued then.
    const monday = analyticsRowsOf(derived, { metric: 'jobs', bucket: 3, offset: 0, limit: 50 });
    expect(monday.rows.map((row) => row.job?.role)).toEqual(['dev']);
    expect(monday.rows.length).toBe(dtoOf().dto.capacity.queue[3]?.jobs);
  });

  it('jobs: one never started is not in the queue chart, so not in its rows', () => {
    const facts = seededFacts();
    const queued = job({ project: 'tc', kind: 'task', role: 'dev', state: 'queued', startedAt: null });
    const { derived } = dtoOf(seededFacts({ jobs: [...facts.jobs, queued] }));
    const rows = analyticsRowsOf(derived, { metric: 'jobs', bucket: null, offset: 0, limit: 50 }).rows;
    expect(rows.map((row) => row.job?.id)).not.toContain(queued.id);
  });

  it("a sprint's done items, whenever they were done", () => {
    const { derived, dto } = dtoOf();
    const sprint = analyticsRowsOf(derived, {
      metric: 'lead-time',
      bucket: null,
      sprint: 4,
      offset: 0,
      limit: 50,
    });
    expect(sprint.sprint).toBe(4);
    expect(sprint.rows.map((row) => row.key).sort()).toEqual(['TC-10', 'TC-8']);
    // The early item is outside the period: it moves no number of the period.
    expect(dto.kpis.leadTimeHours?.value).toBe(51);
  });

  it("a member's rows carry no cost, nor how many jobs reported none", () => {
    const base = seededFacts();
    const review = job({ project: 'tc', kind: 'review', role: 'qa', prNumber: 31, cost: null });
    const { derived } = dtoOf({ ...base, jobs: [...base.jobs, review] });
    const owners = analyticsRowsOf(derived, { metric: 'merged', bucket: null, offset: 0, limit: 50 });
    expect(owners.rows.some((row) => row.costMissing > 0)).toBe(true);
    const rows = memberRowsOf(
      analyticsRowsOf(derived, { metric: 'merged', bucket: null, offset: 0, limit: 50 }),
    );
    expect(rows.costVisible).toBe(false);
    expect(rows.rows.every((row) => row.cost === null && row.costMissing === 0)).toBe(true);
  });

  it("a member's job rows carry no cost and no runner", () => {
    const { derived } = dtoOf();
    const rows = memberRowsOf(
      analyticsRowsOf(derived, { metric: 'jobs', bucket: null, offset: 0, limit: 50 }),
    );
    expect(rows.rows.length).toBeGreaterThan(0);
    expect(rows.rows.every((row) => row.cost === null)).toBe(true);
    const json = JSON.stringify(rows);
    expect(json).not.toContain('mac-mini');
    expect(json).not.toContain('R1');
  });
});

describe('analyticsRowsOf (#1242)', () => {
  const all = { bucket: null, offset: 0, limit: 50 } as const;

  it('outcomes: the jobs «Чем закончились» counts for one outcome, newest end first', () => {
    const { derived, dto } = dtoOf();
    const finished = analyticsRowsOf(derived, { ...all, metric: 'outcomes', outcome: 'finished' });
    expect(isAnalyticsItemsDto(finished)).toBe(true);
    expect(finished.outcome).toBe('finished');
    expect(finished.rows).toHaveLength(dto.capacity.outcomes.finished);
    expect(finished.rows.map((row) => row.job?.role)).toEqual(['orchestrator', 'qa', 'dev']);
    const failed = analyticsRowsOf(derived, { ...all, metric: 'outcomes', outcome: 'failed' });
    expect(failed.rows.map((row) => [row.key, row.job?.state])).toEqual([['#7', 'failed']]);
    expect(analyticsRowsOf(derived, { ...all, metric: 'outcomes', outcome: 'lost' }).rows).toEqual([]);
  });

  it('outcomes: a job cancelled before it started is listed, its wait running until it ended', () => {
    const facts = seededFacts();
    const cancelled = job({
      project: 'tc',
      kind: 'task',
      role: 'dev',
      state: 'cancelled',
      createdAt: '2026-12-02T08:00:00.000Z',
      startedAt: null,
      finishedAt: '2026-12-02T08:45:00.000Z',
    });
    const { derived, dto } = dtoOf(seededFacts({ jobs: [...facts.jobs, cancelled] }));
    const rows = analyticsRowsOf(derived, { ...all, metric: 'outcomes', outcome: 'cancelled' }).rows;
    expect(rows.map((row) => row.job)).toEqual([
      { id: cancelled.id, role: 'dev', state: 'cancelled', queueMinutes: 45, runMinutes: null },
    ]);
    expect(dto.capacity.outcomes.cancelled).toBe(1);
  });

  it('load: the jobs behind one cell of a runner’s strip, by the same cuts as the strip', () => {
    const { derived } = dtoOf();
    expect(hasLoadRunner(derived, 'r1')).toBe(true);
    expect(hasLoadRunner(derived, 'r3')).toBe(false);
    // Monday 10:00 on r1 (mac-mini): the developer's run of TC-12, 09:10–11:10.
    const cell = analyticsRowsOf(derived, {
      ...all,
      metric: 'load',
      slot: { runner: 'r1', day: 0, hour: 10 },
    });
    expect(cell.slot).toEqual({ runner: 'r1', day: 0, hour: 10 });
    expect(cell.rows.map((row) => [row.key, row.job?.role])).toEqual([['TC-12', 'dev']]);
    // Wednesday 09:00 on r2: the orchestrator; the same hour on r1 is empty.
    const wednesday = { ...all, metric: 'load' as const };
    expect(
      analyticsRowsOf(derived, { ...wednesday, slot: { runner: 'r2', day: 2, hour: 9 } }).rows.map(
        (row) => row.job?.role,
      ),
    ).toEqual(['orchestrator']);
    expect(analyticsRowsOf(derived, { ...wednesday, slot: { runner: 'r1', day: 2, hour: 9 } }).rows).toEqual(
      [],
    );
    expect(analyticsRowsOf(derived, { ...wednesday, slot: { runner: 'r9', day: 0, hour: 10 } }).rows).toEqual(
      [],
    );
  });

  it("a sprint's rows say when the capped read left some of its done items out", () => {
    const sprintOf = (doneKinds: AnalyticsFacts['sprints'][number]['doneKinds']) => {
      const facts = seededFacts();
      const sprints = facts.sprints.map((sprint) =>
        sprint.number === 4 ? { ...sprint, doneKinds } : sprint,
      );
      const { derived } = dtoOf(seededFacts({ sprints }), [TC], 'tc');
      return analyticsRowsOf(derived, { ...all, metric: 'lead-time', sprint: 4 });
    };
    expect(sprintOf(['bug', 'chore']).truncated).toBe(false);
    expect(sprintOf(['bug', 'chore', 'chore', 'feature']).truncated).toBe(true);
    const { derived } = dtoOf();
    expect(analyticsRowsOf(derived, { ...all, metric: 'merged' }).truncated).toBe(false);
  });

  it("a member's PR and job rows keep the model: who built is no money", () => {
    const { derived } = dtoOf();
    const prs = memberRowsOf(analyticsRowsOf(derived, { ...all, metric: 'merged' }));
    const jobs = memberRowsOf(analyticsRowsOf(derived, { ...all, metric: 'jobs' }));
    expect(prs.rows.some((row) => row.model !== null)).toBe(true);
    expect(jobs.rows.map((row) => row.model)).toEqual(
      analyticsRowsOf(derived, { ...all, metric: 'jobs' }).rows.map((row) => row.model),
    );
    expect(jobs.rows.some((row) => row.model === OPUS)).toBe(true);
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
  // The ids must not move when a spec is added above.
  beforeEach(() => {
    jobSeq = 0;
  });

  const fixtures = {
    'analytics.owner.json': () => dtoOf().dto,
    'analytics.member.json': () => memberViewOf(dtoOf().dto),
    'analytics.items.json': () =>
      analyticsRowsOf(dtoOf().derived, { metric: 'lead-time', bucket: null, offset: 0, limit: 50 }),
    'analytics.jobs.json': () =>
      analyticsRowsOf(dtoOf().derived, { metric: 'jobs', bucket: null, offset: 0, limit: 50 }),
    'analytics.outcomes.json': () =>
      analyticsRowsOf(dtoOf().derived, {
        metric: 'outcomes',
        outcome: 'finished',
        bucket: null,
        offset: 0,
        limit: 50,
      }),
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
