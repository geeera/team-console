import { LaunchRefusal } from '../jobs/refusal';
import { GitError, runGit, type GitRunner } from './git';

/**
 * The oldest git that reads a job's objects (#1371): the runner's own `index-pack` takes in what a job wrote, so it
 * runs only on a release with git's security fixes of July 2025. Each release line got its own; a line without one is
 * refused, every later line has them.
 */
const PATCHED_LINES: Readonly<Record<string, number>> = {
  '2.43': 7,
  '2.44': 4,
  '2.45': 4,
  '2.46': 4,
  '2.47': 3,
  '2.48': 2,
  '2.49': 1,
  '2.50': 1,
};
const NEWEST_LISTED_MINOR = 50;

/** Judges `git --version`; Apple's and a distribution's suffix are ignored, an unreadable answer is not patched. */
export function isPatchedGit(versionLine: string): boolean {
  const match = /^git version (\d+)\.(\d+)(?:\.(\d+))?(?![\d-])/.exec(versionLine.trim());
  if (match === null) {
    return false;
  }
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  if (major !== 2) {
    return major > 2;
  }
  const fixedIn = PATCHED_LINES[`2.${String(minor)}`];
  return fixedIn === undefined ? minor > NEWEST_LISTED_MINOR : patch >= fixedIn;
}

/** Refuses a job whose commits the runner would have to read with an unpatched git. */
export async function assertPatchedGit(
  runnerEnv: Readonly<Record<string, string>>,
  git: GitRunner = runGit,
): Promise<void> {
  let version: string;
  try {
    version = await git(['--version'], runnerEnv);
  } catch (error: unknown) {
    if (error instanceof GitError) {
      throw new LaunchRefusal('git-too-old', 'the runner could not read the version of its git');
    }
    throw error;
  }
  if (!isPatchedGit(version)) {
    throw new LaunchRefusal(
      'git-too-old',
      `the runner's git lacks security fixes it needs to push for a job (found "${version.trim().slice(0, 60)}"); update git to 2.50.1 or later`,
    );
  }
}
