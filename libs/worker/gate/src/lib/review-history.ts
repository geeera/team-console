import type { GitHubRead } from './github-links';
import type { GitHubReviewFact } from './github-reviews';

/**
 * A verdict counts only as it was posted (#1556): the port of the plugin's `provenance.screen_reviews` and
 * `review.void_cutoff`. The reviews' edit history is read after their REST list; a review of a counted login that is
 * no longer as it was posted voids every verdict submitted up to and including it, of every role and commit.
 */

/** One review as the edit history names it (`VcsAdapter.pullRequests.reviewEdits`). */
export interface ReviewEditFact {
  readonly id: number | null;
  /** As REST spells it (`slug[bot]`); `null` for a deleted account. */
  readonly login: string | null;
  readonly state: string | null;
  readonly submittedAt: string | null;
  readonly edited: boolean;
}

/** The edit history of every review, or why it could not be read. */
export type ReviewHistory = GitHubRead<readonly ReviewEditFact[]>;

/** A counted review that is not as it was posted. */
export interface UncheckedReview {
  /** `null` for one only the edit history lists. */
  readonly id: number | null;
  readonly author: string;
  readonly at: string | null;
  readonly reason: string;
}

/** `untrusted` oldest first; `ok: false` when no review could be checked (the history was not read). */
export type ReviewScreen =
  | { readonly ok: true; readonly untrusted: readonly UncheckedReview[] }
  | { readonly ok: false; readonly why: string };

/** The screen when no counted review exists: nothing to check, so the history is not read. */
export const NOTHING_TO_SCREEN: ReviewScreen = Object.freeze({ ok: true, untrusted: Object.freeze([]) });

/** The cutoff of an untrusted review without a submission time: nothing is after it. */
export const UNORDERED = '\uffff';

function authorOf(review: GitHubReviewFact): string {
  return review.user?.login || '';
}

function isSubmitted(review: GitHubReviewFact): boolean {
  return (review.state ?? 'COMMENTED') !== 'PENDING';
}

function countedBy(logins: readonly string[]): (login: string | null) => boolean {
  if (logins.length === 0) {
    // The console never counts everyone (`countedReviewers` refuses an empty list); the plugin would.
    throw new RangeError('a review screen needs at least one counted login');
  }
  const allowed = new Set(logins.map((login) => login.toLowerCase()));
  return (login) => allowed.has((login ?? '').toLowerCase());
}

/** Whether the edit history must be read: a counted login submitted a review. Otherwise no query is sent. */
export function needsReviewHistory(reviews: readonly GitHubReviewFact[], logins: readonly string[]): boolean {
  const counted = countedBy(logins);
  return reviews.some((review) => isSubmitted(review) && counted(authorOf(review)));
}

/**
 * The submitted reviews of `logins` that are not as they were posted: edited by anyone (its author too), without a
 * record in the history, or with another author there. A review only the history lists (posted between the two reads)
 * counts the same way when it is edited. Pending reviews are skipped; dismissed ones are screened like the rest;
 * reviews by other logins are ignored, edited or not.
 */
export function screenReviews(
  reviews: readonly GitHubReviewFact[],
  history: ReviewHistory,
  logins: readonly string[],
): ReviewScreen {
  const counted = countedBy(logins);
  if (!history.ok) {
    return { ok: false, why: history.why };
  }
  // By id, the last record of an id winning, as the plugin's dict does; records without an id are matched by none.
  const byId = new Map<number, ReviewEditFact>();
  const unmatched: ReviewEditFact[] = [];
  for (const record of history.value) {
    if (record.id === null) {
      unmatched.push(record);
    } else {
      byId.set(record.id, record);
    }
  }
  const seen = new Set<ReviewEditFact>();
  const untrusted: UncheckedReview[] = [];
  for (const review of reviews) {
    if (!isSubmitted(review) || !counted(authorOf(review))) {
      continue;
    }
    const record = typeof review.id === 'number' ? byId.get(review.id) : undefined;
    let reason: string;
    if (record === undefined) {
      reason = 'GitHub returned no edit record for it';
    } else {
      seen.add(record);
      if (record.edited) {
        reason = 'it was edited after it was posted';
      } else if (record.login && record.login.toLowerCase() !== authorOf(review).toLowerCase()) {
        reason = `GitHub names two authors for it (${authorOf(review)}, ${record.login})`;
      } else {
        continue;
      }
    }
    untrusted.push({
      id: review.id ?? null,
      author: authorOf(review),
      at: review.submitted_at ?? null,
      reason,
    });
  }
  for (const record of [...unmatched, ...[...byId.values()].filter((known) => !seen.has(known))]) {
    if (record.state === 'PENDING' || !record.edited || !counted(record.login)) {
      continue;
    }
    untrusted.push({
      id: null,
      author: record.login ?? '',
      at: record.submittedAt,
      reason: 'it was edited after it was posted (listed by GraphQL only)',
    });
  }
  untrusted.sort((a, b) => {
    const left = a.at || UNORDERED;
    const right = b.at || UNORDERED;
    if (left !== right) {
      return left < right ? -1 : 1;
    }
    return (a.id ?? 0) - (b.id ?? 0);
  });
  return { ok: true, untrusted };
}

/** The submission time up to which no verdict counts; `null` when every review is as it was posted. */
export function voidCutoff(untrusted: readonly UncheckedReview[]): string | null {
  if (untrusted.length === 0) {
    return null;
  }
  return untrusted.map((review) => review.at || UNORDERED).reduce((a, b) => (b > a ? b : a));
}

/** Why no verdict up to the cutoff counts, for `missing`: the newest review that is not as it was posted. */
export function uncheckedWhy(untrusted: readonly UncheckedReview[]): string {
  const newest = untrusted[untrusted.length - 1];
  if (newest === undefined) {
    throw new RangeError('uncheckedWhy needs at least one unchecked review');
  }
  const who = newest.id !== null ? `review ${String(newest.id)}` : 'a review';
  const more = untrusted.length - 1;
  return (
    `${who} by ${newest.author || 'a deleted account'} at ${newest.at || 'an unknown time'}: ` +
    `${newest.reason}, so no verdict submitted up to it counts` +
    (more > 0 ? `; ${String(more)} more such review${more > 1 ? 's' : ''}` : '')
  );
}
