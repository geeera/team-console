import type {
  AccountMembershipDto,
  AccountResumePreviewDto,
  AccountStopDetailsDto,
  AccountStopJobDto,
  AccountStopStatusDto,
} from '@shared/contracts';

// Invented accounts, projects and computers for specs and stories.

export const ACCOUNT_FIXTURE_ID = '01M6YSNJ0000000000000000A1';
export const STOP_FIXTURE_ID = '01M6YSNJ00000000000000ST01';

export function membershipFixture(change: Partial<AccountMembershipDto> = {}): AccountMembershipDto {
  return {
    id: ACCOUNT_FIXTURE_ID,
    slug: 'north',
    name: 'Студия Север',
    role: 'owner',
    stoppedAt: null,
    ...change,
  };
}

export function minutesFrom(now: Date, minutes: number): string {
  return new Date(now.getTime() + minutes * 60_000).toISOString();
}

export function stopJobFixture(now: Date, change: Partial<AccountStopJobDto> = {}): AccountStopJobDto {
  return {
    id: 'job-1',
    projectSlug: 'atlas',
    kind: 'task',
    role: 'dev',
    items: [214],
    state: 'waiting',
    runner: { id: 'runner-1', name: 'mac-studio', lastSeenAt: minutesFrom(now, 0) },
    deadlineAt: minutesFrom(now, 95),
    endedAt: null,
    costUsd: null,
    actionsRunUrl: null,
    ...change,
  };
}

export function resumePreviewFixture(change: Partial<AccountResumePreviewDto> = {}): AccountResumePreviewDto {
  return {
    queuedJobs: 5,
    runs: ['atlas'],
    pmMessages: 2,
    pausedProjects: ['storify'],
    budgetStoppedProjects: ['harbor'],
    switchedOffSchedules: ['atlas'],
    ...change,
  };
}

/** A stop with a job in every state: online, silent, in Actions, ended and not started. */
export function stopDetailsFixture(
  now: Date,
  change: Partial<AccountStopDetailsDto> = {},
): AccountStopDetailsDto {
  const jobs = [
    stopJobFixture(now),
    stopJobFixture(now, {
      id: 'job-2',
      projectSlug: 'harbor',
      items: [87],
      runner: { id: 'runner-2', name: 'mac-mini', lastSeenAt: minutesFrom(now, -20) },
    }),
    stopJobFixture(now, {
      id: 'job-3',
      kind: 'review',
      role: 'reviewer',
      items: [],
      state: 'actions',
      runner: { id: 'runner-3', name: 'github-actions', lastSeenAt: null },
      actionsRunUrl: 'https://github.com/example/atlas/actions/runs/1234567890',
    }),
    stopJobFixture(now, { id: 'job-4', items: [201], state: 'ended', endedAt: minutesFrom(now, -4) }),
    stopJobFixture(now, {
      id: 'job-5',
      kind: 'slot-qa',
      role: 'qa',
      items: [],
      state: 'ended',
      endedAt: minutesFrom(now, -3),
      costUsd: 1.4,
    }),
    stopJobFixture(now, {
      id: 'job-6',
      kind: 'orchestrate',
      role: 'pm',
      items: [],
      state: 'not-started',
      runner: null,
      deadlineAt: null,
    }),
  ];
  return {
    id: STOP_FIXTURE_ID,
    stoppedAt: minutesFrom(now, -5),
    stoppedBy: { you: true, name: 'Анна К.' },
    resumedAt: null,
    resumedBy: null,
    jobCount: change.jobs?.length ?? jobs.length,
    jobs,
    outside: [{ projectSlug: 'storify', startedAt: null }],
    preview: resumePreviewFixture(),
    ...change,
  };
}

export function stopStatusFixture(
  now: Date,
  change: Partial<AccountStopDetailsDto> = {},
): AccountStopStatusDto {
  const details = stopDetailsFixture(now, change);
  return { stoppedAt: details.resumedAt === null ? details.stoppedAt : null, details };
}
