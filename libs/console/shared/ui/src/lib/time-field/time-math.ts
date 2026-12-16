/** A 24-hour wall time, `HH:MM`. */
const CLOCK_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MINUTES_PER_DAY = 24 * 60;

export interface TimeBounds {
  readonly min: string | null;
  readonly max: string | null;
}

export type TimeProblemKind = 'invalid' | 'min' | 'max';

export function isClockTime(value: unknown): value is string {
  return typeof value === 'string' && CLOCK_TIME.test(value);
}

export function formatTime(hours: number, minutes: number): string {
  return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
}

/** Minutes since midnight of a clock time; `null` for anything else. */
export function minutesOf(time: string): number | null {
  const match = CLOCK_TIME.exec(time);
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

/** The clock time `minutes` after midnight, wrapping around the day like a clock face. */
export function timeOfMinutes(minutes: number): string {
  const inDay = ((Math.round(minutes) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return formatTime(Math.floor(inDay / 60), inDay % 60);
}

/**
 * Reads what the owner typed as a clock time: «9», «09», «9:5», «9.30», «9 30», «0930», «930», «09:30» all read as a
 * time; «24:00», «9:60» and words do not.
 */
export function parseTypedTime(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === '') {
    return null;
  }
  const parts = trimmed.split(/[\s:.,hчHЧ]+/).filter((part) => part !== '');
  let hours: number;
  let minutes: number;
  if (parts.length === 1) {
    const digits = parts[0] ?? '';
    if (!/^\d{1,4}$/.test(digits)) {
      return null;
    }
    if (digits.length <= 2) {
      hours = Number(digits);
      minutes = 0;
    } else {
      // «930» is 9:30, «0930» is 09:30: the minutes are always the last two digits.
      hours = Number(digits.slice(0, -2));
      minutes = Number(digits.slice(-2));
    }
  } else if (parts.length === 2) {
    const [h = '', m = ''] = parts;
    if (!/^\d{1,2}$/.test(h) || !/^\d{1,2}$/.test(m)) {
      return null;
    }
    hours = Number(h);
    minutes = Number(m);
  } else {
    return null;
  }
  if (hours > 23 || minutes > 59) {
    return null;
  }
  return formatTime(hours, minutes);
}

export function clampTime(time: string, bounds: TimeBounds): string {
  const minutes = minutesOf(time);
  if (minutes === null) {
    return time;
  }
  const min = bounds.min === null ? null : minutesOf(bounds.min);
  const max = bounds.max === null ? null : minutesOf(bounds.max);
  let next = minutes;
  if (min !== null) {
    next = Math.max(next, min);
  }
  if (max !== null) {
    next = Math.min(next, max);
  }
  return timeOfMinutes(next);
}

/**
 * The time `delta` minutes from `time`, on the `step` grid: a value between grid lines moves to the next line in that
 * direction first. An empty field starts at `min` (or 00:00) going up and `max` (or 23:59) going down. Inside the
 * bounds when there are any; around the clock otherwise.
 */
export function shiftTime(time: string | null, delta: 1 | -1, step: number, bounds: TimeBounds): string {
  const grid = step > 0 ? Math.round(step) : 1;
  if (time === null) {
    return clampTime(delta > 0 ? (bounds.min ?? '00:00') : (bounds.max ?? '23:59'), bounds);
  }
  const minutes = minutesOf(time);
  if (minutes === null) {
    return time;
  }
  const index = minutes / grid;
  const nextIndex = delta > 0 ? Math.floor(index) + 1 : Math.ceil(index) - 1;
  const next = nextIndex * grid;
  // Bounds hold the time inside them; without bounds the clock wraps (23:55 + 5 is 00:00).
  const bounded = bounds.min !== null || bounds.max !== null;
  return bounded
    ? clampTime(timeOfMinutes(Math.max(0, Math.min(next, MINUTES_PER_DAY - 1))), bounds)
    : timeOfMinutes(next);
}

/** Why a clock time is not acceptable to the field itself, or `null`. */
export function timeProblemOf(time: string, bounds: TimeBounds): TimeProblemKind | null {
  const minutes = minutesOf(time);
  if (minutes === null) {
    return 'invalid';
  }
  const min = bounds.min === null ? null : minutesOf(bounds.min);
  const max = bounds.max === null ? null : minutesOf(bounds.max);
  if (min !== null && minutes < min) {
    return 'min';
  }
  if (max !== null && minutes > max) {
    return 'max';
  }
  return null;
}
