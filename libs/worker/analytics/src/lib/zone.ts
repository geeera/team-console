import { wallClockOf } from '@shared/contracts';

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
/** Every zone's offset is a multiple of 15 minutes, so a local hour never starts inside a quarter of a UTC hour. */
export const QUARTER_MS = 15 * MINUTE_MS;

export interface LocalSlot {
  /** 0 = Monday … 6 = Sunday (#783 Q7: weeks from Monday). */
  readonly weekday: number;
  readonly hour: number;
}

/**
 * A zone's UTC offset over one span, read once per day and pinned to the minute where it changes: the heat strip asks
 * for thousands of local hours, and one `Intl` call each would spend the request's CPU on formatting.
 */
export class ZoneClock {
  /** Offsets in force from `at` on, oldest first; the first applies to everything before it too. */
  private readonly changes: { readonly at: number; readonly offset: number }[] = [];

  constructor(
    readonly timezone: string,
    from: number,
    to: number,
  ) {
    const start = Math.floor(from / DAY_MS) * DAY_MS - DAY_MS;
    let previous = this.offsetOf(start);
    this.changes.push({ at: start, offset: previous });
    for (let day = start + DAY_MS; day <= to + DAY_MS; day += DAY_MS) {
      const offset = this.offsetOf(day);
      if (offset !== previous) {
        this.changes.push({ at: this.changeBetween(day - DAY_MS, day, offset), offset });
        previous = offset;
      }
    }
  }

  offsetAt(instant: number): number {
    let low = 0;
    let high = this.changes.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if ((this.changes[mid]?.at ?? Infinity) <= instant) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return this.changes[low]?.offset ?? 0;
  }

  slotOf(instant: number): LocalSlot {
    const wall = new Date(instant + this.offsetAt(instant));
    return { weekday: (wall.getUTCDay() + 6) % 7, hour: wall.getUTCHours() };
  }

  private offsetOf(instant: number): number {
    return wallClockOf(instant, this.timezone) - instant;
  }

  /** The first minute in `(before, after]` on `offset`. */
  private changeBetween(before: number, after: number, offset: number): number {
    let low = before / MINUTE_MS;
    let high = after / MINUTE_MS;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (this.offsetOf(mid * MINUTE_MS) === offset) {
        high = mid;
      } else {
        low = mid;
      }
    }
    return high * MINUTE_MS;
  }
}
