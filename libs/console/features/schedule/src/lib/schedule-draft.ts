import {
  SCHEDULE_DEFAULT_ENTRY,
  SCHEDULE_ENTRIES_MAX,
  WEEKDAYS,
  isScheduleTime,
  type ScheduleDto,
  type ScheduleInput,
  type Weekday,
} from '@shared/contracts';

export interface DraftEntry {
  readonly days: readonly Weekday[];
  /** As typed; checked by `draftErrorsOf` and the Worker. */
  readonly time: string;
}

export interface ScheduleDraft {
  readonly enabled: boolean;
  readonly timezone: string;
  readonly entries: readonly DraftEntry[];
}

/** Per entry, what is wrong with it: copy keys under `schedule.error`. */
export type EntryError = 'days' | 'time';

export function draftOf(schedule: ScheduleDto): ScheduleDraft {
  return { enabled: schedule.enabled, timezone: schedule.timezone, entries: schedule.entries };
}

export function withEntryAdded(draft: ScheduleDraft): ScheduleDraft {
  return draft.entries.length >= SCHEDULE_ENTRIES_MAX
    ? draft
    : { ...draft, entries: [...draft.entries, SCHEDULE_DEFAULT_ENTRY] };
}

export function withEntryRemoved(draft: ScheduleDraft, index: number): ScheduleDraft {
  return { ...draft, entries: draft.entries.filter((_, at) => at !== index) };
}

export function withDayToggled(draft: ScheduleDraft, index: number, day: Weekday): ScheduleDraft {
  return withEntry(draft, index, (entry) => ({
    ...entry,
    days: entry.days.includes(day)
      ? entry.days.filter((value) => value !== day)
      : WEEKDAYS.filter((value) => value === day || entry.days.includes(value)),
  }));
}

export function withTime(draft: ScheduleDraft, index: number, time: string): ScheduleDraft {
  return withEntry(draft, index, (entry) => ({ ...entry, time: time.trim() }));
}

function withEntry(
  draft: ScheduleDraft,
  index: number,
  change: (entry: DraftEntry) => DraftEntry,
): ScheduleDraft {
  return { ...draft, entries: draft.entries.map((entry, at) => (at === index ? change(entry) : entry)) };
}

export function entryErrorOf(entry: DraftEntry): EntryError | null {
  if (entry.days.length === 0) {
    return 'days';
  }
  return isScheduleTime(entry.time) ? null : 'time';
}

/** `null` when the draft may be saved; else the first problem, as a copy key under `schedule.error`. */
export function draftProblemOf(draft: ScheduleDraft): 'entries' | EntryError | null {
  if (draft.enabled && draft.entries.length === 0) {
    return 'entries';
  }
  for (const entry of draft.entries) {
    const error = entryErrorOf(entry);
    if (error !== null) {
      return error;
    }
  }
  return null;
}

export function inputOf(draft: ScheduleDraft, acceptUnattendedRisk: boolean): ScheduleInput {
  return {
    enabled: draft.enabled,
    timezone: draft.timezone,
    entries: draft.entries,
    acceptUnattendedRisk,
  };
}

export function isDraftChanged(draft: ScheduleDraft, schedule: ScheduleDto): boolean {
  return JSON.stringify(draft) !== JSON.stringify(draftOf(schedule));
}

/** The zones the picker offers: this runtime's IANA list, with the stored one kept even if it is missing there. */
export function timezonesWith(current: string): readonly string[] {
  const zones = Intl.supportedValuesOf('timeZone');
  return zones.includes(current) ? zones : [current, ...zones];
}
