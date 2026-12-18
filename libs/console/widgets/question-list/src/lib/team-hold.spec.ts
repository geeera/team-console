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
