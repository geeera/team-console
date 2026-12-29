import { sentinels } from '../testing/fake-console';
import { pushArgsOf, pushGitEnv, scratchGitEnv } from './push-remote';

const SHA = 'a'.repeat(40);
const url = 'https://github.com/acme/product.git';

/** The config pairs git reads from its env. */
function configOf(env: Readonly<Record<string, string>>): string[][] {
  return Array.from({ length: Number(env['GIT_CONFIG_COUNT']) }, (_unused, index) => [
    env[`GIT_CONFIG_KEY_${String(index)}`] ?? '',
    env[`GIT_CONFIG_VALUE_${String(index)}`] ?? '',
  ]);
}

describe('the runner’s push of a job’s branch (#1371)', () => {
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
    const pairs = configOf(pushGitEnv({ PATH: '/usr/bin' }, { url, token: sentinels.githubToken }));
    expect(pairs[0]?.[0]).toBe('http.https://github.com/.extraheader');
    expect(pairs.slice(1)).toEqual([
      ['credential.helper', ''],
      ['core.hooksPath', '/dev/null'],
      ['http.followRedirects', 'false'],
      ['protocol.allow', 'never'],
      ['protocol.https.allow', 'always'],
    ]);
  });

  it.each([
    ['absent' as const, ''],
    ['b'.repeat(40), 'b'.repeat(40)],
  ])('pushes one refspec under a lease on %s', (expected, lease) => {
    const args = pushArgsOf('/scratch/repo', url, { branch: 'feature/1-x', tip: SHA, expected });
    expect(args).toContain(`--force-with-lease=refs/heads/feature/1-x:${lease}`);
    expect(args.slice(args.indexOf('--'))).toEqual(['--', url, `${SHA}:refs/heads/feature/1-x`]);
    expect(args).toEqual(expect.arrayContaining(['--atomic', '--no-follow-tags', '--no-verify']));
  });
});
