import { offersRunnerCheck } from './runner-check.model';
import { runnerPlatformOf } from './runner-host';
import { runnerFixture } from './runner.fixture';

describe('runnerPlatformOf (#1062)', () => {
  it('reads the platform from the backend the fixes target', () => {
    expect(runnerPlatformOf(runnerFixture({ isolation: 'user' }))).toBe('mac');
    expect(
      runnerPlatformOf(
        runnerFixture({ isolation: 'container', host: { os: 'darwin', arch: 'arm64', hostname: 'm' } }),
      ),
    ).toBe('linux');
  });

  it('falls back to the reported OS for a runner without either backend', () => {
    const host = (os: string) => ({ os, arch: 'x64', hostname: 'dev' });
    expect(runnerPlatformOf(runnerFixture({ isolation: 'none', host: host('darwin') }))).toBe('mac');
    expect(runnerPlatformOf(runnerFixture({ isolation: 'none', host: host('linux') }))).toBe('linux');
  });
});

describe('offersRunnerCheck (#1062)', () => {
  it('offers a check on a live self-hosted runner, whatever its presence', () => {
    expect(offersRunnerCheck(runnerFixture())).toBe(true);
    expect(offersRunnerCheck(runnerFixture({ online: false, belowMinimum: true }))).toBe(true);
    expect(offersRunnerCheck(runnerFixture({ isolation: 'container' }))).toBe(true);
  });

  it('offers none on what the Worker always refuses or on a revoked runner', () => {
    expect(offersRunnerCheck(runnerFixture({ hosted: true }))).toBe(false);
    expect(offersRunnerCheck(runnerFixture({ isolation: 'actions-ephemeral' }))).toBe(false);
    expect(offersRunnerCheck(runnerFixture({ revokedAt: '2026-11-11T10:00:00.000Z' }))).toBe(false);
  });
});
