import {
  RUNNER_ONLINE_WINDOW_SECONDS,
  type AccountStopDetailsDto,
  type AccountStopJobDto,
  type AccountStopJobState,
} from '@shared/contracts';

/** The jobs of a stop as the page lists them, in its order. */
export interface AccountStopGroups {
  readonly waiting: readonly AccountStopJobDto[];
  readonly actions: readonly AccountStopJobDto[];
  /** Newest report first. */
  readonly ended: readonly AccountStopJobDto[];
  readonly notStarted: readonly AccountStopJobDto[];
}

export function accountStopGroupsOf(jobs: readonly AccountStopJobDto[]): AccountStopGroups {
  const inState = (state: AccountStopJobState): AccountStopJobDto[] =>
    jobs.filter((job) => job.state === state);
  return {
    waiting: inState('waiting'),
    actions: inState('actions'),
    ended: inState('ended').sort((a, b) => timeOf(b.endedAt) - timeOf(a.endedAt)),
    notStarted: inState('not-started'),
  };
}

function timeOf(at: string | null): number {
  return at === null ? 0 : Date.parse(at);
}

/**
 * What is known of a job whose computer has not answered. Only words change with time: a silent computer or a passed
 * limit never makes a job an ended one.
 */
export type WaitingState = 'online' | 'offline' | 'overdue';

export function waitingStateOf(
  job: Pick<AccountStopJobDto, 'runner' | 'deadlineAt'>,
  now: number,
): WaitingState {
  const seenAt = job.runner?.lastSeenAt ?? null;
  if (seenAt !== null && now - Date.parse(seenAt) <= RUNNER_ONLINE_WINDOW_SECONDS * 1000) {
    return 'online';
  }
  return job.deadlineAt !== null && now > Date.parse(job.deadlineAt) ? 'overdue' : 'offline';
}

/**
 * A job of a lifted stop that may still be running: its computer has not reported the end and the job's own time limit
 * has not passed.
 */
export function mayStillRun(job: Pick<AccountStopJobDto, 'state' | 'deadlineAt'>, now: number): boolean {
  return (
    (job.state === 'waiting' || job.state === 'actions') &&
    (job.deadlineAt === null || now <= Date.parse(job.deadlineAt))
  );
}

/** What one read added to the one before, for a single announcement; `null` when no computer answered in between. */
export interface AccountStopNews {
  readonly ended: number;
  readonly runners: readonly string[];
  readonly stillWaiting: number;
  /** Jobs in GitHub Actions, whose end the console does not see. */
  readonly inActions: number;
}

export function accountStopNewsOf(
  before: AccountStopDetailsDto,
  after: AccountStopDetailsDto,
): AccountStopNews | null {
  if (before.id !== after.id) {
    return null;
  }
  const wereOpen = new Set(before.jobs.filter((job) => job.state !== 'ended').map((job) => job.id));
  const answered = after.jobs.filter((job) => job.state === 'ended' && wereOpen.has(job.id));
  return answered.length === 0
    ? null
    : {
        ended: answered.length,
        runners: [...new Set(answered.flatMap((job) => (job.runner === null ? [] : [job.runner.name])))],
        stillWaiting: after.jobs.filter((job) => job.state === 'waiting').length,
        inActions: after.jobs.filter((job) => job.state === 'actions').length,
      };
}
