import type { RunnerDto, RunnerLastCheckDto } from '@shared/contracts';
import { RUNNER_FIXTURE_IDS, runnerFixture } from './runner.fixture';
import {
  hasFailedSignIn,
  isHeldByOtherOwners,
  needsRunnerOf,
  runnerHelpOf,
  type RunnerHelp,
} from './runner-help.model';

const healthy = (overrides: Partial<RunnerDto> = {}): RunnerDto => runnerFixture(overrides);
const SEEN = (minutesAgo: number): string =>
  new Date(Date.UTC(2026, 11, 23, 12, 0) - minutesAgo * 60_000).toISOString();
const failedCheck = (reason: string, finishedAt = SEEN(5)): RunnerLastCheckDto => ({
  state: 'failed',
  reason,
  finishedAt,
});

function subjectOf(help: RunnerHelp): string | null {
  return 'subject' in help ? help.subject.id : null;
}

describe('runnerHelpOf (#1552)', () => {
  it('is no-runner without a runner, or with only revoked and GitHub Actions ones', () => {
    expect(runnerHelpOf([])).toEqual({ kind: 'no-runner' });
    expect(
      runnerHelpOf([
        healthy({ revokedAt: SEEN(1) }),
        healthy({ id: RUNNER_FIXTURE_IDS.vps, isolation: 'actions-ephemeral', hosted: true }),
      ]),
    ).toEqual({ kind: 'no-runner' });
  });

  it('is healthy for a working runner, a hosted one, or a paused one', () => {
    expect(runnerHelpOf([healthy()])).toEqual({ kind: 'healthy' });
    expect(runnerHelpOf([healthy({ hosted: true, isolation: 'container', online: false })])).toEqual({
      kind: 'healthy',
    });
    // A paused runner stops polling until its usage limit lapses: never «offline», never the dialog.
    expect(
      runnerHelpOf([healthy({ online: false, pause: { reason: 'usage-limit', until: SEEN(-60) } })]),
    ).toEqual({ kind: 'healthy' });
    expect(
      runnerHelpOf([
        healthy({ belowMinimum: true }),
        healthy({ id: RUNNER_FIXTURE_IDS.vps, pause: { reason: 'manual', until: SEEN(-5) } }),
      ]),
    ).toEqual({ kind: 'healthy' });
  });

  it('is outdated when no machine is on the minimum, about the most recently seen of them', () => {
    const older = healthy({ id: RUNNER_FIXTURE_IDS.old, belowMinimum: true, lastSeenAt: SEEN(90) });
    const newer = healthy({ id: RUNNER_FIXTURE_IDS.vps, belowMinimum: true, lastSeenAt: SEEN(3) });
    const never = healthy({
      id: RUNNER_FIXTURE_IDS.mac,
      belowMinimum: true,
      lastSeenAt: null,
      online: false,
    });
    const help = runnerHelpOf([never, older, newer]);
    expect(help.kind).toBe('outdated');
    expect(subjectOf(help)).toBe(RUNNER_FIXTURE_IDS.vps);
    expect('others' in help ? help.others : null).toBe(2);
  });

  it('is offline when no up-to-date machine is on line, about the most recently seen; never seen counts as oldest', () => {
    const outdatedOnline = healthy({ id: RUNNER_FIXTURE_IDS.old, belowMinimum: true });
    const never = healthy({ id: RUNNER_FIXTURE_IDS.mac, online: false, lastSeenAt: null });
    const silent = healthy({ id: RUNNER_FIXTURE_IDS.vps, online: false, lastSeenAt: SEEN(400) });
    const help = runnerHelpOf([outdatedOnline, never, silent]);
    expect(help.kind).toBe('offline');
    expect(subjectOf(help)).toBe(RUNNER_FIXTURE_IDS.vps);
    expect(runnerHelpOf([never])).toMatchObject({ kind: 'offline', others: 0 });
  });

  it('is sign-in when every online machine’s last check failed on the credential, about the newest failure', () => {
    const first = healthy({ lastCheck: failedCheck('credential-missing', SEEN(30)) });
    const second = healthy({
      id: RUNNER_FIXTURE_IDS.vps,
      lastCheck: failedCheck('credential-not-allowed', SEEN(2)),
    });
    const help = runnerHelpOf([first, second]);
    expect(help.kind).toBe('sign-in');
    expect(subjectOf(help)).toBe(RUNNER_FIXTURE_IDS.vps);
    // One online machine that signed in (or never checked, or failed on something else) is enough.
    expect(runnerHelpOf([first, healthy({ id: RUNNER_FIXTURE_IDS.vps, lastCheck: null })]).kind).toBe(
      'healthy',
    );
    expect(runnerHelpOf([healthy({ lastCheck: failedCheck('timeout') })]).kind).toBe('healthy');
    expect(
      runnerHelpOf([healthy({ lastCheck: { state: 'passed', reason: null, finishedAt: SEEN(1) } })]).kind,
    ).toBe('healthy');
  });

  it('is no-projects when the signed-in online machines serve none, about the most recently seen', () => {
    const one = healthy({ servedProjects: [], lastSeenAt: SEEN(4) });
    const two = healthy({ id: RUNNER_FIXTURE_IDS.vps, servedProjects: [], lastSeenAt: SEEN(1) });
    const help = runnerHelpOf([one, two]);
    expect(help.kind).toBe('no-projects');
    expect(subjectOf(help)).toBe(RUNNER_FIXTURE_IDS.vps);
  });

  it('takes the first matching step: an offline up-to-date runner beside an outdated online one is offline', () => {
    const help = runnerHelpOf([
      healthy({ belowMinimum: true }),
      healthy({ id: RUNNER_FIXTURE_IDS.vps, online: false }),
    ]);
    expect(help.kind).toBe('offline');
  });

  it('reads a runner from an API without lastCheck as not known to fail', () => {
    const { lastCheck: _omitted, ...withoutCheck } = healthy({ lastCheck: null });
    expect(hasFailedSignIn(withoutCheck as RunnerDto)).toBe(false);
    expect(runnerHelpOf([withoutCheck as RunnerDto]).kind).toBe('healthy');
  });

  it('keeps the display order on a tie', () => {
    const at = SEEN(10);
    const first = healthy({ belowMinimum: true, lastSeenAt: at });
    const second = healthy({ id: RUNNER_FIXTURE_IDS.vps, belowMinimum: true, lastSeenAt: at });
    expect(subjectOf(runnerHelpOf([first, second]))).toBe(RUNNER_FIXTURE_IDS.mac);
  });
});

describe('needsRunnerOf (#1552)', () => {
  it('follows the pull-project count, and falls back to any active project from an older API', () => {
    expect(needsRunnerOf(0, 3)).toBe(false);
    expect(needsRunnerOf(2, 0)).toBe(true);
    expect(needsRunnerOf(undefined, 1)).toBe(true);
    expect(needsRunnerOf(undefined, 0)).toBe(false);
    expect(needsRunnerOf(undefined, null)).toBeNull();
  });
});

describe('isHeldByOtherOwners (#1552, D3)', () => {
  it('is a runner under all that serves nothing', () => {
    expect(
      isHeldByOtherOwners(healthy({ projectScope: 'all', allowedProjects: [], servedProjects: [] })),
    ).toBe(true);
    expect(isHeldByOtherOwners(healthy({ projectScope: 'selected', servedProjects: [] }))).toBe(false);
  });
});
