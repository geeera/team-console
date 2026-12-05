import {
  ANALYTICS_RANGE_DAYS,
  ANALYTICS_SPRINT_DAYS_MAX,
  instantOfWallClock,
  wallClockOf,
  type AnalyticsRange,
} from '@shared/contracts';
import { DAY_MS } from './zone';

export interface AnalyticsSprintSpan {
  readonly number: number;
  readonly title: string;
  readonly startedAt: string;
  readonly closedAt: string | null;
}

export interface AnalyticsBucket {
  readonly from: number;
  readonly to: number;
}

/**
 * The period a read covers (#783 Q6/Q7): whole local days of the request's zone ending today (or on the sprint's
 * closing day), compared with the same number of days before it. Instants are epoch milliseconds.
 */
export interface AnalyticsPeriod {
  readonly range: AnalyticsRange;
  readonly timezone: string;
  readonly now: number;
  readonly from: number;
  /** The end of the last bucket: the local midnight after the period's last day. */
  readonly end: number;
  readonly previousFrom: number;
  readonly days: number;
  readonly bucketDays: number;
  readonly buckets: readonly AnalyticsBucket[];
  readonly sprint: { readonly number: number; readonly title: string } | null;
}

const wallDayOf = (instant: number, timezone: string): number =>
  Math.floor(wallClockOf(instant, timezone) / DAY_MS) * DAY_MS;

/**
 * Equal buckets: days for `7d` and a sprint, six-day spans for `30d` and `90d`, each from one local midnight to
 * another, so a day the clock changes is 23 or 25 hours long. `sprint` needs the sprint the route chose.
 */
export function analyticsPeriodOf(input: {
  readonly range: AnalyticsRange;
  readonly timezone: string;
  readonly now: Date;
  readonly sprint?: AnalyticsSprintSpan | null;
}): AnalyticsPeriod {
  const { range, timezone } = input;
  const now = input.now.getTime();
  const midnightOf = (wallDay: number): number => instantOfWallClock(wallDay, timezone);
  let lastWall = wallDayOf(now, timezone);
  let days: number;
  let sprint: AnalyticsPeriod['sprint'] = null;
  if (range === 'sprint') {
    if (input.sprint === undefined || input.sprint === null) {
      throw new RangeError('range=sprint needs a sprint');
    }
    const closedAt = input.sprint.closedAt === null ? null : Date.parse(input.sprint.closedAt);
    if (closedAt !== null && closedAt < now) {
      lastWall = wallDayOf(closedAt, timezone);
    }
    const firstWall = Math.min(wallDayOf(Date.parse(input.sprint.startedAt), timezone), lastWall);
    days = Math.min(ANALYTICS_SPRINT_DAYS_MAX, Math.round((lastWall - firstWall) / DAY_MS) + 1);
    sprint = { number: input.sprint.number, title: input.sprint.title };
  } else {
    days = ANALYTICS_RANGE_DAYS[range];
  }
  const firstWall = lastWall - (days - 1) * DAY_MS;
  const bucketDays = range === '30d' || range === '90d' ? 6 : 1;
  const buckets: AnalyticsBucket[] = [];
  for (let wall = firstWall; wall <= lastWall; wall += bucketDays * DAY_MS) {
    const next = Math.min(wall + bucketDays * DAY_MS, lastWall + DAY_MS);
    buckets.push({ from: midnightOf(wall), to: midnightOf(next) });
  }
  return {
    range,
    timezone,
    now,
    from: midnightOf(firstWall),
    end: midnightOf(lastWall + DAY_MS),
    previousFrom: midnightOf(firstWall - days * DAY_MS),
    days,
    bucketDays,
    buckets,
    sprint,
  };
}

/** The bucket holding `instant`, or -1 outside the period. */
export function bucketIndexOf(period: AnalyticsPeriod, instant: number): number {
  const { buckets } = period;
  if (instant < period.from || instant >= period.end) {
    return -1;
  }
  let low = 0;
  let high = buckets.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if ((buckets[mid]?.from ?? Infinity) <= instant) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return low;
}
