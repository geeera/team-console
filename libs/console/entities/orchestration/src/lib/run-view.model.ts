import type {
  JobDto,
  JobState,
  OrchestrationRunDto,
  OrchestrationRunStepDto,
  RunnerAvailability,
  TeamState,
} from '@shared/contracts';

/** A run with nothing live and no step queued this long has stopped moving (UX spec #1036, D5, S12). */
export const RUN_STALLED_AFTER_MS = 10 * 60_000;

/**
 * Where the run view stands (UX spec #1036 §5): `never` no run and none remembered (S0); `ended` no run, the last one
 * remembered (S7–S9); `starting` the first step is queued (S1); `step` a step is live (S2); `children` the step's
 * children work (S3); `between` everything settled and the next step is due (S3b); `stalled` the same for longer than
 * `RUN_STALLED_AFTER_MS` (S12); `waiting` the run waits for the owner (S4); `stopping` a graceful stop (S13).
 */
export type RunPhase =
  | 'never'
  | 'ended'
  | 'starting'
  | 'step'
  | 'children'
  | 'between'
  | 'stalled'
  | 'waiting'
  | 'stopping';

const LIVE: ReadonlySet<JobState> = new Set(['queued', 'claimed', 'running']);
export const isLiveJob = (job: Pick<JobDto, 'state'>): boolean => LIVE.has(job.state);

/** The run's live children (tasks and reviews), from the steps the view lists. */
export function liveChildrenOf(steps: readonly OrchestrationRunStepDto[]): number {
  return steps.reduce((sum, step) => sum + step.children.filter((child) => isLiveJob(child.job)).length, 0);
}

export function runPhaseOf(run: OrchestrationRunDto, nowMs: number): RunPhase {
  const { orchestration } = run;
  switch (orchestration.state) {
    case 'idle':
      return run.lastRun === null ? 'never' : 'ended';
    case 'waiting-owner':
      return 'waiting';
    case 'stopping':
      return 'stopping';
    case 'running':
      break;
  }
  const liveStep = run.steps.find((step) => step.job.id === orchestration.liveStepId);
  if (liveStep !== undefined) {
    return liveStep.n === 1 && liveStep.job.state === 'queued' ? 'starting' : 'step';
  }
  const { queued, running } = orchestration.children;
  if (queued + running > 0 || liveChildrenOf(run.steps) > 0) {
    return 'children';
  }
  const movedAt = run.updatedAt === null ? Number.NaN : Date.parse(run.updatedAt);
  return Number.isFinite(movedAt) && nowMs - movedAt > RUN_STALLED_AFTER_MS ? 'stalled' : 'between';
}

/** The run's one sentence (the Now line), or `null` where a block of its own says it. */
export interface NowLine {
  readonly key: string;
  readonly params: Readonly<Record<string, string>>;
}

export function nowLineOf(run: OrchestrationRunDto, phase: RunPhase, max: number): NowLine | null {
  const { children, steps } = run.orchestration;
  switch (phase) {
    case 'never':
      return { key: 'orchestration.state.idle', params: {} };
    case 'starting':
      return { key: 'run.state.starting', params: {} };
    case 'step':
      return { key: 'run.state.step', params: { n: String(steps), max: String(max) } };
    case 'children':
      return {
        key: 'run.state.children',
        params: {
          running: String(children.running),
          queued: String(children.queued),
          finished: String(children.finished),
        },
      };
    case 'between':
      return { key: 'run.state.between', params: {} };
    case 'waiting':
      return { key: 'run.state.waiting', params: {} };
    case 'stopping':
      return { key: 'orchestration.state.stopping', params: {} };
    case 'ended':
    case 'stalled':
      return null;
  }
}

/** S1: the first step waits for a runner that is away; `null` while one is ready or unknown. */
export function startingOfflineKeyOf(phase: RunPhase, availability: RunnerAvailability | null): string | null {
  const isAway = availability === 'offline' || availability === 'paused' || availability === 'team-paused';
  return phase === 'starting' && isAway ? 'run.state.startingOffline' : null;
}

/** S5: why development is paused, as the run view words it; `null` while the team runs. */
export function pauseReasonKeyOf(state: TeamState | null): string | null {
  switch (state) {
    case 'paused-by-team':
      return 'run.pauseReason.failures';
    case 'paused-by-budget':
      return 'run.pauseReason.budget';
    case 'paused-by-owner':
      return 'run.pauseReason.owner';
    default:
      return null;
  }
}

/** S11: a held job whose runner has not renewed its lease in time. */
export function isLeaseLapsed(job: Pick<JobDto, 'state' | 'leaseUntil'>, nowMs: number): boolean {
  if ((job.state !== 'claimed' && job.state !== 'running') || job.leaseUntil === null) {
    return false;
  }
  const until = Date.parse(job.leaseUntil);
  return Number.isFinite(until) && nowMs > until;
}

/** How long a running job has run, from its start (else its claim); `null` for a job not held. */
export function elapsedMsOf(job: Pick<JobDto, 'state' | 'startedAt' | 'claimedAt'>, nowMs: number): number | null {
  if (job.state !== 'claimed' && job.state !== 'running') {
    return null;
  }
  const since = Date.parse(job.startedAt ?? job.claimedAt ?? '');
  return Number.isFinite(since) ? Math.max(0, nowMs - since) : null;
}

/**
 * What a job's runner or model said, as one bounded plain line: `result.summary`, else the reason the console
 * recorded (a cancel, a loss). Never markup; the caller interpolates it with `dir="auto"`.
 */
export function jobOutcomeTextOf(job: Pick<JobDto, 'result'>): string | null {
  const summary = job.result?.['summary'];
  if (typeof summary === 'string' && summary.trim() !== '') {
    return summary;
  }
  return null;
}

/** The step's outcome label (UX spec #1036 §5.1 `run.step.next.*`): only for a step that finished. */
export function stepNextKeyOf(step: Pick<OrchestrationRunStepDto, 'job' | 'next'>): string | null {
  if (step.job.state !== 'finished') {
    return null;
  }
  return `run.step.next.${step.next ?? 'none'}`;
}
