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
  | 'other';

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
 * a red CI, a draft or a conflict is taken as not ready, never the other way round.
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
  if (gate.passed && codes.length === 0 && gate.ci.state === 'pass' && !isDraft && !isConflict) {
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
  const reasons = reasonsOf(codes);
  if (gate.ci.state === 'pending' && reasons.every((reason) => reason === 'ci-pending')) {
    return { kind: 'ci-running', reasons: [], checks };
  }
  return { kind: 'not-ready', reasons: reasons.length > 0 ? reasons : ['other'], checks };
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
