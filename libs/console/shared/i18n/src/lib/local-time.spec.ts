import {
  localCalendarDayOf,
  localCalendarRangeOf,
  localDayOf,
  localDurationOf,
  localNumberOf,
  localShortDayOf,
  localTimeOf,
  localUsdOf,
} from './local-time';

describe('localShortDayOf', () => {
  it('writes day.month with two digits, whatever the language', () => {
    expect(localShortDayOf(new Date(2026, 9, 16, 12, 0))).toBe('16.10');
    expect(localShortDayOf(new Date(2026, 0, 5, 23, 59))).toBe('05.01');
  });

  it('gives an empty string for an unreadable value', () => {
    expect(localShortDayOf('not a date')).toBe('');
  });
});

describe('localTimeOf / localDayOf', () => {
  // A local wall-clock time, so the expectation does not depend on the runner's time zone.
  const at = new Date(2026, 8, 28, 13, 5);

  it('formats a time and a day in ru and en', () => {
    expect(localTimeOf(at, 'ru')).toBe('13:05');
    expect(localTimeOf(at, 'en')).toBe('13:05');
    expect(localDayOf(at, 'ru')).toBe('28 сентября');
    expect(localDayOf(at, 'en')).toBe('28 September');
  });

  it('reads ISO strings and gives an empty string for an unreadable value', () => {
    expect(localTimeOf(at.toISOString(), 'ru')).toBe('13:05');
    expect(localTimeOf('not a date', 'ru')).toBe('');
    expect(localDayOf('', 'en')).toBe('');
  });
});

describe('localNumberOf', () => {
  it('formats a count in ru and en', () => {
    // ru groups thousands with a no-break space, en-GB with a comma; both use the locale's decimal mark.
    expect(localNumberOf(1234, 'ru')).toBe('1\u00a0234');
    expect(localNumberOf(1234, 'en')).toBe('1,234');
    expect(localNumberOf(2.5, 'ru')).toBe('2,5');
    expect(localNumberOf(2.5, 'en')).toBe('2.5');
    expect(localNumberOf(7, 'ru')).toBe('7');
  });

  it('gives an empty string rather than NaN', () => {
    expect(localNumberOf(Number.NaN, 'en')).toBe('');
    expect(localNumberOf(Number.POSITIVE_INFINITY, 'ru')).toBe('');
  });
});

describe('localCalendarDayOf / localCalendarRangeOf (#218)', () => {
  it('formats a calendar day without moving it to the reader time zone', () => {
    expect(localCalendarDayOf('2026-10-14', 'ru')).toBe('14 октября');
    expect(localCalendarDayOf('2026-10-14', 'en')).toBe('14 October');
    expect(localCalendarDayOf('14.10.2026', 'ru')).toBe('');
  });

  it('formats a range of calendar days, both included', () => {
    expect(localCalendarRangeOf('2026-10-12', '2026-10-14', 'ru')).toMatch(/^12\s?–\s?14 октября$/);
    expect(localCalendarRangeOf('2026-09-30', '2026-10-02', 'en')).toMatch(/^30 September\s?–\s?2 October$/);
    expect(localCalendarRangeOf('2026-10-14', '2026-10-14', 'en')).toBe('14 October');
    expect(localCalendarRangeOf('', '2026-10-14', 'en')).toBe('');
  });
});

describe('localUsdOf', () => {
  it('words dollars in the language, cents only when there are some', () => {
    expect(localUsdOf(200, 'en')).toBe('$200');
    expect(localUsdOf(201.5, 'en')).toBe('$201.50');
    expect(localUsdOf(200, 'ru').replace(/\s/g, ' ')).toBe('200 $');
    expect(localUsdOf(Number.NaN, 'en')).toBe('');
  });
});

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
