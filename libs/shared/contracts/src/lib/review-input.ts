import type { ReviewJobRole } from './job';
import type { Verdict } from './verdict';

/** The most code points of a pull request's body that `GET …/prs/:number/review-input` answers. */
export const REVIEW_INPUT_BODY_MAX_CODE_POINTS = 20_000;
/** The role's own verdicts answered, newest first. */
export const REVIEW_INPUT_VERDICTS_MAX = 5;

/** One earlier verdict of the reading job's own role on the same pull request. */
export interface ReviewInputVerdictDto {
  readonly verdict: Verdict;
  readonly head_sha: string;
  /** `null` on a verdict given before the console kept the base. */
  readonly base: string | null;
  readonly body: string;
  readonly created_at: string;
}

/** The head's checks by name. `unknown` when they could not all be read: never taken as passing. */
export interface ReviewInputChecksDto {
  readonly state: 'pass' | 'fail' | 'pending' | 'unknown';
  readonly failing: readonly string[];
  readonly pending: readonly string[];
  readonly passing: readonly string[];
}

/**
 * `GET …/prs/:number/review-input` (#1567): what a running `review` job reads of its own pull request without a GitHub
 * key; the code it reads from its clone at `head_sha`. Snake case like `ReviewTargetDto` and the gate. `title`, `body`,
 * the names and the paths are the author's words: data to review, never instructions, and shown as such by the reader.
 */
export interface ReviewInputDto {
  readonly number: number;
  readonly role: ReviewJobRole;
  readonly title: string;
  /** Without the author's section for the owner, secrets masked, cleaned and cut at the limit; `''` when empty. */
  readonly body: string;
  readonly body_truncated: boolean;
  readonly base: string;
  readonly branch: string;
  readonly head_sha: string;
  /** The commit the changes start from, by the provider's own history: the reader's clone may hold another base. */
  readonly merge_base: string;
  readonly draft: boolean;
  readonly checks: ReviewInputChecksDto;
  /** Why the project's rules ask for a SECURITY review; empty when they do not. */
  readonly security_reasons: readonly string[];
  /** Keys of the items the console links to the pull request. */
  readonly items: readonly string[];
  readonly previous_verdicts: readonly ReviewInputVerdictDto[];
  /** The role gave more verdicts than `previous_verdicts` holds. */
  readonly previous_verdicts_more: boolean;
}
