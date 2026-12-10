import type { ChipTone } from '@console/shared/ui';
import { isJobWatchDto, type JobDto, type JobWatchState } from '@shared/contracts';
import { isLeaseLapsed } from './run-view.model';

/** A watch state the run view shows as a chip; `ok` never gets one. */
export type JobWatchChipState = Exclude<JobWatchState, 'ok'>;

/** Tones of the S16/S17 chips (UX addendum to #1036, #1338 §3): the runner's own judgement, never recomputed here. */
export const JOB_WATCH_TONES: Readonly<Record<JobWatchChipState, ChipTone>> = {
  'near-limit': 'warning',
  handoff: 'neutral',
  restarting: 'neutral',
  silent: 'warning',
  nudged: 'warning',
  escalated: 'danger',
};

export interface JobWatchChip {
  readonly state: JobWatchChipState;
  readonly tone: ChipTone;
  /** `run.watch.state.<state>`. */
  readonly key: string;
  /** `silent`: how long the session has been quiet; `null` for every other state. */
  readonly silentForMs: number | null;
  /** `nudged`: how often the runner reminded it; `null` for every other state. */
  readonly nudges: number | null;
}

/** The context fill of a held job: shown once the session has replied and the runner reports its limit. */
export interface JobWatchContext {
  readonly used: number;
  readonly limit: number;
  /** Only `> 1` is shown («· сессия 2»). */
  readonly sessions: number;
}

/**
 * What the run view shows of a job's watch (S16/S17): `live` for a held job (the context line and at most one chip),
 * `finished` for a final job whose metrics say the watcher acted (the counts line and the S17d chip), else `null`.
 */
export type JobWatchView =
  | {
      readonly kind: 'live';
      readonly context: JobWatchContext | null;
      readonly chip: JobWatchChip | null;
    }
  | {
      readonly kind: 'finished';
      /** `null` when the job had one session and no reminder: only the S17d chip is shown then. */
      readonly counts: {
        readonly sessions: number;
        readonly restarts: number;
        readonly nudges: number;
      } | null;
      readonly isEscalated: boolean;
    };

const FINAL: ReadonlySet<JobDto['state']> = new Set(['finished', 'failed', 'lost', 'cancelled']);

/** A count the runner sent, or `fallback` for a missing or malformed one (an older runner, a foreign shape). */
function countOf(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function metricsOf(job: Pick<JobDto, 'result'>): Readonly<Record<string, unknown>> {
  const metrics = job.result?.['metrics'];
  return typeof metrics === 'object' && metrics !== null && !Array.isArray(metrics)
    ? (metrics as Record<string, unknown>)
    : {};
}

function finishedViewOf(job: Pick<JobDto, 'result'>): JobWatchView | null {
  const metrics = metricsOf(job);
  const sessions = Math.max(1, countOf(metrics['sessions'], 1));
  const restarts = countOf(metrics['restarts'], 0);
  const nudges = countOf(metrics['nudges'], 0);
  const isEscalated = metrics['stall'] === 'escalated';
  const hasHistory = sessions > 1 || nudges > 0;
  if (!hasHistory && !isEscalated) {
    return null;
  }
  return { kind: 'finished', counts: hasHistory ? { sessions, restarts, nudges } : null, isEscalated };
}

/**
 * The watch line of one job (#1320 S3, UX addendum §3 show and hide rules). A held job reads `job.watch` (absent,
 * null or malformed: nothing, so an older runner looks as today); a final job reads `result.metrics`; a queued one
 * shows nothing. A lapsed lease (S11) keeps the numbers but hides the chip, because the state is no longer known.
 */
export function jobWatchViewOf(
  job: Pick<JobDto, 'state' | 'leaseUntil' | 'result' | 'watch'>,
  nowMs: number,
): JobWatchView | null {
  if (FINAL.has(job.state)) {
    return finishedViewOf(job);
  }
  if (job.state !== 'claimed' && job.state !== 'running') {
    return null;
  }
  const watch = job.watch;
  if (watch === undefined || watch === null || !isJobWatchDto(watch)) {
    return null;
  }
  const context: JobWatchContext | null =
    watch.contextTokens > 0 && watch.contextLimit > 0
      ? { used: watch.contextTokens, limit: watch.contextLimit, sessions: watch.sessions }
      : null;
  const state = watch.state;
  const chip: JobWatchChip | null =
    state === 'ok' || isLeaseLapsed(job, nowMs)
      ? null
      : {
          state,
          tone: JOB_WATCH_TONES[state],
          key: `run.watch.state.${state}`,
          silentForMs: state === 'silent' ? (watch.silentForSeconds ?? 0) * 1000 : null,
          nudges: state === 'nudged' ? watch.nudges : null,
        };
  return context === null && chip === null ? null : { kind: 'live', context, chip };
}
