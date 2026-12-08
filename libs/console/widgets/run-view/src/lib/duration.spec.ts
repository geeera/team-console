import { localDurationOf } from './duration';

describe('localDurationOf', () => {
  const MIN = 60_000;
  it('speaks hours and whole minutes in the language, never a clock time', () => {
    expect(localDurationOf(72 * MIN + 30_000, 'ru')).toBe('1 ч 12 мин');
    // The platform's own words: ICU versions differ on "min" or "mins".
    expect(localDurationOf(72 * MIN, 'en')).toMatch(/^1 hr 12 mins?$/);
    expect(localDurationOf(18 * MIN, 'ru')).toBe('18 мин');
    expect(localDurationOf(120 * MIN, 'ru')).toBe('2 ч');
    expect(localDurationOf(20_000, 'en')).toMatch(/^0 mins?$/);
  });

  it('gives an empty string for a negative or non-finite span', () => {
    expect(localDurationOf(-1, 'ru')).toBe('');
    expect(localDurationOf(Number.NaN, 'en')).toBe('');
  });
});
