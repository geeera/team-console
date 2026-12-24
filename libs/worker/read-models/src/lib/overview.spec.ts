import type { InboxDto } from '@shared/contracts';
import { buildTrackerOverviewRow } from './overview';

const INBOX: InboxDto = { items: [], setup: false, setupUrl: null, paused: false, pausedUrl: null };

describe('buildTrackerOverviewRow (#1545)', () => {
  it('carries the tracker sprint, the console team and the inbox, with no «До цели» count', () => {
    const row = buildTrackerOverviewRow({
      slug: 'pp',
      name: 'Private product',
      team: 'running',
      consoleTeam: { activity: 'idle', runnerAvailability: 'offline' },
      inbox: INBOX,
      sprint: { number: 1, title: 'Sprint\u200b 01', dueOn: '2026-12-25', planned: 3, shipped: 1 },
      snooze: { snoozed: false },
    });
    expect(row).toEqual({
      kind: 'read',
      slug: 'pp',
      name: 'Private product',
      team: 'running',
      sprint: { number: 1, title: 'Sprint 01', dueOn: '2026-12-25', planned: 3, shipped: 1 },
      needsYou: [],
      setup: false,
      setupUrl: null,
      snooze: { snoozed: false },
      goal: null,
      consoleTeam: { activity: 'idle', runnerAvailability: 'offline' },
    });
  });
});
