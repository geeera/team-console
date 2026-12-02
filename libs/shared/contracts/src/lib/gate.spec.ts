import { checkGateSourceInput, isGateSource, isGateSourceDto } from './gate';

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
