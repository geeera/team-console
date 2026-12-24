import {
  COST_STAGES,
  isReviewJobRole,
  TOKEN_KINDS,
  type CostDetailDto,
  type CostLimitDto,
  type CostModelDto,
  type CostStage,
  type CostTaskDto,
  type JobModelUsage,
  type ProjectCostDto,
  type TokenKind,
} from '@shared/contracts';
import type { TaskCostFacts, TaskCostJob } from '@worker/db';
import { familyOfRole } from './analytics.model';
import { round, sum } from './stats';

/** A sprint names its dearest tasks. */
export const COST_TOP_TASKS = 3;

const STAGE_OF_REVIEW = { qa: 'qa', reviewer: 'review', security: 'security' } as const;

/** What a stage is judged from: analytics' jobs and a task's rows both carry it. */
export interface StagedJob {
  readonly id: string;
  readonly kind: string;
  readonly role: string;
  readonly createdAt: string;
  readonly pr: number | null;
  readonly headSha: string | null;
}

/**
 * Each job's stage (#1562 UX §2). A gate role's checks of the first head it judged are that gate's own cost, a retry of a
 * lost one included; a check of any later head exists because the pull request came back, so it is rework.
 */
export function costStagesOf(jobs: readonly StagedJob[]): ReadonlyMap<string, CostStage> {
  const firstHeads = new Map<string, string | null>();
  const stages = new Map<string, CostStage>();
  const oldestFirst = [...jobs].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  for (const job of oldestFirst) {
    if (job.kind === 'review' && isReviewJobRole(job.role)) {
      const gate = `${job.role}#${String(job.pr)}`;
      const first = firstHeads.get(gate);
      if (first === undefined) {
        firstHeads.set(gate, job.headSha);
      }
      stages.set(job.id, first === undefined || first === job.headSha ? STAGE_OF_REVIEW[job.role] : 'rework');
    } else if (job.kind === 'task') {
      stages.set(job.id, job.pr === null ? 'dev' : 'rework');
    } else {
      stages.set(job.id, 'other');
    }
  }
  return stages;
}

const isLive = (job: TaskCostJob): boolean => job.state === 'claimed' || job.state === 'running';
const isMissing = (job: TaskCostJob): boolean => job.cost === null && !isLive(job);
const costOf = (jobs: readonly TaskCostJob[]): number => sum(jobs.map((job) => job.cost ?? 0));

/**
 * Cents that add up to the total's cents (largest remainder): parts rounded one by one can miss it by a cent, and the
 * screen shows them under it.
 */
export function centsAddingUp(parts: readonly number[], total: number): number[] {
  const exact = parts.map((part) => part * 100);
  const cents = exact.map(Math.floor);
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  const spare = Math.max(0, Math.round(total * 100) - sum(cents));
  for (const { index } of byRemainder.slice(0, spare)) {
    cents[index] = (cents[index] ?? 0) + 1;
  }
  return cents.map((value) => value / 100);
}

/** The job's cost by the models it reported; `null` when it gave no usable split. */
function splitOf(job: TaskCostJob): readonly { readonly model: string; readonly usd: number }[] | null {
  const reported = job.usage?.map((entry) => entry.usd ?? Number.NaN) ?? [];
  const total = sum(reported);
  // NaN (an unpriced model) fails the comparison too.
  if (job.usage === null || job.cost === null || !(total > 0)) {
    return null;
  }
  const { cost } = job;
  // Scaled to the job's own figure, the one every other screen shows.
  return job.usage.map((entry) => ({ model: entry.model, usd: ((entry.usd ?? 0) / total) * cost }));
}

function modelsOf(jobs: readonly TaskCostJob[], total: number): Pick<CostDetailDto, 'models' | 'unsplit'> {
  const byModel = new Map<string | null, number>();
  const add = (model: string | null, usd: number): void => {
    byModel.set(model, (byModel.get(model) ?? 0) + usd);
  };
  let unsplit = 0;
  for (const job of jobs.filter((candidate) => (candidate.cost ?? 0) > 0)) {
    const split = splitOf(job);
    if (split === null) {
      unsplit += 1;
      add(job.configuredModel, job.cost ?? 0);
    } else {
      split.forEach((part) => add(part.model, part.usd));
    }
  }
  const rows = [...byModel.entries()].sort(
    ([nameA, a], [nameB, b]) => b - a || (nameA ?? '').localeCompare(nameB ?? ''),
  );
  const cents = centsAddingUp(
    rows.map(([, usd]) => usd),
    total,
  );
  const models = rows.map(([model], index): CostModelDto => ({ model, usd: cents[index] ?? 0 }));
  return { models: models.filter((row) => row.usd > 0), unsplit };
}

const splitTokens = (usage: readonly JobModelUsage[], kind: TokenKind): number | null =>
  usage.some((entry) => entry.tokens[kind] === null)
    ? null
    : sum(usage.map((entry) => entry.tokens[kind] ?? 0));

function tokensOf(jobs: readonly TaskCostJob[]): Pick<CostDetailDto, 'tokens' | 'tokensMissing'> {
  const tokens: Record<TokenKind, number | null> = {
    input: null,
    output: null,
    cacheRead: null,
    cacheWrite: null,
  };
  let tokensMissing = 0;
  for (const job of jobs) {
    let isWhole = job.usage !== null;
    for (const kind of TOKEN_KINDS) {
      const count = job.usage === null ? job.mainTokens[kind] : splitTokens(job.usage, kind);
      isWhole &&= count !== null;
      if (count !== null) {
        tokens[kind] = (tokens[kind] ?? 0) + count;
      }
    }
    if (!isWhole && !isLive(job)) {
      tokensMissing += 1;
    }
  }
  return { tokens, tokensMissing };
}

function limitOf(jobs: readonly TaskCostJob[]): CostLimitDto[] {
  // By id: two runners may carry one name.
  const byRunner = new Map<string | null, TaskCostJob[]>();
  for (const job of jobs) {
    byRunner.set(job.runnerId, [...(byRunner.get(job.runnerId) ?? []), job]);
  }
  return [...byRunner.values()]
    .map((rows): CostLimitDto => {
      const known = rows.flatMap((job) => (job.limitShare === null ? [] : [job.limitShare]));
      return {
        runner: rows[0]?.runnerName ?? null,
        share: known.length === 0 ? null : round(sum(known), 5),
        unknown: rows.filter((job) => job.limitShare === null && !isLive(job)).length,
      };
    })
    .filter((row) => row.share !== null || row.unknown > 0)
    .sort((a, b) => (b.share ?? -1) - (a.share ?? -1) || (a.runner ?? '').localeCompare(b.runner ?? ''));
}

function topTasksOf(facts: TaskCostFacts): CostTaskDto[] {
  const byItem = new Map<number, TaskCostJob[]>();
  for (const job of facts.jobs) {
    byItem.set(job.item, [...(byItem.get(job.item) ?? []), job]);
  }
  return [...byItem.entries()]
    .map(([number, jobs]) => ({ number, usd: costOf(jobs), missing: jobs.filter(isMissing).length }))
    .filter((task) => task.usd > 0)
    .sort((a, b) => b.usd - a.usd || a.number - b.number)
    .slice(0, COST_TOP_TASKS)
    .map((task) => ({
      ...task,
      usd: round(task.usd, 2),
      key: facts.keyPrefix === null ? `#${String(task.number)}` : `${facts.keyPrefix}-${String(task.number)}`,
      title: facts.titles.get(task.number) ?? '',
    }));
}

/** What a task, or a sprint's tasks, cost and why (#1562). Unknown figures are counted, never read as zero. */
export function taskCostOf(facts: TaskCostFacts, scope: 'item' | 'sprint'): ProjectCostDto {
  const { jobs } = facts;
  const total = costOf(jobs);
  const stageOf = costStagesOf(jobs);
  const staged = COST_STAGES.map((stage) => ({
    stage,
    jobs: jobs.filter((job) => stageOf.get(job.id) === stage),
  })).filter((row) => row.jobs.length > 0);
  const stageCents = centsAddingUp(
    staged.map((row) => costOf(row.jobs)),
    total,
  );
  const familyOf = (family: 'build' | 'check'): number =>
    round(costOf(jobs.filter((job) => familyOfRole(job.role) === family)), 2);
  return {
    usd: round(total, 2),
    jobs: jobs.length,
    missing: jobs.filter(isMissing).length,
    running: jobs.filter(isLive).length,
    byFamily: { build: familyOf('build'), check: familyOf('check') },
    pricing: facts.accessSource === 'api_key' ? 'api' : 'api-estimate',
    detail: {
      stages: staged.map((row, index) => ({
        stage: row.stage,
        usd: stageCents[index] ?? 0,
        jobs: row.jobs.length,
        missing: row.jobs.filter(isMissing).length,
      })),
      ...modelsOf(jobs, total),
      ...tokensOf(jobs),
      limit: facts.accessSource === 'api_key' ? null : limitOf(jobs),
      sprint:
        scope === 'item'
          ? null
          : { tasks: new Set(jobs.map((job) => job.item)).size, top: topTasksOf(facts) },
    },
  };
}
