import { coded, type MissingReason } from './reasons';
import { pySplitLines } from './python-text';
import { latestVerdicts, verdictOf, type GitHubReview, type VerdictMap } from './verdicts';

/** A pull request review as `GET …/pulls/{n}/reviews` lists it, with the reviewer's account type and the review id. */
export interface GitHubReviewFact extends GitHubReview {
  readonly user?: { readonly login?: string | null; readonly type?: string | null } | null;
}

/** Whose verdicts may never count, whatever `team.reviewer_logins` lists. */
export interface ReviewerExclusions {
  /** The pull request's author: a bot cannot review its own PR. */
  readonly author: string | null;
  /** The console app's own bot (`<slug>[bot]`): the console never approves for the team. */
  readonly consoleBot: string | null;
  /** The team app's bot that records the links (`LINK_RECORDERS`), the plugin's team login. */
  readonly recorder: string | null;
}

export type CountedReviewers =
  | { readonly ok: true; readonly logins: readonly string[] }
  | { readonly ok: false; readonly refusal: MissingReason };

/**
 * GitHub's bots that act for whoever runs a workflow or asks them, not for one reviewing app: their review says
 * nothing about who gave the verdict.
 */
const SHARED_BOTS: ReadonlySet<string> = new Set(['github-actions[bot]', 'dependabot[bot]', 'copilot[bot]']);

const sameLogin = (a: string | null, b: string): boolean => a !== null && a.toLowerCase() === b.toLowerCase();

/**
 * The logins whose verdicts count on a GitHub-tracker project (#1556 T6): `team.reviewer_logins` from `project.yml` at
 * the base commit, only GitHub App bots (`…[bot]`), never a bot many can act through, the
 * console's own bot or the PR's author. A listed team bot
 * refuses as the plugin's `allowed_reviewers` does; none left refuses too, where the plugin would count anyone.
 */
export function countedReviewers(
  configured: readonly string[],
  exclusions: ReviewerExclusions,
): CountedReviewers {
  const { recorder } = exclusions;
  if (recorder !== null && configured.some((login) => sameLogin(login, recorder))) {
    return {
      ok: false,
      refusal: coded(
        'refused-reviewers-invalid',
        `team.reviewer_logins lists the team's own bot ${recorder}: the team could approve its own work; list only ` +
          "the review app's bot",
      ),
    };
  }
  const logins = configured.filter(
    (login) =>
      login.endsWith('[bot]') &&
      !SHARED_BOTS.has(login.toLowerCase()) &&
      !sameLogin(exclusions.consoleBot, login) &&
      !sameLogin(exclusions.author, login),
  );
  if (logins.length === 0) {
    return {
      ok: false,
      refusal: coded(
        'refused-no-reviewers',
        'team.reviewer_logins in project.yml on the base branch names no review app bot (`<slug>[bot]`, not the ' +
          "console's own app or the PR's author): the console does not judge without a reviewer it can trust",
      ),
    };
  }
  return { ok: true, logins };
}

function bySubmittedThenId(a: GitHubReviewFact, b: GitHubReviewFact): number {
  const left = a.submitted_at || '';
  const right = b.submitted_at || '';
  if (left !== right) {
    return left < right ? -1 : 1;
  }
  return (a.id ?? 0) - (b.id ?? 0);
}

/**
 * The newest verdict per role among a GitHub-tracker PR's reviews (#1556 T7): only reviews by `logins` whose account
 * GitHub types `Bot`, ordered by `submitted_at` then id. A dismissed review that carried a verdict line counts as
 * CHANGES REQUESTED for its role (the plugin skips it, so an older approval would show through); a pending one is
 * ignored. `logins` must not be empty: to `latestVerdicts` an empty list means "anyone". `cutoff` (`voidCutoff`):
 * verdicts submitted up to it do not count, whatever their role or commit.
 */
export function githubVerdicts(
  reviews: readonly GitHubReviewFact[],
  headSha: string,
  logins: readonly string[],
  cutoff: string | null = null,
): VerdictMap {
  if (logins.length === 0) {
    throw new RangeError('githubVerdicts needs at least one counted login');
  }
  const counted = reviews
    .filter((review) => review.user?.type === 'Bot')
    .map((review): GitHubReviewFact => {
      if (review.state !== 'DISMISSED') {
        return review;
      }
      const verdict = verdictOf(review.body ? (pySplitLines(review.body)[0] ?? '') : '');
      return verdict === null
        ? review
        : { ...review, state: 'CHANGES_REQUESTED', body: `${verdict[0]}: CHANGES REQUESTED` };
    })
    .sort(bySubmittedThenId);
  return latestVerdicts(counted, headSha, logins, cutoff);
}
