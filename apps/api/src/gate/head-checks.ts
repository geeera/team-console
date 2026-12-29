import type { ReviewInputChecksDto } from '@shared/contracts';
import { summariseChecks } from '@worker/gate';
import { VcsError, type RepoRef, type VcsAdapter } from '@worker/vcs';
import { lineOf } from './untrusted-text';

/**
 * The head's checks by name, the first page of runs, statuses and suites (3 subrequests); `null` when they could not be read. A list with more pages is
 * never `pass` or `pending`: the rest may hold a failure.
 */
export async function headChecksOf(
  vcs: VcsAdapter,
  ref: RepoRef,
  headSha: string,
): Promise<ReviewInputChecksDto | null> {
  try {
    const checks = await vcs.ci.checks(ref, headSha, 1);
    const summary = summariseChecks(
      checks.runs.items,
      checks.statuses.items,
      checks.suites.items.map((suite) => ({
        id: suite.id,
        app: { slug: suite.appSlug },
        status: suite.status,
      })),
    );
    const isComplete = checks.runs.complete && checks.statuses.complete && checks.suites.complete;
    return {
      state:
        summary.state === 'fail' || (isComplete && (summary.state === 'pass' || summary.state === 'pending'))
          ? summary.state
          : 'unknown',
      failing: summary.failing.map(lineOf),
      pending: summary.pending.map(lineOf),
      passing: summary.passing.map(lineOf),
    };
  } catch (error: unknown) {
    if (!(error instanceof VcsError)) {
      throw error;
    }
    return null;
  }
}
