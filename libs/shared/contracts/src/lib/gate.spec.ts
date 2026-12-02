import {
  checkGateSourceInput,
  gateSwitchBlockersOf,
  isGateDto,
  isGateSource,
  isGateSourceDto,
  isGateSourceStatusDto,
  type GateDto,
  type GateSourceStatusDto,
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

describe('the gate-source status (#1106)', () => {
  const status = (over: Partial<GateSourceStatusDto> = {}): GateSourceStatusDto => ({
    gateSource: 'github',
    readiness: { ready: true, runners: [{ kind: 'actions', id: null, name: null, missingRoles: [] }] },
    shadow: { since: '2026-11-20T10:00:00.000Z', mergedPrs: 12, days: 9, lastMismatch: null, met: true },
    ...over,
  });

  it('accepts a status and refuses a runner without a name or with an unknown role', () => {
    expect(isGateSourceStatusDto(status())).toBe(true);
    expect(
      isGateSourceStatusDto(
        status({
          readiness: { ready: false, runners: [{ kind: 'runner', id: 'r1', name: null, missingRoles: [] }] },
        }),
      ),
    ).toBe(false);
    expect(
      isGateSourceStatusDto({
        ...status(),
        readiness: {
          ready: false,
          runners: [{ kind: 'runner', id: 'r1', name: 'a', missingRoles: ['dev'] }],
        },
      }),
    ).toBe(false);
  });

  it('refuses a mismatch whose keys are not short key names', () => {
    const shadow = (keys: unknown): unknown => ({
      ...status().shadow,
      met: false,
      lastMismatch: { pr: 3, at: '2026-11-20T10:00:00.000Z', keys },
    });
    expect(isGateSourceStatusDto({ ...status(), shadow: shadow(['verdicts']) })).toBe(true);
    expect(isGateSourceStatusDto({ ...status(), shadow: shadow(['<b>x</b>']) })).toBe(false);
  });

  it('holds the switch back for no runner, missing keys and an unmet window, in that order', () => {
    expect(gateSwitchBlockersOf(status())).toEqual([]);
    expect(
      gateSwitchBlockersOf(
        status({
          readiness: { ready: false, runners: [] },
          shadow: { since: null, mergedPrs: 0, days: 0, lastMismatch: null, met: false },
        }),
      ),
    ).toEqual(['no-runner', 'shadow-window']);
    expect(
      gateSwitchBlockersOf(
        status({
          readiness: {
            ready: false,
            runners: [{ kind: 'runner', id: 'r1', name: 'a', missingRoles: ['security'] }],
          },
        }),
      ),
    ).toEqual(['role-keys']);
  });
});

describe('isGateDto', () => {
  const gate: GateDto = {
    passed: false,
    required: ['QA', 'REVIEW'],
    verdicts: { QA: { verdict: 'APPROVED', current: true, at: '2026-12-02T10:00:00.000Z' } },
    missing: ['REVIEW'],
    why: {
      QA: { required: true, why: 'code changed' },
      REVIEW: { required: true, why: 'code changed' },
      SECURITY: { required: false, why: 'no security path' },
    },
    policy: null,
    ci: { state: 'pass' },
    base: 'dev',
    head_sha: 'c'.repeat(40),
    security_reasons: [],
    source: 'console',
    gate_source: 'github',
  };

  it('accepts the route’s answer, a refused judgement (why null) included', () => {
    expect(isGateDto(gate)).toBe(true);
    expect(isGateDto({ ...gate, why: null })).toBe(true);
  });

  it('refuses an unknown role, verdict or CI state', () => {
    expect(isGateDto({ ...gate, required: ['DEV'] })).toBe(false);
    expect(isGateDto({ ...gate, verdicts: { QA: { verdict: 'MAYBE', current: true, at: null } } })).toBe(
      false,
    );
    expect(isGateDto({ ...gate, ci: { state: 'green' } })).toBe(false);
  });
});
