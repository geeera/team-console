import type {
  AnalyticsDto,
  AnalyticsKpiDto,
  AnalyticsProjectDto,
  AnalyticsRowDto,
  AnalyticsRunnerLoadDto,
} from '@shared/contracts';

/**
 * A realistic `GET /api/v1/analytics` answer for specs and stories (#783 S3): an owner's account over 30 days, five
 * six-day buckets, two projects (one on the console tracker, one on GitHub's). The variants are the states of the
 * UX spec. `analytics.fixture.spec.ts` keeps every one of them inside the contract's guard.
 */
export type AnalyticsFixtureVariant =
  | 'owner'
  | 'member'
  | 'project'
  | 'github-project'
  | 'short-history'
  | 'empty'
  | 'ninety-days'
  | 'partial-cost'
  | 'unknown-cost'
  | 'shared-only';

const DAY_MS = 86_400_000;
const END = Date.parse('2026-12-03T00:00:00.000Z');

const CONSOLE_PROJECT: AnalyticsProjectDto = {
  slug: 'team-console',
  name: 'Team Console',
  tracker: 'console',
  accessSource: 'api_key',
};
const GITHUB_PROJECT: AnalyticsProjectDto = {
  slug: 'ledger',
  name: 'Ledger',
  tracker: 'github',
  accessSource: 'subscription',
};

/** A busy week: work hours on weekdays, a quiet weekend; `scale` of the busiest hour, in minutes. */
function weekOf(scale: number): number[][] {
  return Array.from({ length: 7 }, (_, day) =>
    Array.from({ length: 24 }, (_, hour) => {
      const isWork = day < 5 && hour >= 9 && hour < 19;
      const minutes = isWork ? scale * (0.5 + ((day + hour) % 4) / 6) : hour % 6 === 0 ? scale / 8 : 0;
      return Math.round(Math.min(60, minutes) * 10) / 10;
    }),
  );
}

const RUNNERS: readonly AnalyticsRunnerLoadDto[] = [
  { key: 'r1', name: 'mac-mini', busyMinutes: weekOf(52), peak: 3 },
  { key: 'r2', name: 'build-box', busyMinutes: weekOf(30), peak: 2 },
];

function row(
  key: string,
  title: string,
  cost: number,
  partial: Partial<AnalyticsRowDto> = {},
): AnalyticsRowDto {
  const itemNumber = key.startsWith('TC-') ? Number(key.slice(3)) : null;
  return {
    project: CONSOLE_PROJECT.slug,
    kind: itemNumber === null ? 'pr' : 'item',
    key,
    itemNumber,
    prNumber: itemNumber === null ? Number(key.slice(1)) : 1300 + (itemNumber % 100),
    title,
    itemKind: itemNumber === null ? null : 'feature',
    tier: itemNumber === null ? null : 'standard',
    model: 'claude-sonnet-5',
    rounds: 1,
    firstQaApproved: true,
    cost,
    costMissing: 0,
    stageHours: itemNumber === null ? null : { wait: 6, build: 14, review: 9 },
    mergedAt: '2026-12-02T15:00:00.000Z',
    run: { id: ANALYTICS_LATEST_RUN, isLatest: true },
    job: null,
    ...partial,
  };
}

/** A job of the queue's drill-down (#1228): a QA review that waited 12 minutes. */
export function analyticsJobRow(partial: Partial<AnalyticsRowDto> = {}): AnalyticsRowDto {
  return {
    ...row('TC-1092', 'Перенести копи в каталог', 1.84),
    kind: 'job',
    rounds: null,
    firstQaApproved: null,
    stageHours: null,
    job: {
      id: '01JB0000000000000000000001',
      role: 'qa',
      state: 'finished',
      queueMinutes: 12,
      runMinutes: 31,
    },
    ...partial,
  };
}

/** The project's run its run view shows today. */
export const ANALYTICS_LATEST_RUN = '01JR0000000000000000000002';

/** The five dearest merged PRs of the period. */
export const ANALYTICS_TOP_ROWS: readonly AnalyticsRowDto[] = [
  row('TC-1092', 'Перенести копи в каталог', 26.36, { rounds: 2, firstQaApproved: false }),
  row('TC-1077', 'Фильтр доски по исполнителю', 21.02),
  row('#455', 'Обновить wrangler', 12.45, {
    model: 'claude-opus-5-5',
    run: { id: '01JR0000000000000000000001', isLatest: false },
  }),
  row('TC-1101', 'Пустая карточка после архивации', 4.51, { itemKind: 'bug' }),
  row('TC-1099', 'Ошибка 412 при быстром сохранении', 3.99, { itemKind: 'bug' }),
];

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function bucketsOf(count: number, days: number): AnalyticsDto['buckets'] {
  return Array.from({ length: count }, (_, i) => ({
    from: iso(END - (count - i) * days * DAY_MS),
    to: iso(END - (count - i - 1) * days * DAY_MS),
  }));
}

function kpi(
  value: number | null,
  previous: number | null,
  spark: readonly (number | null)[],
): AnalyticsKpiDto {
  return {
    value,
    previous,
    delta: value === null || previous === null ? null : value - previous,
    spark,
  };
}

/** A spark of `count` points that walks from `from` towards `to` with a little wobble, as real weeks do. */
function walk(count: number, from: number, to: number): number[] {
  return Array.from({ length: count }, (_, i) => {
    const t = count === 1 ? 1 : i / (count - 1);
    const wobble = i % 2 === 0 ? 0.08 : -0.06;
    return Math.round((from + (to - from) * t) * (1 + wobble) * 100) / 100;
  });
}

function base(count: number, days: number): AnalyticsDto {
  const buckets = bucketsOf(count, days);
  const first = buckets[0]?.from ?? iso(END);
  return {
    generatedAt: '2026-12-03T12:11:00.000Z',
    range: days === 1 ? '7d' : count > 10 ? '90d' : '30d',
    timezone: 'Europe/Moscow',
    scope: { project: null },
    period: {
      from: first,
      to: iso(END),
      previousFrom: iso(Date.parse(first) - count * days * DAY_MS),
      bucketDays: days,
      sprint: null,
    },
    buckets,
    projects: [CONSOLE_PROJECT, GITHUB_PROJECT],
    accessSources: 'mixed',
    historyFrom: '2026-06-01T09:00:00.000Z',
    shortHistory: false,
    costVisible: true,
    kpis: {
      spend: kpi(412.4, 468.9, walk(count, 92, 74)),
      merged: kpi(38, 35, walk(count, 6, 9)),
      leadTimeHours: kpi(43.2, 52.8, walk(count, 55, 40)),
      rework: kpi(0.21, 0.18, walk(count, 0.16, 0.22)),
    },
    delivery: {
      leadTime: Array.from({ length: count }, (_, i) => ({
        waitHours: 10 + (i % 3) * 3,
        buildHours: 14 + (i % 2) * 4,
        reviewHours: 22 - i,
        items: 5 + (i % 4),
      })),
      medianHours: 43.2,
      p85Hours: 71.5,
      sprints: [
        sprint(3, '2026-10-27', '2026-11-09', false, 11, 2),
        sprint(4, '2026-11-10', '2026-11-23', false, 14, 3),
        sprint(5, '2026-11-24', null, true, 9, 0),
      ],
    },
    cost: {
      byFamily: Array.from({ length: count }, (_, i) => ({
        build: 48 - i,
        check: 22,
        plan: 9,
        other: 4 + i,
      })),
      families: [
        { key: 'build', value: 230.1, share: 0.56, count: 64 },
        { key: 'check', value: 110.2, share: 0.27, count: 91 },
        { key: 'plan', value: 45.3, share: 0.11, count: 40 },
        { key: 'other', value: 26.8, share: 0.06, count: 12 },
      ],
      byModel: [
        { key: 'claude-opus-5-5', value: 251.6, share: 0.61, count: 70 },
        { key: 'claude-sonnet-5', value: 111.3, share: 0.27, count: 101 },
        { key: 'claude-fable-5-1', value: 49.5, share: 0.12, count: 36 },
      ],
      byProject: [
        { key: 'team-console', value: 318.2, share: 0.77, count: 160 },
        { key: 'ledger', value: 94.2, share: 0.23, count: 47 },
      ],
      byStage: [
        { key: 'dev', value: 175.3, share: 0.46, count: 58, missing: 0 },
        { key: 'rework', value: 80, share: 0.21, count: 31, missing: 0 },
        { key: 'review', value: 49.5, share: 0.13, count: 40, missing: 0 },
        { key: 'qa', value: 41.9, share: 0.11, count: 44, missing: 0 },
        { key: 'security', value: 26.7, share: 0.07, count: 19, missing: 0 },
        { key: 'other', value: 7.6, share: 0.02, count: 5, missing: 0 },
      ],
      missingJobs: 0,
      partialPrs: 0,
      sharedUsd: 31.4,
      costPerItem: kpi(9.4, 10.1, walk(count, 10, 9)),
      topItems: ANALYTICS_TOP_ROWS,
    },
    quality: {
      since: '2026-08-14T10:00:00.000Z',
      rework: Array.from({ length: count }, (_, i) => ({
        rate: [0.18, 0.25, 0.14, 0.22, 0.2][i % 5] ?? 0.2,
        prs: 7 + i,
      })),
      reworkByRole: { qa: 0.12, reviewer: 0.09, security: 0.02 },
      firstPassQa: kpi(0.74, 0.69, walk(count, 0.68, 0.75)),
      firstPassByModel: [
        { key: 'claude-opus-5-5', value: 0.81, share: 0.58, count: 22 },
        { key: 'claude-sonnet-5', value: 0.66, share: 0.42, count: 16 },
      ],
      rounds: [30, 6, 2, 1],
    },
    capacity: {
      queue: Array.from({ length: count }, () => ({ medianMinutes: 3, p90Minutes: 14, jobs: 40 })),
      queueMedianMinutes: kpi(3, 4, walk(count, 4, 3)),
      queueP90Minutes: 14,
      outcomes: { finished: 196, failed: 7, lost: 2, cancelled: 3 },
      runners: RUNNERS,
      peak: 4,
      limit: 5,
    },
  };
}

function sprint(
  number: number,
  from: string,
  to: string | null,
  isCurrent: boolean,
  done: number,
  carried: number,
): NonNullable<AnalyticsDto['delivery']>['sprints'][number] {
  return {
    project: CONSOLE_PROJECT.slug,
    number,
    title: `Sprint ${String(number)}`,
    from: `${from}T09:00:00.000Z`,
    to: to === null ? null : `${to}T18:00:00.000Z`,
    isCurrent,
    done,
    carried,
    byKind: { feature: Math.ceil(done / 2), bug: Math.floor(done / 4), chore: 1, finding: 0, other: 0 },
  };
}

function zeroKpi(count: number): AnalyticsKpiDto {
  return kpi(
    0,
    null,
    Array.from({ length: count }, () => null),
  );
}

function empty(dto: AnalyticsDto): AnalyticsDto {
  const count = dto.buckets.length;
  return {
    ...dto,
    historyFrom: null,
    shortHistory: true,
    kpis: {
      spend: zeroKpi(count),
      merged: zeroKpi(count),
      leadTimeHours: zeroKpi(count),
      rework: zeroKpi(count),
    },
  };
}

export function analyticsFixture(variant: AnalyticsFixtureVariant = 'owner'): AnalyticsDto {
  switch (variant) {
    case 'owner':
      return base(5, 6);
    case 'ninety-days':
      return base(15, 6);
    case 'member': {
      const dto = base(5, 6);
      // As the Worker's member view: no money, no runner names.
      return {
        ...dto,
        costVisible: false,
        kpis: { ...dto.kpis, spend: null },
        cost: null,
        capacity: {
          ...dto.capacity,
          runners: dto.capacity.runners.map((runner) => ({ ...runner, name: null })),
        },
      };
    }
    case 'project': {
      const dto = base(5, 6);
      return {
        ...dto,
        scope: { project: CONSOLE_PROJECT.slug },
        projects: [CONSOLE_PROJECT],
        accessSources: 'api_key',
      };
    }
    case 'github-project': {
      const dto = base(5, 6);
      return {
        ...dto,
        scope: { project: GITHUB_PROJECT.slug },
        projects: [GITHUB_PROJECT],
        accessSources: 'subscription',
        kpis: { ...dto.kpis, leadTimeHours: null },
        delivery: null,
      };
    }
    case 'short-history': {
      const dto = base(5, 6);
      return {
        ...dto,
        historyFrom: '2026-11-24T09:00:00.000Z',
        shortHistory: true,
        kpis: {
          ...dto.kpis,
          spend: kpi(96.3, null, [null, null, null, 41.2, 55.1]),
          merged: kpi(7, null, [null, null, null, 3, 4]),
        },
      };
    }
    case 'partial-cost': {
      const dto = base(5, 6);
      const [first, second, third, ...rest] = ANALYTICS_TOP_ROWS;
      return {
        ...dto,
        cost: dto.cost && {
          ...dto.cost,
          byStage: dto.cost.byStage.map((stage) =>
            stage.key === 'security' ? { ...stage, value: 0, share: 0, count: 3, missing: 3 } : stage,
          ),
          missingJobs: 6,
          partialPrs: 2,
          topItems: [first, second, third, ...rest].flatMap((top, index) =>
            top === undefined
              ? []
              : [
                  {
                    ...top,
                    ...(index === 1 ? { costMissing: 2 } : index === 4 ? { cost: null, costMissing: 1 } : {}),
                  },
                ],
          ),
        },
      };
    }
    case 'unknown-cost': {
      const dto = base(5, 6);
      return {
        ...dto,
        kpis: { ...dto.kpis, spend: zeroKpi(dto.buckets.length) },
        cost: dto.cost && {
          ...dto.cost,
          families: [],
          byFamily: dto.cost.byFamily.map(() => ({ build: 0, check: 0, plan: 0, other: 0 })),
          byStage: [{ key: 'dev', value: 0, share: 0, count: 4, missing: 4 }],
          byModel: [],
          byProject: [],
          costPerItem: { ...zeroKpi(dto.buckets.length), value: null },
          missingJobs: 4,
          partialPrs: 0,
          sharedUsd: 0,
          topItems: [],
        },
      };
    }
    case 'shared-only': {
      const dto = base(5, 6);
      return { ...dto, cost: dto.cost && { ...dto.cost, byStage: [], topItems: [] } };
    }
    case 'empty':
      return empty(base(5, 6));
  }
}
