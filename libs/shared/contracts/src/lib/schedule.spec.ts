import {
  checkScheduleInput,
  dueSlotOf,
  isScheduleDto,
  isTimezone,
  nextSlotOf,
  startOfLocalDayOf,
  type ScheduleEntry,
} from './schedule';

const KYIV = 'Europe/Kyiv';
const WEEKDAYS_2315: ScheduleEntry = { days: ['mon', 'tue', 'wed', 'thu', 'fri'], time: '23:15' };
const at = (iso: string): Date => new Date(iso);

describe('checkScheduleInput', () => {
  const body = { enabled: true, timezone: KYIV, entries: [WEEKDAYS_2315] };

  it('accepts a schedule and puts the days in week order', () => {
    expect(checkScheduleInput({ ...body, entries: [{ days: ['fri', 'mon'], time: '04:21' }] })).toEqual({
      ok: true,
      value: {
        enabled: true,
        timezone: KYIV,
        entries: [{ days: ['mon', 'fri'], time: '04:21' }],
        acceptUnattendedRisk: false,
      },
    });
  });

  it('accepts an empty, disabled schedule', () => {
    expect(checkScheduleInput({ enabled: false, timezone: 'UTC', entries: [] }).ok).toBe(true);
  });

  it.each([
    [null, 'body'],
    [{ ...body, extra: 1 }, 'body'],
    [{ ...body, enabled: 'yes' }, 'enabled'],
    [{ ...body, timezone: 'Mars/Olympus' }, 'timezone'],
    [{ ...body, timezone: '../etc/passwd' }, 'timezone'],
    [{ ...body, timezone: 'Europe/' + 'K'.repeat(80) }, 'timezone'],
    [{ ...body, entries: [] }, 'entries'],
    [{ ...body, entries: Array.from({ length: 8 }, () => WEEKDAYS_2315) }, 'entries'],
    [{ ...body, entries: [{ days: [], time: '23:15' }] }, 'entries[0].days'],
    [{ ...body, entries: [{ days: ['mon', 'mon'], time: '23:15' }] }, 'entries[0].days'],
    [{ ...body, entries: [{ days: ['monday'], time: '23:15' }] }, 'entries[0].days'],
    [{ ...body, entries: [{ days: ['mon'], time: '24:00' }] }, 'entries[0].time'],
    [{ ...body, entries: [{ days: ['mon'], time: '9:00' }] }, 'entries[0].time'],
    [{ ...body, entries: [{ days: ['mon'], time: '09:00', note: 'x' }] }, 'entries[0]'],
    [{ ...body, acceptUnattendedRisk: 'yes' }, 'acceptUnattendedRisk'],
  ])('refuses %j naming %s', (input, field) => {
    const result = checkScheduleInput(input);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.field).toBe(field);
    }
  });
});

describe('isTimezone', () => {
  it('knows IANA zones and refuses anything else', () => {
    expect(isTimezone(KYIV)).toBe(true);
    expect(isTimezone('UTC')).toBe(true);
    expect(isTimezone('America/Argentina/Buenos_Aires')).toBe(true);
    for (const value of ['', 'Nowhere/Land', 'Europe Kyiv', 1, null]) {
      expect(isTimezone(value)).toBe(false);
    }
  });
});

describe('dueSlotOf', () => {
  it('fires a slot on the first tick at or after it, in the zone (Kyiv is UTC+2 in winter)', () => {
    // Wed 2026-12-02 23:15 Kyiv = 21:15Z.
    const since = at('2026-12-01T00:00:00Z');
    expect(dueSlotOf([WEEKDAYS_2315], KYIV, since, at('2026-12-02T21:14:00Z'))?.slotAt).toEqual(
      at('2026-12-01T21:15:00Z'),
    );
    expect(dueSlotOf([WEEKDAYS_2315], KYIV, since, at('2026-12-02T21:15:00Z'))).toEqual({
      slotAt: at('2026-12-02T21:15:00Z'),
      late: false,
    });
    expect(dueSlotOf([WEEKDAYS_2315], KYIV, since, at('2026-12-02T21:19:59Z'))?.late).toBe(false);
  });

  it('acts on a slot once: nothing after the slot already acted on', () => {
    const slot = at('2026-12-02T21:15:00Z');
    expect(dueSlotOf([WEEKDAYS_2315], KYIV, slot, at('2026-12-02T21:20:00Z'))).toBeNull();
  });

  it('never fires a slot that was past when the schedule was saved', () => {
    expect(
      dueSlotOf([WEEKDAYS_2315], KYIV, at('2026-12-02T21:16:00Z'), at('2026-12-02T21:20:00Z')),
    ).toBeNull();
  });

  it('marks a slot reached more than 30 minutes late, and keeps only the newest missed one', () => {
    const since = at('2026-11-30T00:00:00Z');
    expect(dueSlotOf([WEEKDAYS_2315], KYIV, since, at('2026-12-02T21:45:00Z'))?.late).toBe(false);
    expect(dueSlotOf([WEEKDAYS_2315], KYIV, since, at('2026-12-02T21:45:01Z'))).toEqual({
      slotAt: at('2026-12-02T21:15:00Z'),
      late: true,
    });
  });

  it('skips days not in the entry (Saturday)', () => {
    // Sat 2026-12-05 23:15 Kyiv: no slot; the newest due one is Friday's.
    expect(
      dueSlotOf([WEEKDAYS_2315], KYIV, at('2026-12-01T00:00:00Z'), at('2026-12-05T21:16:00Z'))?.slotAt,
    ).toEqual(at('2026-12-04T21:15:00Z'));
  });

  it('follows summer time (UTC+3) and the day of the week in the zone, not in UTC', () => {
    // Mon 2026-07-06 01:30 Kyiv = Sun 2026-07-05 22:30Z.
    const entry: ScheduleEntry = { days: ['mon'], time: '01:30' };
    expect(dueSlotOf([entry], KYIV, at('2026-07-01T00:00:00Z'), at('2026-07-05T22:31:00Z'))?.slotAt).toEqual(
      at('2026-07-05T22:30:00Z'),
    );
  });

  it('moves a wall time the clock skips forward by the gap (Kyiv, 2026-03-29 03:00 → 04:00)', () => {
    const entry: ScheduleEntry = { days: ['sun'], time: '03:30' };
    // 03:30 does not exist; the slot is 04:30 local = 01:30Z.
    expect(nextSlotOf([entry], KYIV, at('2026-03-29T00:00:00Z'))).toEqual(at('2026-03-29T01:30:00Z'));
  });

  it('fires an ambiguous wall time once, at its first occurrence (Kyiv, 2026-10-25 04:00 → 03:00)', () => {
    const entry: ScheduleEntry = { days: ['sun'], time: '03:30' };
    // 03:30 happens at 00:30Z (+3) and again at 01:30Z (+2); the first one is the slot.
    expect(nextSlotOf([entry], KYIV, at('2026-10-25T00:00:00Z'))).toEqual(at('2026-10-25T00:30:00Z'));
    expect(dueSlotOf([entry], KYIV, at('2026-10-25T00:30:00Z'), at('2026-10-25T01:31:00Z'))).toBeNull();
  });
});

describe('nextSlotOf', () => {
  it('is the first slot after now, null without entries', () => {
    expect(nextSlotOf([WEEKDAYS_2315], KYIV, at('2026-12-04T21:15:00Z'))).toEqual(at('2026-12-07T21:15:00Z'));
    expect(nextSlotOf([], KYIV, at('2026-12-04T21:15:00Z'))).toBeNull();
  });
});

describe('isScheduleDto', () => {
  const dto = {
    enabled: true,
    timezone: KYIV,
    entries: [WEEKDAYS_2315],
    accessSource: 'subscription',
    acceptedRiskAt: '2026-12-03T10:00:00.000Z',
    nextFireAt: '2026-12-03T21:15:00.000Z',
    last: { slotAt: '2026-12-02T21:15:00.000Z', firedAt: '2026-12-02T21:16:00.000Z', outcome: 'paused' },
    canManage: true,
  };

  it('guards the DTO', () => {
    expect(isScheduleDto(dto)).toBe(true);
    expect(isScheduleDto({ ...dto, last: null, nextFireAt: null, acceptedRiskAt: null })).toBe(true);
    expect(isScheduleDto({ ...dto, startRefused: true })).toBe(true);
    expect(isScheduleDto({ ...dto, startRefused: false })).toBe(false);
    expect(isScheduleDto({ ...dto, last: { ...dto.last, outcome: 'maybe' } })).toBe(false);
    expect(isScheduleDto({ ...dto, accessSource: 'free' })).toBe(false);
    expect(isScheduleDto({ ...dto, canManage: undefined })).toBe(false);
  });
});

describe('startOfLocalDayOf', () => {
  it('is local midnight as an instant, on either side of UTC midnight', () => {
    expect(startOfLocalDayOf(KYIV, at('2026-12-03T10:00:00Z')).toISOString()).toBe(
      '2026-12-02T22:00:00.000Z',
    );
    expect(startOfLocalDayOf(KYIV, at('2026-12-02T23:30:00Z')).toISOString()).toBe(
      '2026-12-02T22:00:00.000Z',
    );
    expect(startOfLocalDayOf('UTC', at('2026-12-03T10:00:00Z')).toISOString()).toBe(
      '2026-12-03T00:00:00.000Z',
    );
    expect(startOfLocalDayOf('America/New_York', at('2026-12-03T03:00:00Z')).toISOString()).toBe(
      '2026-12-02T05:00:00.000Z',
    );
  });

  it('starts a day whose midnight a clock skips at the first minute it shows', () => {
    // Chile moves 00:00 to 01:00 on 2026-09-06: that day begins at 01:00 local, UTC-3.
    expect(startOfLocalDayOf('America/Santiago', at('2026-09-06T15:00:00Z')).toISOString()).toBe(
      '2026-09-06T04:00:00.000Z',
    );
  });
});
