import { RUNNER_GIT_ENV_ALLOWED, tokenHeaderFor, withGitConfig, type GitConfigPair } from './git';

/**
 * Git's environment for a call that carries a one-repository token (#1371): config from nowhere but this file. The
 * token travels in git's env config, so it is in no argv, URL or file.
 */

/** Of the runner's variables, those that reach a proxy or a CA; no HOME, agent or credential cache. */
const TRANSPORT_ENV: readonly string[] = RUNNER_GIT_ENV_ALLOWED.filter(
  (name) => name === 'PATH' || name === 'CURL_CA_BUNDLE' || /_proxy$/i.test(name) || name.startsWith('SSL_'),
);

/** Git's env for the runner's own scratch repository: no system, global or home config of anybody. */
export function scratchGitEnv(
  source: Readonly<Record<string, string | undefined>>,
  emptyHome: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of TRANSPORT_ENV) {
    const value = source[name];
    if (value !== undefined) {
      env[name] = value;
    }
  }
  return {
    ...env,
    HOME: emptyHome,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  };
}

export interface TokenRemote {
  /** The repository's https URL, without a credential. */
  readonly url: string;
  readonly token: string;
}

/** `scratchGitEnv` with the token for `url`'s origin, and every other way out of git closed. */
export function tokenGitEnv(
  env: Readonly<Record<string, string>>,
  { url, token }: TokenRemote,
  more: readonly GitConfigPair[] = [],
): Record<string, string> {
  const scheme = new URL(url).protocol.slice(0, -1);
  return withGitConfig(env, [
    tokenHeaderFor(url, token),
    ['credential.helper', ''],
    ['core.hooksPath', '/dev/null'],
    ['http.followRedirects', 'false'],
    ['protocol.allow', 'never'],
    [`protocol.${scheme}.allow`, 'always'],
    // git's own end when no byte comes for five minutes: a runner that was killed ends none. A server that is still
    // preparing a large repository sends a few bytes every five seconds.
    ['http.lowSpeedLimit', '1'],
    ['http.lowSpeedTime', '300'],
    ...more,
  ]);
}

/**
 * `tokenGitEnv` for a fetch (#1695): git starts nothing that could outlive the fetch and keep its env (a detached
 * maintenance or gc), and follows no submodule.
 */
export function tokenFetchEnv(
  env: Readonly<Record<string, string>>,
  remote: TokenRemote,
  more: readonly GitConfigPair[] = [],
): Record<string, string> {
  return tokenGitEnv(env, remote, [
    ['core.askPass', ''],
    ['maintenance.auto', 'false'],
    ['gc.auto', '0'],
    ['fetch.recurseSubmodules', 'false'],
    ['submodule.recurse', 'false'],
    ...more,
  ]);
}
