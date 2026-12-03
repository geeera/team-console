import { SCHEDULE_ENTRIES_MAX } from '@shared/contracts';
import { scheduleFixture } from '@console/entities/schedule';
import {
  draftOf,
  draftProblemOf,
  isDraftChanged,
  timezonesWith,
  withDayToggled,
  withEntryAdded,
  withTime,
} from './schedule-draft';

describe('schedule draft', () => {
  const draft = draftOf(scheduleFixture());

  it('keeps the days in week order and lets the last one go', () => {
    const toggled = withDayToggled(withDayToggled(draft, 0, 'sun'), 0, 'mon');
    expect(toggled.entries[0]?.days).toEqual(['tue', 'wed', 'thu', 'fri', 'sun']);
  });

  it('adds at most seven entries', () => {
    let many = draft;
    for (let i = 0; i < SCHEDULE_ENTRIES_MAX + 2; i += 1) {
      many = withEntryAdded(many);
    }
    expect(many.entries).toHaveLength(SCHEDULE_ENTRIES_MAX);
  });

  it('names the first problem', () => {
    expect(draftProblemOf(draft)).toBeNull();
    expect(draftProblemOf({ ...draft, entries: [] })).toBe('entries');
    expect(draftProblemOf({ ...draft, enabled: false, entries: [] })).toBeNull();
    expect(draftProblemOf(withTime(draft, 0, '7:00'))).toBe('time');
    expect(draftProblemOf({ ...draft, entries: [{ days: [], time: '07:00' }] })).toBe('days');
  });

  it('knows when it differs from the stored schedule', () => {
    expect(isDraftChanged(draft, scheduleFixture())).toBe(false);
    expect(isDraftChanged(withTime(draft, 0, '07:00'), scheduleFixture())).toBe(true);
  });

  it('keeps a stored zone the runtime does not list', () => {
    expect(timezonesWith('Europe/Kyiv')).toContain('Europe/Kyiv');
    expect(timezonesWith('Mars/Base')[0]).toBe('Mars/Base');
  });
});
