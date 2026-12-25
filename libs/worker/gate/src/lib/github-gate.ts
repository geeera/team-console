import { GateConfigError } from './errors';
import {
  clip,
  judgeGate,
  refusedJudgement,
  type GateCi,
  type JudgedGate,
  type VerdictCheck,
} from './compose';
import {
  countedReviewers,
  githubVerdicts,
  type GitHubReviewFact,
  type ReviewerExclusions,
} from './github-reviews';
import type { GitHubRead } from './github-links';
import {
  reviewPolicyFromText,
  reviewerLoginsFromText,
  securityPathsFromText,
  trackerFromText,
  type ProjectReviewPolicy,
} from './project-yml';
import type { MissingReason, SecurityReason } from './reasons';
import { uncheckedWhy, voidCutoff, type ReviewScreen } from './review-history';

/** The plugin's `teamconfig.OUTSIDE_JOB` for `pr gate`: a console-tracker project is judged by the console tracker. */
const TRACKER_CONSOLE_REFUSAL =
  'team config: not inside a console job (TC_API_URL, TC_JOB_TOKEN and TC_PROJECT are unset) on a console-tracker ' +
  "project (`tracker: console` in project.yml on the base branch): the gate policy is the owner's team config in " +
  'the console (ADR 0009 d.11), which this run has no owner-scoped way to read, so pr gate refuses to judge rather ' +
  "than use project.yml's review block. Run it inside a console job";

/** What `project.yml` at the base commit gives the GitHub-tracker judgement. */
export interface GitHubGatePolicy {
  readonly reviewPolicy: ProjectReviewPolicy;
  /** Never empty. */
  readonly logins: readonly string[];
}

export type GitHubGatePolicyRead =
  | { readonly ok: true; readonly policy: GitHubGatePolicy }
  | { readonly ok: false; readonly judgement: JudgedGate };

function unreadable(error: unknown): JudgedGate {
  if (!(error instanceof GateConfigError)) {
    throw error;
  }
  return refusedJudgement('refused-config-unreadable', error.message);
}

/**
 * `project.yml` at the base commit read as the plugin's `github_gate` reads it outside a console job, in its order:
 * `tracker:` (`console` refuses), the `review:` block, then the reviewers (`countedReviewers`). Stricter than the
 * plugin: an unreadable `security_paths` refuses too (S1.2), where the plugin only requires SECURITY.
 */
export function githubGatePolicy(config: string, exclusions: ReviewerExclusions): GitHubGatePolicyRead {
  let reviewPolicy: ProjectReviewPolicy;
  let configured: string[];
  try {
    if (trackerFromText(config) === 'console') {
      return { ok: false, judgement: refusedJudgement('refused-tracker-console', TRACKER_CONSOLE_REFUSAL) };
    }
    reviewPolicy = reviewPolicyFromText(config);
    configured = reviewerLoginsFromText(config);
  } catch (error: unknown) {
    return { ok: false, judgement: unreadable(error) };
  }
  const counted = countedReviewers(configured, exclusions);
  if (!counted.ok) {
    return { ok: false, judgement: refusedJudgement(counted.refusal.code, counted.refusal.text) };
  }
  try {
    securityPathsFromText(config);
  } catch (error: unknown) {
    if (!(error instanceof GateConfigError)) {
      throw error;
    }
    return {
      ok: false,
      judgement: refusedJudgement(
        'refused-config-unreadable',
        `project.yml on the base branch: ${clip(error.message, 200)}`,
      ),
    };
  }
  return { ok: true, policy: { reviewPolicy, logins: counted.logins } };
}

export interface GitHubGateFacts {
  readonly number: number;
  readonly base: string;
  readonly headSha: string;
  /** `project.yml` at the base commit ('' when it has none), the text `githubGatePolicy` read. */
  readonly config: string;
  /** Changed paths, a renamed file's old path included. */
  readonly paths: readonly string[];
  /** Why `paths` may be short of the PR's real list; the rest is then taken for code. */
  readonly unlistedFiles?: string;
  /** The PR's own labels, then the linked issues' (`githubLinkedItems`). */
  readonly labels: readonly string[];
  /** Why SECURITY is required because of the links (`githubLinkedItems`), then because of the files. */
  readonly unknownReasons: readonly SecurityReason[];
  /** Every submitted review of the PR, or why they could not all be read. */
  readonly reviews: GitHubRead<readonly GitHubReviewFact[]>;
  /**
   * The same reviews screened against their edit history, read after them (`screenReviews`; `NOTHING_TO_SCREEN`
   * when no counted login submitted one, so the history was not read).
   */
  readonly reviewScreen: ReviewScreen;
  readonly ci: GateCi;
  /** What blocks besides CI and verdicts (a draft, a conflict, a fork head). */
  readonly blockers?: readonly MissingReason[];
}

/** What the screen leaves of the verdicts: the cutoff, and why a role without a later verdict cannot be checked. */
function screened(screen: ReviewScreen): { readonly cutoff: string | null; readonly check?: VerdictCheck } {
  if (!screen.ok) {
    return { cutoff: null, check: { kind: 'unread', why: screen.why } };
  }
  const cutoff = voidCutoff(screen.untrusted);
  return cutoff === null
    ? { cutoff }
    : { cutoff, check: { kind: 'voided', why: uncheckedWhy(screen.untrusted) } };
}

/**
 * The GitHub-tracker judgement (#1556): the plugin's `github_gate` outside a console job over facts already read,
 * through the same `judgeGate` as the console tracker. Never a ci-only path: every PR needs its verdicts, and a verdict
 * counts only as it was posted (`reviewScreen`): none up to a counted review that is no longer as it was posted, and
 * none at all when the edit history could not be read.
 */
export function judgeGitHubGate(policy: GitHubGatePolicy, facts: GitHubGateFacts): JudgedGate {
  if (!facts.reviews.ok) {
    return refusedJudgement(
      'refused-reviews-unread',
      `the reviews of PR #${String(facts.number)} could not be read in full (${clip(facts.reviews.why, 200)}): ` +
        'the gate does not judge on part of them',
    );
  }
  const { cutoff, check } = screened(facts.reviewScreen);
  return judgeGate({
    number: facts.number,
    base: facts.base,
    headSha: facts.headSha,
    reviewPolicy: policy.reviewPolicy,
    paths: facts.paths,
    labels: facts.labels,
    unknownReasons: facts.unknownReasons,
    baseProjectYml: facts.config,
    verdicts:
      check?.kind === 'unread'
        ? {}
        : githubVerdicts(facts.reviews.value, facts.headSha, policy.logins, cutoff),
    ci: facts.ci,
    ...(check === undefined ? {} : { verdictCheck: check }),
    ...(facts.unlistedFiles === undefined ? {} : { unlistedFiles: facts.unlistedFiles }),
    ...(facts.blockers === undefined ? {} : { blockers: facts.blockers }),
  });
}
