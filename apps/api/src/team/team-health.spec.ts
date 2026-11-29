import type { Run } from '@worker/run-log';
import type { RunLogView } from './run-log-reader';
import { overviewTeamStateOf, teamRunOf } from './team-health';

const NOW = Date.parse('2026-10-01T12:00:00Z');
const at = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString();

function runOf(id: string, state: string, minutesAgo: number): Run {
  return {
    id,
    slot: 'slot-dev',
    state,
    at: at(minutesAgo),
    commentId: 1,
    metrics: {},
    acted: [],
    trusted: true,
    finishedAt: state === 'started' ? null : at(minutesAgo),
  };
}

function view(overrides: Partial<RunLogView>): RunLogView {
  return {
    issue: null,
    runs: [],
    ownerPause: null,
    paused: false,
    state: 'running',
    pausedSince: '',
    ownerResumeAt: '',
    consolePauseHolds: true,
    liftedAtNextRun: false,
    ...overrides,
  };
}

const threeFailed = [runOf('a', 'failed', 90), runOf('b', 'failed', 60), runOf('c', 'failed', 40)];

describe('overviewTeamStateOf', () => {
  it('is running with no run log yet', () => {
    expect(overviewTeamStateOf(view({}), NOW)).toBe('running');
  });

  it('is paused while the owner paused it, failing while the team paused itself', () => {
    const ownerPause = { record: {}, pausedAt: at(30) };
    expect(overviewTeamStateOf(view({ paused: true, ownerPause, pausedSince: at(30) }), NOW)).toBe('paused');
    expect(overviewTeamStateOf(view({ paused: true, runs: threeFailed, pausedSince: at(30) }), NOW)).toBe(
      'failing',
    );
  });

  it('is failing on three failed runs in a row, before the next start writes the pause', () => {
    expect(overviewTeamStateOf(view({ runs: threeFailed }), NOW)).toBe('failing');
  });

  it('counts a run started over three hours ago as failed, as runstate does', () => {
    const runs = [runOf('a', 'failed', 400), runOf('b', 'failed', 300), runOf('c', 'started', 200)];
    expect(overviewTeamStateOf(view({ runs }), NOW)).toBe('failing');
  });

  it('is running again after a pause or resume, or a finished run, breaks the streak', () => {
    expect(overviewTeamStateOf(view({ runs: threeFailed, pausedSince: at(30) }), NOW)).toBe('running');
    expect(overviewTeamStateOf(view({ runs: threeFailed, ownerResumeAt: at(30) }), NOW)).toBe('running');
    expect(overviewTeamStateOf(view({ runs: [...threeFailed, runOf('d', 'finished', 10)] }), NOW)).toBe(
      'running',
    );
  });

  it("lifts the team's own pause once the owner commented /resume after it", () => {
    const paused = { paused: true, runs: threeFailed, pausedSince: at(30) };
    expect(overviewTeamStateOf(view({ ...paused, ownerResumeAt: at(10) }), NOW)).toBe('running');
    expect(overviewTeamStateOf(view({ ...paused, ownerResumeAt: at(50) }), NOW)).toBe('failing');
  });
});

describe('teamRunOf (#132)', () => {
  const issue = {
    number: 22,
    htmlUrl: 'https://github.com/geeera/x/issues/22',
    author: 'geeera',
    labels: ['team:run-log'],
    comments: 9,
  };

  it('lists the latest five runs newest first, with the console slot and the run log link', () => {
    const runs = [
      runOf('a', 'finished', 600),
      runOf('b', 'finished', 500),
      { ...runOf('c', 'failed', 400), slot: 'slot-qa' },
      { ...runOf('d', 'finished', 300), slot: 'slot-pm' },
      { ...runOf('e', 'finished', 200), slot: 'slot-nightly' },
      runOf('f', 'started', 20),
    ];
    expect(teamRunOf(view({ issue, runs }), NOW)).toEqual({
      state: 'running',
      hint: null,
      runLogUrl: issue.htmlUrl,
      recentRuns: [
        { slot: 'dev', slotName: 'slot-dev', state: 'running', at: at(20) },
        { slot: null, slotName: 'slot-nightly', state: 'finished', at: at(200) },
        { slot: 'pm', slotName: 'slot-pm', state: 'finished', at: at(300) },
        { slot: 'qa', slotName: 'slot-qa', state: 'failed', at: at(400) },
        { slot: 'dev', slotName: 'slot-dev', state: 'finished', at: at(500) },
      ],
    });
  });

  it('shows a run an edit touched as unknown, never failed', () => {
    const runs = [{ ...runOf('a', 'failed', 30), trusted: false }];
    expect(teamRunOf(view({ issue, runs }), NOW).recentRuns.map((run) => run.state)).toEqual(['unknown']);
  });

  it('has no link without a run log, nor for a page outside github.com', () => {
    expect(teamRunOf(view({}), NOW)).toEqual({
      state: 'running',
      hint: 'noRunLog',
      runLogUrl: null,
      recentRuns: [],
    });
    const elsewhere = view({ issue: { ...issue, htmlUrl: 'https://evil.example/22' } });
    expect(teamRunOf(elsewhere, NOW).runLogUrl).toBeNull();
  });

  describe('hint (#202)', () => {
    // A `failed` entry an edit touched leaves only the trusted `started`: the run is dead after the overlap window.
    const deadRun = (id: string, minutesAgo: number): Run => ({
      ...runOf(id, 'started', minutesAgo),
      trusted: false,
    });
    const threeDead = [deadRun('a', 540), deadRun('b', 480), deadRun('c', 420)];

    it('says timedOut when the failure streak holds runs that only counted as failed after the overlap window', () => {
      const team = teamRunOf(view({ issue, runs: threeDead }), NOW);
      expect(team.state).toBe('failing');
      expect(team.hint).toBe('timedOut');
      expect(team.recentRuns.map((run) => run.state)).toEqual(['unknown', 'unknown', 'unknown']);
    });

    it('says timedOut for one dead run among reported failures, and for a team that paused itself', () => {
      const runs = [runOf('a', 'failed', 500), runOf('b', 'failed', 400), deadRun('c', 300)];
      expect(teamRunOf(view({ issue, runs }), NOW).hint).toBe('timedOut');
      const paused = view({ issue, runs, paused: true, pausedSince: at(30) });
      expect(teamRunOf(paused, NOW)).toMatchObject({ state: 'failing', hint: 'timedOut' });
    });

    it('has no hint when every failure was reported by the run itself', () => {
      expect(teamRunOf(view({ issue, runs: threeFailed }), NOW)).toMatchObject({
        state: 'failing',
        hint: null,
      });
    });

    it('ignores a dead run older than the failure streak', () => {
      const runs = [deadRun('old', 900), ...threeFailed];
      expect(teamRunOf(view({ issue, runs }), NOW)).toMatchObject({ state: 'failing', hint: null });
    });

    it('says noRunLog with no run log issue, or an issue without runs', () => {
      expect(teamRunOf(view({}), NOW).hint).toBe('noRunLog');
      expect(teamRunOf(view({ issue }), NOW)).toMatchObject({ state: 'running', hint: 'noRunLog' });
    });

    it('has no hint for a running team with runs, nor for a paused one', () => {
      expect(teamRunOf(view({ issue, runs: [runOf('a', 'finished', 20)] }), NOW).hint).toBeNull();
      const ownerPause = { record: {}, pausedAt: at(30) };
      const paused = view({ issue, paused: true, ownerPause, pausedSince: at(30) });
      expect(teamRunOf(paused, NOW)).toMatchObject({ state: 'paused', hint: null });
    });
  });
});
