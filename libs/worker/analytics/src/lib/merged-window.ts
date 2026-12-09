import { analyticsPeriodOf } from './period';

/**
 * The windows of the «Пульт» hero's merged figures (#1257, #1299), as epoch milliseconds: today is the last bucket of
 * the `7d` period and the month is the whole `30d` period, both ending at the local midnight after today. They are the
 * analytics read model's own periods, so a count over them is what `/analytics` shows for the same zone and moment.
 */
export interface MergedWindow {
  readonly todayFrom: number;
  readonly monthFrom: number;
  readonly end: number;
}

export function mergedWindowOf(input: { readonly timezone: string; readonly now: Date }): MergedWindow {
  const week = analyticsPeriodOf({ range: '7d', ...input });
  const month = analyticsPeriodOf({ range: '30d', ...input });
  const today = week.buckets.at(-1);
  if (today === undefined || today.to !== month.end) {
    throw new RangeError('the 7d and 30d periods must end on the same local midnight');
  }
  return { todayFrom: today.from, monthFrom: month.from, end: month.end };
}
