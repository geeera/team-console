import {
  checkAccountResumeInput,
  isAccountResumeDto,
  isAccountStopDto,
  isAccountStopStatusDto,
  type AccountStopStatusDto,
} from './account-stop';

describe('checkAccountResumeInput', () => {
  const stopId = '01M6YSNJ00000000000000ST01';

  it('takes the id of a stop', () => {
    expect(checkAccountResumeInput({ stopId })).toEqual({ ok: true, value: { stopId } });
  });

  it.each([[undefined], [null], [{}], [{ stopId: 'latest' }], [{ stopId: 7 }], [{ stopId, all: true }]])(
    'refuses %j',
    (body) => {
      expect(checkAccountResumeInput(body).ok).toBe(false);
    },
  );
});

describe('stop answers', () => {
  const id = '01M6YSNJ00000000000000ST01';
  const at = '2026-12-25T12:05:00.000Z';
  const status = {
    stoppedAt: at,
    details: {
      id,
      stoppedAt: at,
      stoppedBy: { you: true, name: null },
      resumedAt: null,
      resumedBy: null,
      jobCount: 1,
      jobs: [
        {
          id: 'job-1',
          projectSlug: 'atlas',
          kind: 'task',
          role: 'dev',
          items: [12],
          state: 'waiting',
          runner: { id: 'r-1', name: 'mac-mini', lastSeenAt: at },
          deadlineAt: at,
          endedAt: null,
          costUsd: null,
          actionsRunUrl: null,
        },
      ],
      outside: [{ projectSlug: 'storify', startedAt: null }],
      preview: {
        queuedJobs: 5,
        runs: ['atlas'],
        pmMessages: 0,
        pausedProjects: [],
        budgetStoppedProjects: [],
        switchedOffSchedules: [],
      },
    },
  } satisfies AccountStopStatusDto;

  it('takes a full answer, a member’s, and one of an account never stopped', () => {
    expect(isAccountStopStatusDto(status)).toBe(true);
    expect(isAccountStopStatusDto({ stoppedAt: at, details: null })).toBe(true);
    expect(isAccountStopStatusDto({ stoppedAt: null, details: null })).toBe(true);
    expect(isAccountStopStatusDto({ ...status, details: { ...status.details, preview: null } })).toBe(true);
  });

  it('refuses a job in a state it does not know, a zero-like cost and a missing part', () => {
    const [job] = status.details.jobs;
    const withJob = (change: object): unknown => ({
      ...status,
      details: { ...status.details, jobs: [{ ...job, ...change }] },
    });
    expect(isAccountStopStatusDto(withJob({ state: 'stopped' }))).toBe(false);
    expect(isAccountStopStatusDto(withJob({ costUsd: '' }))).toBe(false);
    expect(isAccountStopStatusDto(withJob({ runner: { id: 'r-1' } }))).toBe(false);
    expect(isAccountStopStatusDto({ stoppedAt: 'today', details: null })).toBe(false);
    expect(isAccountStopStatusDto({ stoppedAt: null })).toBe(false);
  });

  it('checks the answers of a stop and of a resume', () => {
    expect(isAccountStopDto({ id, stoppedAt: at, cancelledJobs: 0 })).toBe(true);
    expect(isAccountStopDto({ id, stoppedAt: at })).toBe(false);
    expect(isAccountResumeDto({ id, stoppedAt: at, resumedAt: at })).toBe(true);
    expect(isAccountResumeDto({ id, stoppedAt: at, resumedAt: null })).toBe(false);
  });
});
