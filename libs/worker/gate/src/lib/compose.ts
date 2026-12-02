import type { TeamGates } from '@shared/contracts';
import { GateConfigError } from './errors';
import { securityReasons } from './paths';
import { policyFromGates, requiredVerdicts } from './policy';
import type { ConsoleReviewPolicy, GateRole, RequirementWhy } from './policy';
import { securityPathsFromText } from './project-yml';
import { codePoints } from './python-text';
import { judgeVerdicts, requiredRoles } from './verdicts';
import type { VerdictMap } from './verdicts';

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
  readonly policy?: ConsoleReviewPolicy;
  readonly base?: string;
  readonly head_sha?: string;
}

export interface GateInput {
  readonly number: number;
  readonly base: string;
  readonly headSha: string;
  /** `gates` of the resolved team config: the policy a PR cannot touch. */
  readonly gates: TeamGates;
  readonly revision: number;
  /** Changed paths, a renamed file's old path included. */
  readonly paths: readonly string[];
  /** The PR's own labels, then each linked item's. */
  readonly labels: readonly string[];
  /** What the gate could not tell, each making SECURITY required (`linkedItemReasons`, an unread file, …). */
  readonly unknownReasons: readonly string[];
  /** project.yml on the PR's base branch ('' when it has none). */
  readonly baseProjectYml: string;
  readonly verdicts: VerdictMap;
  readonly ci: GateCi;
  /** Why `paths` may be short of the PR's real list; the rest is then taken for code (`requiredVerdicts`). */
  readonly unlistedFiles?: string;
  /** What blocks the merge besides CI and the verdicts (a fork head, a branch naming no linked item): never a pass. */
  readonly blockers?: readonly string[];
}

const SECURITY_REASONS_SHOWN = 10;

/** `pr gate`'s answer when it cannot judge: never a pass. */
export function refusedGate(reason: string): GateReport {
  return { passed: false, missing: [reason], required: [], verdicts: {}, ci: {}, security_reasons: [] };
}

function teamConfigRefusal(error: Error, what: string): string {
  return (
    `team config: the console's resolved view is not one this plugin can act on (${error.message}): ${what} ` +
    'fails closed and never falls back to project.yml'
  );
}

/** Python's `str(exc)[:200]`: code points, not UTF-16 units. */
function clip(text: string, length: number): string {
  return codePoints(text).slice(0, length).join('');
}

/** Why SECURITY is required because of the links: a PR linked to no item cannot be judged by its items. */
export function linkedItemReasons(number: number, linkedItems: number): string[] {
  return linkedItems === 0
    ? [
        `PR #${String(number)} is linked to no item in the console (pr link-pr ${String(number)}): review required`,
      ]
    : [];
}

/** The base branch's `security_paths`, and why SECURITY is required when they cannot be read (fails closed). */
export function baseSecurityPaths(baseProjectYml: string): {
  readonly globs: string[];
  readonly reasons: string[];
} {
  try {
    return { globs: securityPathsFromText(baseProjectYml), reasons: [] };
  } catch (error) {
    if (!(error instanceof GateConfigError)) {
      throw error;
    }
    return {
      globs: [],
      reasons: [`project.yml on the base branch: ${clip(error.message, 200)}: review required`],
    };
  }
}

/** `pr gate` inside a console job, over inputs already read: the policy, the security check, verdicts and CI. */
export function composeGate(input: GateInput, what = 'pr gate'): GateReport {
  let policy: ConsoleReviewPolicy;
  try {
    policy = policyFromGates(input.gates, input.revision);
  } catch (error) {
    if (error instanceof GateConfigError) {
      return refusedGate(teamConfigRefusal(error, what));
    }
    throw error;
  }
  const project = baseSecurityPaths(input.baseProjectYml);
  const reasons = [
    ...securityReasons(input.paths, input.labels, project.globs),
    ...input.unknownReasons,
    ...project.reasons,
  ];
  let required: ReturnType<typeof requiredVerdicts>;
  try {
    required = requiredVerdicts(policy, input.paths, reasons, input.unlistedFiles);
  } catch (error) {
    if (error instanceof GateConfigError) {
      return refusedGate(error.message);
    }
    throw error;
  }
  const judged = judgeVerdicts(requiredRoles(required.roles, reasons.length > 0), input.verdicts);
  const blockers = [
    ...(input.ci.state === 'pass' ? [] : [`CI: ${input.ci.state}`]),
    ...(input.blockers ?? []),
  ];
  return {
    ...judged,
    missing: [...blockers, ...judged.missing],
    passed: judged.passed && blockers.length === 0,
    why: required.why,
    base: input.base,
    head_sha: input.headSha,
    policy,
    ci: input.ci,
    security_reasons: reasons.slice(0, SECURITY_REASONS_SHOWN),
  };
}
