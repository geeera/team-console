import { mergedWindowOf } from './merged-window';
import { analyticsPeriodOf } from './period';

const iso = (ms: number): string => new Date(ms).toISOString();

describe('mergedWindowOf', () => {
  it('is today and the 30 days ending today, in the request’s zone', () => {
    const now = new Date('2026-12-09T21:30:00.000Z');
    const window = mergedWindowOf({ timezone: 'Europe/Kyiv', now });
    // 23:30 in Kyiv: today began at the local midnight, 22:00 UTC the day before.
    expect(iso(window.todayFrom)).toBe('2026-12-08T22:00:00.000Z');
    expect(iso(window.end)).toBe('2026-12-09T22:00:00.000Z');
    expect(iso(window.monthFrom)).toBe('2026-11-09T22:00:00.000Z');
  });

  it('rolls over at the zone’s midnight, not UTC’s', () => {
    const before = mergedWindowOf({ timezone: 'Europe/Kyiv', now: new Date('2026-12-09T21:59:59.000Z') });
    const after = mergedWindowOf({ timezone: 'Europe/Kyiv', now: new Date('2026-12-09T22:00:00.000Z') });
    expect(after.todayFrom).toBe(before.end);
    expect(after.monthFrom - before.monthFrom).toBe(24 * 3_600_000);
  });

  it('uses exactly the periods `/analytics` reads for 7d and 30d', () => {
    const now = new Date('2026-03-29T12:00:00.000Z');
    const timezone = 'Europe/Berlin';
    const week = analyticsPeriodOf({ range: '7d', timezone, now });
    const month = analyticsPeriodOf({ range: '30d', timezone, now });
    expect(mergedWindowOf({ timezone, now })).toEqual({
      todayFrom: week.buckets.at(-1)?.from,
      monthFrom: month.from,
      end: month.end,
    });
  });

  it('keeps a day the clock changes whole: 23 hours on the spring-forward day', () => {
    const window = mergedWindowOf({ timezone: 'Europe/Berlin', now: new Date('2026-03-29T12:00:00.000Z') });
    expect(window.end - window.todayFrom).toBe(23 * 3_600_000);
  });
});
