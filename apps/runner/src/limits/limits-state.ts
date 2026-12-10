import {
  LIMIT_OBSERVED_BEHIND_MAX_MS,
  LIMIT_RESET_AHEAD_MAX_MS,
  LIMIT_RESET_BEHIND_MAX_MS,
  LIMIT_UTILIZATION_MAX,
  LIMIT_WINDOWS,
  RUNNER_LIMITS_VERSION,
  type LimitSignIn,
  type LimitWindow,
  type RunnerLimitReadingDto,
  type RunnerLimitsReportDto,
} from '@shared/contracts';
import type { StreamRateLimit } from './rate-limit-event';

/**
 * The runner's usage-window report (#1326 S1): the latest reading per window, folded from every `rate_limit_event` of a
 * job's sessions, sent on the heartbeat when it changed and once more before `finish` when unflushed. Pure apart from
 * `JobLimits`, which only remembers what was flushed. This module reads the stream alone: no credential, no config file.
 */

/** Windows `unifiedWindows` never carries: their only percentage is the top-level one, while they are the limiting one. */
const TOP_LEVEL_ONLY: ReadonlySet<LimitWindow> = new Set(['seven_day_opus', 'seven_day_sonnet', 'overage']);

const order = (window: LimitWindow): number => LIMIT_WINDOWS.indexOf(window);

/**
 * `prev` with one event folded in. `unifiedWindows` entries with a status replace their window; the top-level reading
 * names the limiting window (`rateLimitType`) and replaces it with `limiting: true`, borrowing the unified percentage
 * or reset when the top level has none. A window only the top level reports keeps no percentage once it stops limiting.
 * An event with no usable part leaves `prev` as it was.
 */
export function limitsStateOf(
  prev: RunnerLimitsReportDto | null,
  event: StreamRateLimit,
  signIn: LimitSignIn,
  now: Date,
): RunnerLimitsReportDto {
  const at = now.toISOString();
  const byWindow = new Map<LimitWindow, RunnerLimitReadingDto>(
    (prev?.readings ?? []).map((reading) => [reading.window, reading]),
  );
  const unified = new Map(event.windows.map((reading) => [reading.window, reading]));
  const limitingWindow = event.rateLimitType !== null && event.status !== null ? event.rateLimitType : null;
  for (const reading of event.windows) {
    if (reading.status !== null) {
      byWindow.set(reading.window, {
        window: reading.window,
        status: reading.status,
        utilization: reading.utilization,
        resetsAt: reading.resetsAt,
        // Without a top-level reading the event says nothing about which window limits: the last word stands.
        limiting: limitingWindow === null ? (byWindow.get(reading.window)?.limiting ?? false) : false,
        observedAt: at,
      });
    }
  }
  if (limitingWindow !== null && event.status !== null) {
    const same = unified.get(limitingWindow);
    byWindow.set(limitingWindow, {
      window: limitingWindow,
      status: event.status,
      utilization: event.utilization ?? same?.utilization ?? null,
      resetsAt: event.resetsAt ?? same?.resetsAt ?? null,
      limiting: true,
      observedAt: at,
    });
  }
  const anyLimiting = limitingWindow !== null;
  const readings = [...byWindow.values()]
    .map((reading): RunnerLimitReadingDto => {
      if (!anyLimiting || reading.window === limitingWindow || !reading.limiting) {
        return reading;
      }
      // Another window limits now: this one no longer does, and a top-level-only percentage no longer applies to it.
      return {
        ...reading,
        limiting: false,
        utilization: TOP_LEVEL_ONLY.has(reading.window) ? null : reading.utilization,
      };
    })
    .sort((a, b) => order(a.window) - order(b.window));
  return { v: RUNNER_LIMITS_VERSION, signIn, readings };
}

/**
 * What of `report` the console's contract admits at `now`, judged by the contract's own bounds, so one odd reading
 * never refuses the rest. A window whose reset is past the contract's slack has ended, and a reading older than the
 * contract allows says nothing current: both are dropped. A reset too far ahead (an overage window weeks out) is
 * nulled and the window's status kept; a percentage out of range is nulled. A report the console still refuses is
 * dropped by `run-job` as before.
 */
export function sendableOf(report: RunnerLimitsReportDto, now: Date): RunnerLimitsReportDto {
  const at = now.getTime();
  const readings = report.readings.flatMap((reading): RunnerLimitReadingDto[] => {
    const observed = Date.parse(reading.observedAt);
    if (!Number.isFinite(observed) || observed < at - LIMIT_OBSERVED_BEHIND_MAX_MS) {
      return [];
    }
    const reset = reading.resetsAt === null ? null : Date.parse(reading.resetsAt);
    if (reset !== null && (!Number.isFinite(reset) || reset < at - LIMIT_RESET_BEHIND_MAX_MS)) {
      return [];
    }
    const utilization = reading.utilization;
    return [
      {
        ...reading,
        resetsAt: reset !== null && reset > at + LIMIT_RESET_AHEAD_MAX_MS ? null : reading.resetsAt,
        utilization:
          utilization !== null && utilization >= 0 && utilization <= LIMIT_UTILIZATION_MAX
            ? utilization
            : null,
      },
    ];
  });
  return { ...report, readings };
}

/** The report's content without its clock: two reports with the same key say the same thing. */
export function limitsKeyOf(report: RunnerLimitsReportDto): string {
  return JSON.stringify([
    report.signIn,
    report.readings.map((reading) => [
      reading.window,
      reading.status,
      reading.utilization,
      reading.resetsAt,
      reading.limiting,
    ]),
  ]);
}

/**
 * The reset a limit pause should wait for: the latest `resetsAt` among `rejected` windows (every one of them must have
 * reset before a request goes through). `null` when no window is rejected or none says when.
 */
export function limitResetOf(report: RunnerLimitsReportDto | null): Date | null {
  const resets = (report?.readings ?? [])
    .filter((reading) => reading.status === 'rejected' && reading.resetsAt !== null)
    .map((reading) => Date.parse(reading.resetsAt ?? ''))
    .filter((ms) => Number.isFinite(ms));
  return resets.length === 0 ? null : new Date(Math.max(...resets));
}

/** The sign-in a credential kind stands for, as the report names it; no credential is the host's Claude login. */
export function signInOf(credentialKind: string | undefined): LimitSignIn {
  if (
    credentialKind === undefined ||
    credentialKind === 'setup-token' ||
    credentialKind === 'claude-config-dir'
  ) {
    return 'subscription';
  }
  return credentialKind === 'api-key' ? 'api_key' : 'unknown';
}

/** One job's report and what of it the console already has. */
export class JobLimits {
  private report: RunnerLimitsReportDto | null = null;
  private flushedKey: string | null = null;
  private unknownSeen = 0;

  constructor(
    private readonly signIn: LimitSignIn,
    private readonly now: () => Date,
  ) {}

  /** Folds one event in; `true` when the report now says something the console does not have. */
  observe(event: StreamRateLimit): boolean {
    this.unknownSeen += event.unknown;
    this.report = limitsStateOf(this.report, event, this.signIn, this.now());
    return this.pending() !== undefined;
  }

  /** The sendable report (`sendableOf`) when it differs from the last flushed one. */
  pending(): RunnerLimitsReportDto | undefined {
    if (this.report === null) {
      return undefined;
    }
    const sendable = sendableOf(this.report, this.now());
    if (sendable.readings.length === 0) {
      return undefined;
    }
    return limitsKeyOf(sendable) === this.flushedKey ? undefined : sendable;
  }

  /** The console accepted `report`. */
  flushed(report: RunnerLimitsReportDto): void {
    this.flushedKey = limitsKeyOf(report);
  }

  current(): RunnerLimitsReportDto | null {
    return this.report;
  }

  /** Enum values dropped so far (an unknown window or status). */
  unknownCount(): number {
    return this.unknownSeen;
  }
}

/**
 * Says the first event's shape once per runner process (the spike's live-shape check): member names and JSON types,
 * never a value. `log` is the runner's own log; the line never reaches the console.
 */
export function shapeLoggerOnce(): (event: StreamRateLimit, log: (line: string) => void) => void {
  let said = false;
  return (event, log) => {
    if (!said) {
      said = true;
      log(`debug: first rate_limit_event shape: ${event.shape}`);
    }
  };
}
