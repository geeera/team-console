import type { AccessSource, ProjectCostDto, RunnerSpendDto } from '@shared/contracts';
import type { CostRoleRecord, RunnerCostRecord } from '@worker/db';
import { familyOfRole } from './analytics.model';

/** Cents are what the screens show; summing many floats otherwise leaves `12.399999999`. */
const toCents = (usd: number): number => Math.round(usd * 100) / 100;

/**
 * A run's cost (#1326 S2; a task's or a sprint's: `taskCostOf`) from its per-role rows: the total, the build and check families (analytics'
 * `familyOfRole`) and how to read the figure — API prices paid on an API-key project, the API-price equivalent on a
 * subscription one.
 */
export function runCostOf(rows: readonly CostRoleRecord[], accessSource: AccessSource): ProjectCostDto {
  const sum = (pick: (row: CostRoleRecord) => number, only?: 'build' | 'check'): number =>
    rows
      .filter((row) => only === undefined || familyOfRole(row.role) === only)
      .reduce((total, row) => total + pick(row), 0);
  return {
    usd: toCents(sum((row) => row.usd)),
    jobs: sum((row) => row.jobs),
    missing: sum((row) => row.missing),
    running: sum((row) => row.running),
    byFamily: {
      build: toCents(sum((row) => row.usd, 'build')),
      check: toCents(sum((row) => row.usd, 'check')),
    },
    pricing: accessSource === 'api_key' ? 'api' : 'api-estimate',
    detail: null,
  };
}

/**
 * An API-key runner's spend (#1326 S2): today, the last 7 local days and this month, plus one bar per day. `dayStarts`
 * are the 7 local midnights, oldest first; `monthStart` the month's local midnight.
 */
export function runnerSpendOf(
  costs: readonly RunnerCostRecord[],
  dayStarts: readonly string[],
  monthStart: string,
): RunnerSpendDto {
  const [weekStart] = dayStarts;
  const days = dayStarts.map((from, index) => {
    const to = dayStarts[index + 1];
    const usd = costs
      .filter((cost) => cost.finishedAt >= from && (to === undefined || cost.finishedAt < to))
      .reduce((total, cost) => total + cost.usd, 0);
    return { from, usd: toCents(usd) };
  });
  const since = (from: string | undefined): number =>
    from === undefined
      ? 0
      : toCents(costs.filter((cost) => cost.finishedAt >= from).reduce((total, cost) => total + cost.usd, 0));
  return {
    today: days.at(-1)?.usd ?? 0,
    week: since(weekStart),
    month: since(monthStart),
    days,
  };
}
