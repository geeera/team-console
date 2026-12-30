import { sentinels } from '../testing/fake-console';
import { scratchGitEnv, tokenGitEnv } from './token-git-env';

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
    ]);
  });
});
