import { intlLocaleOf } from '@console/shared/i18n';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * «5 минут назад» / «5 minutes ago» for an instant before `now`, in the largest unit that fits (minutes under an
 * hour, hours under a day, then days). An unreadable instant gives an empty string, as the other local formatters do.
 */
export function agoOf(at: string, now: number, lang: string): string {
  const time = Date.parse(at);
  if (Number.isNaN(time)) {
    return '';
  }
  const elapsed = Math.max(0, now - time);
  const format = new Intl.RelativeTimeFormat(intlLocaleOf(lang), { numeric: 'auto' });
  if (elapsed < HOUR) {
    return format.format(-Math.floor(elapsed / MINUTE), 'minute');
  }
  if (elapsed < DAY) {
    return format.format(-Math.floor(elapsed / HOUR), 'hour');
  }
  return format.format(-Math.floor(elapsed / DAY), 'day');
}
