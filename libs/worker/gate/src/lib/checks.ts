import { FAILED_CONCLUSIONS } from '@worker/read-models';
import type { GateCi } from './compose';

/** A check run as `GET …/commits/{sha}/check-runs?filter=latest` lists it, narrowed to what the summary reads. */
export interface CheckRunFact {
  readonly name?: string | null;
  readonly status?: string | null;
  readonly conclusion?: string | null;
}

/** A legacy commit status, newest first as `GET …/commits/{sha}/statuses` lists them. */
export interface CommitStatusFact {
  readonly context?: string | null;
  readonly state?: string | null;
}

/** A check suite of `GET …/commits/{sha}/check-suites`. */
export interface CheckSuiteFact {
  readonly id?: number | null;
  readonly app?: { readonly slug?: string | null } | null;
  readonly status?: string | null;
}

/** Python's default `str` order: by code point, where JS's `<` compares UTF-16 units. */
function byCodePoint(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    const difference = (left[i]?.codePointAt(0) ?? 0) - (right[i]?.codePointAt(0) ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return left.length - right.length;
}

/**
 * The plugin's `checks.summarise`: a commit's check runs, Actions check suites and legacy statuses as `pass`, `fail`
 * or `pending`. Runs are not de-duplicated by name (either of two `build` jobs failing fails the PR); a suite of
 * GitHub Actions that has not completed is pending (a job waiting on `needs:`); the first status per context wins;
 * no checks at all is pending.
 */
export function summariseChecks(
  runs: readonly CheckRunFact[],
  statuses: readonly CommitStatusFact[],
  suites: readonly CheckSuiteFact[] = [],
): Required<GateCi> {
  const failing: string[] = [];
  const pending: string[] = [];
  const passing: string[] = [];
  for (const run of [...runs].sort((a, b) => byCodePoint(a.name ?? '', b.name ?? ''))) {
    const name = run.name ?? '?';
    if (run.status !== 'completed') {
      pending.push(name);
    } else if (typeof run.conclusion === 'string' && FAILED_CONCLUSIONS.has(run.conclusion)) {
      failing.push(name);
    } else {
      passing.push(name);
    }
  }
  // Suites of other apps are ignored: some sit "queued" forever without ever running.
  for (const suite of suites) {
    if (suite.app?.slug === 'github-actions' && suite.status !== 'completed') {
      pending.push(`suite ${suite.id === undefined || suite.id === null ? 'None' : String(suite.id)}`);
    }
  }
  const seen = new Set<string>();
  for (const status of statuses) {
    const context = status.context ?? '?';
    if (seen.has(context)) {
      continue;
    }
    seen.add(context);
    (status.state === 'success' ? passing : status.state === 'pending' ? pending : failing).push(context);
  }
  const state = failing.length > 0 ? 'fail' : pending.length > 0 || passing.length === 0 ? 'pending' : 'pass';
  return { state, failing, pending, passing };
}
