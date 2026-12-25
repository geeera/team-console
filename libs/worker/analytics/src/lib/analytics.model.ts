import {
  ANALYTICS_FAMILIES,
  ANALYTICS_GATE_ROLES,
  ANALYTICS_OUTCOMES,
  ANALYTICS_ROUNDS_BUCKETS,
  ANALYTICS_SHORT_HISTORY_DAYS,
  ANALYTICS_TOP_ITEMS,
  COST_STAGES,
  type AnalyticsCapacityDto,
  type AnalyticsCostDto,
  type AnalyticsDeliveryDto,
  type AnalyticsDto,
  type AnalyticsFamily,
  type AnalyticsGateRole,
  type AnalyticsItemsDto,
  type AnalyticsKpiDto,
  type AnalyticsLoadSlotDto,
  type AnalyticsMetric,
  type AnalyticsOutcome,
  type AnalyticsProjectDto,
  type AnalyticsQualityDto,
  type AnalyticsRankDto,
  type AnalyticsRowDto,
  type AnalyticsRunRefDto,
  type AnalyticsSprintDto,
  type AnalyticsStageHoursDto,
  type AnalyticsStageSpendDto,
  type ItemKind,
  type ItemTier,
} from '@shared/contracts';
import type { AnalyticsFacts, AnalyticsJobRecord } from '@worker/db';
import { bucketIndexOf, type AnalyticsPeriod } from './period';
import { costStagesOf } from './cost-stages';
import { median, quantile, round, roundOrNull, sum } from './stats';
import { DAY_MS, HOUR_MS, MINUTE_MS, QUARTER_MS, ZoneClock } from './zone';

/** A project of the scope as the route resolved it; `keyPrefix` names its items (`TC-12`). */
export interface AnalyticsScopeProject extends AnalyticsProjectDto {
  readonly keyPrefix: string | null;
}

export interface AnalyticsInputs {
  readonly facts: AnalyticsFacts;
  readonly period: AnalyticsPeriod;
  readonly projects: readonly AnalyticsScopeProject[];
  /** The `project` of the query, `null` for every project the caller sees. */
  readonly scopeProject: string | null;
}

/** The team graph's families (#781): who builds, who checks, who plans; the rest is «другое». */
const FAMILY_OF_ROLE: Readonly<Record<string, AnalyticsFamily>> = {
  dev: 'build',
  'dev-light': 'build',
  'dev-heavy': 'build',
  devops: 'build',
  qa: 'check',
  reviewer: 'check',
  security: 'check',
  pm: 'plan',
  architect: 'plan',
  orchestrator: 'plan',
  analyst: 'plan',
  'ux-designer': 'plan',
  'ui-designer': 'plan',
};

export const familyOfRole = (role: string): AnalyticsFamily => FAMILY_OF_ROLE[role] ?? 'other';

const DEV_ROLES: ReadonlySet<string> = new Set(['dev', 'dev-light', 'dev-heavy']);
const isGateRole = (role: string): role is AnalyticsGateRole =>
  (ANALYTICS_GATE_ROLES as readonly string[]).includes(role);
const isOutcome = (state: string): state is AnalyticsOutcome =>
  (ANALYTICS_OUTCOMES as readonly string[]).includes(state);

interface PrFact {
  readonly project: string;
  readonly number: number;
  readonly key: string;
  readonly title: string;
  readonly mergedAt: number;
  readonly itemNumber: number | null;
  readonly itemKind: ItemKind | null;
  readonly itemTier: ItemTier | null;
  /** `changes-requested` rounds (distinct heads); `null` without any verdict. */
  readonly rounds: number | null;
  readonly changesBy: ReadonlySet<AnalyticsGateRole>;
  readonly firstQaApproved: boolean | null;
  readonly cost: number;
  readonly costMissing: number;
  readonly model: string | null;
  /** The run of the item's developer job, else of the PR's latest review. */
  readonly runId: string | null;
}

interface ItemFact {
  readonly project: string;
  readonly number: number;
  readonly key: string;
  readonly title: string;
  readonly kind: ItemKind;
  readonly tier: ItemTier | null;
  readonly doneAt: number;
  readonly stages: AnalyticsStageHoursDto;
  readonly pr: PrFact | null;
  readonly cost: number;
  readonly costMissing: number;
  readonly model: string | null;
  readonly runId: string | null;
  readonly sprint: number | null;
}

/** What both reads are computed from: the facts joined once. */
export interface AnalyticsDerived {
  readonly inputs: AnalyticsInputs;
  readonly prs: readonly PrFact[];
  readonly items: readonly ItemFact[];
  readonly isTied: (job: AnalyticsJobRecord) => boolean;
  /** An item's cost over all its merged PRs. */
  readonly itemCostOf: (project: string, number: number) => { cost: number; costMissing: number };
  /** `TC-12` with the project's key prefix and an item, else `#<pr>`; empty with neither. */
  readonly keyOf: (project: string, item: number | null, pr: number | null) => string;
  readonly itemOf: (project: string, number: number) => ItemFact | undefined;
  readonly prOf: (project: string, number: number) => PrFact | undefined;
}

/**
 * A job with its times in minutes: how long it waited (until it started, or, never started, until it ended or the
 * read) and how long it ran. «Время в очереди» counts only the started ones, bucketed by when they were queued.
 */
interface JobFact extends AnalyticsJobRecord {
  readonly queuedAt: number;
  readonly queueMinutes: number;
  readonly runMinutes: number | null;
}

function jobFactOf(job: AnalyticsJobRecord, loadedAt: number): JobFact {
  const queuedAt = Date.parse(job.createdAt);
  const startedAt = job.startedAt === null ? null : Date.parse(job.startedAt);
  const finishedAt = job.finishedAt === null ? null : Date.parse(job.finishedAt);
  return {
    ...job,
    queuedAt,
    queueMinutes: Math.max(0, ((startedAt ?? finishedAt ?? loadedAt) - queuedAt) / MINUTE_MS),
    runMinutes:
      startedAt === null || finishedAt === null ? null : Math.max(0, (finishedAt - startedAt) / MINUTE_MS),
  };
}

function startedJobsOf(facts: AnalyticsFacts): JobFact[] {
  const loadedAt = Date.parse(facts.loadedAt);
  return facts.jobs.flatMap((job) => (job.startedAt === null ? [] : [jobFactOf(job, loadedAt)]));
}

/** A job that ran and ended without a cost (lost, cancelled, an old runner): counted, never read as free (#1562). */
const isCostMissing = (job: AnalyticsJobRecord): boolean =>
  job.startedAt !== null && job.finishedAt !== null && job.cost === null;

/** When a job counts among the outcomes: its end, or its queueing when it has none. */
const outcomeAtOf = (job: AnalyticsJobRecord): number => Date.parse(job.finishedAt ?? job.createdAt);

const prKey = (project: string, number: number): string => `${project}#${String(number)}`;
const itemKey = (project: string, number: number): string => `${project}:${String(number)}`;

function add(map: Map<string, number>, key: string, value: number): void {
  map.set(key, (map.get(key) ?? 0) + value);
}

/** Keeps the newest job's run per key: the run that built an item last, or reviewed a PR last. */
function keepNewestRun(
  map: Map<string, { readonly at: string; readonly run: string }>,
  key: string,
  job: AnalyticsJobRecord,
): void {
  const seen = map.get(key);
  if (job.runId !== null && (seen === undefined || job.createdAt > seen.at)) {
    map.set(key, { at: job.createdAt, run: job.runId });
  }
}

/** Joins jobs, PRs, verdicts and items once: costs and models per PR and item, rounds, stages. */
export function deriveAnalytics(inputs: AnalyticsInputs): AnalyticsDerived {
  const { facts } = inputs;
  const prefixes = new Map(inputs.projects.map((project) => [project.slug, project.keyPrefix]));
  const keyOf = (project: string, item: number | null, pr: number | null): string => {
    const prefix = prefixes.get(project) ?? null;
    if (item !== null && prefix !== null) {
      return `${prefix}-${String(item)}`;
    }
    return pr === null ? '' : `#${String(pr)}`;
  };

  const reviewCost = new Map<string, number>();
  const taskCost = new Map<string, number>();
  const reviewMissing = new Map<string, number>();
  const taskMissing = new Map<string, number>();
  const devModel = new Map<string, { readonly at: string; readonly model: string }>();
  const reviewRun = new Map<string, { readonly at: string; readonly run: string }>();
  const devRun = new Map<string, { readonly at: string; readonly run: string }>();
  for (const job of facts.jobs) {
    const cost = job.cost ?? 0;
    const missing = isCostMissing(job) ? 1 : 0;
    if (job.kind === 'review' && job.prNumber !== null) {
      add(reviewCost, prKey(job.project, job.prNumber), cost);
      add(reviewMissing, prKey(job.project, job.prNumber), missing);
      keepNewestRun(reviewRun, prKey(job.project, job.prNumber), job);
    } else if (job.itemNumber !== null) {
      const key = itemKey(job.project, job.itemNumber);
      add(taskCost, key, cost);
      add(taskMissing, key, missing);
      if (DEV_ROLES.has(job.role)) {
        keepNewestRun(devRun, key, job);
      }
      const seen = devModel.get(key);
      if (job.model !== null && DEV_ROLES.has(job.role) && (seen === undefined || job.createdAt > seen.at)) {
        devModel.set(key, { at: job.createdAt, model: job.model });
      }
    }
  }
  const isTied = (job: AnalyticsJobRecord): boolean =>
    (job.kind === 'review' && job.prNumber !== null) || job.itemNumber !== null;

  const verdictsOf = new Map<string, AnalyticsFacts['verdicts'][number][]>();
  for (const verdict of facts.verdicts) {
    const key = prKey(verdict.project, verdict.prNumber);
    verdictsOf.set(key, [...(verdictsOf.get(key) ?? []), verdict]);
  }

  const prs = facts.pulls.map((pull): PrFact => {
    const verdicts = [...(verdictsOf.get(prKey(pull.project, pull.number)) ?? [])].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
    const changes = verdicts.filter((verdict) => verdict.verdict === 'changes-requested');
    const firstQa = verdicts.find((verdict) => verdict.role === 'qa');
    const item = pull.itemNumber === null ? null : itemKey(pull.project, pull.itemNumber);
    return {
      project: pull.project,
      number: pull.number,
      key: keyOf(pull.project, pull.itemNumber, pull.number),
      title: pull.title,
      mergedAt: Date.parse(pull.mergedAt),
      itemNumber: pull.itemNumber,
      itemKind: pull.itemKind,
      itemTier: pull.itemTier,
      rounds: verdicts.length === 0 ? null : new Set(changes.map((verdict) => verdict.headSha)).size,
      changesBy: new Set(changes.map((verdict) => verdict.role).filter(isGateRole)),
      firstQaApproved: firstQa === undefined ? null : firstQa.verdict === 'approved',
      cost:
        (reviewCost.get(prKey(pull.project, pull.number)) ?? 0) +
        (item === null ? 0 : (taskCost.get(item) ?? 0)),
      costMissing:
        (reviewMissing.get(prKey(pull.project, pull.number)) ?? 0) +
        (item === null ? 0 : (taskMissing.get(item) ?? 0)),
      model: item === null ? null : (devModel.get(item)?.model ?? null),
      runId:
        (item === null ? undefined : devRun.get(item)?.run) ??
        reviewRun.get(prKey(pull.project, pull.number))?.run ??
        null,
    };
  });
  const prByKey = new Map(prs.map((pr) => [prKey(pr.project, pr.number), pr]));
  const pullByKey = new Map(facts.pulls.map((pull) => [prKey(pull.project, pull.number), pull]));
  // An item may take several PRs; each one's checks are part of its price.
  const pullsOf = new Map<string, Set<string>>();
  for (const { project, itemNumber, prNumber } of [
    ...facts.pulls.map((pull) => ({ ...pull, prNumber: pull.number })),
    ...facts.items.map((item) => ({ ...item, itemNumber: item.number })),
  ]) {
    if (itemNumber !== null && prNumber !== null) {
      const key = itemKey(project, itemNumber);
      pullsOf.set(key, (pullsOf.get(key) ?? new Set()).add(prKey(project, prNumber)));
    }
  }
  const overPulls = (key: string, task: Map<string, number>, review: Map<string, number>): number =>
    (task.get(key) ?? 0) + sum([...(pullsOf.get(key) ?? [])].map((pull) => review.get(pull) ?? 0));
  const itemCostOf = (key: string): { cost: number; costMissing: number } => ({
    cost: overPulls(key, taskCost, reviewCost),
    costMissing: overPulls(key, taskMissing, reviewMissing),
  });

  const items = facts.items.map((item): ItemFact => {
    const pull = item.prNumber === null ? undefined : pullByKey.get(prKey(item.project, item.prNumber));
    const pr = item.prNumber === null ? null : (prByKey.get(prKey(item.project, item.prNumber)) ?? null);
    const done = pull === undefined ? Date.parse(item.closedAt) : Date.parse(pull.mergedAt);
    const approved = Math.min(Date.parse(item.approvedAt ?? item.createdAt), done);
    const started = clamp(Date.parse(item.startedAt ?? item.approvedAt ?? item.createdAt), approved, done);
    const openedAt = pull?.openedAt ?? item.linkedAt ?? null;
    const opened = openedAt === null ? done : clamp(Date.parse(openedAt), started, done);
    const key = itemKey(item.project, item.number);
    return {
      project: item.project,
      number: item.number,
      key: keyOf(item.project, item.number, item.prNumber ?? item.number),
      title: item.title,
      kind: item.kind,
      tier: item.tier,
      doneAt: done,
      stages: {
        wait: round((started - approved) / HOUR_MS, 1),
        build: round((opened - started) / HOUR_MS, 1),
        review: round((done - opened) / HOUR_MS, 1),
      },
      pr,
      ...itemCostOf(key),
      model: devModel.get(key)?.model ?? null,
      runId: devRun.get(key)?.run ?? pr?.runId ?? null,
      sprint: item.sprint,
    };
  });
  const itemByKey = new Map(items.map((item) => [itemKey(item.project, item.number), item]));
  return {
    inputs,
    prs,
    items,
    isTied,
    itemCostOf: (project, number) => itemCostOf(itemKey(project, number)),
    keyOf,
    itemOf: (project, number) => itemByKey.get(itemKey(project, number)),
    prOf: (project, number) => prByKey.get(prKey(project, number)),
  };
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

const leadHoursOf = (item: ItemFact): number => item.stages.wait + item.stages.build + item.stages.review;

function reworkRateOf(prs: readonly PrFact[]): number | null {
  const judged = prs.filter((pr) => pr.rounds !== null);
  return judged.length === 0 ? null : judged.filter((pr) => (pr.rounds ?? 0) > 0).length / judged.length;
}

function firstPassOf(prs: readonly PrFact[]): number | null {
  const judged = prs.filter((pr) => pr.firstQaApproved !== null);
  return judged.length === 0
    ? null
    : judged.filter((pr) => pr.firstQaApproved === true).length / judged.length;
}

function rankOf(
  entries: ReadonlyMap<string, { value: number; count: number }>,
  digits: number,
): AnalyticsRankDto[] {
  const total = sum([...entries.values()].map((entry) => entry.value));
  return [...entries.entries()]
    .filter(([, entry]) => entry.value > 0)
    .map(([key, entry]) => ({
      key,
      value: round(entry.value, digits),
      share: total === 0 ? 0 : round(entry.value / total, 3),
      count: entry.count,
    }))
    .sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
}

function tally(map: Map<string, { value: number; count: number }>, key: string, value: number): void {
  const entry = map.get(key) ?? { value: 0, count: 0 };
  map.set(key, { value: entry.value + value, count: entry.count + 1 });
}

/** The full read model (owner's view); `memberViewOf` takes the money and runner names out. */
export function analyticsOf(derived: AnalyticsDerived): AnalyticsDto {
  const { inputs, prs, items } = derived;
  const { facts, period, projects } = inputs;
  const loadedAt = Date.parse(facts.loadedAt);
  const isCurrent = (at: number): boolean => at >= period.from && at < period.end;
  const isPrevious = (at: number): boolean => at >= period.previousFrom && at < period.from;
  const inBucket = (at: number, index: number): boolean => bucketIndexOf(period, at) === index;
  const historyFrom = facts.historyFrom === null ? null : Date.parse(facts.historyFrom);
  const shortHistory = historyFrom === null || loadedAt - historyFrom < ANALYTICS_SHORT_HISTORY_DAYS * DAY_MS;
  // Compared only when the history covers the whole previous period: a partial one would read as a jump.
  const comparable = !shortHistory && historyFrom !== null && historyFrom <= period.previousFrom;
  const kpi = (
    value: number | null,
    previous: number | null,
    spark: readonly (number | null)[],
    digits: number,
  ): AnalyticsKpiDto => {
    const shown = comparable ? previous : null;
    return {
      value: roundOrNull(value, digits),
      previous: roundOrNull(shown, digits),
      delta: value === null || shown === null ? null : round(value - shown, digits),
      spark: spark.map((point) => roundOrNull(point, digits)),
    };
  };
  const perBucket = <T>(valueOf: (index: number) => T): T[] =>
    period.buckets.map((_, index) => valueOf(index));

  const consoleSlugs = new Set(
    projects.filter((project) => project.tracker === 'console').map((p) => p.slug),
  );
  const hasConsole = consoleSlugs.size > 0;
  const curPrs = prs.filter((pr) => isCurrent(pr.mergedAt));
  const prevPrs = prs.filter((pr) => isPrevious(pr.mergedAt));
  const curItems = items.filter((item) => isCurrent(item.doneAt));
  const prevItems = items.filter((item) => isPrevious(item.doneAt));

  const spendJobs = facts.jobs.filter((job) => job.finishedAt !== null && (job.cost ?? 0) > 0);
  const spendAt = (job: AnalyticsJobRecord): number => Date.parse(job.finishedAt ?? job.createdAt);
  const spendOf = (match: (at: number) => boolean): number =>
    sum(spendJobs.filter((job) => match(spendAt(job))).map((job) => job.cost ?? 0));

  const sources = new Set(projects.map((project) => project.accessSource));
  const [onlySource] = [...sources];

  return {
    generatedAt: facts.loadedAt,
    range: period.range,
    timezone: period.timezone,
    scope: { project: inputs.scopeProject },
    period: {
      from: new Date(period.from).toISOString(),
      to: new Date(Math.min(loadedAt, period.end)).toISOString(),
      previousFrom: new Date(period.previousFrom).toISOString(),
      bucketDays: period.bucketDays,
      sprint: period.sprint,
    },
    buckets: period.buckets.map((bucket) => ({
      from: new Date(bucket.from).toISOString(),
      to: new Date(bucket.to).toISOString(),
    })),
    projects: projects.map(({ slug, name, tracker, accessSource }) => ({
      slug,
      name,
      tracker,
      accessSource,
    })),
    accessSources: sources.size === 0 ? null : sources.size > 1 ? 'mixed' : (onlySource ?? null),
    historyFrom: facts.historyFrom,
    shortHistory,
    costVisible: true,
    kpis: {
      spend: kpi(
        spendOf(isCurrent),
        spendOf(isPrevious),
        perBucket((index) => spendOf((at) => inBucket(at, index))),
        2,
      ),
      merged: kpi(
        curPrs.length,
        prevPrs.length,
        perBucket((index) => prs.filter((pr) => inBucket(pr.mergedAt, index)).length),
        0,
      ),
      leadTimeHours: hasConsole
        ? kpi(
            median(curItems.map(leadHoursOf)),
            median(prevItems.map(leadHoursOf)),
            perBucket((index) =>
              median(items.filter((item) => inBucket(item.doneAt, index)).map(leadHoursOf)),
            ),
            1,
          )
        : null,
      rework: kpi(
        reworkRateOf(curPrs),
        reworkRateOf(prevPrs),
        perBucket((index) => reworkRateOf(prs.filter((pr) => inBucket(pr.mergedAt, index)))),
        3,
      ),
    },
    delivery: hasConsole ? deliveryOf(derived, curItems, consoleSlugs, perBucket, inBucket) : null,
    cost: costOf(derived, curPrs, prevPrs, isCurrent, kpi, perBucket, inBucket, spendAt),
    quality: qualityOf(facts, curPrs, prevPrs, prs, kpi, perBucket, inBucket),
    capacity: capacityOf(facts, period, kpi, perBucket, inBucket, isCurrent, isPrevious),
  };
}

type Kpi = (
  value: number | null,
  previous: number | null,
  spark: readonly (number | null)[],
  digits: number,
) => AnalyticsKpiDto;
type PerBucket = <T>(valueOf: (index: number) => T) => T[];
type InBucket = (at: number, index: number) => boolean;

const meanOrNull = (values: readonly number[]): number | null =>
  values.length === 0 ? null : round(sum(values) / values.length, 1);

function deliveryOf(
  derived: AnalyticsDerived,
  curItems: readonly ItemFact[],
  consoleSlugs: ReadonlySet<string>,
  perBucket: PerBucket,
  inBucket: InBucket,
): AnalyticsDeliveryDto {
  const leadTime = perBucket((index) => {
    const bucketItems = derived.items.filter((item) => inBucket(item.doneAt, index));
    return {
      waitHours: meanOrNull(bucketItems.map((item) => item.stages.wait)),
      buildHours: meanOrNull(bucketItems.map((item) => item.stages.build)),
      reviewHours: meanOrNull(bucketItems.map((item) => item.stages.review)),
      items: bucketItems.length,
    };
  });
  const sprints = derived.inputs.facts.sprints.filter((sprint) => consoleSlugs.has(sprint.project));
  const currentOf = new Map<string, number>();
  for (const sprint of sprints) {
    if (sprint.closedAt === null && sprint.number > (currentOf.get(sprint.project) ?? -1)) {
      currentOf.set(sprint.project, sprint.number);
    }
  }
  return {
    leadTime,
    medianHours: roundOrNull(median(curItems.map(leadHoursOf)), 1),
    p85Hours: roundOrNull(quantile(curItems.map(leadHoursOf), 0.85), 1),
    sprints: sprints.map((sprint): AnalyticsSprintDto => {
      const byKind = { feature: 0, bug: 0, chore: 0, finding: 0, other: 0 };
      for (const kind of sprint.doneKinds) {
        const bin =
          kind === 'feature' || kind === 'bug' || kind === 'chore' || kind === 'finding' ? kind : 'other';
        byKind[bin] += 1;
      }
      return {
        project: sprint.project,
        number: sprint.number,
        title: sprint.title,
        from: sprint.createdAt,
        to: sprint.closedAt,
        isCurrent: currentOf.get(sprint.project) === sprint.number,
        done: sprint.doneKinds.length,
        carried: sprint.carried,
        byKind,
      };
    }),
  };
}

function costOf(
  derived: AnalyticsDerived,
  curPrs: readonly PrFact[],
  prevPrs: readonly PrFact[],
  isCurrent: (at: number) => boolean,
  kpi: Kpi,
  perBucket: PerBucket,
  inBucket: InBucket,
  spendAt: (job: AnalyticsJobRecord) => number,
): AnalyticsCostDto {
  const spendJobs = derived.inputs.facts.jobs.filter((job) => job.finishedAt !== null && (job.cost ?? 0) > 0);
  const byFamily = perBucket((index) => {
    const totals: Record<AnalyticsFamily, number> = { build: 0, check: 0, plan: 0, other: 0 };
    for (const job of spendJobs.filter((candidate) => inBucket(spendAt(candidate), index))) {
      totals[familyOfRole(job.role)] += job.cost ?? 0;
    }
    return Object.fromEntries(
      ANALYTICS_FAMILIES.map((family) => [family, round(totals[family], 2)]),
    ) as Record<AnalyticsFamily, number>;
  });
  const families = new Map<string, { value: number; count: number }>();
  const models = new Map<string, { value: number; count: number }>();
  const projects = new Map<string, { value: number; count: number }>();
  let shared = 0;
  for (const job of spendJobs.filter((candidate) => isCurrent(spendAt(candidate)))) {
    const cost = job.cost ?? 0;
    tally(families, familyOfRole(job.role), cost);
    tally(models, job.model ?? 'unknown', cost);
    tally(projects, job.project, cost);
    if (!derived.isTied(job)) {
      shared += cost;
    }
  }
  // A PR no console job touched costs nothing here; it says nothing of the price of an item, so it is left out.
  const costs = (list: readonly PrFact[]): number[] => list.filter((pr) => pr.cost > 0).map((pr) => pr.cost);
  return {
    byFamily,
    families: rankOf(families, 2),
    byModel: rankOf(models, 2),
    byProject: rankOf(projects, 2),
    byStage: stagesOf(
      derived,
      derived.inputs.facts.jobs.filter((job) => isCurrent(spendAt(job))),
    ),
    missingJobs: derived.inputs.facts.jobs.filter((job) => isCostMissing(job) && isCurrent(spendAt(job)))
      .length,
    partialPrs: curPrs.filter((pr) => pr.costMissing > 0).length,
    sharedUsd: round(shared, 2),
    costPerItem: kpi(
      median(costs(curPrs)),
      median(costs(prevPrs)),
      perBucket((index) => median(costs(derived.prs.filter((pr) => inBucket(pr.mergedAt, index))))),
      2,
    ),
    topItems: onePerItem(derived, curPrs)
      .filter(hasCostSide)
      .sort((a, b) => b.cost - a.cost || b.mergedAt - a.mergedAt)
      .slice(0, ANALYTICS_TOP_ITEMS)
      .map((pr) => rowOfPr(pr, runRefOf(derived.inputs.facts))),
  };
}

/** What the reported costs say of the tasks' stages; a check's stage needs its PR's earlier heads, so all jobs count. */
function stagesOf(derived: AnalyticsDerived, jobs: readonly AnalyticsJobRecord[]): AnalyticsStageSpendDto[] {
  // A PR's number is only its project's own.
  const stageOf = new Map(
    derived.inputs.projects.flatMap(({ slug }) => [
      ...costStagesOf(derived.inputs.facts.jobs.filter((job) => job.project === slug)),
    ]),
  );
  const tied = jobs.filter((job) => derived.isTied(job) && ((job.cost ?? 0) > 0 || isCostMissing(job)));
  const total = sum(tied.map((job) => job.cost ?? 0));
  return COST_STAGES.map((stage): AnalyticsStageSpendDto => {
    const own = tied.filter((job) => stageOf.get(job.id) === stage);
    const value = sum(own.map((job) => job.cost ?? 0));
    return {
      key: stage,
      value: round(value, 2),
      share: total === 0 ? 0 : round(value / total, 3),
      count: own.length,
      missing: own.filter(isCostMissing).length,
    };
  })
    .filter((row) => row.count > 0)
    .sort((a, b) => b.value - a.value);
}

/** A PR no console job touched says nothing of a price; one whose jobs reported none has an unknown price. */
const hasCostSide = (pr: PrFact): boolean => pr.cost > 0 || pr.costMissing > 0;

/** «Самые дорогие задачи» names a task once, at its cost over all its PRs, through the PR merged last. */
function onePerItem(derived: AnalyticsDerived, prs: readonly PrFact[]): PrFact[] {
  const newestFirst = [...prs].sort((a, b) => b.mergedAt - a.mergedAt);
  const seen = new Set<string>();
  return newestFirst.flatMap((pr) => {
    if (pr.itemNumber === null) {
      return [pr];
    }
    const key = itemKey(pr.project, pr.itemNumber);
    if (seen.has(key)) {
      return [];
    }
    seen.add(key);
    return [{ ...pr, ...derived.itemCostOf(pr.project, pr.itemNumber) }];
  });
}

function qualityOf(
  facts: AnalyticsFacts,
  curPrs: readonly PrFact[],
  prevPrs: readonly PrFact[],
  prs: readonly PrFact[],
  kpi: Kpi,
  perBucket: PerBucket,
  inBucket: InBucket,
): AnalyticsQualityDto {
  const judged = curPrs.filter((pr) => pr.rounds !== null);
  const firstVerdict = facts.verdicts.reduce<string | null>(
    (first, verdict) => (first === null || verdict.createdAt < first ? verdict.createdAt : first),
    null,
  );
  const byModel = new Map<string, { judged: number; approved: number }>();
  for (const pr of curPrs) {
    if (pr.firstQaApproved !== null && pr.model !== null) {
      const entry = byModel.get(pr.model) ?? { judged: 0, approved: 0 };
      byModel.set(pr.model, {
        judged: entry.judged + 1,
        approved: entry.approved + (pr.firstQaApproved ? 1 : 0),
      });
    }
  }
  const qaJudged = sum([...byModel.values()].map((entry) => entry.judged));
  const rounds = new Array<number>(ANALYTICS_ROUNDS_BUCKETS).fill(0);
  for (const pr of judged) {
    const bin = Math.min(pr.rounds ?? 0, ANALYTICS_ROUNDS_BUCKETS - 1);
    rounds[bin] = (rounds[bin] ?? 0) + 1;
  }
  return {
    since: firstVerdict,
    rework: perBucket((index) => {
      const bucketPrs = prs.filter((pr) => inBucket(pr.mergedAt, index));
      return {
        rate: roundOrNull(reworkRateOf(bucketPrs), 3),
        prs: bucketPrs.filter((pr) => pr.rounds !== null).length,
      };
    }),
    reworkByRole: Object.fromEntries(
      ANALYTICS_GATE_ROLES.map((role) => [
        role,
        judged.length === 0
          ? null
          : round(judged.filter((pr) => pr.changesBy.has(role)).length / judged.length, 3),
      ]),
    ) as Record<AnalyticsGateRole, number | null>,
    firstPassQa: kpi(
      firstPassOf(curPrs),
      firstPassOf(prevPrs),
      perBucket((index) => firstPassOf(prs.filter((pr) => inBucket(pr.mergedAt, index)))),
      3,
    ),
    firstPassByModel: [...byModel.entries()]
      .map(([key, entry]) => ({
        key,
        value: round(entry.approved / entry.judged, 3),
        share: qaJudged === 0 ? 0 : round(entry.judged / qaJudged, 3),
        count: entry.judged,
      }))
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
    rounds,
  };
}

function capacityOf(
  facts: AnalyticsFacts,
  period: AnalyticsPeriod,
  kpi: Kpi,
  perBucket: PerBucket,
  inBucket: InBucket,
  isCurrent: (at: number) => boolean,
  isPrevious: (at: number) => boolean,
): AnalyticsCapacityDto {
  const waits = startedJobsOf(facts).map((job) => ({ at: job.queuedAt, minutes: job.queueMinutes }));
  const minutesOf = (match: (at: number) => boolean): number[] =>
    waits.filter((wait) => match(wait.at)).map((wait) => wait.minutes);
  const outcomes: Record<AnalyticsOutcome, number> = { finished: 0, failed: 0, lost: 0, cancelled: 0 };
  for (const job of facts.jobs) {
    if (isOutcome(job.state) && isCurrent(outcomeAtOf(job))) {
      outcomes[job.state] += 1;
    }
  }
  const load = runnerLoadOf(facts, period);
  return {
    queue: perBucket((index) => {
      const minutes = minutesOf((at) => inBucket(at, index));
      return {
        medianMinutes: roundOrNull(median(minutes), 1),
        p90Minutes: roundOrNull(quantile(minutes, 0.9), 1),
        jobs: minutes.length,
      };
    }),
    queueMedianMinutes: kpi(
      median(minutesOf(isCurrent)),
      median(minutesOf(isPrevious)),
      perBucket((index) => median(minutesOf((at) => inBucket(at, index)))),
      1,
    ),
    queueP90Minutes: roundOrNull(quantile(minutesOf(isCurrent), 0.9), 1),
    outcomes,
    runners: load.runners,
    peak: load.peak,
    limit: facts.concurrencyLimit,
  };
}

const LIVE_STATES: ReadonlySet<string> = new Set(['claimed', 'running']);

/** Most intervals open at once; an end and a start at the same instant do not overlap. */
function peakOf(intervals: readonly (readonly [number, number])[]): number {
  const edges = intervals.flatMap(([start, end]): [number, number][] => [
    [start, 1],
    [end, -1],
  ]);
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let open = 0;
  let peak = 0;
  for (const [, step] of edges) {
    open += step;
    peak = Math.max(peak, open);
  }
  return peak;
}

/** The local clock of the period and how often each weekday × hour occurs in it. */
interface LoadClock {
  readonly clock: ZoneClock;
  readonly occurrences: readonly (readonly number[])[];
}

function loadClockOf(period: AnalyticsPeriod): LoadClock {
  const clock = new ZoneClock(period.timezone, period.from, period.end);
  const occurrences = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  for (let at = period.from; at < period.end; at += HOUR_MS) {
    const slot = clock.slotOf(at);
    const row = occurrences[slot.weekday];
    if (row !== undefined) {
      row[slot.hour] = (row[slot.hour] ?? 0) + 1;
    }
  }
  return { clock, occurrences };
}

/** The part of a job's run on a runner inside the period and before the read; `null` when none. */
function busySpanOf(
  job: AnalyticsJobRecord,
  period: AnalyticsPeriod,
  loadedAt: number,
): readonly [number, number] | null {
  if (job.runnerId === null || job.startedAt === null) {
    return null;
  }
  const stop =
    job.finishedAt === null ? (LIVE_STATES.has(job.state) ? loadedAt : null) : Date.parse(job.finishedAt);
  if (stop === null) {
    return null;
  }
  const start = Math.max(Date.parse(job.startedAt), period.from);
  const end = Math.min(stop, period.end, loadedAt);
  return end > start ? [start, end] : null;
}

/** Busy minutes of `[start, end)` per local weekday × hour, cut at every quarter of a UTC hour. */
function eachSlotOf(
  clock: ZoneClock,
  [start, end]: readonly [number, number],
  visit: (weekday: number, hour: number, minutes: number) => void,
): void {
  for (let at = start; at < end;) {
    const next = Math.min(end, (Math.floor(at / QUARTER_MS) + 1) * QUARTER_MS);
    const slot = clock.slotOf(at);
    visit(slot.weekday, slot.hour, (next - at) / MINUTE_MS);
    at = next;
  }
}

interface RunnerLoad {
  readonly runners: AnalyticsCapacityDto['runners'];
  readonly peak: number;
  /** Runner ids in the strips' order: `ids[0]` is `r1`. Never sent: a member must not learn them. */
  readonly ids: readonly string[];
}

/**
 * Busy minutes per local weekday × hour, per runner, averaged over how often that hour occurs in the period (#783
 * M7): a job's run is cut at every quarter of a UTC hour, which is never inside a local hour of any zone.
 */
function runnerLoadOf(facts: AnalyticsFacts, period: AnalyticsPeriod): RunnerLoad {
  const { clock, occurrences } = loadClockOf(period);
  const loadedAt = Date.parse(facts.loadedAt);
  const byRunner = new Map<string, { busy: number[][]; total: number; intervals: [number, number][] }>();
  const all: [number, number][] = [];
  for (const job of facts.jobs) {
    const span = busySpanOf(job, period, loadedAt);
    if (span === null || job.runnerId === null) {
      continue;
    }
    const runner = byRunner.get(job.runnerId) ?? {
      busy: Array.from({ length: 7 }, () => new Array<number>(24).fill(0)),
      total: 0,
      intervals: [],
    };
    eachSlotOf(clock, span, (weekday, hour, minutes) => {
      const row = runner.busy[weekday];
      if (row !== undefined) {
        row[hour] = (row[hour] ?? 0) + minutes;
      }
      runner.total += minutes;
    });
    runner.intervals.push([span[0], span[1]]);
    all.push([span[0], span[1]]);
    byRunner.set(job.runnerId, runner);
  }
  const ordered = [...byRunner.entries()].sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]));
  const runners = ordered.map(([id, runner], index) => ({
    key: `r${String(index + 1)}`,
    name: facts.runnerNames[id] ?? null,
    busyMinutes: runner.busy.map((row, weekday) =>
      row.map((minutes, hour) => {
        const seen = occurrences[weekday]?.[hour] ?? 0;
        return seen === 0 ? 0 : round(minutes / seen, 1);
      }),
    ),
    peak: peakOf(runner.intervals),
  }));
  return { runners, peak: peakOf(all), ids: ordered.map(([id]) => id) };
}

/** Whether `key` names a runner of the period's load strips (#1242): a load drill-down asks for one of them. */
export function hasLoadRunner(derived: AnalyticsDerived, key: string): boolean {
  return runnerLoadOf(derived.inputs.facts, derived.inputs.period).runners.some(
    (runner) => runner.key === key,
  );
}

/**
 * The jobs behind one cell of a load strip (#1242), with the minutes each spent there over the period: the same spans
 * and cuts as the strip, so the cell's busy time is exactly theirs.
 */
function loadJobsOf(
  facts: AnalyticsFacts,
  period: AnalyticsPeriod,
  slot: AnalyticsLoadSlotDto,
): { readonly job: AnalyticsJobRecord; readonly minutes: number }[] {
  const load = runnerLoadOf(facts, period);
  const runnerId = load.ids[load.runners.findIndex((runner) => runner.key === slot.runner)];
  if (runnerId === undefined) {
    return [];
  }
  const { clock } = loadClockOf(period);
  const loadedAt = Date.parse(facts.loadedAt);
  return facts.jobs.flatMap((job) => {
    const span = job.runnerId === runnerId ? busySpanOf(job, period, loadedAt) : null;
    if (span === null) {
      return [];
    }
    let minutes = 0;
    eachSlotOf(clock, span, (weekday, hour, part) => {
      if (weekday === slot.day && hour === slot.hour) {
        minutes += part;
      }
    });
    return minutes > 0 ? [{ job, minutes }] : [];
  });
}

/** The row's run as the run view can open it: `isLatest` when it is the run that view shows today. */
type RunRefOf = (project: string, runId: string | null) => AnalyticsRunRefDto | null;

function runRefOf(facts: AnalyticsFacts): RunRefOf {
  return (project, runId) =>
    runId === null ? null : { id: runId, isLatest: facts.latestRuns[project] === runId };
}

/** Nothing reported is unknown, not free. */
const rowCostOf = (fact: { readonly cost: number; readonly costMissing: number }): number | null =>
  fact.cost === 0 && fact.costMissing > 0 ? null : round(fact.cost, 2);

function rowOfPr(pr: PrFact, runOf: RunRefOf): AnalyticsRowDto {
  return {
    project: pr.project,
    kind: 'pr',
    key: pr.key,
    itemNumber: pr.itemNumber,
    prNumber: pr.number,
    title: pr.title,
    itemKind: pr.itemKind,
    tier: pr.itemTier,
    model: pr.model,
    rounds: pr.rounds,
    firstQaApproved: pr.firstQaApproved,
    cost: rowCostOf(pr),
    costMissing: pr.costMissing,
    stageHours: null,
    mergedAt: new Date(pr.mergedAt).toISOString(),
    run: runOf(pr.project, pr.runId),
    job: null,
  };
}

function rowOfItem(item: ItemFact, runOf: RunRefOf): AnalyticsRowDto {
  return {
    project: item.project,
    kind: 'item',
    key: item.key,
    itemNumber: item.number,
    prNumber: item.pr?.number ?? null,
    title: item.title,
    itemKind: item.kind,
    tier: item.tier,
    model: item.model,
    rounds: item.pr?.rounds ?? null,
    firstQaApproved: item.pr?.firstQaApproved ?? null,
    cost: rowCostOf(item),
    costMissing: item.costMissing,
    stageHours: item.stages,
    mergedAt: new Date(item.doneAt).toISOString(),
    run: runOf(item.project, item.runId),
    job: null,
  };
}

/** A job (#1228, #1242), named by what it worked on when the read holds that item or PR; it keeps its own model. */
function rowOfJob(job: JobFact, derived: AnalyticsDerived, runOf: RunRefOf): AnalyticsRowDto {
  const item = job.itemNumber === null ? undefined : derived.itemOf(job.project, job.itemNumber);
  const pr = job.prNumber === null ? undefined : derived.prOf(job.project, job.prNumber);
  const prNumber = pr?.number ?? item?.pr?.number ?? job.prNumber;
  return {
    project: job.project,
    kind: 'job',
    key: item?.key ?? pr?.key ?? derived.keyOf(job.project, job.itemNumber, prNumber),
    itemNumber: job.itemNumber ?? pr?.itemNumber ?? null,
    prNumber,
    title: item?.title ?? pr?.title ?? '',
    itemKind: item?.kind ?? pr?.itemKind ?? null,
    tier: item?.tier ?? pr?.itemTier ?? null,
    model: job.model,
    rounds: null,
    firstQaApproved: null,
    cost: job.cost === null ? null : round(job.cost, 2),
    costMissing: isCostMissing(job) ? 1 : 0,
    stageHours: null,
    mergedAt: job.createdAt,
    run: runOf(job.project, job.runId),
    job: {
      id: job.id,
      role: job.role,
      state: job.state,
      queueMinutes: round(job.queueMinutes, 1),
      runMinutes: job.runMinutes === null ? null : round(job.runMinutes, 1),
    },
  };
}

const newestFirst = (a: { mergedAt: number }, b: { mergedAt: number }): number => b.mergedAt - a.mergedAt;
const byKey = (a: { key: string }, b: { key: string }): number => a.key.localeCompare(b.key);

/**
 * The rows behind a number (the drill-down): the period's, or one bucket's. Rows are ordered so a page boundary is
 * stable for one cached read; `next` is the offset of the next page.
 */
export function analyticsRowsOf(
  derived: AnalyticsDerived,
  query: {
    readonly metric: AnalyticsMetric;
    readonly bucket: number | null;
    /** A sprint of the scope's one project: its done items, whenever they were done (#1228). */
    readonly sprint?: number | null;
    /** How the jobs ended, for `outcomes` (#1242). */
    readonly outcome?: AnalyticsOutcome | null;
    /** A load strip's cell, for `load` (#1242). */
    readonly slot?: AnalyticsLoadSlotDto | null;
    readonly offset: number;
    readonly limit: number;
  },
): AnalyticsItemsDto {
  const { period, facts } = derived.inputs;
  const sprint = query.sprint ?? null;
  const outcome = query.outcome ?? null;
  const slot = query.slot ?? null;
  const loadedAt = Date.parse(facts.loadedAt);
  const runOf = runRefOf(facts);
  const toPrRow = (pr: PrFact): AnalyticsRowDto => rowOfPr(pr, runOf);
  const inScope = (at: number): boolean =>
    query.bucket === null ? at >= period.from && at < period.end : bucketIndexOf(period, at) === query.bucket;
  const prs = derived.prs.filter((pr) => inScope(pr.mergedAt));
  const rows = ((): AnalyticsRowDto[] => {
    switch (query.metric) {
      case 'merged':
        return [...prs].sort((a, b) => newestFirst(a, b) || byKey(a, b)).map(toPrRow);
      case 'lead-time':
        return derived.items
          .filter((item) => (sprint === null ? inScope(item.doneAt) : item.sprint === sprint))
          .sort((a, b) => leadHoursOf(b) - leadHoursOf(a) || byKey(a, b))
          .map((item) => rowOfItem(item, runOf));
      case 'rework':
        return prs
          .filter((pr) => pr.rounds !== null)
          .sort((a, b) => (b.rounds ?? 0) - (a.rounds ?? 0) || newestFirst(a, b) || byKey(a, b))
          .map(toPrRow);
      case 'first-pass-qa':
        return prs
          .filter((pr) => pr.firstQaApproved !== null)
          .sort(
            (a, b) =>
              Number(a.firstQaApproved) - Number(b.firstQaApproved) || newestFirst(a, b) || byKey(a, b),
          )
          .map(toPrRow);
      case 'cost':
        return prs
          .filter(hasCostSide)
          .sort((a, b) => b.cost - a.cost || byKey(a, b))
          .map(toPrRow);
      case 'jobs':
        // The queue chart's jobs, longest wait first: what a queue point's median and p90 are made of.
        return startedJobsOf(facts)
          .filter((job) => inScope(job.queuedAt))
          .sort(
            (a, b) => b.queueMinutes - a.queueMinutes || b.queuedAt - a.queuedAt || a.id.localeCompare(b.id),
          )
          .map((job) => rowOfJob(job, derived, runOf));
      case 'outcomes':
        // The jobs «Чем закончились» counts for one outcome, newest end first.
        return facts.jobs
          .filter((job) => job.state === outcome && inScope(outcomeAtOf(job)))
          .map((job) => ({ fact: jobFactOf(job, loadedAt), at: outcomeAtOf(job) }))
          .sort((a, b) => b.at - a.at || a.fact.id.localeCompare(b.fact.id))
          .map(({ fact }) => rowOfJob(fact, derived, runOf));
      case 'load':
        // The jobs that made one cell of a runner's strip, most of its minutes first.
        return (slot === null ? [] : loadJobsOf(facts, period, slot))
          .sort((a, b) => b.minutes - a.minutes || a.job.id.localeCompare(b.job.id))
          .map(({ job }) => rowOfJob(jobFactOf(job, loadedAt), derived, runOf));
    }
  })();
  const page = rows.slice(query.offset, query.offset + query.limit);
  const nextOffset = query.offset + page.length;
  return {
    metric: query.metric,
    bucket: query.bucket,
    sprint,
    outcome,
    slot,
    truncated: sprint !== null && isSprintTruncated(derived, sprint),
    costVisible: true,
    rows: page,
    next: nextOffset < rows.length ? String(nextOffset) : null,
  };
}

/** The sprint's done items outnumber the ones the capped read loaded (#1242, `ANALYTICS_SPRINT_ITEMS_MAX`). */
function isSprintTruncated(derived: AnalyticsDerived, sprint: number): boolean {
  const project = derived.inputs.scopeProject;
  const record = derived.inputs.facts.sprints.find(
    (candidate) => candidate.project === project && candidate.number === sprint,
  );
  const loaded = derived.items.filter((item) => item.project === project && item.sprint === sprint).length;
  return record !== undefined && record.doneKinds.length > loaded;
}

/** A member's view (#783 Q4): no money, no runner names, decided here on the Worker, never by the console. */
export function memberViewOf(dto: AnalyticsDto): AnalyticsDto {
  return {
    ...dto,
    costVisible: false,
    kpis: { ...dto.kpis, spend: null },
    cost: null,
    capacity: { ...dto.capacity, runners: dto.capacity.runners.map((runner) => ({ ...runner, name: null })) },
  };
}

/** A member's rows: no money. The model stays on PR and job rows alike (#1242): it says who built, not what it cost. */
export function memberRowsOf(dto: AnalyticsItemsDto): AnalyticsItemsDto {
  return {
    ...dto,
    costVisible: false,
    rows: dto.rows.map((row) => ({ ...row, cost: null, costMissing: 0 })),
  };
}
