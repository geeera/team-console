import { subscriptionRunnerFixture, apiKeyRunnerFixture } from '@console/entities/runner-limits';
import { checkLimitPolicy, DEFAULT_LIMIT_POLICY } from '@shared/contracts';
import {
  changesOf,
  draftErrorsOf,
  draftOf,
  policyOfDraft,
  previewOf,
  type PolicyDraft,
} from './policy-draft';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const base = draftOf(DEFAULT_LIMIT_POLICY);
const edit = (patch: Partial<PolicyDraft>): PolicyDraft => ({ ...base, ...patch });

describe('draftErrorsOf (UX §8.2)', () => {
  it('accepts the defaults, and the rule they stand for passes the server’s guard', () => {
    expect(draftErrorsOf(base)).toEqual([]);
    const policy = policyOfDraft(base);
    expect(policy).toEqual(DEFAULT_LIMIT_POLICY);
    expect(checkLimitPolicy(policy).ok).toBe(true);
  });

  it.each(['', '0', '100', '5.5', 'ab', '-1'])('refuses the boundary “%s”', (text) => {
    expect(draftErrorsOf(edit({ boundaries: [text, '75', '90'] }))).toEqual([
      { field: 'boundary-0', key: 'limits.policy.error.boundary', params: {} },
    ]);
  });

  it('refuses a boundary not above the row above, naming it', () => {
    expect(draftErrorsOf(edit({ boundaries: ['50', '50', '90'] }))).toEqual([
      { field: 'boundary-1', key: 'limits.policy.error.order', params: { n: 50 } },
    ]);
  });

  it('refuses more sessions in a busier row, naming the row above', () => {
    expect(draftErrorsOf(edit({ sessions: [2, 3, 1] }))).toEqual([
      { field: 'sessions-1', key: 'limits.policy.error.monotonic', params: { n: 2 } },
    ]);
    expect(policyOfDraft(edit({ sessions: [2, 3, 1] }))).toBeNull();
  });
});

describe('changesOf', () => {
  it('lists each changed value once, before and after', () => {
    const draft = edit({ enabled: false, boundaries: ['40', '75', '90'], sessions: [3, 2, 1], warning: 0 });
    expect(changesOf(DEFAULT_LIMIT_POLICY, draft)).toEqual([
      { kind: 'enabled', before: true, after: false },
      { kind: 'boundary', index: 0, before: 50, after: 40 },
      { kind: 'sessions', index: 0, before: 4, after: 3 },
      { kind: 'warning', before: 1, after: 0 },
    ]);
    expect(changesOf(DEFAULT_LIMIT_POLICY, base)).toEqual([]);
  });
});

describe('previewOf', () => {
  it('applies the draft to each subscription runner’s readings and skips API-key runners', () => {
    const runners = [subscriptionRunnerFixture(NOW), apiKeyRunnerFixture(NOW)];
    expect(previewOf(DEFAULT_LIMIT_POLICY, runners, NOW)).toEqual([{ runner: 'mac-mini', cap: 2 }]);
    const stricter = policyOfDraft(edit({ boundaries: ['40', '60', '90'], sessions: [4, 2, 1] }));
    expect(stricter && previewOf(stricter, runners, NOW)).toEqual([{ runner: 'mac-mini', cap: 1 }]);
  });
});
