import type { GateMissingCode, GateVerdictRole, PullRequestStateDto } from '@shared/contracts';
import { GATE_ROLE_ORDER, type GateAnswer, type KnownCode } from './gate.model';

/**
 * The readiness card's states (#1556 slice 1, UX spec `docs/design/ux/1556-pr-page.md`): the gate's answer in the
 * owner's words. `unchecked` is «Не удалось проверить»: a failed or refused read, never shown as ready.
 */
export type ReadinessKind =
  'ready' | 'not-ready' | 'ci-running' | 'conflict' | 'draft' | 'fork' | 'unchecked' | 'merged' | 'closed';

/** One sentence each in `gate.readiness.reason.*`; `other` is the general one for a code without its own. */
export type ReadinessReason =
  | 'qa-none'
  | 'qa-changes'
  | 'qa-older'
  | 'review-none'
  | 'review-changes'
  | 'review-older'
  | 'security-none'
  | 'security-changes'
  | 'security-older'
  | 'ci-fail'
  | 'ci-pending'
  | 'ci-unknown'
  | 'no-item'
  | 'head-unknown'
  | 'qa-unchecked'
  | 'review-unchecked'
  | 'security-unchecked'
  | 'other'
  /** The general sentence when it is the only reason: it must not say "one more". */
  | 'other-alone';

export type ReadinessCheckKey = GateVerdictRole | 'CI';

export type ReadinessCheckStatus =
  | 'passed'
  | 'changes'
  | 'older'
  | 'waiting'
  | 'not-needed'
  | 'failed'
  | 'running'
  | 'unknown'
  /** The role's verdict cannot be confirmed: neither passed nor never done. */
  | 'unconfirmed';

export interface ReadinessCheck {
  readonly key: ReadinessCheckKey;
  readonly status: ReadinessCheckStatus;
}

export interface Readiness {
  readonly kind: ReadinessKind;
  /** What is missing, in the gate's order, each sentence once; filled for `not-ready` only. */
  readonly reasons: readonly ReadinessReason[];
  /** QA, REVIEW, SECURITY and CI as the gate judged them; empty where the gate did not judge or the PR is closed. */
  readonly checks: readonly ReadinessCheck[];
}

/** Codes that are a state of their own rather than a line in the list. */
const STATE_CODES: ReadonlySet<KnownCode<GateMissingCode>> = new Set([
  'pr-closed',
  'pr-merged',
  'pr-draft',
  'pr-conflict',
  'fork-head',
]);

const REASON_OF: Readonly<Partial<Record<KnownCode<GateMissingCode>, ReadinessReason>>> = {
  'qa-none': 'qa-none',
  'qa-changes': 'qa-changes',
  'qa-older': 'qa-older',
  'review-none': 'review-none',
  'review-changes': 'review-changes',
  'review-older': 'review-older',
  'security-none': 'security-none',
  'security-changes': 'security-changes',
  'security-older': 'security-older',
  'ci-fail': 'ci-fail',
  'ci-pending': 'ci-pending',
  'ci-unknown': 'ci-unknown',
  'branch-names-no-item': 'no-item',
  'head-repository-unknown': 'head-unknown',
  'qa-unchecked': 'qa-unchecked',
  'review-unchecked': 'review-unchecked',
  'security-unchecked': 'security-unchecked',
};

const UNCONFIRMED_CODE: Readonly<Record<GateVerdictRole, KnownCode<GateMissingCode>>> = {
  QA: 'qa-unchecked',
  REVIEW: 'review-unchecked',
  SECURITY: 'security-unchecked',
};

/** The gate did not judge, or a read it needs failed: «Не удалось проверить», whatever else the answer lists. */
const isReadFailure = (code: KnownCode<GateMissingCode>): boolean =>
  code.startsWith('refused-') || code.endsWith('-history-unread');

const NOTHING: Pick<Readiness, 'reasons' | 'checks'> = { reasons: [], checks: [] };

/**
 * The card's state from the gate's answer (`null`: the read failed or was malformed) and the mirror's PR state
 * (`null`: unknown). Ready only when every signal agrees: an answer that says `passed` while listing anything missing,
 * a CI that is not green, a draft, a conflict, a required role without an approval of the current head, or `required`
 * and `why` naming different roles is taken as not ready, never the other way round.
 */
export function readinessOf(gate: GateAnswer | null, prState: PullRequestStateDto | null): Readiness {
  const codes = gate?.missing_codes ?? [];
  if (codes.some(isReadFailure)) {
    return { kind: 'unchecked', ...NOTHING };
  }
  if (prState === 'merged' || codes.includes('pr-merged')) {
    return { kind: 'merged', ...NOTHING };
  }
  if (prState === 'closed' || codes.includes('pr-closed')) {
    return { kind: 'closed', ...NOTHING };
  }
  if (gate === null || gate.why === null) {
    return { kind: 'unchecked', ...NOTHING };
  }
  const checks = checksOf(gate);
  const isConflict = gate.mergeable === 'conflict' || codes.includes('pr-conflict');
  const isDraft = gate.draft || codes.includes('pr-draft');
  if (
    gate.passed &&
    codes.length === 0 &&
    gate.ci.state === 'pass' &&
    !isDraft &&
    !isConflict &&
    gate.source !== 'unknown' &&
    gate.mergeable !== 'unrecognized' &&
    rolesAgree(gate) &&
    gate.required.every((role) => checks.some((check) => check.key === role && check.status === 'passed'))
  ) {
    return { kind: 'ready', reasons: [], checks };
  }
  if (isDraft) {
    return { kind: 'draft', reasons: [], checks };
  }
  if (isConflict) {
    return { kind: 'conflict', reasons: [], checks };
  }
  if (codes.includes('fork-head')) {
    return { kind: 'fork', reasons: [], checks };
  }
  // An answer with no codes that still is not ready contradicts itself: word what its own verdicts and CI say.
  const reasons = codes.length > 0 ? reasonsOf(codes) : impliedReasonsOf(gate);
  // A judge or mergeability this console does not know: never ready, said with the general sentence.
  if ((gate.source === 'unknown' || gate.mergeable === 'unrecognized') && !reasons.includes('other')) {
    reasons.push('other');
  }
  if (
    gate.ci.state === 'pending' &&
    reasons.length > 0 &&
    reasons.every((reason) => reason === 'ci-pending')
  ) {
    return { kind: 'ci-running', reasons: [], checks };
  }
  if (reasons.length === 0 || (reasons.length === 1 && reasons[0] === 'other')) {
    return { kind: 'not-ready', reasons: ['other-alone'], checks };
  }
  return { kind: 'not-ready', reasons, checks };
}

/** `required` and `why` name the same roles. */
function rolesAgree(gate: GateAnswer): boolean {
  const why = gate.why;
  return why !== null && GATE_ROLE_ORDER.every((role) => gate.required.includes(role) === why[role].required);
}

const ROLE_REASON: Readonly<
  Record<GateVerdictRole, Readonly<Partial<Record<ReadinessCheckStatus, ReadinessReason>>>>
> = {
  QA: { changes: 'qa-changes', older: 'qa-older', waiting: 'qa-none', unconfirmed: 'qa-unchecked' },
  REVIEW: {
    changes: 'review-changes',
    older: 'review-older',
    waiting: 'review-none',
    unconfirmed: 'review-unchecked',
  },
  SECURITY: {
    changes: 'security-changes',
    older: 'security-older',
    waiting: 'security-none',
    unconfirmed: 'security-unchecked',
  },
};

const CI_REASON: Readonly<Partial<Record<GateAnswer['ci']['state'], ReadinessReason>>> = {
  fail: 'ci-fail',
  pending: 'ci-pending',
  unknown: 'ci-unknown',
};

/** The reasons an answer without codes implies: each role either list requires, by its verdict, then CI. */
function impliedReasonsOf(gate: GateAnswer): ReadinessReason[] {
  const why = gate.why;
  const reasons: ReadinessReason[] = [];
  for (const role of GATE_ROLE_ORDER) {
    if (!gate.required.includes(role) && why?.[role].required !== true) {
      continue;
    }
    const verdict = gate.verdicts[role];
    const status: ReadinessCheckStatus =
      verdict === undefined
        ? 'waiting'
        : !verdict.current
          ? 'older'
          : verdict.verdict === 'APPROVED'
            ? 'passed'
            : 'changes';
    const reason = ROLE_REASON[role][status];
    if (reason !== undefined) {
      reasons.push(reason);
    }
  }
  const ci = CI_REASON[gate.ci.state];
  if (ci !== undefined) {
    reasons.push(ci);
  }
  return reasons;
}

function reasonsOf(codes: readonly KnownCode<GateMissingCode>[]): ReadinessReason[] {
  const reasons = codes.filter((code) => !STATE_CODES.has(code)).map((code) => REASON_OF[code] ?? 'other');
  return [...new Set(reasons)];
}

function checksOf(gate: GateAnswer): ReadinessCheck[] {
  const why = gate.why;
  if (why === null) {
    return [];
  }
  const roles = GATE_ROLE_ORDER.map((key): ReadinessCheck => {
    const verdict = gate.verdicts[key];
    if (!why[key].required) {
      return { key, status: 'not-needed' };
    }
    if (gate.missing_codes.includes(UNCONFIRMED_CODE[key])) {
      return { key, status: 'unconfirmed' };
    }
    if (verdict === undefined) {
      return { key, status: 'waiting' };
    }
    if (!verdict.current) {
      return { key, status: 'older' };
    }
    return { key, status: verdict.verdict === 'APPROVED' ? 'passed' : 'changes' };
  });
  return [...roles, { key: 'CI', status: CI_STATUS[gate.ci.state] }];
}

const CI_STATUS: Readonly<Record<GateAnswer['ci']['state'], ReadinessCheckStatus>> = {
  pass: 'passed',
  fail: 'failed',
  pending: 'running',
  unknown: 'unknown',
};

/** The card's tone (README decision 1): the words decide, the tone only repeats them. */
export type ReadinessTone = 'success' | 'warning' | 'danger' | 'neutral';

export const READINESS_TONE: Readonly<Record<ReadinessKind, ReadinessTone>> = {
  ready: 'success',
  'not-ready': 'warning',
  conflict: 'warning',
  unchecked: 'danger',
  'ci-running': 'neutral',
  draft: 'neutral',
  fork: 'neutral',
  merged: 'neutral',
  closed: 'neutral',
};

/** What an announcement compares: a change of state or of the list, never a re-read that changed nothing. */
export function readinessKeyOf(readiness: Readiness): string {
  return [readiness.kind, ...readiness.reasons].join(' ');
}
