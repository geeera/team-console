import type { RunnerLaunchRefusal } from '@shared/contracts';

/**
 * Why the runner refused to launch a job (ADR 0008 decisions 4, 5, 7, 8). Each is a `failed` finish with
 * `metrics.reason`, never a silent fallback. The message names keys and variable names only, never a value.
 */
export type LaunchRefusalReason = RunnerLaunchRefusal;

export class LaunchRefusal extends Error {
  constructor(
    readonly reason: LaunchRefusalReason,
    message: string,
  ) {
    super(message);
    this.name = 'LaunchRefusal';
  }
}
