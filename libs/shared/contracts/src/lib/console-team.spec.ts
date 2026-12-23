import { RUNNER_AVAILABILITIES } from './job';
import { isConsoleTeamDto, isOptionalConsoleTeamDto, teamShownStateOf } from './console-team';

describe('isConsoleTeamDto (#1545)', () => {
  it('accepts an activity and a runner availability', () => {
    expect(isConsoleTeamDto({ activity: 'idle', runnerAvailability: 'offline' })).toBe(true);
    expect(isConsoleTeamDto({ activity: 'working', runnerAvailability: 'ready' })).toBe(true);
  });

  it.each([
    null,
    [],
    {},
    { activity: 'busy', runnerAvailability: 'ready' },
    { activity: 'idle', runnerAvailability: 'gone' },
  ])('refuses %j', (value) => {
    expect(isConsoleTeamDto(value)).toBe(false);
  });

  it('reads an absent member as valid (a GitHub-tracker project, a Worker before #1545), never null', () => {
    expect(isOptionalConsoleTeamDto(undefined)).toBe(true);
    expect(isOptionalConsoleTeamDto(null)).toBe(false);
  });
});

describe('teamShownStateOf (#1545)', () => {
  it('keeps a GitHub-tracker team’s state, and any paused, failing or unknown one', () => {
    expect(teamShownStateOf('running', undefined)).toBe('running');
    expect(teamShownStateOf('paused', { activity: 'working', runnerAvailability: 'ready' })).toBe('paused');
    expect(teamShownStateOf('failing', { activity: 'idle', runnerAvailability: 'none' })).toBe('failing');
    expect(teamShownStateOf('unknown', null)).toBe('unknown');
  });

  it('words an unpaused console-tracker team by its runners first, then by whether a run is on', () => {
    expect(teamShownStateOf('running', { activity: 'working', runnerAvailability: 'none' })).toBe(
      'no-runner',
    );
    expect(teamShownStateOf('running', { activity: 'working', runnerAvailability: 'offline' })).toBe(
      'runner-offline',
    );
    expect(teamShownStateOf('running', { activity: 'idle', runnerAvailability: 'ready' })).toBe('idle');
    expect(teamShownStateOf('running', { activity: 'working', runnerAvailability: 'ready' })).toBe('running');
  });

  it.each([
    ['paused', 'runner-paused'],
    ['limited', 'runner-limited'],
    ['team-paused', 'paused'],
  ] as const)('never says «at work» while every runner is %s', (runnerAvailability, shown) => {
    expect(teamShownStateOf('running', { activity: 'working', runnerAvailability })).toBe(shown);
  });

  it('words every runner availability, and only a ready one as «at work»', () => {
    const working = RUNNER_AVAILABILITIES.filter(
      (runnerAvailability) =>
        teamShownStateOf('running', { activity: 'working', runnerAvailability }) === 'running',
    );
    expect(working).toEqual(['ready']);
  });
});
