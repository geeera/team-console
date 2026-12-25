import type { GateMissingCode } from '@shared/contracts';
import { gateFixture } from './gate.fixture';
import type { GateAnswer, KnownCode } from './gate.model';
import { readinessKeyOf, readinessOf } from './readiness.model';

const APPROVED = { verdict: 'APPROVED', current: true, at: '2026-12-02T10:00:00.000Z' } as const;

/** A GitHub-tracker answer that passes, as `pr-gate-github.json` has them. */
function passing(over: Partial<GateAnswer> = {}): GateAnswer {
  return {
    ...gateFixture({
      passed: true,
      source: 'github',
      verdicts: { QA: APPROVED, REVIEW: APPROVED, SECURITY: APPROVED },
      missing: [],
      missing_codes: [],
      mergeable: 'clean',
    }),
    ...over,
  };
}

function blocked(codes: readonly KnownCode<GateMissingCode>[], over: Partial<GateAnswer> = {}): GateAnswer {
  return passing({
    passed: false,
    missing: codes.map((code) => `reason of ${code}`),
    missing_codes: codes,
    ...over,
  });
}

describe('readinessOf (#1556)', () => {
  it('says ready only when the answer passes and nothing contradicts it', () => {
    const ready = readinessOf(passing(), 'open');
    expect(ready.kind).toBe('ready');
    expect(ready.checks).toEqual([
      { key: 'QA', status: 'passed' },
      { key: 'REVIEW', status: 'passed' },
      { key: 'SECURITY', status: 'passed' },
      { key: 'CI', status: 'passed' },
    ]);
  });

  it('never says ready for a passed answer that lists anything, has CI not green, is a draft or conflicts', () => {
    expect(readinessOf(passing({ missing: ['x'], missing_codes: ['unknown'] }), 'open')).toMatchObject({
      kind: 'not-ready',
      reasons: ['other-alone'],
    });
    expect(readinessOf(passing({ ci: { state: 'fail' } }), 'open')).toMatchObject({
      kind: 'not-ready',
      reasons: ['ci-fail'],
    });
    expect(readinessOf(passing({ draft: true }), 'open').kind).toBe('draft');
    expect(readinessOf(passing({ mergeable: 'conflict' }), 'open').kind).toBe('conflict');
  });

  it('cannot check a failed read, a refused judgement or an answer without its reasons', () => {
    expect(readinessOf(null, 'open')).toEqual({ kind: 'unchecked', reasons: [], checks: [] });
    expect(readinessOf(passing({ why: null }), 'open').kind).toBe('unchecked');
    expect(readinessOf(blocked(['refused-github-unreadable']), 'open').kind).toBe('unchecked');
    expect(readinessOf(blocked(['refused-reviews-unread']), null).kind).toBe('unchecked');
  });

  it('words each missing code once, in the gate’s order, and an unknown one as the general reason', () => {
    const readiness = readinessOf(
      blocked(['review-none', 'ci-fail', 'security-none', 'unknown', 'unknown', 'branch-names-no-item']),
      'open',
    );
    expect(readiness.kind).toBe('not-ready');
    expect(readiness.reasons).toEqual(['review-none', 'ci-fail', 'security-none', 'other', 'no-item']);
  });

  it('says CI is running when nothing else is missing, and lists it beside anything else', () => {
    expect(readinessOf(blocked(['ci-pending'], { ci: { state: 'pending' } }), 'open').kind).toBe(
      'ci-running',
    );
    expect(
      readinessOf(blocked(['ci-pending', 'qa-none'], { ci: { state: 'pending' } }), 'open'),
    ).toMatchObject({
      kind: 'not-ready',
      reasons: ['ci-pending', 'qa-none'],
    });
  });

  it('takes draft, conflict and fork as states of their own, draft first', () => {
    expect(readinessOf(blocked(['pr-draft', 'pr-conflict', 'review-none']), 'open').kind).toBe('draft');
    expect(readinessOf(blocked(['pr-conflict', 'review-none']), 'open').kind).toBe('conflict');
    expect(readinessOf(blocked(['fork-head', 'review-none']), 'open').kind).toBe('fork');
  });

  it('says merged or closed from the mirror or the gate, even when the gate could not be read', () => {
    expect(readinessOf(null, 'merged').kind).toBe('merged');
    expect(readinessOf(blocked(['pr-merged']), 'open').kind).toBe('merged');
    expect(readinessOf(null, 'closed').kind).toBe('closed');
    expect(readinessOf(blocked(['pr-closed']), 'open')).toEqual({ kind: 'closed', reasons: [], checks: [] });
  });

  it('reads each role’s check from the policy and the verdict on the current head', () => {
    const readiness = readinessOf(
      blocked(['qa-older', 'review-changes'], {
        verdicts: {
          QA: { ...APPROVED, current: false },
          REVIEW: { verdict: 'CHANGES REQUESTED', current: true, at: null },
        },
        why: {
          QA: { required: true, why: 'always' },
          REVIEW: { required: true, why: 'code changed' },
          SECURITY: { required: false, why: 'no security path' },
        },
        ci: { state: 'unknown' },
      }),
      'open',
    );
    expect(readiness.checks).toEqual([
      { key: 'QA', status: 'older' },
      { key: 'REVIEW', status: 'changes' },
      { key: 'SECURITY', status: 'not-needed' },
      { key: 'CI', status: 'unknown' },
    ]);
    expect(readinessOf(blocked(['review-none'], { verdicts: {} }), 'open').checks[1]).toEqual({
      key: 'REVIEW',
      status: 'waiting',
    });
  });

  it('words a verdict that cannot be confirmed as a reason of its own, and shows the role as unconfirmed', () => {
    const readiness = readinessOf(blocked(['review-unchecked', 'security-unchecked', 'qa-none']), 'open');
    expect(readiness.kind).toBe('not-ready');
    expect(readiness.reasons).toEqual(['review-unchecked', 'security-unchecked', 'qa-none']);
    expect(readiness.checks).toEqual([
      { key: 'QA', status: 'passed' },
      { key: 'REVIEW', status: 'unconfirmed' },
      { key: 'SECURITY', status: 'unconfirmed' },
      { key: 'CI', status: 'passed' },
    ]);
    expect(readinessOf(passing({ missing: ['x'], missing_codes: ['qa-unchecked'] }), 'open').kind).toBe(
      'not-ready',
    );
  });

  it('cannot check when a role’s history could not be read, whatever else the answer lists', () => {
    for (const code of ['qa-history-unread', 'review-history-unread', 'security-history-unread'] as const) {
      expect(readinessOf(blocked([code]), 'open')).toEqual({ kind: 'unchecked', reasons: [], checks: [] });
      expect(
        readinessOf(passing({ missing: ['a', 'b'], missing_codes: ['review-unchecked', code] }), 'open').kind,
      ).toBe('unchecked');
      expect(readinessOf(blocked(['pr-draft', code]), 'open').kind).toBe('unchecked');
    }
  });

  describe('an answer that says passed but contradicts itself is never ready', () => {
    it('a required role asked for changes', () => {
      const answer = passing({
        verdicts: { ...passing().verdicts, REVIEW: { ...APPROVED, verdict: 'CHANGES REQUESTED' } },
      });
      expect(readinessOf(answer, 'open')).toMatchObject({ kind: 'not-ready', reasons: ['review-changes'] });
    });

    it('a required role has no verdict', () => {
      const { SECURITY: _security, ...verdicts } = passing().verdicts;
      expect(readinessOf(passing({ verdicts }), 'open')).toMatchObject({
        kind: 'not-ready',
        reasons: ['security-none'],
      });
    });

    it('a required role approved an earlier version', () => {
      const answer = passing({ verdicts: { ...passing().verdicts, QA: { ...APPROVED, current: false } } });
      expect(readinessOf(answer, 'open')).toMatchObject({ kind: 'not-ready', reasons: ['qa-older'] });
    });

    it('`required` names a role `why` does not', () => {
      const answer = passing({
        required: ['QA', 'REVIEW', 'SECURITY'],
        verdicts: { QA: APPROVED, REVIEW: APPROVED },
        why: {
          QA: { required: true, why: 'always' },
          REVIEW: { required: true, why: 'code' },
          SECURITY: { required: false, why: 'no path' },
        },
      });
      expect(readinessOf(answer, 'open')).toMatchObject({ kind: 'not-ready', reasons: ['security-none'] });
    });

    it('`why` requires a role `required` leaves out, even with all verdicts approved', () => {
      const answer = passing({ required: ['QA', 'REVIEW'] });
      expect(readinessOf(answer, 'open')).toMatchObject({ kind: 'not-ready', reasons: ['other-alone'] });
    });
  });

  it('with no codes and CI unknown, says the CI sentence rather than the general one', () => {
    expect(readinessOf(passing({ ci: { state: 'unknown' } }), 'open')).toMatchObject({
      kind: 'not-ready',
      reasons: ['ci-unknown'],
    });
    expect(readinessOf(blocked(['unknown']), 'open').reasons).toEqual(['other-alone']);
    expect(readinessOf(blocked(['review-none', 'unknown']), 'open').reasons).toEqual([
      'review-none',
      'other',
    ]);
  });

  it('an answer from a newer API, with an unknown judge or mergeability, is read but never ready', () => {
    expect(readinessOf(passing({ source: 'unknown' }), 'open')).toMatchObject({
      kind: 'not-ready',
      reasons: ['other-alone'],
    });
    expect(readinessOf(passing({ mergeable: 'unrecognized' }), 'open')).toMatchObject({
      kind: 'not-ready',
      reasons: ['other-alone'],
    });
    expect(readinessOf(passing({ mergeable: 'unknown' }), 'open').kind).toBe('ready');
  });

  it('keys an announcement on the state and its list only', () => {
    expect(readinessKeyOf(readinessOf(blocked(['review-none']), 'open'))).toBe('not-ready review-none');
    expect(readinessKeyOf(readinessOf(passing(), 'open'))).toBe('ready');
  });
});
