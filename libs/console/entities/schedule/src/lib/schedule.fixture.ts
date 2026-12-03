import type { ScheduleDto } from '@shared/contracts';

/** A schedule as the Worker answers it, for specs and stories: on, weekdays at 23:15 Kyiv, never fired. */
export function scheduleFixture(overrides: Partial<ScheduleDto> = {}): ScheduleDto {
  return {
    enabled: true,
    timezone: 'Europe/Kyiv',
    entries: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], time: '23:15' }],
    accessSource: 'api_key',
    acceptedRiskAt: null,
    nextFireAt: '2026-12-03T21:15:00.000Z',
    last: null,
    canManage: true,
    ...overrides,
  };
}
