import { analyticsPeriodOf, bucketIndexOf } from './period';
import { ZoneClock } from './zone';

const iso = (ms: number): string => new Date(ms).toISOString();
const hoursOf = (bucket: { from: number; to: number }): number => (bucket.to - bucket.from) / 3_600_000;

describe('analyticsPeriodOf', () => {
  it('reads 7 days as seven local days ending today, compared with the seven before', () => {
    const period = analyticsPeriodOf({
      range: '7d',
      timezone: 'UTC',
      now: new Date('2026-12-03T15:30:00.000Z'),
    });
    expect(iso(period.from)).toBe('2026-11-27T00:00:00.000Z');
    expect(iso(period.end)).toBe('2026-12-04T00:00:00.000Z');
    expect(iso(period.previousFrom)).toBe('2026-11-20T00:00:00.000Z');
    expect(period.bucketDays).toBe(1);
    expect(period.buckets).toHaveLength(7);
    expect(period.buckets.every((bucket) => hoursOf(bucket) === 24)).toBe(true);
  });

  it.each([
    ['30d', 5],
    ['90d', 15],
  ] as const)('reads %s as equal six-day spans (%i buckets)', (range, count) => {
    const period = analyticsPeriodOf({ range, timezone: 'UTC', now: new Date('2026-12-03T15:30:00.000Z') });
    expect(period.bucketDays).toBe(6);
    expect(period.buckets).toHaveLength(count);
    expect(period.buckets.every((bucket) => hoursOf(bucket) === 144)).toBe(true);
    expect(period.buckets[period.buckets.length - 1]?.to).toBe(period.end);
  });

  it('places the days in the request zone: a late-evening Kyiv instant is that local day', () => {
    const period = analyticsPeriodOf({
      range: '7d',
      timezone: 'Europe/Kyiv',
      now: new Date('2026-12-03T21:30:00.000Z'),
    });
    // 23:30 in Kyiv is still 3 December; its midnight is 22:00 UTC the day before.
    expect(iso(period.end)).toBe('2026-12-03T22:00:00.000Z');
    expect(iso(period.from)).toBe('2026-11-26T22:00:00.000Z');
  });

  it('keeps a 25-hour bucket on the day the clocks go back (Kyiv, 25 October 2026)', () => {
    const period = analyticsPeriodOf({
      range: '7d',
      timezone: 'Europe/Kyiv',
      now: new Date('2026-10-28T10:00:00.000Z'),
    });
    const hours = period.buckets.map(hoursOf);
    expect(hours.filter((h) => h === 25)).toHaveLength(1);
    expect(hours.filter((h) => h === 24)).toHaveLength(6);
    const dst = period.buckets[hours.indexOf(25)];
    expect(iso(dst?.from ?? 0)).toBe('2026-10-24T21:00:00.000Z');
    expect(iso(dst?.to ?? 0)).toBe('2026-10-25T22:00:00.000Z');
  });

  it('keeps a 23-hour bucket on the day the clocks go forward (New York, 8 March 2026)', () => {
    const period = analyticsPeriodOf({
      range: '7d',
      timezone: 'America/New_York',
      now: new Date('2026-03-10T15:00:00.000Z'),
    });
    expect(period.buckets.map(hoursOf).filter((h) => h === 23)).toHaveLength(1);
  });

  it('reads a sprint from its first local day to today, one bucket a day', () => {
    const period = analyticsPeriodOf({
      range: 'sprint',
      timezone: 'UTC',
      now: new Date('2026-12-03T10:00:00.000Z'),
      sprint: { number: 24, title: 'Sprint 24', startedAt: '2026-11-24T09:00:00.000Z', closedAt: null },
    });
    expect(period.days).toBe(10);
    expect(period.buckets).toHaveLength(10);
    expect(iso(period.from)).toBe('2026-11-24T00:00:00.000Z');
    expect(iso(period.previousFrom)).toBe('2026-11-14T00:00:00.000Z');
    expect(period.sprint).toEqual({ number: 24, title: 'Sprint 24' });
  });

  it('ends a closed sprint on its closing day and caps a long one at 90 days', () => {
    const closed = analyticsPeriodOf({
      range: 'sprint',
      timezone: 'UTC',
      now: new Date('2026-12-03T10:00:00.000Z'),
      sprint: {
        number: 23,
        title: 'Sprint 23',
        startedAt: '2026-11-10T09:00:00.000Z',
        closedAt: '2026-11-23T18:00:00.000Z',
      },
    });
    expect(iso(closed.end)).toBe('2026-11-24T00:00:00.000Z');
    expect(closed.days).toBe(14);
    const long = analyticsPeriodOf({
      range: 'sprint',
      timezone: 'UTC',
      now: new Date('2026-12-03T10:00:00.000Z'),
      sprint: { number: 1, title: 'Sprint 1', startedAt: '2026-01-01T00:00:00.000Z', closedAt: null },
    });
    expect(long.days).toBe(90);
  });

  it('refuses a sprint range without a sprint', () => {
    expect(() => analyticsPeriodOf({ range: 'sprint', timezone: 'UTC', now: new Date() })).toThrow(
      RangeError,
    );
  });
});

describe('bucketIndexOf', () => {
  const period = analyticsPeriodOf({
    range: '7d',
    timezone: 'UTC',
    now: new Date('2026-12-03T15:30:00.000Z'),
  });

  it('finds the bucket of an instant and -1 outside the period', () => {
    expect(bucketIndexOf(period, Date.parse('2026-11-27T00:00:00.000Z'))).toBe(0);
    expect(bucketIndexOf(period, Date.parse('2026-12-03T23:59:59.999Z'))).toBe(6);
    expect(bucketIndexOf(period, Date.parse('2026-11-26T23:59:59.999Z'))).toBe(-1);
    expect(bucketIndexOf(period, Date.parse('2026-12-04T00:00:00.000Z'))).toBe(-1);
  });
});

describe('ZoneClock', () => {
  it('starts weeks on Monday', () => {
    const clock = new ZoneClock(
      'UTC',
      Date.parse('2026-11-30T00:00:00Z'),
      Date.parse('2026-12-07T00:00:00Z'),
    );
    expect(clock.slotOf(Date.parse('2026-11-30T09:15:00Z'))).toEqual({ weekday: 0, hour: 9 });
    expect(clock.slotOf(Date.parse('2026-12-06T23:59:00Z'))).toEqual({ weekday: 6, hour: 23 });
  });

  it('follows the offset across a clock change, to the minute', () => {
    const clock = new ZoneClock(
      'Europe/Kyiv',
      Date.parse('2026-10-20T00:00:00Z'),
      Date.parse('2026-10-30T00:00:00Z'),
    );
    // 00:59 UTC on Sunday 25 October is 03:59 EEST; one minute later the clock reads 03:00 EET.
    expect(clock.slotOf(Date.parse('2026-10-25T00:59:00Z'))).toEqual({ weekday: 6, hour: 3 });
    expect(clock.slotOf(Date.parse('2026-10-25T01:00:00Z'))).toEqual({ weekday: 6, hour: 3 });
    expect(clock.offsetAt(Date.parse('2026-10-25T00:59:00Z'))).toBe(3 * 3_600_000);
    expect(clock.offsetAt(Date.parse('2026-10-25T01:00:00Z'))).toBe(2 * 3_600_000);
  });

  it('handles a quarter-hour zone', () => {
    const clock = new ZoneClock(
      'Asia/Kathmandu',
      Date.parse('2026-12-01T00:00:00Z'),
      Date.parse('2026-12-02T00:00:00Z'),
    );
    // 18:14 UTC is 23:59 in Kathmandu (+05:45); 18:15 is Tuesday's midnight.
    expect(clock.slotOf(Date.parse('2026-12-01T18:14:00Z'))).toEqual({ weekday: 1, hour: 23 });
    expect(clock.slotOf(Date.parse('2026-12-01T18:15:00Z'))).toEqual({ weekday: 2, hour: 0 });
  });
});
