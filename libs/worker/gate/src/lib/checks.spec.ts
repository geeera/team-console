import { summariseChecks } from './checks';

// The plugin's `checks.summarise`; the golden fixtures pin it on whole gates, these the edges one by one.

const run = (name: string, status = 'completed', conclusion: string | null = 'success') => ({
  name,
  status,
  conclusion,
});

describe('summariseChecks', () => {
  it('passes completed runs that succeeded, were neutral or skipped', () => {
    expect(
      summariseChecks([run('b'), run('a', 'completed', 'skipped'), run('c', 'completed', 'neutral')], []),
    ).toEqual({
      state: 'pass',
      failing: [],
      pending: [],
      passing: ['a', 'b', 'c'],
    });
  });

  it('is pending with no checks at all', () => {
    expect(summariseChecks([], [], [])).toEqual({ state: 'pending', failing: [], pending: [], passing: [] });
  });

  it('fails on a failing commit status even when every run passed', () => {
    const ci = summariseChecks([run('build')], [{ context: 'deploy', state: 'error' }]);
    expect(ci).toMatchObject({ state: 'fail', failing: ['deploy'], passing: ['build'] });
  });

  it('keeps the newest status per context only', () => {
    const ci = summariseChecks(
      [],
      [
        { context: 'e2e', state: 'success' },
        { context: 'e2e', state: 'failure' },
      ],
    );
    expect(ci).toEqual({ state: 'pass', failing: [], pending: [], passing: ['e2e'] });
  });

  it('is pending on a queued Actions suite with every run complete, ignoring other apps’ suites', () => {
    const suites = [
      { id: 9, app: { slug: 'github-actions' }, status: 'queued' },
      { id: 10, app: { slug: 'some-app' }, status: 'queued' },
    ];
    expect(summariseChecks([run('build')], [], suites)).toMatchObject({
      state: 'pending',
      pending: ['suite 9'],
    });
    expect(summariseChecks([run('build')], [], [suites[1] ?? {}])).toMatchObject({ state: 'pass' });
  });

  it('fails on every failed conclusion and keeps two runs of one name apart', () => {
    for (const conclusion of [
      'failure',
      'timed_out',
      'cancelled',
      'action_required',
      'startup_failure',
      'stale',
    ]) {
      expect(summariseChecks([run('build', 'completed', conclusion), run('build')], []).failing).toEqual([
        'build',
      ]);
    }
  });

  it('orders runs by code point, as Python sorts', () => {
    expect(summariseChecks([run('\u{1F600}'), run('\uFFFD')], []).passing).toEqual(['\uFFFD', '\u{1F600}']);
  });
});
