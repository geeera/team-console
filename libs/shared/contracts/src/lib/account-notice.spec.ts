import {
  ACCOUNT_NOTICE_DEDUPE_KEY_MAX_LENGTH,
  ACCOUNT_NOTICE_RUNNER_COUNT_MAX,
  isAccountNoticeDedupeKey,
  isAccountNoticeKind,
  isAccountNoticePayload,
  isRunnerScopeServingPayload,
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

describe('isAccountNoticeKind', () => {
  it('knows the one kind and nothing else', () => {
    expect(isAccountNoticeKind('runner.scope_serving')).toBe(true);
    expect(isAccountNoticeKind('runner.enrolled')).toBe(false);
    expect(isAccountNoticeKind(undefined)).toBe(false);
  });
});

describe('isAccountNoticeDedupeKey', () => {
  it.each(['created:team-console', 'subscription:team-console:12', 'a'])('accepts %s', (key) => {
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
