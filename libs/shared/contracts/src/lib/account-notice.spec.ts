import {
  ACCOUNT_NOTICE_DEDUPE_KEY_MAX_LENGTH,
  ACCOUNT_NOTICE_PROJECTS_MAX,
  ACCOUNT_NOTICE_RUNNER_COUNT_MAX,
  isAccountNoticeDedupeKey,
  isAccountNoticeKind,
  isAccountNoticePayload,
  isAccountStopNoticePayload,
  isRunnerRepositoryRefusedPayload,
  isRunnerScopeServingPayload,
  isRunnerScopeWidenedPayload,
  noticeProjectSlugsOf,
} from './account-notice';

const payload = { projectSlug: 'team-console', trigger: 'created', runnerCount: 2 };

describe('isRunnerScopeServingPayload', () => {
  it.each([
    payload,
    { ...payload, trigger: 'subscription' },
    { ...payload, runnerCount: 1 },
    { ...payload, runnerCount: ACCOUNT_NOTICE_RUNNER_COUNT_MAX },
  ])('accepts %j', (value) => {
    expect(isRunnerScopeServingPayload(value)).toBe(true);
    expect(isAccountNoticePayload('runner.scope_serving', value)).toBe(true);
  });

  it.each([
    ['nothing', undefined],
    ['an array', [payload]],
    ['an extra key', { ...payload, runnerNames: ['mac'] }],
    ['a missing key', { projectSlug: 'team-console', trigger: 'created' }],
    ['a slug that is not one', { ...payload, projectSlug: 'Team Console' }],
    ['an unknown trigger', { ...payload, trigger: 'enrolled' }],
    ['zero runners', { ...payload, runnerCount: 0 }],
    ['a fractional count', { ...payload, runnerCount: 1.5 }],
    ['a count as text', { ...payload, runnerCount: '2' }],
    ['a count past the bound', { ...payload, runnerCount: ACCOUNT_NOTICE_RUNNER_COUNT_MAX + 1 }],
  ])('refuses %s', (_case, value) => {
    expect(isRunnerScopeServingPayload(value)).toBe(false);
  });
});

const widened = { trigger: 'enrolled', projectSlugs: ['alpha', 'beta'], projectCount: 2 };
const tenSlugs = Array.from(
  { length: ACCOUNT_NOTICE_PROJECTS_MAX },
  (_, i) => `p${String(i).padStart(2, '0')}`,
);

describe('isRunnerScopeWidenedPayload', () => {
  it.each([
    widened,
    { ...widened, trigger: 'rescoped' },
    { ...widened, projectSlugs: ['alpha'], projectCount: 1 },
    { ...widened, projectSlugs: tenSlugs, projectCount: 40 },
    { ...widened, projectCount: ACCOUNT_NOTICE_RUNNER_COUNT_MAX },
  ])('accepts %j', (value) => {
    expect(isRunnerScopeWidenedPayload(value)).toBe(true);
    expect(isAccountNoticePayload('runner.scope_widened', value)).toBe(true);
    expect(isAccountNoticePayload('runner.scope_serving', value)).toBe(false);
  });

  it.each([
    ['nothing', null],
    ['an extra key', { ...widened, runnerId: 'r' }],
    ['a missing key', { trigger: 'enrolled', projectSlugs: ['alpha'] }],
    ['a trigger of the other kind', { ...widened, trigger: 'created' }],
    ['no projects', { ...widened, projectSlugs: [], projectCount: 0 }],
    ['too many slugs', { ...widened, projectSlugs: [...tenSlugs, 'zz'], projectCount: 11 }],
    ['a slug that is not one', { ...widened, projectSlugs: ['Alpha'] }],
    ['a duplicate slug', { ...widened, projectSlugs: ['alpha', 'alpha'] }],
    ['slugs out of order', { ...widened, projectSlugs: ['beta', 'alpha'] }],
    ['a count below the list', { ...widened, projectCount: 1 }],
    ['a count past the bound', { ...widened, projectCount: ACCOUNT_NOTICE_RUNNER_COUNT_MAX + 1 }],
    ['slugs as text', { ...widened, projectSlugs: 'alpha' }],
  ])('refuses %s', (_case, value) => {
    expect(isRunnerScopeWidenedPayload(value)).toBe(false);
  });
});

describe('isAccountStopNoticePayload (#1559)', () => {
  it.each([{ trigger: 'stopped' }, { trigger: 'resumed' }])('accepts %j', (value) => {
    expect(isAccountNoticePayload('account.stop', value)).toBe(true);
    expect(isAccountNoticePayload('runner.scope_widened', value)).toBe(false);
  });

  it.each([
    ['nothing', undefined],
    ['who pressed', { trigger: 'stopped', by: 'sam' }],
    ['a trigger of another kind', { trigger: 'created' }],
    ['no trigger', {}],
  ])('refuses %s', (_case, value) => {
    expect(isAccountStopNoticePayload(value)).toBe(false);
  });
});

describe('noticeProjectSlugsOf', () => {
  it('names the one project of a serving notice, the listed ones of a widened notice and none of a stop', () => {
    expect(noticeProjectSlugsOf({ projectSlug: 'tc', trigger: 'created', runnerCount: 1 })).toEqual(['tc']);
    expect(
      noticeProjectSlugsOf({ trigger: 'rescoped', projectSlugs: ['a1', 'b2'], projectCount: 3 }),
    ).toEqual(['a1', 'b2']);
    expect(noticeProjectSlugsOf({ trigger: 'stopped' })).toEqual([]);
  });
});

describe('isAccountNoticeKind', () => {
  it('knows its kinds and nothing else', () => {
    expect(isAccountNoticeKind('runner.scope_serving')).toBe(true);
    expect(isAccountNoticeKind('runner.scope_widened')).toBe(true);
    expect(isAccountNoticeKind('account.stop')).toBe(true);
    expect(isAccountNoticeKind('runner.enrolled')).toBe(false);
    expect(isAccountNoticeKind(undefined)).toBe(false);
  });
});

describe('isAccountNoticeDedupeKey', () => {
  it.each([
    'created:team-console',
    'subscription:team-console:12',
    'enrolled:01m6ysnj000000000000000002',
    'rescoped:01m6ysnj000000000000000002:1764460800000',
    'a',
  ])('accepts %s', (key) => {
    expect(isAccountNoticeDedupeKey(key)).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['a leading separator', ':created'],
    ['upper case', 'Created:tc'],
    ['white space', 'created: tc'],
    ['too long', `created:${'a'.repeat(ACCOUNT_NOTICE_DEDUPE_KEY_MAX_LENGTH)}`],
    ['not a string', 7],
  ])('refuses %s', (_case, key) => {
    expect(isAccountNoticeDedupeKey(key)).toBe(false);
  });
});

describe('isRunnerRepositoryRefusedPayload (#1612)', () => {
  const payload = { projectSlug: 'storify', trigger: 'repository-changed' };

  it('takes exactly a project and one of the two refusals', () => {
    expect(isRunnerRepositoryRefusedPayload(payload)).toBe(true);
    expect(isRunnerRepositoryRefusedPayload({ ...payload, trigger: 'repository-owner-changed' })).toBe(true);
    for (const refused of [
      null,
      { ...payload, trigger: 'repository-not-configured' },
      { ...payload, projectSlug: '../x' },
      { ...payload, repository: 'acme/app' },
      { projectSlug: 'storify' },
    ]) {
      expect(isRunnerRepositoryRefusedPayload(refused)).toBe(false);
    }
  });
});
