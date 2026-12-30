import { GitHubError, type GitHubProblemType } from '@worker/github';
import { VcsError, type VcsErrorKind } from '@worker/vcs';

const KIND_OF_PROBLEM: Readonly<Record<GitHubProblemType, VcsErrorKind>> = {
  'github-not-found': 'not-found',
  'github-rate-limit': 'rate-limited',
  'github-auth': 'forbidden',
  'github-app-not-installed': 'forbidden',
  'github-owner-mismatch': 'forbidden',
  'github-owner-not-connected': 'forbidden',
  'github-permission-not-accepted': 'forbidden',
  'github-request-budget': 'unavailable',
  'github-unavailable': 'unavailable',
  'github-unexpected': 'unavailable',
  // #759: the operator's kill switch; the adapter never mints a write token, but the map stays total.
  'github-write-disabled': 'forbidden',
  // #1371: the job-push switch; the adapter never mints that token either.
  'github-push-token-disabled': 'forbidden',
  // #1695: the job-read switch; the adapter reads with its own token.
  'github-read-token-disabled': 'forbidden',
};

/** A `GitHubError` as the adapter throws it: the same problem (clients keep their `github-*` types), a VCS kind. */
export function vcsErrorOf(error: GitHubError): VcsError {
  return new VcsError(KIND_OF_PROBLEM[error.problem.type], error.problem, error.githubStatus);
}

/** Runs one adapter read, translating GitHub's failures; anything else (a programming error) passes unchanged. */
export async function translated<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error: unknown) {
    if (error instanceof GitHubError) {
      throw vcsErrorOf(error);
    }
    throw error;
  }
}

/** `read`, with GitHub's 404 as `null` (a branch or a pull request that does not exist). */
export async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error: unknown) {
    if (error instanceof GitHubError && error.problem.type === 'github-not-found') {
      return null;
    }
    throw error;
  }
}
