import { isCount, isTimestamp } from './guards';
import { checkRunnerLimitsReport, type RunnerLimitsReportDto } from './runner-limits';
import { InputError, checked, isRecord, record, type InputCheck } from './tracker/inputs';

/**
 * A live job's watch state as the runner reports it on the heartbeat (#1320 S1, `jobs.watch`, migration 0063): how full
 * the session's context is, how many sessions and restarts the job has had. Numbers and enums only, so nothing a model
 * or a person wrote can travel through it; the runner is the only writer (its own JWT, the job it holds).
 */

export const JOB_WATCH_STATES = [
  'ok',
  'near-limit',
  'handoff',
  'restarting',
  'silent',
  'nudged',
  'escalated',
] as const;
export type JobWatchState = (typeof JOB_WATCH_STATES)[number];
export const isJobWatchState = (value: unknown): value is JobWatchState =>
  (JOB_WATCH_STATES as readonly unknown[]).includes(value);

/**
 * `finish.metrics.stall` (#1320 S2): the stall watcher nudged the job and it then reported, or it escalated to the
 * owner. Absent when the watcher never acted; the console's Needs-you rows read `escalated` from `jobs.result`.
 */
export const JOB_STALL_OUTCOMES = ['nudged', 'escalated'] as const;
export type JobStallOutcome = (typeof JOB_STALL_OUTCOMES)[number];
export const isJobStallOutcome = (value: unknown): value is JobStallOutcome =>
  (JOB_STALL_OUTCOMES as readonly unknown[]).includes(value);

/** The DTO's schema version; a runner and a console of different versions refuse each other's other shapes. */
export const JOB_WATCH_VERSION = 1;

/** `jobs.watch`'s CHECK bound; a valid DTO is far below it. */
export const JOB_WATCH_MAX_BYTES = 1024;

export interface JobWatchDto {
  readonly v: typeof JOB_WATCH_VERSION;
  readonly state: JobWatchState;
  /** The newest main-loop request's prompt size; 0 before the session's first assistant message. */
  readonly contextTokens: number;
  /** The limit in force for this job: the configured threshold, capped by the model's known window. */
  readonly contextLimit: number;
  /** 1 + restarts. */
  readonly sessions: number;
  readonly restarts: number;
  readonly nudges: number;
  readonly compactions: number;
  readonly silentForSeconds: number | null;
  /** The runner's clock, an ISO instant. */
  readonly at: string;
}

const JOB_WATCH_KEYS = [
  'v',
  'state',
  'contextTokens',
  'contextLimit',
  'sessions',
  'restarts',
  'nudges',
  'compactions',
  'silentForSeconds',
  'at',
] as const;

const COUNT_KEYS = [
  'contextTokens',
  'contextLimit',
  'sessions',
  'restarts',
  'nudges',
  'compactions',
] as const;

/** Every member present, no other: an unknown member is refused rather than stored. */
export function checkJobWatch(body: unknown): InputCheck<JobWatchDto> {
  return checked(() => {
    const fields = record(body, JOB_WATCH_KEYS);
    for (const key of JOB_WATCH_KEYS) {
      if (!Object.hasOwn(fields, key)) {
        throw new InputError(key, `${key} is required`);
      }
    }
    if (fields['v'] !== JOB_WATCH_VERSION) {
      throw new InputError('v', `v must be ${String(JOB_WATCH_VERSION)}`);
    }
    if (!isJobWatchState(fields['state'])) {
      throw new InputError('state', 'state is not one of the allowed values');
    }
    for (const key of COUNT_KEYS) {
      if (!isCount(fields[key])) {
        throw new InputError(key, `${key} must be a non-negative whole number`);
      }
    }
    if (fields['silentForSeconds'] !== null && !isCount(fields['silentForSeconds'])) {
      throw new InputError(
        'silentForSeconds',
        'silentForSeconds must be null or a non-negative whole number',
      );
    }
    if (typeof fields['at'] !== 'string' || fields['at'].length > 40 || !isTimestamp(fields['at'])) {
      throw new InputError('at', 'at must be an ISO instant');
    }
    return fields as unknown as JobWatchDto;
  });
}

export const isJobWatchDto = (value: unknown): value is JobWatchDto => checkJobWatch(value).ok;

/**
 * `POST /api/v1/runner/jobs/:id/heartbeat`: an empty body stays valid (an older runner sends `{}`). `limits` (#1326) is
 * the runner's usage-window report; a bad one refuses the whole beat, so a broken runner shows as one.
 */
export interface HeartbeatInput {
  readonly watch?: JobWatchDto;
  readonly limits?: RunnerLimitsReportDto;
}

/** `now` is the server's clock for the report's time bounds. */
export function checkHeartbeatInput(body: unknown, now: Date = new Date()): InputCheck<HeartbeatInput> {
  return checked(() => {
    const fields = record(body, ['watch', 'limits']);
    let input: HeartbeatInput = {};
    if (fields['watch'] !== undefined) {
      if (!isRecord(fields['watch'])) {
        throw new InputError('watch', 'watch must be a JSON object');
      }
      const watch = checkJobWatch(fields['watch']);
      if (!watch.ok) {
        throw new InputError(`watch.${watch.field}`, watch.detail);
      }
      input = { watch: watch.value };
    }
    if (fields['limits'] !== undefined) {
      if (!isRecord(fields['limits'])) {
        throw new InputError('limits', 'limits must be a JSON object');
      }
      const limits = checkRunnerLimitsReport(fields['limits'], now);
      if (!limits.ok) {
        throw new InputError(`limits.${limits.field}`, limits.detail);
      }
      input = { ...input, limits: limits.value };
    }
    return input;
  });
}
