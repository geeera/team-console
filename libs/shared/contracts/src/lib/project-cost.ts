import { isUlid } from './account';
import { isCount, isNullable, isString } from './guards';
import { isModelId, TOKEN_KINDS, type TokenKind } from './job-usage';
import { InputError, checked, isRecord, type InputCheck } from './tracker/inputs';

/**
 * What a task, a sprint's tasks (#1562) or a run cost (#1326 S2, `GET …/cost?item=N | sprint=N | run=<ulid>`): the sum
 * of its jobs' cost through the one per-job figure analytics and `project_spend` use (`JOB_COST_SQL`). The account
 * owner's alone (403 `account-owner-only` otherwise), so a member's screen never shows the row.
 */

/**
 * How to read the figure: `api` is money paid at API prices (an API-key project), `api-estimate` the API-price
 * equivalent of subscription work («по ценам API»).
 */
export const COST_PRICINGS = ['api', 'api-estimate'] as const;
export type CostPricing = (typeof COST_PRICINGS)[number];

/**
 * The stages a task's jobs fall into (#1562), each job into exactly one, so they add up to the total. `rework` is every
 * job that changes an existing pull request, plus a gate role's checks past the first head it judged.
 */
export const COST_STAGES = ['dev', 'qa', 'review', 'security', 'rework', 'other'] as const;
export type CostStage = (typeof COST_STAGES)[number];

export interface CostStageDto {
  readonly stage: CostStage;
  readonly usd: number;
  readonly jobs: number;
  /** Ended jobs with no cost figure: `usd` is then a floor. */
  readonly missing: number;
}

export interface CostModelDto {
  /** `null`: neither the job nor its role's configuration names a model. */
  readonly model: string | null;
  readonly usd: number;
}

export interface CostTaskDto {
  readonly number: number;
  /** `TC-12` with the project's key prefix, else `#12`. */
  readonly key: string;
  readonly title: string;
  readonly usd: number;
  readonly missing: number;
}

/** What the jobs on one runner took of its weekly limit (#1562): an estimate, `jobs.limit_share` summed. */
export interface CostLimitDto {
  /** `null` when the jobs name no runner the console still knows. */
  readonly runner: string | null;
  /** A fraction of the week; `null` when no job's share is known. */
  readonly share: number | null;
  /** Ended jobs whose share is unknown: `share` is then a floor. */
  readonly unknown: number;
}

/** Why a task or a sprint cost what it did (#1562). The stages, and the models, each add up to `ProjectCostDto.usd`. */
export interface CostDetailDto {
  /** In `COST_STAGES`' order, the stages with a job. */
  readonly stages: readonly CostStageDto[];
  /** Dearest first. */
  readonly models: readonly CostModelDto[];
  /** Jobs with a cost but no split by model: counted under their role's configured model. */
  readonly unsplit: number;
  /** Sums over the jobs that reported a count; `null` when none did. */
  readonly tokens: Readonly<Record<TokenKind, number | null>>;
  /** Ended jobs whose token counts are absent or partial (an old runner's leave subagents out): the sums are floors. */
  readonly tokensMissing: number;
  /** By runner, largest share first; `null` on an API-key project, which spends money and no subscription limit. */
  readonly limit: readonly CostLimitDto[] | null;
  /** A sprint's tasks that had a job, and its dearest; `null` for one task. */
  readonly sprint: { readonly tasks: number; readonly top: readonly CostTaskDto[] } | null;
}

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
  /** `null` for a run. */
  readonly detail: CostDetailDto | null;
}

/** Exactly one selector: a task's number, a sprint's number or a run's id. */
export type ProjectCostQuery =
  | { readonly kind: 'item'; readonly item: number }
  | { readonly kind: 'sprint'; readonly sprint: number }
  | { readonly kind: 'run'; readonly run: string };

const NUMBER = /^[1-9][0-9]{0,8}$/;

function numberOf(field: string, raw: string): number {
  if (!NUMBER.test(raw)) {
    throw new InputError(field, `${field} must be a positive whole number`);
  }
  return Number(raw);
}

export function checkProjectCostQuery(
  query: (name: string) => string | undefined,
): InputCheck<ProjectCostQuery> {
  return checked(() => {
    const item = query('item');
    const sprint = query('sprint');
    const run = query('run');
    if ([item, sprint, run].filter((value) => value !== undefined).length !== 1) {
      throw new InputError('item', 'name exactly one of item, sprint and run');
    }
    if (item !== undefined) {
      return { kind: 'item', item: numberOf('item', item) };
    }
    if (sprint !== undefined) {
      return { kind: 'sprint', sprint: numberOf('sprint', sprint) };
    }
    if (!isUlid(run)) {
      throw new InputError('run', 'run must be a run id');
    }
    return { kind: 'run', run };
  });
}

const isUsd = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const isListOf = (value: unknown, is: (entry: Record<string, unknown>) => boolean): boolean =>
  Array.isArray(value) && value.every((entry) => isRecord(entry) && is(entry));

const isLimitRows = (value: unknown): boolean =>
  isListOf(
    value,
    (row) =>
      isNullable(row['runner'], isString) && isNullable(row['share'], isUsd) && isCount(row['unknown']),
  );

function isCostDetailDto(value: unknown): value is CostDetailDto {
  if (!isRecord(value) || !isRecord(value['tokens'])) {
    return false;
  }
  const { tokens, sprint } = value;
  return (
    isListOf(
      value['stages'],
      (row) =>
        (COST_STAGES as readonly unknown[]).includes(row['stage']) &&
        isUsd(row['usd']) &&
        isCount(row['jobs']) &&
        isCount(row['missing']),
    ) &&
    isListOf(value['models'], (row) => isNullable(row['model'], isModelId) && isUsd(row['usd'])) &&
    isCount(value['unsplit']) &&
    TOKEN_KINDS.every((kind) => isNullable(tokens[kind], isCount)) &&
    isCount(value['tokensMissing']) &&
    (value['limit'] === null || isLimitRows(value['limit'])) &&
    (sprint === null ||
      (isRecord(sprint) &&
        isCount(sprint['tasks']) &&
        isListOf(
          sprint['top'],
          (row) =>
            isCount(row['number']) &&
            isString(row['key']) &&
            isString(row['title']) &&
            isUsd(row['usd']) &&
            isCount(row['missing']),
        )))
  );
}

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
    (COST_PRICINGS as readonly unknown[]).includes(value['pricing']) &&
    isNullable(value['detail'], isCostDetailDto)
  );
}
