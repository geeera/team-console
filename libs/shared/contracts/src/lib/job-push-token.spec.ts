import {
  JOB_PUSH_PREFIX_OF_BASE,
  JOB_PUSH_TOKENS_PER_HOUR,
  checkJobPushTokenInput,
  checkSettleJobPushTokenInput,
  isPushCommitSha,
  isJobPushSettlementDto,
  isJobPushTokenDto,
  isPushableRefName,
  jobPushBranchOf,
  pushBranchRefusalOf,
  type JobPushTokenDto,
} from './job-push-token';

const JOB_ID = '01JCDE0000000000000000JXB1';
const SHA = 'a'.repeat(40);

describe('isPushableRefName (git check-ref-format, narrowed to ASCII)', () => {
  it.each(['feature/12-job-01jcde', 'fix/3-x', 'hotfix/1.2-y_z', 'a/b/c'])('accepts %s', (name) => {
    expect(isPushableRefName(name)).toBe(true);
  });

  it.each([
    '',
    '-feature/1',
    '/feature/1',
    'feature/1/',
    'feature/1.',
    'feature/../x',
    'feature//1',
    'feature/.hidden',
    'feature/x.lock',
    'feature/a@{b',
    'feature/a b',
    'feature/a~1',
    'feature/a^',
    'feature/a:b',
    'feature/a?',
    'feature/a*',
    'feature/a[',
    'feature/a\\b',
    'feature/ä',
    'feature/a\u0000',
    '@',
    `feature/${'x'.repeat(200)}`,
  ])('refuses %j', (name) => {
    expect(isPushableRefName(name)).toBe(false);
  });
});

describe('pushBranchRefusalOf', () => {
  const context = { defaultBranch: 'trunk' };

  it('allows a gitflow branch of new work', () => {
    expect(pushBranchRefusalOf('feature/12-job-x', context)).toBeNull();
    expect(pushBranchRefusalOf('fix/12-job-x', context)).toBeNull();
    expect(pushBranchRefusalOf('hotfix/12-job-x', context)).toBeNull();
  });

  it.each([
    ['dev', 'protected'],
    ['Main', 'protected'],
    ['stage', 'protected'],
    ['master', 'protected'],
    ['trunk', 'protected'],
    ['chore/product-team-run', 'reserved'],
    ['Chore/Product-Team-run', 'reserved'],
    ['chore/12-x', 'prefix'],
    ['release/1', 'prefix'],
    ['feature', 'prefix'],
    ['feature/..', 'format'],
  ] as const)('refuses %s as %s', (name, reason) => {
    expect(pushBranchRefusalOf(name, context)).toBe(reason);
  });

  it('refuses the default branch even when it carries an allowed prefix', () => {
    expect(pushBranchRefusalOf('feature/main', { defaultBranch: 'feature/main' })).toBe('protected');
  });
});

describe('jobPushBranchOf', () => {
  it('builds prefix, item and the job id in lower case, the same every time', () => {
    expect(jobPushBranchOf('feature', 12, JOB_ID)).toBe('feature/12-job-01jcde0000000000000000jxb1');
    expect(jobPushBranchOf('feature', 12, JOB_ID)).toBe(jobPushBranchOf('feature', 12, JOB_ID));
    expect(pushBranchRefusalOf(jobPushBranchOf('hotfix', 1, JOB_ID), { defaultBranch: 'main' })).toBeNull();
  });

  it('follows the base by the gitflow', () => {
    expect(JOB_PUSH_PREFIX_OF_BASE).toEqual({ dev: 'feature', stage: 'fix', main: 'hotfix' });
  });

  it.each([
    [0, JOB_ID],
    [1.5, JOB_ID],
    [1, 'not-a-ulid'],
  ])('refuses item %j with job %j', (item, jobId) => {
    expect(() => jobPushBranchOf('feature', item, jobId)).toThrow(RangeError);
  });
});

describe('checkJobPushTokenInput', () => {
  it('takes no body or an empty object', () => {
    expect(checkJobPushTokenInput(undefined)).toEqual({ ok: true, value: {} });
    expect(checkJobPushTokenInput({})).toEqual({ ok: true, value: {} });
  });

  it.each([{ branch: 'feature/x' }, { repository: 1 }, { expectedHead: SHA }, [], 'x'])(
    'refuses a body that names anything: %j',
    (body) => {
      expect(checkJobPushTokenInput(body).ok).toBe(false);
    },
  );
});

describe('checkSettleJobPushTokenInput', () => {
  it('takes a push with its full sha, and a refusal or no use without one', () => {
    expect(checkSettleJobPushTokenInput({ outcome: 'pushed', sha: SHA, revoked: true })).toEqual({
      ok: true,
      value: { outcome: 'pushed', sha: SHA, revoked: true },
    });
    expect(checkSettleJobPushTokenInput({ outcome: 'refused', revoked: false })).toEqual({
      ok: true,
      value: { outcome: 'refused', sha: null, revoked: false },
    });
    expect(checkSettleJobPushTokenInput({ outcome: 'unused', sha: null, revoked: true }).ok).toBe(true);
  });

  it('takes a token its runner does not hold as unknown, without a sha and not revoked', () => {
    expect(checkSettleJobPushTokenInput({ outcome: 'unknown', revoked: false })).toEqual({
      ok: true,
      value: { outcome: 'unknown', sha: null, revoked: false },
    });
  });

  it.each([
    [{ outcome: 'pushed', revoked: true }, 'sha'],
    [{ outcome: 'pushed', sha: 'abc123', revoked: true }, 'sha'],
    [{ outcome: 'pushed', sha: 'A'.repeat(40), revoked: true }, 'sha'],
    [{ outcome: 'refused', sha: SHA, revoked: true }, 'sha'],
    [{ outcome: 'pushed', sha: SHA }, 'revoked'],
    [{ outcome: 'pushed', sha: SHA, revoked: 'yes' }, 'revoked'],
    [{ outcome: 'merged', revoked: true }, 'outcome'],
    [{ outcome: 'unknown', sha: SHA, revoked: false }, 'sha'],
    [{ outcome: 'unknown', revoked: true }, 'revoked'],
    [{ outcome: 'pushed', sha: SHA, revoked: true, branch: 'x' }, 'body'],
  ])('refuses %j on %s', (body, field) => {
    const checked = checkSettleJobPushTokenInput(body);
    expect(checked.ok).toBe(false);
    expect(checked.ok ? null : checked.field).toBe(field);
  });
});

describe('the DTO guards', () => {
  const dto: JobPushTokenDto = {
    tokenId: JOB_ID,
    token: 'opaque-value',
    expiresAt: '2026-12-25T11:00:00.000Z',
    repository: { id: 42, fullName: 'acme/app' },
    branch: 'feature/1-job-x',
    expectedHead: 'absent',
  };

  it('accepts a token answer and refuses one with another branch shape or head', () => {
    expect(isJobPushTokenDto(dto)).toBe(true);
    expect(isJobPushTokenDto({ ...dto, expectedHead: SHA })).toBe(true);
    expect(isJobPushTokenDto({ ...dto, expectedHead: 'main' })).toBe(false);
    expect(isJobPushTokenDto({ ...dto, branch: 'feature/../x' })).toBe(false);
    expect(isJobPushTokenDto({ ...dto, repository: { id: 0, fullName: 'acme/app' } })).toBe(false);
  });

  it('accepts a settlement and holds the sha to the outcome', () => {
    const settled = {
      tokenId: JOB_ID,
      jobId: JOB_ID,
      repositoryId: 42,
      branch: 'feature/1-job-x',
      outcome: 'pushed',
      sha: SHA,
      revoked: true,
      settledAt: '2026-12-25T10:00:00.000Z',
    };
    expect(isJobPushSettlementDto(settled)).toBe(true);
    expect(isJobPushSettlementDto({ ...settled, sha: null })).toBe(false);
    expect(isJobPushSettlementDto({ ...settled, outcome: 'unused', sha: null })).toBe(true);
    expect(isJobPushSettlementDto({ ...settled, outcome: 'unknown', sha: null, revoked: false })).toBe(true);
    expect(isJobPushSettlementDto({ ...settled, outcome: 'unknown', sha: null })).toBe(false);
  });

  it('names a full commit id only', () => {
    expect(isPushCommitSha(SHA)).toBe(true);
    expect(isPushCommitSha(SHA.slice(1))).toBe(false);
  });

  it('keeps the hourly cap small', () => {
    expect(JOB_PUSH_TOKENS_PER_HOUR).toBeGreaterThan(0);
    expect(JOB_PUSH_TOKENS_PER_HOUR).toBeLessThanOrEqual(10);
  });
});
