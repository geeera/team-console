import type { TeamGlyphName } from '@console/shared/ui';
import type {
  GateDto,
  GateJudge,
  GateMergeable,
  GateMergeBlocker,
  GateMissingCode,
  GateSecurityCode,
  GateVerdictRole,
  ReviewJobRole,
  ListedVerdictDto,
} from '@shared/contracts';

/** A machine code this console knows, or `unknown` for one a newer API added (#1556): worded generally, never raw. */
export type KnownCode<T extends string> = T | 'unknown';

/** The gate as the console holds it after its guard (#1556): `GateDto` with unknown codes read as `unknown`. */
export type GateAnswer = Omit<
  GateDto,
  'missing_codes' | 'security_codes' | 'merge_blockers' | 'source' | 'mergeable'
> & {
  /** `unknown`: a judge a newer API added; such an answer is read but never ready. */
  readonly source: KnownCode<GateJudge>;
  /** `unrecognized`: a value a newer API added (GitHub's own `unknown` stays `unknown`); never ready. */
  readonly mergeable: GateMergeable | 'unrecognized';
  readonly missing_codes: readonly KnownCode<GateMissingCode>[];
  readonly security_codes: readonly KnownCode<GateSecurityCode>[];
  readonly merge_blockers: readonly KnownCode<GateMergeBlocker>[];
};

export const GATE_ROLE_ORDER: readonly GateVerdictRole[] = ['QA', 'REVIEW', 'SECURITY'];

/** Each gate role's stage glyph in the team graph (#1183): what a role row shows under «Пульт». */
export const GATE_ROLE_GLYPH: Readonly<Record<GateVerdictRole, TeamGlyphName>> = {
  QA: 'qa',
  REVIEW: 'review',
  SECURITY: 'security',
};

const GATE_ROLE_OF: Readonly<Record<ReviewJobRole, GateVerdictRole>> = {
  qa: 'QA',
  reviewer: 'REVIEW',
  security: 'SECURITY',
};

export function gateRoleOf(role: ReviewJobRole): GateVerdictRole {
  return GATE_ROLE_OF[role];
}

/** A commit as people read it: the first seven characters. */
export function shortShaOf(sha: string): string {
  return sha.slice(0, 7);
}

/** The gate's outcome as the badge says it: passed, blocked, or not judged (no policy it could read). */
export type GateOutcome = 'passed' | 'blocked' | 'unjudged';

export function gateOutcomeOf(gate: GateAnswer): GateOutcome {
  if (gate.why === null) {
    return 'unjudged';
  }
  return gate.passed ? 'passed' : 'blocked';
}

export interface GateRequirementRow {
  readonly role: GateVerdictRole;
  readonly required: boolean;
  /** The gate's own reason (English, from the policy), shown as text. */
  readonly why: string;
}

/** The roles in a fixed order, the required ones first; nothing when the gate refused to judge. */
export function requirementRowsOf(gate: GateAnswer): GateRequirementRow[] {
  const why = gate.why;
  if (why === null) {
    return [];
  }
  const rows = GATE_ROLE_ORDER.map((role) => ({ role, required: why[role].required, why: why[role].why }));
  return [...rows.filter((row) => row.required), ...rows.filter((row) => !row.required)];
}

export interface VerdictRows {
  /** The newest verdict of each role, in role order. */
  readonly latest: readonly ListedVerdictDto[];
  /** Every other verdict, newest first. */
  readonly earlier: readonly ListedVerdictDto[];
}

/** `verdicts` newest first, as the list route answers them. */
export function verdictRowsOf(verdicts: readonly ListedVerdictDto[]): VerdictRows {
  const latestByRole = new Map<GateVerdictRole, ListedVerdictDto>();
  const earlier: ListedVerdictDto[] = [];
  for (const verdict of verdicts) {
    const role = gateRoleOf(verdict.role);
    if (latestByRole.has(role)) {
      earlier.push(verdict);
    } else {
      latestByRole.set(role, verdict);
    }
  }
  const latest = GATE_ROLE_ORDER.flatMap((role) => {
    const verdict = latestByRole.get(role);
    return verdict === undefined ? [] : [verdict];
  });
  return { latest, earlier };
}
