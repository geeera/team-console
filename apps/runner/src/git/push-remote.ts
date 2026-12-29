import type { JobPushExpectedHead } from '@shared/contracts';
import {
  GitError,
  RUNNER_GIT_ENV_ALLOWED,
  runGit,
  tokenHeaderFor,
  withGitConfig,
  type GitRunOptions,
} from './git';

/**
 * The runner's push of one job's branch (#1371): one refspec, one lease, one origin, with config from nowhere but this
 * file. The token travels in git's env config, so it is in no argv, URL or file.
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

export interface PushRemote {
  /** The repository's https URL, without a credential. */
  readonly url: string;
  readonly token: string;
}

/** `scratchGitEnv` with the token for `url`'s origin, and every other way out of git closed. */
export function pushGitEnv(
  env: Readonly<Record<string, string>>,
  { url, token }: PushRemote,
): Record<string, string> {
  const scheme = new URL(url).protocol.slice(0, -1);
  return withGitConfig(env, [
    tokenHeaderFor(url, token),
    ['credential.helper', ''],
    ['core.hooksPath', '/dev/null'],
    ['http.followRedirects', 'false'],
    ['protocol.allow', 'never'],
    [`protocol.${scheme}.allow`, 'always'],
  ]);
}

const refOf = (branch: string): string => `refs/heads/${branch}`;

/** One branch, new or moved on from exactly `expected`; never a tag, a delete or a submodule. */
export function pushArgsOf(
  repository: string,
  url: string,
  {
    branch,
    tip,
    expected,
  }: { readonly branch: string; readonly tip: string; readonly expected: JobPushExpectedHead },
): string[] {
  return [
    '--git-dir',
    repository,
    'push',
    '--porcelain',
    '--atomic',
    '--no-verify',
    '--no-follow-tags',
    '--no-signed',
    '--recurse-submodules=no',
    // An empty expectation means "must not exist yet".
    `--force-with-lease=${refOf(branch)}:${expected === 'absent' ? '' : expected}`,
    '--',
    url,
    `${tip}:${refOf(branch)}`,
  ];
}

/** The commit `branch` points at on the remote; `null` when there is no such branch. */
export async function remoteHeadOf(
  repository: string,
  url: string,
  branch: string,
  env: Readonly<Record<string, string>>,
  options: GitRunOptions = {},
): Promise<string | null> {
  const listing = await runGit(
    ['--git-dir', repository, 'ls-remote', '--refs', '--', url, refOf(branch)],
    env,
    options,
  );
  // The pattern also matches a ref that only ends like this one.
  const line = listing.split('\n').find((entry) => entry.endsWith(`\t${refOf(branch)}`));
  return line?.split('\t')[0] ?? null;
}

/** Whether `ancestor` is in `tip`'s history; a commit this repository does not have is not. */
export async function isAncestor(
  repository: string,
  ancestor: string,
  tip: string,
  env: Readonly<Record<string, string>>,
): Promise<boolean> {
  try {
    await runGit(['--git-dir', repository, 'merge-base', '--is-ancestor', ancestor, tip], env);
    return true;
  } catch (error: unknown) {
    if (error instanceof GitError) {
      return false;
    }
    throw error;
  }
}
