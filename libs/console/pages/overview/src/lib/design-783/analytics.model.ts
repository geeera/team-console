// Pure aggregation for the #783 prototype: what the read model would answer for a scope and a range. Kept apart from
// the component so the numbers can be checked on their own; the production slice replaces it with the API's DTO.

import {
  CURRENT_SPRINT,
  CURRENT_SPRINT_START,
  FAMILIES,
  ITEMS,
  MODEL_KEYS,
  PROJECTS,
  QUEUE,
  SPEND,
  SPRINT_DAYS,
  VERDICTS_START,
  type Family,
  type GateRole,
  type ItemMock,
  type ModelKey,
} from './analytics.mock';

export type RangeKey = '7d' | '30d' | '90d' | 'sprint';

export interface Bucket {
  readonly from: number;
  readonly to: number;
}

export interface StageBar {
  readonly bucket: Bucket;
  readonly waitD: number;
  readonly buildD: number;
  readonly reviewD: number;
  readonly items: readonly ItemMock[];
}

export interface SprintBar {
  readonly sprint: number;
  readonly from: number;
  readonly to: number;
  readonly done: number;
  readonly carried: number;
  readonly isCurrent: boolean;
  readonly items: readonly ItemMock[];
}

export interface SpendBar {
  readonly bucket: Bucket;
  readonly byFamily: Readonly<Record<Family, number>>;
  readonly total: number;
}

export interface RankRow {
  readonly key: string;
  readonly value: number;
  readonly share: number;
  readonly jobs: number;
}

export interface RatePoint {
  readonly bucket: Bucket;
  readonly rate: number | null;
  readonly prs: number;
}

export interface QueuePoint {
  readonly bucket: Bucket;
  readonly median: number;
  readonly p90: number;
}

export interface Kpi {
  readonly value: number;
  readonly previous: number;
  readonly spark: readonly number[];
}

export interface AnalyticsView {
  readonly range: RangeKey;
  readonly days: number;
  readonly start: number;
  readonly buckets: readonly Bucket[];
  readonly bucketIsWeek: boolean;
  readonly spend: Kpi;
  readonly merged: Kpi;
  readonly leadMedianD: Kpi;
  readonly rework: Kpi;
  readonly stages: readonly StageBar[];
  readonly leadP85D: number;
  readonly sprints: readonly SprintBar[];
  readonly spendBars: readonly SpendBar[];
  readonly byModel: readonly RankRow[];
  readonly byProject: readonly RankRow[];
  readonly byFamily: readonly RankRow[];
  readonly costPerItem: Kpi;
  readonly topItems: readonly ItemMock[];
  readonly reworkPoints: readonly RatePoint[];
  readonly reworkByRole: Readonly<Record<GateRole, number>>;
  readonly firstPassQa: Kpi;
  readonly firstPassByModel: readonly RankRow[];
  readonly roundsDistribution: readonly number[];
  readonly queuePoints: readonly QueuePoint[];
  readonly queueMedian: Kpi;
  readonly queueP90: number;
  readonly outcomes: Readonly<Record<'finished' | 'failed' | 'lost' | 'cancelled', number>>;
  readonly items: readonly ItemMock[];
  readonly prs: readonly ItemMock[];
}

export const RANGE_DAYS: Readonly<Record<Exclude<RangeKey, 'sprint'>, number>> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

export function weekdayOf(day: number): number {
  return (((day + 3) % 7) + 7) % 7;
}

function daysOf(range: RangeKey): number {
  return range === 'sprint' ? -CURRENT_SPRINT_START + 1 : RANGE_DAYS[range];
}

/** Equal buckets ending today: days for 7 days and a sprint, six-day spans for 30 and 90 days (no partial weeks). */
function bucketsOf(start: number, end: number, span: number): Bucket[] {
  const buckets: Bucket[] = [];
  for (let to = end; to >= start; to -= span) {
    buckets.unshift({ from: Math.max(start, to - span + 1), to });
  }
  return buckets;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] ?? 0;
  return sorted.length % 2 === 0 ? ((sorted[mid - 1] ?? hi) + hi) / 2 : hi;
}

function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
}

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);
const inside = (day: number, b: Bucket): boolean => day >= b.from && day <= b.to;
const leadHours = (i: ItemMock): number => i.waitH + i.buildH + i.reviewH;

function reworkRate(prs: readonly ItemMock[]): number | null {
  const judged = prs.filter((p) => p.mergedDay >= VERDICTS_START);
  return judged.length === 0 ? null : judged.filter((p) => p.rounds > 0).length / judged.length;
}

/** `scope` is a project slug, or null for every project of the account. `historyFrom` cuts the data (short history). */
export function analyticsOf(scope: string | null, range: RangeKey, historyFrom = -179): AnalyticsView {
  const days = daysOf(range);
  const start = range === 'sprint' ? CURRENT_SPRINT_START : -(days - 1);
  const prevStart = start - days;
  const byWeek = range === '30d' || range === '90d';
  const buckets = bucketsOf(start, 0, byWeek ? 6 : 1);
  const inScope = (slug: string): boolean => scope === null || slug === scope;
  const onTracker = (slug: string): boolean => PROJECTS.find((p) => p.slug === slug)?.tracker === 'console';

  const visible = (day: number): boolean => day >= historyFrom;
  const prs = ITEMS.filter((i) => inScope(i.project) && visible(i.mergedDay));
  const items = prs.filter((i) => onTracker(i.project));
  const cur = (day: number): boolean => day >= start && day <= 0;
  const prev = (day: number): boolean => day >= prevStart && day < start;

  const spendRows = SPEND.filter((s) => inScope(s.project) && visible(s.day));
  const spendOf = (pred: (day: number) => boolean): number =>
    sum(spendRows.filter((s) => pred(s.day)).map((s) => s.usd));

  const spendBars: SpendBar[] = buckets.map((bucket) => {
    const rows = spendRows.filter((s) => inside(s.day, bucket));
    const byFamily = Object.fromEntries(
      FAMILIES.map((f) => [f, sum(rows.filter((r) => r.family === f).map((r) => r.usd))]),
    ) as Record<Family, number>;
    return { bucket, byFamily, total: sum(Object.values(byFamily)) };
  });

  const curSpendRows = spendRows.filter((s) => cur(s.day));
  const curSpend = sum(curSpendRows.map((r) => r.usd));
  const rankOf = (keys: readonly string[], keyOf: (r: (typeof SPEND)[number]) => string): RankRow[] =>
    keys
      .map((key) => {
        const rows = curSpendRows.filter((r) => keyOf(r) === key);
        const value = sum(rows.map((r) => r.usd));
        return {
          key,
          value,
          share: curSpend === 0 ? 0 : value / curSpend,
          jobs: sum(rows.map((r) => r.jobs)),
        };
      })
      .filter((r) => r.value > 0)
      .sort((a, b) => b.value - a.value);

  const curItems = items.filter((i) => cur(i.mergedDay));
  const prevItems = items.filter((i) => prev(i.mergedDay));
  const curPrs = prs.filter((i) => cur(i.mergedDay));
  const prevPrs = prs.filter((i) => prev(i.mergedDay));

  const stages: StageBar[] = buckets.map((bucket) => {
    const bucketItems = items.filter((i) => inside(i.mergedDay, bucket));
    const avg = (pick: (i: ItemMock) => number): number =>
      bucketItems.length === 0 ? 0 : sum(bucketItems.map(pick)) / bucketItems.length / 24;
    return {
      bucket,
      waitD: avg((i) => i.waitH),
      buildD: avg((i) => i.buildH),
      reviewD: avg((i) => i.reviewH),
      items: bucketItems,
    };
  });

  const sprints: SprintBar[] = [];
  const firstSprint = Math.min(
    CURRENT_SPRINT - 3,
    CURRENT_SPRINT - Math.ceil((CURRENT_SPRINT_START - start) / SPRINT_DAYS),
  );
  for (let n = firstSprint; n <= CURRENT_SPRINT; n += 1) {
    const from = CURRENT_SPRINT_START - SPRINT_DAYS * (CURRENT_SPRINT - n);
    const to = Math.min(0, from + SPRINT_DAYS - 1);
    if (to < historyFrom) continue;
    const sprintItems = items.filter((i) => i.mergedDay >= from && i.mergedDay <= to);
    const done = sprintItems.length;
    sprints.push({
      sprint: n,
      from,
      to,
      done,
      carried: n === CURRENT_SPRINT ? 0 : Math.round(done * (0.08 + ((n * 7) % 5) * 0.03)),
      isCurrent: n === CURRENT_SPRINT,
      items: sprintItems,
    });
  }

  const sparkOf = (valueOf: (b: Bucket) => number): number[] => buckets.map(valueOf);

  const reworkPoints: RatePoint[] = buckets.map((bucket) => {
    const bucketPrs = prs.filter((p) => inside(p.mergedDay, bucket));
    return { bucket, rate: reworkRate(bucketPrs), prs: bucketPrs.length };
  });
  const judgedCur = curPrs.filter((p) => p.mergedDay >= VERDICTS_START);
  const roleRate = (role: GateRole): number =>
    judgedCur.length === 0
      ? 0
      : judgedCur.filter((p) => p.changesBy.includes(role)).length / judgedCur.length;
  const fpq = (list: readonly ItemMock[]): number =>
    list.length === 0 ? 0 : list.filter((p) => p.firstQaApproved).length / list.length;

  const firstPassByModel: RankRow[] = (['haiku', 'sonnet', 'opus'] as const)
    .map((model) => {
      const list = judgedCur.filter((p) => p.devModel === model);
      return { key: model, value: fpq(list), share: 0, jobs: list.length };
    })
    .filter((r) => r.jobs > 0);

  const queueRows = QUEUE.filter((q) => inScope(q.project) && visible(q.day));
  const queuePoints: QueuePoint[] = buckets.map((bucket) => {
    const rows = queueRows.filter((q) => inside(q.day, bucket));
    return {
      bucket,
      median: median(rows.map((r) => r.medianMin)),
      p90: quantile(
        rows.map((r) => r.p90Min),
        0.9,
      ),
    };
  });
  const curQueue = queueRows.filter((q) => cur(q.day));
  const prevQueue = queueRows.filter((q) => prev(q.day));

  const costPerItemOf = (list: readonly ItemMock[]): number => median(list.map((i) => i.costUsd));

  return {
    range,
    days,
    start,
    buckets,
    bucketIsWeek: byWeek,
    spend: { value: curSpend, previous: spendOf(prev), spark: spendBars.map((b) => b.total) },
    merged: {
      value: curPrs.length,
      previous: prevPrs.length,
      spark: sparkOf((b) => prs.filter((p) => inside(p.mergedDay, b)).length),
    },
    leadMedianD: {
      value: median(curItems.map(leadHours)) / 24,
      previous: median(prevItems.map(leadHours)) / 24,
      spark: sparkOf((b) => median(items.filter((i) => inside(i.mergedDay, b)).map(leadHours)) / 24),
    },
    rework: {
      value: reworkRate(curPrs) ?? 0,
      previous: reworkRate(prevPrs) ?? 0,
      spark: reworkPoints.map((p) => p.rate ?? 0),
    },
    stages,
    leadP85D: quantile(curItems.map(leadHours), 0.85) / 24,
    sprints,
    spendBars,
    byModel: rankOf(MODEL_KEYS, (r) => r.model),
    byProject: rankOf(
      PROJECTS.map((p) => p.slug),
      (r) => r.project,
    ),
    byFamily: rankOf(FAMILIES, (r) => r.family),
    // Per merged PR: on a console-tracker project that is the item's PR; a GitHub-tracker project has PRs only.
    costPerItem: {
      value: costPerItemOf(curPrs),
      previous: costPerItemOf(prevPrs),
      spark: sparkOf((b) => costPerItemOf(prs.filter((i) => inside(i.mergedDay, b)))),
    },
    topItems: [...curPrs].sort((a, b) => b.costUsd - a.costUsd).slice(0, 5),
    reworkPoints,
    reworkByRole: { qa: roleRate('qa'), reviewer: roleRate('reviewer'), security: roleRate('security') },
    firstPassQa: {
      value: fpq(judgedCur),
      previous: fpq(prevPrs.filter((p) => p.mergedDay >= VERDICTS_START)),
      spark: sparkOf((b) => fpq(prs.filter((p) => inside(p.mergedDay, b)))),
    },
    firstPassByModel,
    roundsDistribution: [0, 1, 2, 3].map(
      (r) => judgedCur.filter((p) => (r === 3 ? p.rounds >= 3 : p.rounds === r)).length,
    ),
    queuePoints,
    queueMedian: {
      value: median(curQueue.map((q) => q.medianMin)),
      previous: median(prevQueue.map((q) => q.medianMin)),
      spark: queuePoints.map((p) => p.median),
    },
    queueP90: quantile(
      curQueue.map((q) => q.p90Min),
      0.9,
    ),
    outcomes: {
      finished: sum(curQueue.map((q) => q.finished)),
      failed: sum(curQueue.map((q) => q.failed)),
      lost: sum(curQueue.map((q) => q.lost)),
      cancelled: sum(curQueue.map((q) => q.cancelled)),
    },
    items: curItems,
    prs: curPrs,
  };
}

export type { ModelKey };
