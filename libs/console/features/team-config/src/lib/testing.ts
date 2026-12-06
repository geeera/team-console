import { TEAM_SLOTS, type TeamStatusDto } from '@shared/contracts';

export { teamConfigViewOf } from '@console/entities/team-config/testing';

/** A `GET …/team/status` answer the guard accepts, for the budget callout and the waived month. */
export function teamStatusOf(overrides: Partial<TeamStatusDto> = {}): TeamStatusDto {
  return {
    state: 'running',
    pausedAt: null,
    runLogUrl: null,
    ownerConnected: true,
    environment: 'local',
    snooze: { snoozed: false },
    checkedAt: '2026-11-16T12:00:00.000Z',
    sprint: null,
    progress: null,
    calendar: null,
    pendingRequests: 0,
    pauseHolds: true,
    pauseLiftsAtNextRun: false,
    budget: null,
    slots: TEAM_SLOTS.map((slot) => ({
      slot,
      setup: 'present' as const,
      secrets: { token: `SLOT_TOKEN_${slot}`, routine: `SLOT_ROUTINE_${slot}` },
      lastRun: null,
      lock: null,
    })),
    ...overrides,
  };
}
