import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptRepositoryCommandOf, knownRunnerPlatformOf } from './repository-command';

describe('acceptRepositoryCommandOf (#1612)', () => {
  it('names the project and the repository, per platform', () => {
    expect(acceptRepositoryCommandOf('mac', 'app', 'acme/app')).toBe(
      'sudo /usr/local/lib/team-console-runner/bin/team-console-runner repository accept app acme/app',
    );
    expect(acceptRepositoryCommandOf('linux', 'app', 'acme/app')).toBe(
      'sudo -u tcrunner -H podman --remote --url=unix:///var/lib/team-console-runner/podman.sock exec -it team-console-runner node /opt/team-console-runner/team-console-runner.mjs repository accept app acme/app',
    );
  });

  it('starts the bundle the image starts', () => {
    const dockerfile = readFileSync(
      join(import.meta.dirname, '../../../../../apps/runner/Dockerfile'),
      'utf8',
    );
    expect(dockerfile).toContain('ENTRYPOINT ["node", "/opt/team-console-runner/team-console-runner.mjs"]');
  });

  it.each([
    ['App; rm', 'acme/app'],
    ['app', 'acme/app;id'],
    ['app', 'acme/$(id)'],
    ['app', '../app'],
    ['app', 'acme/app.git'],
  ])('offers nothing for %s %s', (slug, fullName) => {
    expect(acceptRepositoryCommandOf('mac', slug, fullName)).toBeNull();
  });
});

describe('knownRunnerPlatformOf', () => {
  it('goes by the backend first, then by a system it knows, and says so when it knows none', () => {
    expect(knownRunnerPlatformOf('user', 'linux')).toBe('mac');
    expect(knownRunnerPlatformOf('container', 'darwin')).toBe('linux');
    expect(knownRunnerPlatformOf('none', 'darwin')).toBe('mac');
    expect(knownRunnerPlatformOf('none', 'linux')).toBe('linux');
    expect(knownRunnerPlatformOf('none', null)).toBeNull();
    expect(knownRunnerPlatformOf('actions-ephemeral', 'linux')).toBeNull();
  });
});
