import { coded, type SecurityReason } from '@worker/gate';
import { VcsError, type RepoRef, type VcsAdapter } from '@worker/vcs';

/** One page of changed files; a longer list is judged fail-closed (the rest taken for code, SECURITY required). */
export const CHANGED_FILES_PAGE = 100;

export interface ChangedPaths {
  readonly paths: readonly string[];
  /** Why `paths` may be short of the PR's real list; `undefined` when it is the whole list. */
  readonly unlistedFiles?: string;
  readonly reasons: readonly SecurityReason[];
  /** The read failed (not merely a long list): an answer built on it is not worth keeping. */
  readonly failed: boolean;
}

/**
 * The pull request's changed paths, a renamed file's old path too (moving code out of auth/ is still auth work),
 * from one page: both gates read files this way, and neither ever reads a list as shorter than it is.
 */
export async function changedPathsOf(vcs: VcsAdapter, ref: RepoRef, number: number): Promise<ChangedPaths> {
  try {
    const page = await vcs.pullRequests.files(ref, number, { page: 1, perPage: CHANGED_FILES_PAGE });
    const paths = page.items.flatMap((file) => [
      file.path,
      ...(file.previousPath === null ? [] : [file.previousPath]),
    ]);
    if (page.nextPage === null) {
      return { paths, reasons: [], failed: false };
    }
    const unlistedFiles = `the console reads only the first ${String(CHANGED_FILES_PAGE)} changed files`;
    return {
      paths,
      unlistedFiles,
      reasons: [coded('files-unlisted', `${unlistedFiles}: review required`)],
      failed: false,
    };
  } catch (error: unknown) {
    if (!(error instanceof VcsError)) {
      throw error;
    }
    const unlistedFiles = `the changed files could not be read (${error.kind})`;
    return {
      paths: [],
      unlistedFiles,
      reasons: [coded('files-unlisted', `${unlistedFiles}: review required`)],
      failed: true,
    };
  }
}
