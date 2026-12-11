import { isUlid } from './account';
import { isCount } from './guards';
import { InputError, checked, isRecord, type InputCheck } from './tracker/inputs';

/**
 * What a task or a run cost (#1326 S2, `GET /api/v1/projects/:slug/cost?item=N | run=<ulid>`): the sum of its jobs'
 * cost through the one per-job figure analytics and `project_spend` use (`JOB_COST_SQL`). The account owner's alone
 * (403 `account-owner-only` otherwise), so a member's screen never shows the row.
 */

/**
 * How to read the figure: `api` is money paid at API prices (an API-key project), `api-estimate` the API-price
 * equivalent of subscription work («по ценам API»).
 */
export const COST_PRICINGS = ['api', 'api-estimate'] as const;
export type CostPricing = (typeof COST_PRICINGS)[number];

export interface ProjectCostDto {
  /** Dollars over the jobs that reported a cost. */
  readonly usd: number;
  /** Jobs that ran or run (a queued or never-started one is not a run). */
  readonly jobs: number;
  /** Ended jobs with no cost figure: the sum is then a floor («не меньше»). */
  readonly missing: number;
  /** Claimed or running jobs: the sum so far. */
  readonly running: number;
  /** The building and checking roles' share (analytics' families); planning roles count in `usd` only. */
  readonly byFamily: { readonly build: number; readonly check: number };
  readonly pricing: CostPricing;
}

/** One selector, never both: a task's number or a run's id. */
export type ProjectCostQuery =
  { readonly kind: 'item'; readonly item: number } | { readonly kind: 'run'; readonly run: string };

const ITEM_NUMBER = /^[1-9][0-9]{0,8}$/;

export function checkProjectCostQuery(
  query: (name: string) => string | undefined,
): InputCheck<ProjectCostQuery> {
  return checked(() => {
    const item = query('item');
    const run = query('run');
    if ((item === undefined) === (run === undefined)) {
      throw new InputError('item', 'name exactly one of item and run');
    }
    if (item !== undefined) {
      if (!ITEM_NUMBER.test(item)) {
        throw new InputError('item', 'item must be a positive whole number');
      }
      return { kind: 'item', item: Number(item) };
    }
    if (!isUlid(run)) {
      throw new InputError('run', 'run must be a run id');
    }
    return { kind: 'run', run };
  });
}

const isUsd = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function isProjectCostDto(value: unknown): value is ProjectCostDto {
  const families = isRecord(value) ? value['byFamily'] : undefined;
  return (
    isRecord(value) &&
    isUsd(value['usd']) &&
    isCount(value['jobs']) &&
    isCount(value['missing']) &&
    isCount(value['running']) &&
    isRecord(families) &&
    isUsd(families['build']) &&
    isUsd(families['check']) &&
    (COST_PRICINGS as readonly unknown[]).includes(value['pricing'])
  );
}
