import { stopDetailsFixture, stopJobFixture, minutesFrom } from './account-stop.fixture';
import { accountStopGroupsOf, accountStopNewsOf, waitingStateOf } from './account-stop.model';

const now = new Date('2026-12-25T12:10:00.000Z');

describe('accountStopGroupsOf', () => {
  it('keeps the four states apart, the newest report first', () => {
    const groups = accountStopGroupsOf(stopDetailsFixture(now).jobs);
    expect(groups.waiting.map((job) => job.id)).toEqual(['job-1', 'job-2']);
    expect(groups.actions.map((job) => job.id)).toEqual(['job-3']);
    expect(groups.ended.map((job) => job.id)).toEqual(['job-5', 'job-4']);
    expect(groups.notStarted.map((job) => job.id)).toEqual(['job-6']);
  });
});

describe('waitingStateOf', () => {
  const seen = (minutes: number | null) => ({
    id: 'r',
    name: 'mac-mini',
    lastSeenAt: minutes === null ? null : minutesFrom(now, minutes),
  });

  it('tells a computer in touch from a silent one', () => {
    expect(waitingStateOf(stopJobFixture(now, { runner: seen(-4) }), now.getTime())).toBe('online');
    expect(waitingStateOf(stopJobFixture(now, { runner: seen(-6) }), now.getTime())).toBe('offline');
    expect(waitingStateOf(stopJobFixture(now, { runner: seen(null) }), now.getTime())).toBe('offline');
  });

  it('says when the time limit passed without an answer, never that the job ended', () => {
    const job = stopJobFixture(now, { runner: seen(-60), deadlineAt: minutesFrom(now, -1) });
    expect(waitingStateOf(job, now.getTime())).toBe('overdue');
    expect(accountStopGroupsOf([job]).ended).toEqual([]);
  });
});

describe('accountStopNewsOf', () => {
  const before = stopDetailsFixture(now);
  const answer = (ids: readonly string[]) => ({
    ...before,
    jobs: before.jobs.map((job) =>
      ids.includes(job.id) ? { ...job, state: 'ended' as const, endedAt: now.toISOString() } : job,
    ),
  });

  it('names the computers that answered and counts who is still awaited', () => {
    expect(accountStopNewsOf(before, answer(['job-1']))).toEqual({
      ended: 1,
      runners: ['mac-studio'],
      stillWaiting: 1,
    });
  });

  it('is silent when nothing changed or the stop is another one', () => {
    expect(accountStopNewsOf(before, before)).toBeNull();
    expect(accountStopNewsOf({ ...before, id: 'other' }, answer(['job-1']))).toBeNull();
  });
});
