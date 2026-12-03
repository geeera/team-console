import { JOB_INSERT_EXTRA_FIRST, jobInsertGuardOf, jobTokenHoldCondition } from './jobs.repo';

// #1127: the guard `enqueueAll` (#580) and `OrchestrationRepo.enqueueChildren` share. Its SQL runs against D1 in their
// own specs; here, the shape: no condition adds nothing, and each condition numbers its placeholders after the last.

describe('jobInsertGuardOf', () => {
  it('adds no guard without a condition', () => {
    expect(jobInsertGuardOf([])).toEqual({});
  });

  it('admits the account only while every condition holds, numbering each condition after the previous one', () => {
    const hold = jobTokenHoldCondition({ tokenHash: 'h', jobId: 'j', at: 't' });
    const capped = { sql: (first: number) => `?${String(first)} < ?${String(first + 1)}`, extra: ['run', 5] };
    const guard = jobInsertGuardOf([hold, capped]);
    const after = JOB_INSERT_EXTRA_FIRST + 3;

    expect(guard.extra).toEqual(['h', 'j', 't', 'run', 5]);
    expect(guard.account).toMatch(/^CASE WHEN EXISTS \(.+\) AND \?\d+ < \?\d+ THEN \?2 ELSE NULL END$/s);
    expect(guard.account).toContain(`jobs.token_hash = ?${String(JOB_INSERT_EXTRA_FIRST)}`);
    expect(guard.account).toContain(`?${String(after)} < ?${String(after + 1)}`);
  });
});
