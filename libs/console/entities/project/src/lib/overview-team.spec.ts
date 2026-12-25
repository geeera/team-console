import type { OverviewProject } from './overview';
import { overviewTeamOf, TEAM_SHOWN_TONES } from './overview-team';

type ReadProject = Extract<OverviewProject, { readonly kind: 'read' }>;

const project: ReadProject = {
  kind: 'read',
  slug: 'pp',
  name: 'Private product',
  team: 'running',
  sprint: null,
  needsYou: [],
  setup: false,
  setupUrl: null,
  snooze: { snoozed: false },
  goal: null,
};

describe('overviewTeamOf (#1545)', () => {
  it('keeps a GitHub-tracker team’s run state', () => {
    expect(overviewTeamOf(project)).toBe('running');
    expect(overviewTeamOf({ ...project, team: 'paused', consoleTeam: null })).toBe('paused');
  });

  it('never says «at work» for an idle, offline or runnerless console-tracker team', () => {
    const consoleTeam = { activity: 'idle', runnerAvailability: 'ready' } as const;
    expect(overviewTeamOf({ ...project, consoleTeam })).toBe('idle');
    expect(
      overviewTeamOf({ ...project, consoleTeam: { ...consoleTeam, runnerAvailability: 'offline' } }),
    ).toBe('runner-offline');
    expect(
      overviewTeamOf({ ...project, consoleTeam: { activity: 'working', runnerAvailability: 'ready' } }),
    ).toBe('running');
    expect(TEAM_SHOWN_TONES['runner-offline']).toBe('warning');
  });
});
