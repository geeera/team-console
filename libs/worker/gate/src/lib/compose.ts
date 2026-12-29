import type { GateMissingCode, GateSecurityCode, TeamGates } from '@shared/contracts';
import { GateConfigError } from './errors';
import { codedSecurityReasons } from './paths';
import { policyFromGates, requiredVerdicts } from './policy';
import type { ConsoleReviewPolicy, GateRole, RequirementWhy } from './policy';
import { securityPathsFromText, type ProjectReviewPolicy } from './project-yml';
import { codePoints } from './python-text';
import { coded, type MissingReason, type SecurityReason } from './reasons';
import { judgeVerdicts, requiredRoles, roleShortfalls } from './verdicts';
import type { RoleShortfall, VerdictMap } from './verdicts';

/** The CI summary `pr gate` reports (`checks.summarise`): `pass` lets the verdicts decide, anything else blocks. */
export interface GateCi {
  readonly state: string;
  readonly failing?: readonly string[];
  readonly pending?: readonly string[];
  readonly passing?: readonly string[];
}

/** `pr gate`'s JSON, the keys the console gate shares with it. A refusal carries only the first six. */
export interface GateReport {
  readonly passed: boolean;
  readonly required: GateRole[];
  readonly verdicts: VerdictMap;
  readonly missing: string[];
  readonly ci: GateCi | Record<string, never>;
  readonly security_reasons: string[];
  readonly why?: RequirementWhy;
  readonly policy?: ConsoleReviewPolicy | ProjectReviewPolicy;
  readonly base?: string;
  readonly head_sha?: string;
}

/** A report with the code of each `missing` and `security_reasons` entry, index for index (#1556). */
export interface JudgedGate {
  readonly report: GateReport;
  readonly missingCodes: GateMissingCode[];
  readonly securityCodes: GateSecurityCode[];
}

/**
 * Whether the verdicts could be checked as posted (#1556, GitHub tracker): `voided` when a counted review up to the
 * newest verdicts is no longer as it was posted (`why`: `uncheckedWhy`), so a role without a later verdict cannot be
 * checked; `unread` when the reviews' edit history could not be read (`why`: the failure), so no verdict counts.
 */
export type VerdictCheck =
  { readonly kind: 'voided'; readonly why: string } | { readonly kind: 'unread'; readonly why: string };

export interface GateFacts {
  readonly number: number;
  readonly base: string;
  readonly headSha: string;
  /** Changed paths, a renamed file's old path included. */
  readonly paths: readonly string[];
  /** The PR's own labels, then each linked item's. */
  readonly labels: readonly string[];
  /** What the gate could not tell, each making SECURITY required (`linkedItemReasons`, an unread file, …). */
  readonly unknownReasons: readonly SecurityReason[];
  /** project.yml on the PR's base branch ('' when it has none). */
  readonly baseProjectYml: string;
  readonly verdicts: VerdictMap;
  readonly ci: GateCi;
  /** Why `paths` may be short of the PR's real list; the rest is then taken for code (`requiredVerdicts`). */
  readonly unlistedFiles?: string;
  /** What blocks the merge besides CI and the verdicts (a fork head, a draft): never a pass. */
  readonly blockers?: readonly MissingReason[];
  /** Absent: every verdict is taken as posted (the console tracker's signed rows). */
  readonly verdictCheck?: VerdictCheck;
}

/**
 * The gate's inputs. The policy is the console's `gates` (a console-tracker project, a PR cannot touch it), or on a
 * project still on GitHub Issues the `review:` block of `project.yml` at the base commit (`reviewPolicyFromText`).
 */
export type GateInput = GateFacts &
  (
    | { readonly gates: TeamGates; readonly revision: number; readonly reviewPolicy?: never }
    | { readonly reviewPolicy: ProjectReviewPolicy; readonly gates?: never; readonly revision?: never }
  );

const SECURITY_REASONS_SHOWN = 10;

/** `pr gate`'s answer when it cannot judge: never a pass. */
export function refusedGate(reason: string): GateReport {
  return { passed: false, missing: [reason], required: [], verdicts: {}, ci: {}, security_reasons: [] };
}

/** `refusedGate` with its code. */
export function refusedJudgement(code: GateMissingCode, reason: string): JudgedGate {
  return { report: refusedGate(reason), missingCodes: [code], securityCodes: [] };
}

function teamConfigRefusal(error: Error, what: string): string {
  return (
    `team config: the console's resolved view is not one this plugin can act on (${error.message}): ${what} ` +
    'fails closed and never falls back to project.yml'
  );
}

/** Python's `str(exc)[:200]`: code points, not UTF-16 units. */
export function clip(text: string, length: number): string {
  return codePoints(text).slice(0, length).join('');
}

/** Why SECURITY is required because of the links: a PR linked to no item cannot be judged by its items. */
export function linkedItemReasons(number: number, linkedItems: number): SecurityReason[] {
  return linkedItems === 0
    ? [
        coded(
          'no-linked-item',
          `PR #${String(number)} is linked to no item in the console (pr link-pr ${String(number)}): review required`,
        ),
      ]
    : [];
}

/** The base branch's `security_paths`, and why SECURITY is required when they cannot be read (fails closed). */
export function baseSecurityPaths(baseProjectYml: string): {
  readonly globs: string[];
  readonly reasons: SecurityReason[];
} {
  try {
    return { globs: securityPathsFromText(baseProjectYml), reasons: [] };
  } catch (error) {
    if (!(error instanceof GateConfigError)) {
      throw error;
    }
    return {
      globs: [],
      reasons: [
        coded(
          'security-paths-unreadable',
          `project.yml on the base branch: ${clip(error.message, 200)}: review required`,
        ),
      ],
    };
  }
}

const SHORTFALL_CODES: Readonly<Record<GateRole, Readonly<Record<RoleShortfall, GateMissingCode>>>> = {
  QA: { none: 'qa-none', changes: 'qa-changes', older: 'qa-older' },
  REVIEW: { none: 'review-none', changes: 'review-changes', older: 'review-older' },
  SECURITY: { none: 'security-none', changes: 'security-changes', older: 'security-older' },
};

const UNCHECKED_CODES: Readonly<Record<GateRole, Readonly<Record<VerdictCheck['kind'], GateMissingCode>>>> = {
  QA: { voided: 'qa-unchecked', unread: 'qa-history-unread' },
  REVIEW: { voided: 'review-unchecked', unread: 'review-history-unread' },
  SECURITY: { voided: 'security-unchecked', unread: 'security-history-unread' },
};

const SHORTFALL_TEXT: Readonly<Record<RoleShortfall, string>> = {
  none: 'no verdict',
  changes: 'changes requested',
  older: 'approved an older commit',
};

/** One required role's shortfall in the plugin's words (`review.gate`) with its code. */
function roleReason(
  role: GateRole,
  shortfall: RoleShortfall,
  check: VerdictCheck | undefined,
): MissingReason {
  if (check?.kind === 'unread') {
    return coded(
      UNCHECKED_CODES[role].unread,
      `${role}: no verdict that can be checked as posted (the reviews' edit history could not be read: ` +
        `${clip(check.why, 200)}): try again, and if it keeps failing run the gate where GitHub's GraphQL API is reachable`,
    );
  }
  if (check?.kind === 'voided' && shortfall === 'none') {
    return coded(
      UNCHECKED_CODES[role].voided,
      `${role}: no verdict that can be checked as posted (${check.why}): post a new one`,
    );
  }
  return coded(SHORTFALL_CODES[role][shortfall], `${role}: ${SHORTFALL_TEXT[shortfall]}`);
}

function ciCodeOf(state: string): GateMissingCode {
  return state === 'fail' ? 'ci-fail' : state === 'pending' ? 'ci-pending' : 'ci-unknown';
}

function policyOf(input: GateInput): ConsoleReviewPolicy | ProjectReviewPolicy {
  return input.reviewPolicy ?? policyFromGates(input.gates, input.revision);
}

/** Why SECURITY reviews the pull request, in the gate's order: the paths and labels, then what could not be told. */
export function securityReasonsOf(
  input: Pick<GateFacts, 'paths' | 'labels' | 'unknownReasons' | 'baseProjectYml'>,
): SecurityReason[] {
  const project = baseSecurityPaths(input.baseProjectYml);
  return [
    ...codedSecurityReasons(input.paths, input.labels, project.globs),
    ...input.unknownReasons,
    ...project.reasons,
  ];
}

/** `pr gate` over inputs already read, with the code of every reason: the policy, the security check, verdicts, CI. */
export function judgeGate(input: GateInput, what = 'pr gate'): JudgedGate {
  let policy: ConsoleReviewPolicy | ProjectReviewPolicy;
  try {
    policy = policyOf(input);
  } catch (error) {
    if (error instanceof GateConfigError) {
      return refusedJudgement('refused-team-config', teamConfigRefusal(error, what));
    }
    throw error;
  }
  const reasons = securityReasonsOf(input);
  const texts = reasons.map((reason) => reason.text);
  let required: ReturnType<typeof requiredVerdicts>;
  try {
    required = requiredVerdicts(policy, input.paths, texts, input.unlistedFiles);
  } catch (error) {
    if (error instanceof GateConfigError) {
      return refusedJudgement('refused-policy-invalid', error.message);
    }
    throw error;
  }
  const roles = requiredRoles(required.roles, reasons.length > 0);
  // An edit history that could not be read leaves no verdict that counts, whatever the caller passed.
  const verdicts = input.verdictCheck?.kind === 'unread' ? {} : input.verdicts;
  const judged = judgeVerdicts(roles, verdicts);
  const roleReasons = roleShortfalls(roles, verdicts).map(({ role, shortfall }) =>
    roleReason(role, shortfall, input.verdictCheck),
  );
  const blockers: MissingReason[] = [
    ...(input.ci.state === 'pass' ? [] : [coded(ciCodeOf(input.ci.state), `CI: ${input.ci.state}`)]),
    ...(input.blockers ?? []),
  ];
  const shown = reasons.slice(0, SECURITY_REASONS_SHOWN);
  return {
    report: {
      ...judged,
      missing: [...blockers.map((blocker) => blocker.text), ...roleReasons.map((reason) => reason.text)],
      passed: judged.passed && blockers.length === 0,
      why: required.why,
      base: input.base,
      head_sha: input.headSha,
      policy,
      ci: input.ci,
      security_reasons: shown.map((reason) => reason.text),
    },
    missingCodes: [...blockers.map((blocker) => blocker.code), ...roleReasons.map((reason) => reason.code)],
    securityCodes: shown.map((reason) => reason.code),
  };
}

/** `pr gate` inside a console job, over inputs already read: the policy, the security check, verdicts and CI. */
export function composeGate(input: GateInput, what = 'pr gate'): GateReport {
  return judgeGate(input, what).report;
}
