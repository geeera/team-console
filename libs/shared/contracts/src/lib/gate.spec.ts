import {
  GATE_JUDGES,
  GATE_MERGEABLE_STATES,
  GATE_MERGE_BLOCKERS,
  GATE_MISSING_CODES,
  GATE_UNCHECKED_CODES,
  GATE_SECURITY_CODES,
  GATE_SWITCH_BLOCKERS,
  checkGateConfirmationInput,
  checkGateRehearsalInput,
  checkGateSourceInput,
  gateSwitchBlockersOf,
  isGateSource,
  isGateSourceDto,
  isGateJudge,
  isGateMergeBlocker,
  isGateMergeable,
  isGateMissingCode,
  isGateUncheckedCode,
  isGateSecurityCode,
  isGateSwitchBlocker,
} from './gate';

describe('gate source', () => {
  it('knows github and console only', () => {
    expect(isGateSource('github')).toBe(true);
    expect(isGateSource('console')).toBe(true);
    for (const value of ['Console', '', null, 1, undefined]) {
      expect(isGateSource(value)).toBe(false);
    }
  });

  it('accepts exactly {gateSource}', () => {
    expect(checkGateSourceInput({ gateSource: 'console' })).toEqual({
      ok: true,
      value: { gateSource: 'console' },
    });
  });

  it.each([
    [{ gateSource: 'both' }, 'gateSource'],
    [{}, 'gateSource'],
    [{ gateSource: 'console', extra: 1 }, 'body'],
    [null, 'body'],
  ])('refuses %j naming the field', (body, field) => {
    const result = checkGateSourceInput(body);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.field).toBe(field);
    }
  });

  it('guards the DTO', () => {
    expect(isGateSourceDto({ gateSource: 'github' })).toBe(true);
    expect(isGateSourceDto({ gateSource: 'x' })).toBe(false);
  });
});

describe('gateSwitchBlockersOf (#1106 Q3, #1137)', () => {
  const met = { since: '2026-11-20T10:00:00.000Z', mergedPrs: 10, days: 7, lastMismatch: null, met: true };
  const notMet = { since: null, mergedPrs: 0, days: 0, lastMismatch: null, met: false };
  const keyed = { kind: 'runner' as const, id: 'r1', name: 'a', missingRoles: [] };
  const noEvidence = {
    rehearsal: null,
    confirmedMerges: 0,
    hasSecurityMerge: false,
    hasSentBackMerge: false,
    met: false,
  };

  it('is empty with every admitted runner keyed and the window met', () => {
    expect(
      gateSwitchBlockersOf({
        readiness: { ready: true, runners: [keyed] },
        shadow: met,
        evidence: noEvidence,
      }),
    ).toEqual([]);
  });

  it('holds the switch back for no runner, missing keys and an unmet window, in that order', () => {
    expect(
      gateSwitchBlockersOf({
        readiness: { ready: false, runners: [] },
        shadow: notMet,
        evidence: noEvidence,
      }),
    ).toEqual(['no-runner', 'shadow-window']);
    const partial = { ...keyed, missingRoles: ['security' as const] };
    expect(
      gateSwitchBlockersOf({
        readiness: { ready: false, runners: [partial] },
        shadow: met,
        evidence: noEvidence,
      }),
    ).toEqual(['role-keys']);
  });

  it('opens on the confirmed merges alone, the window unmet (#1567)', () => {
    const readiness = { ready: true, runners: [keyed] };
    expect(
      gateSwitchBlockersOf({ readiness, shadow: notMet, evidence: { ...noEvidence, met: true } }),
    ).toEqual([]);
  });

  it('knows exactly the three blockers', () => {
    expect(GATE_SWITCH_BLOCKERS.every(isGateSwitchBlocker)).toBe(true);
    expect(isGateSwitchBlocker('window')).toBe(false);
  });
});

describe('the owner’s evidence inputs (#1567)', () => {
  const headSha = 'a'.repeat(40);
  const id = (last: string): string => `01M6YSNJ00000000000000000${last}`;

  it('accepts a head with one to three different verdicts, and a project', () => {
    const value = { headSha, verdictIds: [id('1'), id('2'), id('3')] };
    expect(checkGateConfirmationInput(value)).toEqual({ ok: true, value });
    expect(checkGateRehearsalInput({ projectSlug: 'sandbox' })).toEqual({
      ok: true,
      value: { projectSlug: 'sandbox' },
    });
  });

  it.each([
    [{ headSha: 'A'.repeat(40), verdictIds: [id('1')] }, 'headSha'],
    [{ headSha, verdictIds: [] }, 'verdictIds'],
    [{ headSha, verdictIds: [id('1'), id('1')] }, 'verdictIds'],
    [{ headSha, verdictIds: ['x'] }, 'verdictIds'],
    [{ headSha, verdictIds: [id('1'), id('2'), id('3'), id('4')] }, 'verdictIds'],
  ])('refuses %j', (body, field) => {
    expect(checkGateConfirmationInput(body)).toMatchObject({ ok: false, field });
  });

  it('refuses a rehearsal without a project', () => {
    expect(checkGateRehearsalInput({ projectSlug: '' })).toMatchObject({ ok: false, field: 'projectSlug' });
  });
});

describe('the gate’s machine codes (#1556)', () => {
  it.each([
    ['judges', GATE_JUDGES, isGateJudge],
    ['mergeable states', GATE_MERGEABLE_STATES, isGateMergeable],
    ['missing codes', GATE_MISSING_CODES, isGateMissingCode],
    ['security codes', GATE_SECURITY_CODES, isGateSecurityCode],
    ['merge blockers', GATE_MERGE_BLOCKERS, isGateMergeBlocker],
  ] as const)('accepts every one of its %s and nothing else', (_name, values, guard) => {
    expect((values as readonly string[]).every((value) => guard(value))).toBe(true);
    expect(new Set(values).size).toBe(values.length);
    for (const other of ['', 'QA: no verdict', 'Off', null, undefined, 1, ['off']]) {
      expect(guard(other)).toBe(false);
    }
  });

  it('keeps the merge blockers the UX spec names, `off` first', () => {
    expect(GATE_MERGE_BLOCKERS).toEqual(['off', 'no-permission', 'hold', 'in-flight', 'paused', 'on-github']);
  });

  it('adds a per-role code for verdicts that cannot be checked as posted, none of them a refusal', () => {
    expect(GATE_UNCHECKED_CODES).toEqual([
      'qa-unchecked',
      'review-unchecked',
      'security-unchecked',
      'qa-history-unread',
      'review-history-unread',
      'security-history-unread',
    ]);
    expect(GATE_UNCHECKED_CODES.every((code) => isGateMissingCode(code) && isGateUncheckedCode(code))).toBe(
      true,
    );
    expect(isGateUncheckedCode('qa-none')).toBe(false);
    expect(GATE_MISSING_CODES.slice(-GATE_UNCHECKED_CODES.length), 'additive: appended').toEqual([
      ...GATE_UNCHECKED_CODES,
    ]);
  });

  it('gives every refusal its own code', () => {
    expect(GATE_MISSING_CODES.filter((code) => code.startsWith('refused-'))).toEqual([
      'refused-team-config',
      'refused-policy-invalid',
      'refused-tracker-console',
      'refused-config-unreadable',
      'refused-reviewers-invalid',
      'refused-no-reviewers',
      'refused-reviews-unread',
      'refused-github-unreadable',
    ]);
  });
});
