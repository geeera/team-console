import type { TeamGates } from '@shared/contracts';
import { GateConfigError, GatePolicyInvalid } from './errors';
import { codeChanges, globRegex } from './paths';

/** GET /pulls/N/files returns at most this many files. */
export const PR_FILES_LIMIT = 3000;

export type GateRole = 'QA' | 'REVIEW' | 'SECURITY';

/** The plugin's review modes; the console's `gates` use a subset of them. */
export type GateMode = 'always' | 'code' | 'never';

/** The shape `required_verdicts` reads: the console's `gates` (`policyFromGates`) or a `review:` block. */
export interface ReviewPolicy {
  readonly configured?: boolean;
  readonly source?: string;
  readonly revision?: number;
  readonly qa?: GateMode;
  readonly reviewer?: GateMode;
  readonly code_paths?: readonly string[];
  readonly max_rework_rounds?: number;
}

/** The policy as `pr gate` reports it inside a console job: every key set. */
export interface ConsoleReviewPolicy extends ReviewPolicy {
  readonly configured: true;
  readonly source: string;
  readonly revision: number;
  readonly qa: GateMode;
  readonly reviewer: GateMode;
  readonly code_paths: readonly string[];
  readonly max_rework_rounds: number;
}

export interface RoleRequirement {
  readonly required: boolean;
  readonly why: string;
}

export type RequirementWhy = Readonly<Record<GateRole, RoleRequirement>>;

/**
 * The gate policy from the console's `gates` (the plugin's `teamconfig.review_policy`). A glob the matcher does not
 * support is a refusal: read literally it would match nothing and drop a required review.
 */
export function policyFromGates(gates: TeamGates, revision: number): ConsoleReviewPolicy {
  gates.code_paths.forEach((glob, index) => {
    try {
      globRegex(glob);
    } catch (error) {
      if (!(error instanceof GateConfigError)) {
        throw error;
      }
      throw new GatePolicyInvalid(
        `gates.code_paths[${String(index)}]`,
        'uses glob syntax pr gate does not support ({a,b}, [ab] or !negation)',
      );
    }
  });
  return {
    configured: true,
    source: `team config (console, revision ${String(revision)})`,
    revision,
    qa: gates.qa,
    reviewer: gates.reviewer,
    code_paths: [...gates.code_paths],
    max_rework_rounds: gates.max_rework_rounds,
  };
}

function clipped(items: readonly string[], separator: string): string {
  const more = items.length > 3 ? ` (+${String(items.length - 3)} more)` : '';
  return items.slice(0, 3).join(separator) + more;
}

/**
 * Which verdicts a PR needs under `policy`, and why each is or is not required. SECURITY is never configurable:
 * `security` is what `securityReasons` found for this PR. `unlisted` says why `paths` may be short of the PR's real
 * list (the console reads one page): the unlisted rest may be code, exactly as past GitHub's own cap.
 */
export function requiredVerdicts(
  policy: ReviewPolicy,
  paths: readonly string[],
  security: readonly string[],
  unlisted?: string,
): { readonly roles: GateRole[]; readonly why: RequirementWhy } {
  const source =
    policy.source ||
    (policy.configured ? 'review' : 'default (no review block in project.yml on the base branch)');
  const codePaths = policy.code_paths ?? [];
  let code: readonly string[] = codeChanges(paths, codePaths);
  let shown = clipped(code, ', ');
  if (paths.length >= PR_FILES_LIMIT || unlisted !== undefined) {
    // GitHub stops listing there: the unlisted rest may be code.
    code = code.length > 0 ? code : paths.length > 0 ? paths : ['(unlisted)'];
    shown = unlisted ?? `GitHub lists only the first ${String(PR_FILES_LIMIT)} files`;
  }
  const roles: GateRole[] = [];
  const why: Partial<Record<GateRole, RoleRequirement>> = {};
  for (const [role, key] of [
    ['QA', 'qa'],
    ['REVIEW', 'reviewer'],
  ] as const) {
    const mode = policy[key] ?? 'always';
    const setting = `${source}: ${key}: ${mode}`;
    let needed: boolean;
    let reason: string;
    if (mode === 'always') {
      [needed, reason] = [true, `${setting}: needed on every PR`];
    } else if (mode === 'never') {
      [needed, reason] = [false, `${setting}: never needed`];
    } else if (code.length > 0) {
      [needed, reason] = [true, `${setting}: the PR changes code (${shown})`];
    } else {
      [needed, reason] = [false, `${setting}: no changed path matches code_paths (${codePaths.join(', ')})`];
    }
    if (needed) {
      roles.push(role);
    }
    why[role] = { required: needed, why: reason };
  }
  if (security.length > 0) {
    roles.push('SECURITY');
    why.SECURITY = { required: true, why: `security-check: ${clipped(security, '; ')}` };
  } else {
    why.SECURITY = {
      required: false,
      why: 'security-check found no sensitive path, dependency, CI or security label',
    };
  }
  return { roles, why: why as RequirementWhy };
}
