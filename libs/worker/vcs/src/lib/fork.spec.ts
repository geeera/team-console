import { isForkHead } from './fork';

describe('isForkHead', () => {
  it('is false for a head in the project repository, in any case', () => {
    expect(isForkHead('geeera/team-console', 'geeera/team-console')).toBe(false);
    expect(isForkHead('Geeera/Team-Console', 'geeera/team-console')).toBe(false);
  });

  it('is true for another repository', () => {
    expect(isForkHead('someone/team-console', 'geeera/team-console')).toBe(true);
  });

  it('is true when the provider names no head repository (a deleted fork)', () => {
    expect(isForkHead(null, 'geeera/team-console')).toBe(true);
  });
});
