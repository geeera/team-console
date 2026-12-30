import type { JobPushExpectedHead } from '@shared/contracts';
import { GitError, runGit, type GitRunOptions } from './git';

/**
 * The runner's push of one job's branch (#1371): one refspec, one lease, one origin, in the closed
 * environment of `token-git-env.ts`.
 */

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
