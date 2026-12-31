import { isAccessSource, type AccessSource } from './team-config';
import { checked, InputError, isRecord, record, type InputCheck } from './tracker/inputs';

/**
 * Scheduled start of a team run (#1037, #633 slice 4; owner decisions Q1–Q7 on the issue). A project has one schedule:
 * on or off, one IANA timezone and up to `SCHEDULE_ENTRIES_MAX` entries of weekdays and a local `HH:MM`. A fire only
 * ever starts a console run, through the same path as the owner's Start; it never queues, never catches up and never
 * lifts a pause — anything in its way is a recorded skip (`SCHEDULE_OUTCOMES`).
 */

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const isWeekday = (value: unknown): value is Weekday =>
  typeof value === 'string' && (WEEKDAYS as readonly string[]).includes(value);

export const SCHEDULE_ENTRIES_MAX = 7;
/** A slot the Cron reaches later than this is skipped as `late`: no catch-up after an outage (Q3). */
export const SCHEDULE_LATE_MINUTES = 30;
export const SCHEDULE_DEFAULT_TIMEZONE = 'Europe/Kyiv';
/** What "Add time" prefills (Q6). */
export const SCHEDULE_DEFAULT_ENTRY: ScheduleEntry = {
  days: ['mon', 'tue', 'wed', 'thu', 'fri'],
  time: '23:15',
};
const TIMEZONE_MAX_LENGTH = 64;

/** `started` or why a due slot started nothing. */
export const SCHEDULE_OUTCOMES = [
  'started',
  'run-active',
  'paused',
  'no-runner',
  'late',
  'access-source-hosted',
  'account-stopped',
  'kind-not-run',
  'error',
] as const;
export type ScheduleOutcome = (typeof SCHEDULE_OUTCOMES)[number];
export const isScheduleOutcome = (value: unknown): value is ScheduleOutcome =>
  typeof value === 'string' && (SCHEDULE_OUTCOMES as readonly string[]).includes(value);

export interface ScheduleEntry {
  /** Distinct, in week order. */
  readonly days: readonly Weekday[];
  /** Local wall time in the schedule's timezone, `HH:MM`, 24-hour. */
  readonly time: string;
}

/** `PUT …/projects/:slug/schedule` (owner only). */
export interface ScheduleInput {
  readonly enabled: boolean;
  readonly timezone: string;
  readonly entries: readonly ScheduleEntry[];
  /** Required (`true`) to switch an unconsented schedule on under a `subscription` access source (Q4). */
  readonly acceptUnattendedRisk: boolean;
}

export interface ScheduleLastFireDto {
  /** The slot the fire was for, UTC. */
  readonly slotAt: string;
  readonly firedAt: string;
  readonly outcome: ScheduleOutcome;
}

/** `GET|PUT …/projects/:slug/schedule`. */
export interface ScheduleDto {
  readonly enabled: boolean;
  readonly timezone: string;
  readonly entries: readonly ScheduleEntry[];
  readonly accessSource: AccessSource;
  /** When the owner accepted unattended use on a subscription; cleared when the project leaves `subscription`. */
  readonly acceptedRiskAt: string | null;
  /** The next slot while enabled, UTC; `null` when off or without entries. */
  readonly nextFireAt: string | null;
  readonly last: ScheduleLastFireDto | null;
  /** Present only while no connected runner runs a team's steps (#1734): a slot that comes due is skipped. */
  readonly startRefused?: true;
  /** The caller is an owner of the project's account (the Worker decides; never the client). */
  readonly canManage: boolean;
}

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/u;
const TIMEZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/u;

export const isScheduleTime = (value: unknown): value is string =>
  typeof value === 'string' && TIME_PATTERN.test(value);

/** An IANA zone this runtime's `Intl` knows; the shape is checked first, so no free text reaches `Intl`. */
export function isTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > TIMEZONE_MAX_LENGTH || !TIMEZONE_PATTERN.test(value)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch (error: unknown) {
    if (error instanceof RangeError) {
      return false;
    }
    throw error;
  }
}

function entryOf(index: number, value: unknown): ScheduleEntry {
  const field = `entries[${String(index)}]`;
  const fields = (() => {
    try {
      return record(value, ['days', 'time']);
    } catch (error: unknown) {
      if (error instanceof InputError) {
        throw new InputError(field, `${field} must be exactly {days, time}`);
      }
      throw error;
    }
  })();
  const days = fields['days'];
  if (
    !Array.isArray(days) ||
    days.length === 0 ||
    !days.every(isWeekday) ||
    new Set(days).size !== days.length
  ) {
    throw new InputError(`${field}.days`, `${field}.days must be 1 to 7 distinct weekdays (mon … sun)`);
  }
  if (!isScheduleTime(fields['time'])) {
    throw new InputError(`${field}.time`, `${field}.time must be HH:MM, 00:00 to 23:59`);
  }
  return { days: WEEKDAYS.filter((day) => days.includes(day)), time: fields['time'] };
}

export function checkScheduleInput(body: unknown): InputCheck<ScheduleInput> {
  return checked(() => {
    const fields = record(body, ['enabled', 'timezone', 'entries', 'acceptUnattendedRisk']);
    if (typeof fields['enabled'] !== 'boolean') {
      throw new InputError('enabled', 'enabled must be a boolean');
    }
    if (!isTimezone(fields['timezone'])) {
      throw new InputError('timezone', 'timezone must be an IANA timezone such as Europe/Kyiv');
    }
    const entries = fields['entries'];
    if (!Array.isArray(entries) || entries.length > SCHEDULE_ENTRIES_MAX) {
      throw new InputError('entries', `entries must be a list of at most ${String(SCHEDULE_ENTRIES_MAX)}`);
    }
    const checkedEntries = entries.map((entry, index) => entryOf(index, entry));
    if (fields['enabled'] && checkedEntries.length === 0) {
      throw new InputError('entries', 'An enabled schedule needs at least one entry');
    }
    const risk = fields['acceptUnattendedRisk'];
    if (risk !== undefined && typeof risk !== 'boolean') {
      throw new InputError('acceptUnattendedRisk', 'acceptUnattendedRisk must be a boolean');
    }
    return {
      enabled: fields['enabled'],
      timezone: fields['timezone'],
      entries: checkedEntries,
      acceptUnattendedRisk: risk === true,
    };
  });
}

const isNullableTime = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';

function isScheduleEntry(value: unknown): value is ScheduleEntry {
  return (
    isRecord(value) &&
    Array.isArray(value['days']) &&
    value['days'].every(isWeekday) &&
    isScheduleTime(value['time'])
  );
}

function isLastFire(value: unknown): value is ScheduleLastFireDto {
  return (
    isRecord(value) &&
    typeof value['slotAt'] === 'string' &&
    typeof value['firedAt'] === 'string' &&
    isScheduleOutcome(value['outcome'])
  );
}

export function isScheduleDto(value: unknown): value is ScheduleDto {
  return (
    isRecord(value) &&
    typeof value['enabled'] === 'boolean' &&
    typeof value['timezone'] === 'string' &&
    Array.isArray(value['entries']) &&
    value['entries'].every(isScheduleEntry) &&
    isAccessSource(value['accessSource']) &&
    isNullableTime(value['acceptedRiskAt']) &&
    isNullableTime(value['nextFireAt']) &&
    (value['last'] === null || isLastFire(value['last'])) &&
    (value['startRefused'] === undefined || value['startRefused'] === true) &&
    typeof value['canManage'] === 'boolean'
  );
}

// --- Time: local wall times in an IANA zone, with `Intl` only (workerd and browsers carry full ICU). ---

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** `Date.getUTCDay()` (0 = Sunday) → `Weekday`. */
const WEEKDAY_OF_UTC_DAY: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    formatters.set(timezone, formatter);
  }
  return formatter;
}

/** The wall clock of `instant` in `timezone`, as the UTC milliseconds of the same wall clock (minutes precision). */
function wallOf(instant: number, timezone: string): number {
  const parts: Record<string, number> = {};
  for (const part of formatterOf(timezone).formatToParts(new Date(instant))) {
    if (part.type !== 'literal') {
      parts[part.type] = Number(part.value);
    }
  }
  return Date.UTC(
    parts['year'] ?? 0,
    (parts['month'] ?? 1) - 1,
    parts['day'] ?? 1,
    parts['hour'] ?? 0,
    parts['minute'] ?? 0,
  );
}

/**
 * The instant at which `wall` (a wall clock as UTC milliseconds) happens in `timezone`. An ambiguous wall time (the
 * hour a clock goes back) is its first occurrence; one that does not exist (the hour a clock skips) is moved forward
 * by the gap, as a clock would show it.
 */
function instantOfWall(wall: number, timezone: string): number {
  const before = wall - (wallOf(wall - DAY_MS, timezone) - (wall - DAY_MS));
  const after = wall - (wallOf(wall + DAY_MS, timezone) - (wall + DAY_MS));
  const matching = [before, after].filter((instant) => wallOf(instant, timezone) === wall);
  return matching.length > 0 ? Math.min(...matching) : before;
}

/** Every slot of the entries whose local day lies within `days` of `instant`'s local day (both directions). */
function slotsAround(
  entries: readonly ScheduleEntry[],
  timezone: string,
  instant: number,
  days: number,
): number[] {
  const today = Math.floor(wallOf(instant, timezone) / DAY_MS) * DAY_MS;
  const slots: number[] = [];
  for (let offset = -days; offset <= days; offset += 1) {
    const day = today + offset * DAY_MS;
    const weekday = WEEKDAY_OF_UTC_DAY[new Date(day).getUTCDay()];
    for (const entry of entries) {
      if (weekday !== undefined && entry.days.includes(weekday)) {
        const [hours, minutes] = entry.time.split(':').map(Number);
        slots.push(instantOfWall(day + ((hours ?? 0) * 60 + (minutes ?? 0)) * MINUTE_MS, timezone));
      }
    }
  }
  return slots;
}

/**
 * The slot a Cron tick at `now` must act on: the newest slot at or before `now` that is after `since` (the last slot
 * acted on, or the moment the schedule was saved, so saving never fires a slot already past). `late` when the tick
 * comes more than `SCHEDULE_LATE_MINUTES` after it. Older slots missed in an outage are dropped, never caught up.
 */
export function dueSlotOf(
  entries: readonly ScheduleEntry[],
  timezone: string,
  since: Date,
  now: Date,
): { readonly slotAt: Date; readonly late: boolean } | null {
  const due = slotsAround(entries, timezone, now.getTime(), 8).filter(
    (slot) => slot <= now.getTime() && slot > since.getTime(),
  );
  if (due.length === 0) {
    return null;
  }
  const slotAt = Math.max(...due);
  return { slotAt: new Date(slotAt), late: now.getTime() - slotAt > SCHEDULE_LATE_MINUTES * MINUTE_MS };
}

/** The first slot after `now`, or `null` without entries. */
export function nextSlotOf(entries: readonly ScheduleEntry[], timezone: string, now: Date): Date | null {
  const next = slotsAround(entries, timezone, now.getTime(), 8).filter((slot) => slot > now.getTime());
  return next.length === 0 ? null : new Date(Math.min(...next));
}

/** The instant `now`'s local day began in `timezone` (its midnight, or the first minute after a skipped one). */
export function startOfLocalDayOf(timezone: string, now: Date): Date {
  const today = Math.floor(wallOf(now.getTime(), timezone) / DAY_MS) * DAY_MS;
  return new Date(instantOfWall(today, timezone));
}

/** Shared with the analytics buckets (#1162): one wall-clock conversion for schedules and local days. */
export { wallOf as wallClockOf, instantOfWall as instantOfWallClock };
