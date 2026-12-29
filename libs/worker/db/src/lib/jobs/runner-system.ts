import { knownRunnerPlatformOf, type RunnerIsolation, type RunnerPlatform } from '@shared/contracts';

/** A job's runner as a LEFT JOIN reads it: both `null` for a job no runner holds or held. */
export interface RunnerSystemRow {
  readonly isolation: RunnerIsolation | null;
  readonly os: string | null;
}

export const platformOfRow = (row: RunnerSystemRow): RunnerPlatform | null =>
  row.isolation === null ? null : knownRunnerPlatformOf(row.isolation, row.os);
