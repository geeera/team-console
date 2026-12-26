import { Pipe, PipeTransform } from '@angular/core';
import { intlLocaleOf } from './languages';
import { LocalisedPipe } from './localised-pipe';

function dateOf(value: string | Date | number): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "13:35" in the reader's time zone; an unreadable value gives an empty string rather than "Invalid Date". */
export function localTimeOf(value: string | Date | number, lang: string): string {
  const date = dateOf(value);
  return date === null
    ? ''
    : new Intl.DateTimeFormat(intlLocaleOf(lang), { hour: '2-digit', minute: '2-digit' }).format(date);
}

/** "28 сентября" / "28 September". */
export function localDayOf(value: string | Date | number, lang: string): string {
  const date = dateOf(value);
  return date === null
    ? ''
    : new Intl.DateTimeFormat(intlLocaleOf(lang), { day: 'numeric', month: 'long' }).format(date);
}

/** "16.10": day and month in the reader's time zone, two digits each, whatever the language (a seal's date). */
export function localShortDayOf(value: string | Date | number): string {
  const date = dateOf(value);
  if (date === null) {
    return '';
  }
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${day}.${month}`;
}

/**
 * How many calendar days `value` lies after `from` in the reader's time zone: 0 today, -1 yesterday. Counted by local
 * midnights, so a day with a clock change is still one day.
 */
export function localDaysBetween(from: Date | number, value: Date | string): number {
  const midnight = (at: Date): number => Date.UTC(at.getFullYear(), at.getMonth(), at.getDate());
  return (midnight(new Date(value)) - midnight(new Date(from))) / 86_400_000;
}

const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A `YYYY-MM-DD` calendar day as a UTC date, so formatting it in UTC never moves it to the day before or after. */
function calendarDateOf(day: string): Date | null {
  return CALENDAR_DAY.test(day) ? dateOf(`${day}T00:00:00Z`) : null;
}

/**
 * "14 октября" / "14 October" for a calendar day (`YYYY-MM-DD`, e.g. a sprint's demo), the same whatever the reader's
 * time zone; an unreadable value gives an empty string.
 */
export function localCalendarDayOf(day: string, lang: string): string {
  const date = calendarDateOf(day);
  return date === null
    ? ''
    : new Intl.DateTimeFormat(intlLocaleOf(lang), { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
        date,
      );
}

/** "12–14 октября" / "30 September – 2 October": two calendar days, both included, as one range. */
export function localCalendarRangeOf(from: string, to: string, lang: string): string {
  const start = calendarDateOf(from);
  const end = calendarDateOf(to);
  if (start === null || end === null) {
    return '';
  }
  const format = new Intl.DateTimeFormat(intlLocaleOf(lang), {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
  return start.getTime() === end.getTime() ? format.format(start) : format.formatRange(start, end);
}

/**
 * "186 тыс." / "186K" / "1M": a large count in the language's compact form, whole units only — for a figure read at a
 * glance next to its limit (a session's context fill), never where the exact count matters. A non-finite value gives
 * an empty string, as `localNumberOf` does.
 */
export function localCompactNumberOf(value: number, lang: string): string {
  return Number.isFinite(value)
    ? new Intl.NumberFormat(intlLocaleOf(lang), { notation: 'compact', maximumFractionDigits: 0 }).format(
        value,
      )
    : '';
}

/**
 * Dollars in the language's own form ("201,50 $", "$201.50"): whole dollars without cents, otherwise two places. A
 * non-finite value gives an empty string, as `localNumberOf` does.
 */
export function localUsdOf(usd: number, lang: string): string {
  if (!Number.isFinite(usd)) {
    return '';
  }
  return new Intl.NumberFormat(intlLocaleOf(lang), {
    style: 'currency',
    currency: 'USD',
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: Number.isInteger(usd) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(usd);
}

/** `{{ checkedAt | localTime }}` in the active language. */
@Pipe({ name: 'localTime', pure: false })
export class LocalTimePipe extends LocalisedPipe implements PipeTransform {
  transform(value: string | Date | number | null | undefined): string {
    return value === null || value === undefined ? '' : localTimeOf(value, this.transloco.getActiveLang());
  }
}

/** `{{ connectedAt | localDay }}` in the active language. */
@Pipe({ name: 'localDay', pure: false })
export class LocalDayPipe extends LocalisedPipe implements PipeTransform {
  transform(value: string | Date | number | null | undefined): string {
    return value === null || value === undefined ? '' : localDayOf(value, this.transloco.getActiveLang());
  }
}
