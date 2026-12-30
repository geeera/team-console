import { isUlid } from './account';
import { REVIEW_JOB_ROLES, type ReviewJobRole } from './job';
import { checked, isRecord, oneOf, record, text, type InputCheck } from './tracker/inputs';

/**
 * Which gate decides a project's merges (#446 Phase 2-C, owner decision D5 (a)): `github` keeps the GitHub-era
 * gate (reviews read from GitHub) authoritative and the console's gate a shadow; `console` makes the console's gate
 * the one `pr merge` honours. Per project, owner-only, audited.
 */
export const GATE_SOURCES = ['github', 'console'] as const;
export type GateSource = (typeof GATE_SOURCES)[number];

export function isGateSource(value: unknown): value is GateSource {
  return typeof value === 'string' && (GATE_SOURCES as readonly string[]).includes(value);
}

/** `GET|PUT /api/v1/projects/:slug/gate-source` (#1103). */
export interface GateSourceDto {
  readonly gateSource: GateSource;
}

export interface GateSourceInput {
  readonly gateSource: GateSource;
}

export function checkGateSourceInput(body: unknown): InputCheck<GateSourceInput> {
  return checked(() => {
    const fields = record(body, ['gateSource']);
    return { gateSource: oneOf('gateSource', fields['gateSource'], isGateSource) };
  });
}

export function isGateSourceDto(value: unknown): value is GateSourceDto {
  return isRecord(value) && isGateSource(value['gateSource']);
}

export type GateVerdictRole = 'QA' | 'REVIEW' | 'SECURITY';

export interface GateVerdictDto {
  readonly verdict: 'APPROVED' | 'CHANGES REQUESTED';
  /** Given for the pull request's current head and base; "changes requested" counts on the head whatever the base. */
  readonly current: boolean;
  readonly at: string | null;
}

export interface GateRequirementDto {
  readonly required: boolean;
  readonly why: string;
}

/**
 * The policy as the gate applied it: the console's `gates` of one team-config revision, or on the GitHub tracker the
 * `review:` block of `project.yml` at the base commit (`configured: false` without one; no `source` or `revision`).
 */
export interface GatePolicyDto {
  readonly configured: boolean;
  readonly source?: string;
  readonly revision?: number;
  readonly qa: string;
  readonly reviewer: string;
  readonly code_paths: readonly string[];
  readonly max_rework_rounds: number;
}

/** `pass` lets the verdicts decide; anything else (`fail`, `pending`, `unknown`) blocks. */
export interface GateCiDto {
  readonly state: 'pass' | 'fail' | 'pending' | 'unknown';
  /**
   * The names of the head's failing and pending checks (#1567), read live when `state` is not `pass`; absent when it
   * is, or when they could not be read. They explain the state and never decide it, so either may be empty. Untrusted.
   */
  readonly failing?: readonly string[];
  readonly pending?: readonly string[];
}

/**
 * Which tracker's judgement answered (#1556): `console` reads the console's verdict rows and team config, `github`
 * reads a project still on GitHub Issues live from GitHub (reviews, link records, `project.yml` at the base commit).
 */
export const GATE_JUDGES = ['console', 'github'] as const;
export type GateJudge = (typeof GATE_JUDGES)[number];

export const isGateJudge = (value: unknown): value is GateJudge =>
  (GATE_JUDGES as readonly unknown[]).includes(value);

/**
 * GitHub's mergeability of the head: `unknown` while GitHub has not computed it, and on the console tracker also when
 * the pull request is not open, could not be read, or is on another head than the one judged.
 */
export const GATE_MERGEABLE_STATES = ['clean', 'conflict', 'unknown'] as const;
export type GateMergeable = (typeof GATE_MERGEABLE_STATES)[number];

export const isGateMergeable = (value: unknown): value is GateMergeable =>
  (GATE_MERGEABLE_STATES as readonly unknown[]).includes(value);

/**
 * One code per `missing` entry, in its order, so the console words a reason without reading its English (#1556).
 * `refused-*` codes come alone: the gate did not judge, and such an answer never passes.
 */
export const GATE_MISSING_CODES = [
  'qa-none',
  'qa-changes',
  'qa-older',
  'review-none',
  'review-changes',
  'review-older',
  'security-none',
  'security-changes',
  'security-older',
  'ci-fail',
  'ci-pending',
  'ci-unknown',
  'pr-closed',
  'pr-merged',
  'pr-draft',
  'pr-conflict',
  'fork-head',
  'head-repository-unknown',
  'branch-names-no-item',
  /** The console's team config holds something the gate cannot act on. */
  'refused-team-config',
  /** A policy the gate read but cannot apply (an unsupported glob, say). */
  'refused-policy-invalid',
  /** `project.yml` at the base commit says `tracker: console`: only the console tracker judges such a project. */
  'refused-tracker-console',
  /** `project.yml` at the base commit, or a key the judgement needs, cannot be read. */
  'refused-config-unreadable',
  /** `team.reviewer_logins` lists the team's own bot, which could then approve its own work. */
  'refused-reviewers-invalid',
  /** No listed login can count: none is another GitHub App's bot. */
  'refused-no-reviewers',
  /** The reviews could not be read in full (more than the pages read, or a failed read). */
  'refused-reviews-unread',
  /** A GitHub read the judgement cannot go without failed, or the request's budget ran out. */
  'refused-github-unreadable',
  /**
   * The role has no verdict that can be checked as posted: a counted review up to its newest verdict is no longer as
   * it was posted (or has no edit record), so none submitted up to that review counts. Posting the verdict again as a
   * new review clears it.
   */
  'qa-unchecked',
  'review-unchecked',
  'security-unchecked',
  /** The reviews' edit history could not be read, so no verdict of the role can be checked as posted. */
  'qa-history-unread',
  'review-history-unread',
  'security-history-unread',
] as const;
export type GateMissingCode = (typeof GATE_MISSING_CODES)[number];

export const isGateMissingCode = (value: unknown): value is GateMissingCode =>
  (GATE_MISSING_CODES as readonly unknown[]).includes(value);

/** The codes of a role whose verdicts cannot be checked as posted (#1556), per role: post again, or read again. */
export const GATE_UNCHECKED_CODES = [
  'qa-unchecked',
  'review-unchecked',
  'security-unchecked',
  'qa-history-unread',
  'review-history-unread',
  'security-history-unread',
] as const satisfies readonly GateMissingCode[];
export type GateUncheckedCode = (typeof GATE_UNCHECKED_CODES)[number];

export const isGateUncheckedCode = (value: unknown): value is GateUncheckedCode =>
  (GATE_UNCHECKED_CODES as readonly unknown[]).includes(value);

/** One code per `security_reasons` entry, in its order (#1556): why SECURITY is required. */
export const GATE_SECURITY_CODES = [
  'security-label',
  'agent-tooling',
  'sensitive-path',
  'dependencies-or-ci',
  'project-security-path',
  'security-paths-unreadable',
  /** The changed files were not all read: the rest is taken for code. */
  'files-unlisted',
  'no-linked-item',
  /** The links have no trusted source, or a record may have been edited or deleted. */
  'links-untrusted',
  /** The branch, title or body names an issue no link record covers. */
  'link-unrecorded',
  /** A linked issue once had the `security` label and no longer has it. */
  'security-label-removed',
  /** More linked items than the gate reads. */
  'links-too-many',
] as const;
export type GateSecurityCode = (typeof GATE_SECURITY_CODES)[number];

export const isGateSecurityCode = (value: unknown): value is GateSecurityCode =>
  (GATE_SECURITY_CODES as readonly unknown[]).includes(value);

/**
 * Why the console itself would not merge a pull request, apart from its readiness (#1556). Until the console's merge
 * ships every answer carries exactly `['off']`.
 */
export const GATE_MERGE_BLOCKERS = [
  'off',
  'no-permission',
  'hold',
  'in-flight',
  'paused',
  'on-github',
] as const;
export type GateMergeBlocker = (typeof GATE_MERGE_BLOCKERS)[number];

export const isGateMergeBlocker = (value: unknown): value is GateMergeBlocker =>
  (GATE_MERGE_BLOCKERS as readonly unknown[]).includes(value);

/**
 * `GET /api/v1/projects/:slug/prs/:number/gate` (#1103): the console's merge gate, with the same keys as the
 * plugin's `pr gate` JSON (snake_case on purpose, so the plugin's step prints either). `why` and `policy` are `null`
 * when the gate refused to judge (a policy it cannot read); such a gate never passes.
 */
export interface GateDto {
  readonly passed: boolean;
  readonly required: readonly GateVerdictRole[];
  readonly verdicts: Readonly<Partial<Record<GateVerdictRole, GateVerdictDto>>>;
  readonly missing: readonly string[];
  readonly why: Readonly<Record<GateVerdictRole, GateRequirementDto>> | null;
  readonly policy: GatePolicyDto | null;
  readonly ci: GateCiDto;
  readonly base: string;
  readonly head_sha: string;
  readonly security_reasons: readonly string[];
  /** Which tracker's judgement answered. */
  readonly source: GateJudge;
  /** Which gate is authoritative for this project; with `github` this answer is the shadow. */
  readonly gate_source: GateSource;
  /**
   * #1556, additive from here on. GitHub's mergeability of the head. On the console tracker a conflict does not make
   * `passed` false (#1567): that judgement is compared with `pr gate`'s, which judges none.
   */
  readonly mergeable: GateMergeable;
  readonly draft: boolean;
  /** When this judgement was made (ISO 8601); a page read may be up to 60 s old. */
  readonly judged_at: string;
  /** The base branch's commit `project.yml` was read at; `null` on the console tracker, which reads no policy there. */
  readonly base_sha: string | null;
  /** One code per `missing` entry, same order and length. */
  readonly missing_codes: readonly GateMissingCode[];
  /** One code per `security_reasons` entry, same order and length. */
  readonly security_codes: readonly GateSecurityCode[];
  readonly merge_blockers: readonly GateMergeBlocker[];
}

/** Owner decision D1 (a) on #446: the shadow window before a project's gate may become the console's. */
export const SHADOW_WINDOW_MIN_MERGED_PRS = 10;
export const SHADOW_WINDOW_MIN_DAYS = 7;

/**
 * One runner the project's placement admits for its review jobs (#1106), as the owner sees it: a self-hosted runner
 * with the review roles it holds no live key for, or the project's GitHub Actions dispatch, which makes a key per job
 * (owner decision D3 (a)) and is always ready.
 */
export interface GateReadinessRunnerDto {
  readonly kind: 'runner' | 'actions';
  /** The runner's id; `null` for Actions. */
  readonly id: string | null;
  /** The owner's own label for the runner; `null` for Actions. */
  readonly name: string | null;
  readonly missingRoles: readonly ReviewJobRole[];
}

export interface GateReadinessDto {
  /** Every admitted runner holds a live key for every review role, and there is at least one. */
  readonly ready: boolean;
  readonly runners: readonly GateReadinessRunnerDto[];
}

export interface GateShadowMismatchDto {
  readonly pr: number;
  readonly at: string;
  readonly keys: readonly string[];
}

/**
 * The shadow window's evidence (#1106): the `gate-shadow` notices the project's `orchestrate` steps posted. The window
 * starts at the first agreement after the latest mismatch; `mergedPrs` counts the pull requests compared inside it
 * that are merged now. Reported by the team's tooling, not re-judged by the console.
 */
export interface GateShadowWindowDto {
  readonly since: string | null;
  readonly mergedPrs: number;
  /** Whole days since `since`; 0 without a window. */
  readonly days: number;
  readonly lastMismatch: GateShadowMismatchDto | null;
  /** `mergedPrs` and `days` both reached the D1 minimums. */
  readonly met: boolean;
}

/** Owner decision 2026-12-27 (#1567): how many merges whose verdicts the owner read in full open the switch. */
export const MERGE_EVIDENCE_MIN_MERGES = 10;
/** A confirmation older than this no longer counts. */
export const MERGE_EVIDENCE_MAX_AGE_DAYS = 30;

/**
 * The other way to open the switch (#1567), for a project whose reviews are console jobs and leave nothing on GitHub
 * to compare with: a rehearsal on another project of the account, then merges whose verdicts the owner confirmed
 * reading. The two ways never add up.
 */
export interface GateMergeEvidenceDto {
  /** Where the owner recorded the rehearsal; no merge counts before it. */
  readonly rehearsal: { readonly projectSlug: string; readonly at: string } | null;
  readonly confirmedMerges: number;
  /** Among them, one that needed SECURITY. */
  readonly hasSecurityMerge: boolean;
  /** Among them, one that was sent back and passed later. */
  readonly hasSentBackMerge: boolean;
  readonly met: boolean;
}

/** `POST …/gate-rehearsals` (#1567, owner only): the project the rehearsal took place on. */
export interface GateRehearsalInput {
  readonly projectSlug: string;
}

export interface GateRehearsalDto {
  readonly projectSlug: string;
  readonly at: string;
}

export function checkGateRehearsalInput(body: unknown): InputCheck<GateRehearsalInput> {
  return checked(() => {
    const fields = record(body, ['projectSlug']);
    return { projectSlug: text('projectSlug', fields['projectSlug'], 64, 1) };
  });
}

/** `POST …/prs/:number/gate-confirmations` (#1567, owner only): "I have read these verdicts of this head". */
export interface GateConfirmationInput {
  readonly headSha: string;
  /** Every verdict that counts for the gate, one per required role. */
  readonly verdictIds: readonly string[];
}

export interface GateConfirmationDto {
  readonly number: number;
  readonly headSha: string;
  readonly at: string;
}

const HEAD_SHA = /^[0-9a-f]{40}$/;
const isHeadSha = (value: unknown): value is string => typeof value === 'string' && HEAD_SHA.test(value);
const isVerdictIds = (value: unknown): value is readonly string[] =>
  Array.isArray(value) &&
  value.length >= 1 &&
  value.length <= REVIEW_JOB_ROLES.length &&
  value.every(isUlid) &&
  new Set(value).size === value.length;

export function checkGateConfirmationInput(body: unknown): InputCheck<GateConfirmationInput> {
  return checked(() => {
    const fields = record(body, ['headSha', 'verdictIds']);
    return {
      headSha: oneOf('headSha', fields['headSha'], isHeadSha),
      verdictIds: oneOf('verdictIds', fields['verdictIds'], isVerdictIds),
    };
  });
}

/** `GET /api/v1/projects/:slug/gate-source` (#1106, owner only): the switch's value and what it waits for. */
export interface GateSourceStatusDto {
  readonly gateSource: GateSource;
  readonly readiness: GateReadinessDto;
  readonly shadow: GateShadowWindowDto;
  readonly evidence: GateMergeEvidenceDto;
}

/**
 * Why the switch to the console gate is held back (#1106 Q3 (a), enforced by `PUT …/gate-source` since #1137), in the
 * order the owner fixes them. `shadow-window` is lifted by the window or, on its own, by the confirmed merges (#1567).
 * The API's 409 `gate-source-held` names them in `blockers`; the console shows the same.
 */
export const GATE_SWITCH_BLOCKERS = ['no-runner', 'role-keys', 'shadow-window'] as const;
export type GateSwitchBlocker = (typeof GATE_SWITCH_BLOCKERS)[number];

export const isGateSwitchBlocker = (value: unknown): value is GateSwitchBlocker =>
  (GATE_SWITCH_BLOCKERS as readonly unknown[]).includes(value);

/** Empty when the switch to the console is open. Switching back to GitHub is never held. */
export function gateSwitchBlockersOf(
  status: Pick<GateSourceStatusDto, 'readiness' | 'shadow' | 'evidence'>,
): GateSwitchBlocker[] {
  const blockers: GateSwitchBlocker[] = [];
  if (status.readiness.runners.length === 0) {
    blockers.push('no-runner');
  } else if (!status.readiness.ready) {
    blockers.push('role-keys');
  }
  if (!status.shadow.met && !status.evidence.met) {
    blockers.push('shadow-window');
  }
  return blockers;
}
