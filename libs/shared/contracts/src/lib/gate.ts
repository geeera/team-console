import type { ReviewJobRole } from './job';
import { checked, isRecord, oneOf, record, type InputCheck } from './tracker/inputs';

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
  /** Given on the pull request's current head. */
  readonly current: boolean;
  readonly at: string | null;
}

export interface GateRequirementDto {
  readonly required: boolean;
  readonly why: string;
}

/** The policy as the gate applied it: the console's `gates` of one team-config revision. */
export interface GatePolicyDto {
  readonly configured: true;
  readonly source: string;
  readonly revision: number;
  readonly qa: string;
  readonly reviewer: string;
  readonly code_paths: readonly string[];
  readonly max_rework_rounds: number;
}

/** `pass` lets the verdicts decide; anything else (`fail`, `pending`, `unknown`) blocks. */
export interface GateCiDto {
  readonly state: 'pass' | 'fail' | 'pending' | 'unknown';
}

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
  readonly source: 'console';
  /** Which gate is authoritative for this project; with `github` this answer is the shadow. */
  readonly gate_source: GateSource;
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

/** `GET /api/v1/projects/:slug/gate-source` (#1106, owner only): the switch's value and what it waits for. */
export interface GateSourceStatusDto {
  readonly gateSource: GateSource;
  readonly readiness: GateReadinessDto;
  readonly shadow: GateShadowWindowDto;
}

/**
 * Why the switch to the console gate is held back (#1106 Q3 (a), enforced by `PUT …/gate-source` since #1137), in the
 * order the owner fixes them. The API's 409 `gate-source-held` names them in `blockers`; the console shows the same.
 */
export const GATE_SWITCH_BLOCKERS = ['no-runner', 'role-keys', 'shadow-window'] as const;
export type GateSwitchBlocker = (typeof GATE_SWITCH_BLOCKERS)[number];

export const isGateSwitchBlocker = (value: unknown): value is GateSwitchBlocker =>
  (GATE_SWITCH_BLOCKERS as readonly unknown[]).includes(value);

/** Empty when the switch to the console is open. Switching back to GitHub is never held. */
export function gateSwitchBlockersOf(
  status: Pick<GateSourceStatusDto, 'readiness' | 'shadow'>,
): GateSwitchBlocker[] {
  const blockers: GateSwitchBlocker[] = [];
  if (status.readiness.runners.length === 0) {
    blockers.push('no-runner');
  } else if (!status.readiness.ready) {
    blockers.push('role-keys');
  }
  if (!status.shadow.met) {
    blockers.push('shadow-window');
  }
  return blockers;
}
