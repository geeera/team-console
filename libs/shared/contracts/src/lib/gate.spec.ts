import {
  GATE_SWITCH_BLOCKERS,
  checkGateSourceInput,
  gateSwitchBlockersOf,
  isGateSource,
  isGateSourceDto,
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

  it('is empty with every admitted runner keyed and the window met', () => {
    expect(gateSwitchBlockersOf({ readiness: { ready: true, runners: [keyed] }, shadow: met })).toEqual([]);
  });

  it('holds the switch back for no runner, missing keys and an unmet window, in that order', () => {
    expect(gateSwitchBlockersOf({ readiness: { ready: false, runners: [] }, shadow: notMet })).toEqual([
      'no-runner',
      'shadow-window',
    ]);
    const partial = { ...keyed, missingRoles: ['security' as const] };
    expect(gateSwitchBlockersOf({ readiness: { ready: false, runners: [partial] }, shadow: met })).toEqual([
      'role-keys',
    ]);
  });

  it('knows exactly the three blockers', () => {
    expect(GATE_SWITCH_BLOCKERS.every(isGateSwitchBlocker)).toBe(true);
    expect(isGateSwitchBlocker('window')).toBe(false);
  });
});
