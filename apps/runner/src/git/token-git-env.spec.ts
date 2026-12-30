import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sentinels } from '../testing/fake-console';
import { fixtureGit, makeRunnerHome } from '../testing/job-fixture';
import { runGit } from './git';
import { scratchGitEnv, tokenFetchEnv, tokenGitEnv } from './token-git-env';

const url = 'https://github.com/acme/product.git';

/** The config pairs git reads from its env. */
function configOf(env: Readonly<Record<string, string>>): string[][] {
  return Array.from({ length: Number(env['GIT_CONFIG_COUNT']) }, (_unused, index) => [
    env[`GIT_CONFIG_KEY_${String(index)}`] ?? '',
    env[`GIT_CONFIG_VALUE_${String(index)}`] ?? '',
  ]);
}

describe('git’s environment for a call with a one-repository token (#1371)', () => {
  it('takes the way to the network from the runner, and nothing that signs in or configures git', () => {
    expect(
      scratchGitEnv(
        {
          PATH: '/usr/bin',
          HOME: '/Users/runner',
          HTTPS_PROXY: 'http://proxy:3128',
          no_proxy: 'localhost',
          SSL_CERT_FILE: '/ca.pem',
          SSH_AUTH_SOCK: '/agent',
          XDG_CONFIG_HOME: '/xdg',
          KRB5CCNAME: '/cc',
          GIT_CONFIG_COUNT: '1',
          GIT_SSL_NO_VERIFY: '1',
          GH_TOKEN: 'x',
        },
        '/scratch/home',
      ),
    ).toEqual({
      PATH: '/usr/bin',
      HTTPS_PROXY: 'http://proxy:3128',
      no_proxy: 'localhost',
      SSL_CERT_FILE: '/ca.pem',
      HOME: '/scratch/home',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
    });
  });

  it('sends the token to the one origin, over https only, with no helper, hook or redirect', () => {
    const pairs = configOf(tokenGitEnv({ PATH: '/usr/bin' }, { url, token: sentinels.githubToken }));
    expect(pairs[0]?.[0]).toBe('http.https://github.com/.extraheader');
    expect(pairs.slice(1)).toEqual([
      ['credential.helper', ''],
      ['core.hooksPath', '/dev/null'],
      ['http.followRedirects', 'false'],
      ['protocol.allow', 'never'],
      ['protocol.https.allow', 'always'],
      ['http.lowSpeedLimit', '1'],
      ['http.lowSpeedTime', '300'],
    ]);
  });

  // The whole list, so that no line of it goes missing unseen (#1695).
  it('gives a fetch the same, and nothing that outlives it or leads to another repository', () => {
    const pairs = configOf(tokenFetchEnv({ PATH: '/usr/bin' }, { url, token: sentinels.githubToken }));
    expect(pairs[0]?.[0]).toBe('http.https://github.com/.extraheader');
    expect(pairs.slice(1)).toEqual([
      ['credential.helper', ''],
      ['core.hooksPath', '/dev/null'],
      ['http.followRedirects', 'false'],
      ['protocol.allow', 'never'],
      ['protocol.https.allow', 'always'],
      ['http.lowSpeedLimit', '1'],
      ['http.lowSpeedTime', '300'],
      ['core.askPass', ''],
      ['maintenance.auto', 'false'],
      ['gc.auto', '0'],
      ['fetch.recurseSubmodules', 'false'],
      ['submodule.recurse', 'false'],
    ]);
  });

  it('starts no maintenance after a fetch, which would keep the token in a process of its own', async () => {
    const fixture = await makeRunnerHome();
    try {
      const home = join(fixture.root, 'empty');
      await mkdir(home);
      const mirror = join(fixture.root, 'mirror');
      fixtureGit(['clone', '-q', '--mirror', fixture.repo, mirror]);
      const traced = async (name: string, env: Record<string, string>): Promise<string> => {
        fixtureGit(['commit', '-q', '--allow-empty', '-m', name], fixture.repo);
        const trace = join(fixture.root, name);
        await runGit(['--git-dir', mirror, 'fetch', '--quiet', 'origin'], { ...env, GIT_TRACE: trace });
        return await readFile(trace, 'utf8');
      };
      const plain = scratchGitEnv({ PATH: process.env['PATH'] }, home);
      const token = tokenFetchEnv(plain, { url: 'file:///', token: sentinels.githubToken });
      // Git's own way first, or the second line would prove nothing.
      expect(await traced('plain', plain)).toMatch(/maintenance run|gc --auto/);
      expect(await traced('token', token)).not.toMatch(/maintenance|gc --auto/);
    } finally {
      await fixture.done();
    }
  });
});
