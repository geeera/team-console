import type { GateRole } from './policy';
import { PY_END, PY_SPACE, pySplitLines } from './python-text';

export type VerdictValue = 'APPROVED' | 'CHANGES REQUESTED';

/** The newest verdict of one role; `current` is false when it was given on an older commit than the head. */
export interface VerdictState {
  readonly verdict: VerdictValue;
  readonly current: boolean;
  readonly at: string | null;
}

export type VerdictMap = Readonly<Partial<Record<GateRole, VerdictState>>>;

/** A GitHub pull request review, as `GET /pulls/N/reviews` lists it: the plugin's GitHub-era verdict channel. */
export interface GitHubReview {
  readonly body?: string | null;
  readonly commit_id?: string | null;
  readonly submitted_at?: string | null;
  readonly state?: string | null;
  readonly user?: { readonly login?: string | null } | null;
}

export interface GateJudgement {
  readonly required: GateRole[];
  readonly verdicts: VerdictMap;
  readonly missing: string[];
  readonly passed: boolean;
}

const COUNTED_STATES: readonly (string | null | undefined)[] = ['COMMENTED', 'APPROVED', 'CHANGES_REQUESTED'];

// The whole first line must be the verdict: "QA: APPROVED (conditional on CI)" is not an approval.
const VERDICT = new RegExp(
  `^${PY_SPACE}*(QA|REVIEW|SECURITY):${PY_SPACE}*(APPROVED|CHANGES REQUESTED)${PY_SPACE}*${PY_END}`,
  'i',
);

/** `[role, verdict]` when `line` is a verdict line, else null. */
export function verdictOf(line: string): readonly [GateRole, VerdictValue] | null {
  const match = VERDICT.exec(line);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  return [match[1].toUpperCase() as GateRole, match[2].toUpperCase() as VerdictValue];
}

function bySubmittedAt(a: GitHubReview, b: GitHubReview): number {
  const left = a.submitted_at || '';
  const right = b.submitted_at || '';
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Newest verdict per role among GitHub reviews. Only submitted reviews count (a pending draft does not). With
 * `reviewers` set, verdicts from any other login are ignored, so a developer cannot approve itself.
 */
export function latestVerdicts(
  reviews: readonly GitHubReview[],
  headSha: string,
  reviewers: readonly string[] = [],
): VerdictMap {
  const allowed = new Set(reviewers.map((login) => login.toLowerCase()));
  const found: Partial<Record<GateRole, VerdictState>> = {};
  for (const review of [...reviews].sort(bySubmittedAt)) {
    const state = 'state' in review ? review.state : 'COMMENTED';
    if (!COUNTED_STATES.includes(state)) {
      continue;
    }
    if (allowed.size > 0 && !allowed.has((review.user?.login || '').toLowerCase())) {
      continue;
    }
    const verdict = verdictOf(review.body ? (pySplitLines(review.body)[0] ?? '') : '');
    if (verdict) {
      found[verdict[0]] = {
        verdict: verdict[1],
        current: review.commit_id === headSha,
        at: review.submitted_at ?? null,
      };
    }
  }
  return found;
}

/** QA and REVIEW as the policy asks, then SECURITY when the security check found a reason. */
export function requiredRoles(roles: readonly GateRole[], securityRequired: boolean): GateRole[] {
  return [
    ...roles.filter((role) => role !== 'SECURITY'),
    ...(securityRequired ? (['SECURITY'] as const) : []),
  ];
}

/** What one required role still lacks: no verdict, changes requested, or an approval of an older commit. */
export type RoleShortfall = 'none' | 'changes' | 'older';

/** Each required role that blocks, in `required`'s order, and what it lacks. */
export function roleShortfalls(
  required: readonly GateRole[],
  verdicts: VerdictMap,
): { readonly role: GateRole; readonly shortfall: RoleShortfall }[] {
  const shortfalls: { role: GateRole; shortfall: RoleShortfall }[] = [];
  for (const role of required) {
    const verdict = verdicts[role];
    if (!verdict) {
      shortfalls.push({ role, shortfall: 'none' });
    } else if (verdict.verdict !== 'APPROVED') {
      shortfalls.push({ role, shortfall: 'changes' });
    } else if (!verdict.current) {
      shortfalls.push({ role, shortfall: 'older' });
    }
  }
  return shortfalls;
}

const SHORTFALL_TEXT: Readonly<Record<RoleShortfall, string>> = {
  none: 'no verdict',
  changes: 'changes requested',
  older: 'approved an older commit',
};

/** The gate over verdicts already reduced to the newest per role, whatever channel they came from. */
export function judgeVerdicts(required: readonly GateRole[], verdicts: VerdictMap): GateJudgement {
  const missing = roleShortfalls(required, verdicts).map(
    ({ role, shortfall }) => `${role}: ${SHORTFALL_TEXT[shortfall]}`,
  );
  return { required: [...required], verdicts, missing, passed: missing.length === 0 };
}

/** The plugin's `review.gate` over GitHub reviews. `roles`: the verdicts required besides SECURITY. */
export function gate(
  reviews: readonly GitHubReview[],
  headSha: string,
  securityRequired: boolean,
  reviewers: readonly string[] = [],
  roles: readonly GateRole[] = ['QA', 'REVIEW'],
): GateJudgement {
  return judgeVerdicts(requiredRoles(roles, securityRequired), latestVerdicts(reviews, headSha, reviewers));
}
