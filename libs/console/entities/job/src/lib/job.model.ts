import type { IconName, StatusCardTone } from '@console/shared/ui';
import { withoutInvisibles } from '@shared/plain-text';
import {
  ACTIONS_DISPATCH_FAILED,
  ACTIONS_NO_SHOW,
  KIND_NOT_RUN,
  type JobDto,
  type JobEventDto,
  type JobKind,
  type JobState,
} from '@shared/contracts';

/**
 * The kinds Run now offers (#464, ADR 0008 row 2-E): the ones `POST …/jobs` runs from the kind alone. `review` needs
 * items and a role, `chat` a message, `kickoff` and `import` belong to a project's start and its cutover, so the
 * picker leaves them to the flows that carry their payload.
 */
export const RUN_NOW_KINDS = [
  'slot-pm',
  'slot-dev',
  'slot-qa',
  'burn',
  'audit',
  'digest',
] as const satisfies readonly JobKind[];
export type RunNowKind = (typeof RUN_NOW_KINDS)[number];

/** A job still in the queue or held by a runner; every other state is final (the 0022 trigger keeps it so). */
export const LIVE_JOB_STATES: readonly JobState[] = ['queued', 'claimed', 'running'];

export function isLiveJob(job: JobDto): boolean {
  return LIVE_JOB_STATES.includes(job.state);
}

/** A runner holds the job (claimed or running): its events are worth reading. */
export function isHeldJob(job: JobDto): boolean {
  return job.state === 'claimed' || job.state === 'running';
}

/** Held jobs first, then the queue in the order it is served (oldest first). */
export function currentJobsOf(jobs: readonly JobDto[]): readonly JobDto[] {
  const byAge = (a: JobDto, b: JobDto): number =>
    a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  return [...jobs.filter(isHeldJob).sort(byAge), ...jobs.filter((job) => job.state === 'queued').sort(byAge)];
}

/** How many ended jobs the view lists under the current ones. */
export const RECENT_JOBS_LIMIT = 5;

/** The jobs that ended, newest first (the Worker lists newest first; ids are ULIDs, so they sort by time). */
export function recentJobsOf(jobs: readonly JobDto[], limit = RECENT_JOBS_LIMIT): readonly JobDto[] {
  return jobs
    .filter((job) => !isLiveJob(job))
    .sort((a, b) => b.id.localeCompare(a.id))
    .slice(0, limit);
}

/**
 * The board's "Run log" tile for a console-tracker project (#464): what the queue says right now.
 * `running` — a runner holds a job; `queued` — jobs wait and none is held; otherwise the newest ended job's outcome
 * (`failed` covers `failed` and `lost`, `notStarted` a kind the runner refused; `cancelled` reads as `finished`, nothing failed), or `none` before any job.
 */
export type JobsTileState = 'running' | 'queued' | 'failed' | 'notStarted' | 'finished' | 'none';

export interface JobsTile {
  readonly state: JobsTileState;
  /** The kind of the job the state is about; `null` for `none`. */
  readonly kind: JobKind | null;
  /** Jobs in that state: held or queued for the first two, otherwise 1 (or 0 for `none`). */
  readonly count: number;
}

export function jobsTileOf(jobs: readonly JobDto[]): JobsTile {
  const current = currentJobsOf(jobs);
  const held = current.filter(isHeldJob);
  const first = current[0];
  if (held.length > 0 && first !== undefined) {
    return { state: 'running', kind: first.kind, count: held.length };
  }
  if (first !== undefined) {
    return { state: 'queued', kind: first.kind, count: current.length };
  }
  const last = recentJobsOf(jobs, 1)[0];
  if (last === undefined) {
    return { state: 'none', kind: null, count: 0 };
  }
  return {
    state: isRefusedJob(last)
      ? 'notStarted'
      : last.state === 'failed' || last.state === 'lost'
        ? 'failed'
        : 'finished',
    kind: last.kind,
    count: 1,
  };
}

/** One glyph per tile state, so the tile reads without its colour. */
export const JOBS_TILE_ICONS: Readonly<Record<JobsTileState, IconName>> = {
  running: 'play',
  queued: 'clock',
  failed: 'alert',
  notStarted: 'clock',
  finished: 'check',
  none: 'minus',
};

/** One glyph per job state. */
export const JOB_STATE_ICONS: Readonly<Record<JobState, IconName>> = {
  queued: 'clock',
  claimed: 'play',
  running: 'play',
  finished: 'check',
  failed: 'x',
  lost: 'alert',
  cancelled: 'minus',
};

/**
 * The runner does not run this kind of job (#1734): it ended as `failed`, but nothing ran, nothing broke and it counts
 * towards no pause, so the console never words it as a failure. A finish that reports anything beside the reason did run.
 */
export function isRefusedJob(job: Pick<JobDto, 'state' | 'result'>): boolean {
  const metrics = metricsOf(job);
  return job.state === 'failed' && metrics['reason'] === KIND_NOT_RUN && Object.keys(metrics).length === 1;
}

/** The i18n key of a job's state as the owner reads it. */
export function jobStateKeyOf(job: Pick<JobDto, 'state' | 'result'>): string {
  return `jobs.state.${isRefusedJob(job) ? 'notStarted' : job.state}`;
}

/** The glyph beside those words. */
export function jobStateIconOf(job: Pick<JobDto, 'state' | 'result'>): IconName {
  return isRefusedJob(job) ? 'clock' : JOB_STATE_ICONS[job.state];
}

const JOB_STATE_TONES: Readonly<Record<JobState, StatusCardTone>> = {
  queued: 'neutral',
  claimed: 'warning',
  running: 'warning',
  finished: 'success',
  failed: 'danger',
  lost: 'danger',
  cancelled: 'neutral',
};

/** The colour of both: a card's and a chip's. */
export function jobStateToneOf(job: Pick<JobDto, 'state' | 'result'>): StatusCardTone {
  return isRefusedJob(job) ? 'neutral' : JOB_STATE_TONES[job.state];
}

/** Runner text is shown as one bounded line of plain text, never markup. */
export const JOB_TEXT_MAX_LENGTH = 500;

function plainLine(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const line = withoutInvisibles(value).replace(/\s+/g, ' ').trim();
  if (line === '') {
    return null;
  }
  return line.length > JOB_TEXT_MAX_LENGTH ? `${line.slice(0, JOB_TEXT_MAX_LENGTH - 1)}…` : line;
}

/** The payload members a runner's event carries its words in, in the order the view prefers them. */
const TEXT_MEMBERS = ['line', 'message', 'summary', 'text', 'reason', 'skill'] as const;

/**
 * The words of one event (#464): its first text member, as plain text for interpolation only. The Worker already ran
 * every string through the shared redactor (loose mode) before it stored it; this only makes it one safe line.
 */
export function jobEventTextOf(event: JobEventDto): string | null {
  for (const member of TEXT_MEMBERS) {
    const line = plainLine(event.payload[member]);
    if (line !== null) {
      return line;
    }
  }
  return null;
}

/** An ended job's summary (`result.summary`), or the Worker's reason (`lost`), as one plain line. */
export function jobSummaryOf(job: JobDto): string | null {
  // The console's own code word, not a runner's text: the card and the run say it in the reader's language.
  if (isCancelledByStop(job)) {
    return null;
  }
  return plainLine(job.result?.['summary']) ?? plainLine(job.result?.['reason']);
}

/** When "Stop everything" (#1559) cancelled the job; `null` for every other one. */
export function cancelledByStopAt(job: Pick<JobDto, 'state' | 'result' | 'finishedAt'>): string | null {
  return isCancelledByStop(job) ? job.finishedAt : null;
}

/** "Stop everything" (#1559) cancelled the job. */
export function isCancelledByStop(job: Pick<JobDto, 'state' | 'result'>): boolean {
  return job.state === 'cancelled' && job.result?.['reason'] === 'account-stopped';
}

/** The runner named by id when the account's runners are known; a short id otherwise (a member cannot list them). */
export function runnerLabelOf(runnerId: string, names: ReadonlyMap<string, string>): string {
  return names.get(runnerId) ?? `…${runnerId.slice(-6)}`;
}

/**
 * A failed Actions job that never reached a runner (#670): its `workflow_dispatch` call failed or no run came for it.
 * Both point at the repository's setup, so the job view links to the setup page (#871); an agent failure does not.
 */
export function isActionsSetupFailure(job: JobDto): boolean {
  return job.dispatch === 'actions' && job.state === 'failed' && failureReasonOf(job) !== 'other';
}

function metricsOf(job: Pick<JobDto, 'result'>): Readonly<Record<string, unknown>> {
  const metrics = job.result?.['metrics'];
  return typeof metrics === 'object' && metrics !== null ? (metrics as Record<string, unknown>) : {};
}

function failureReasonOf(job: JobDto): 'dispatch-failed' | 'actions-no-show' | 'other' {
  const { reason } = metricsOf(job);
  return reason === ACTIONS_DISPATCH_FAILED || reason === ACTIONS_NO_SHOW ? reason : 'other';
}

/** Where a project's first jobs on GitHub Actions stand (#871, UX spec §3.6). */
export type ActionsFirstJob =
  | { readonly kind: 'waiting' }
  | { readonly kind: 'done'; readonly at: string }
  | { readonly kind: 'failed'; readonly reason: 'dispatch-failed' | 'actions-no-show' | 'other' };

/**
 * The first-job signal from the jobs the console already reads (newest first, a bounded window): any finished Actions
 * job is a success, else the newest ended one that failed, else the first is still on its way. Needs no API of its own.
 */
export function actionsFirstJobOf(jobs: readonly JobDto[]): ActionsFirstJob {
  const actions = jobs.filter((job) => job.dispatch === 'actions');
  const finished = actions.find((job) => job.state === 'finished' && job.finishedAt !== null);
  if (finished?.finishedAt) {
    return { kind: 'done', at: finished.finishedAt };
  }
  const failed = actions.find((job) => job.state === 'failed' || job.state === 'lost');
  if (failed === undefined) {
    return { kind: 'waiting' };
  }
  return { kind: 'failed', reason: failureReasonOf(failed) };
}
