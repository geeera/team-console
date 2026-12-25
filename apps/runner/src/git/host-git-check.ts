import { join } from 'node:path';
import type { Sandbox } from '../backends/backend';
import { LaunchRefusal } from '../jobs/refusal';
import { assertCleanGitConfig } from './git-config';
import { GitError, jobGitEnvOf, runGit, runnerGitEnv, type GitRunner } from './git';

/**
 * The git part of the runner check (#1613): the host's `git`, found on the runner's own PATH, makes an empty bare
 * repository the way the mirror is made (no template) and its config is judged by the same function, with the same
 * job env, as a job's mirror. A host whose git a job's launch would refuse fails the check, not its first job.
 */

/** Where the scratch repository goes: the check's own sandbox root, removed with it. */
export const scratchRepositoryOf = (sandbox: Sandbox): string => join(sandbox.root, 'git-check.git');

/** Null when the host's git passes; otherwise the local reason (keys and scopes only, never a value). */
export async function hostGitProblem(
  sandbox: Sandbox,
  sourceEnv: Readonly<Record<string, string | undefined>>,
  git: GitRunner = runGit,
): Promise<string | null> {
  const runnerEnv = runnerGitEnv(sourceEnv);
  const repository = scratchRepositoryOf(sandbox);
  try {
    await git(['init', '--bare', '--quiet', '--template=', '--', repository], runnerEnv);
    await assertCleanGitConfig(
      repository,
      jobGitEnvOf(runnerEnv, sandbox.home),
      { kind: 'mirror', originUrl: '', allowedHelper: null },
      git,
    );
    return null;
  } catch (error: unknown) {
    if (error instanceof LaunchRefusal) {
      return `the host's git would refuse every job: ${error.message}`;
    }
    if (error instanceof GitError) {
      return `the host's git could not be run: ${error.message}`;
    }
    throw error;
  }
}
