import { isRecord } from './tracker/inputs';

/**
 * What a job used, by model (#1562): the CLI's `modelUsage`, which counts subagents too, reported in the `finish`
 * metrics under `modelUsage`. It says what the job cost, so it is the account owner's alone like the total
 * (`JOB_COST_METRIC_KEYS`).
 */
export const JOB_MODEL_USAGE_METRIC = 'modelUsage';

/** Models one job may report: a bound, so the list never crowds the rest of the metrics out of their size limit. */
export const JOB_MODEL_USAGE_MAX = 16;

export const TOKEN_KINDS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];
/** `null` where the CLI gave no count: unknown, never zero. */
export type TokenCounts = Readonly<Record<TokenKind, number | null>>;

export interface JobModelUsage {
  readonly model: string;
  /** The model's part of the job's estimated cost; `null` when the CLI gave none. */
  readonly usd: number | null;
  readonly tokens: TokenCounts;
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,99}$/;
/** Shape only: ids of other providers (`us.anthropic.…`, `…@date`, `…[1m]`) are names the console shows as they are. */
export const isModelId = (value: unknown): value is string =>
  typeof value === 'string' && MODEL_ID.test(value);

const isTokenCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isUsd = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

function entryOf(value: unknown): JobModelUsage | null {
  if (!isRecord(value) || !isModelId(value['model']) || !isRecord(value['tokens'])) {
    return null;
  }
  const { usd, tokens } = value;
  const countOf = (kind: TokenKind): number | null => {
    const count = tokens[kind];
    return isTokenCount(count) ? count : null;
  };
  return {
    model: value['model'],
    usd: isUsd(usd) ? usd : null,
    tokens: {
      input: countOf('input'),
      output: countOf('output'),
      cacheRead: countOf('cacheRead'),
      cacheWrite: countOf('cacheWrite'),
    },
  };
}

/**
 * A job's usage by model from its stored `finish` metrics; `null` when it has none (a runner before #1562, a lost job).
 * Read leniently, not refused at `finish`: a malformed split must not cost the job its result. One bad entry voids the
 * whole split, since the rest would read as the full picture.
 */
export function jobModelUsageOf(metrics: unknown): readonly JobModelUsage[] | null {
  const raw = isRecord(metrics) ? metrics[JOB_MODEL_USAGE_METRIC] : undefined;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > JOB_MODEL_USAGE_MAX) {
    return null;
  }
  const entries = raw.map(entryOf).filter((entry) => entry !== null);
  const isWhole = entries.length === raw.length;
  const areDistinct = new Set(entries.map((entry) => entry.model)).size === entries.length;
  return isWhole && areDistinct ? entries : null;
}
