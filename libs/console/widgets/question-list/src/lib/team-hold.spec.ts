import { teamHoldOf } from './team-hold';

describe('teamHoldOf', () => {
  it('names each way a team stands still, and nothing while it runs or is not read yet', () => {
    expect(teamHoldOf('paused-by-owner')).toBe('paused');
    expect(teamHoldOf('paused-by-team')).toBe('failing');
    expect(teamHoldOf('paused-by-budget')).toBe('budget');
    expect(teamHoldOf('running')).toBeNull();
    expect(teamHoldOf(null)).toBeNull();
    expect(teamHoldOf(undefined)).toBeNull();
  });
});

describe('teamHoldOf on the console tracker (#1545)', () => {
  it('names an idle team and missing or offline runners, never «at work»', () => {
    expect(teamHoldOf('running', { activity: 'idle', runnerAvailability: 'ready' })).toBe('idle');
    expect(teamHoldOf('running', { activity: 'working', runnerAvailability: 'offline' })).toBe(
      'runnerOffline',
    );
    expect(teamHoldOf('running', { activity: 'idle', runnerAvailability: 'none' })).toBe('noRunner');
    expect(teamHoldOf('running', { activity: 'working', runnerAvailability: 'paused' })).toBe('runnerPaused');
    expect(teamHoldOf('running', { activity: 'working', runnerAvailability: 'limited' })).toBe(
      'runnerLimited',
    );
    expect(teamHoldOf('running', { activity: 'working', runnerAvailability: 'team-paused' })).toBe('paused');
  });

  it('holds nothing while a run is on with a runner to take it, and a pause stays a pause', () => {
    expect(teamHoldOf('running', { activity: 'working', runnerAvailability: 'ready' })).toBeNull();
    expect(teamHoldOf('paused-by-owner', { activity: 'idle', runnerAvailability: 'none' })).toBe('paused');
  });
});
