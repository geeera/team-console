import {
  localCalendarDayOf,
  localCalendarRangeOf,
  localDayOf,
  localDaysBetween,
  localCompactNumberOf,
  localShortDayOf,
  localTimeOf,
  localUsdOf,
} from './local-time';
import { localNumberOf } from './local-number';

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

describe('localCompactNumberOf', () => {
  it("writes thousands and millions in the language's compact form", () => {
    expect(localCompactNumberOf(186_000, 'ru')).toBe('186\u00a0тыс.');
    expect(localCompactNumberOf(1_000_000, 'ru')).toBe('1\u00a0млн');
    expect(localCompactNumberOf(186_000, 'en')).toMatch(/^186k$/i);
    expect(localCompactNumberOf(1_000_000, 'en')).toMatch(/^1m$/i);
    expect(localCompactNumberOf(300_000, 'uk')).toBe('300\u00a0тис.');
  });

  it('keeps whole units and leaves a small count as it is', () => {
    expect(localCompactNumberOf(186_400, 'ru')).toBe('186\u00a0тыс.');
    expect(localCompactNumberOf(950, 'en')).toBe('950');
  });

  it('gives an empty string rather than NaN', () => {
    expect(localCompactNumberOf(Number.NaN, 'ru')).toBe('');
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

describe('localDaysBetween (#1559)', () => {
  it('counts calendar days, not 24-hour spans', () => {
    const now = new Date(2026, 9, 26, 0, 10);
    expect(localDaysBetween(now, new Date(2026, 9, 26, 23, 50))).toBe(0);
    expect(localDaysBetween(now, new Date(2026, 9, 25, 23, 50))).toBe(-1);
    expect(localDaysBetween(now, new Date(2026, 9, 20, 12))).toBe(-6);
  });
});
