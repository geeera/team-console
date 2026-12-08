import { isTimezone } from '@shared/contracts';

/**
 * The device's IANA zone, so a «day» starts at the owner's midnight. `null` when the browser names none the Worker
 * would accept: the parameter is then omitted (the Worker counts in UTC), never sent empty, which is a 4xx.
 */
export function deviceTimezoneOf(intl: Pick<typeof Intl, 'DateTimeFormat'> = Intl): string | null {
  try {
    const zone = intl.DateTimeFormat().resolvedOptions().timeZone;
    return isTimezone(zone) ? zone : null;
  } catch {
    // A browser without `Intl` time zones: UTC on the Worker is the documented fallback.
    return null;
  }
}
