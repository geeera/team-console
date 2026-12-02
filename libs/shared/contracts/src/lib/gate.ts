import { isCount, isTimestamp } from './guards';
import { isReviewJobRole, type ReviewJobRole } from './job';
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

const SHADOW_KEY = /^[a-z_]{1,32}$/;

function isGateReadinessRunnerDto(value: unknown): value is GateReadinessRunnerDto {
  if (!isRecord(value) || !Array.isArray(value['missingRoles'])) {
    return false;
  }
  const { kind, id, name } = value;
  const named =
    kind === 'actions'
      ? id === null && name === null
      : kind === 'runner' && typeof id === 'string' && id.length > 0 && typeof name === 'string';
  return named && value['missingRoles'].every(isReviewJobRole);
}

function isGateShadowMismatchDto(value: unknown): value is GateShadowMismatchDto {
  return (
    isRecord(value) &&
    isCount(value['pr']) &&
    value['pr'] >= 1 &&
    isTimestamp(value['at']) &&
    Array.isArray(value['keys']) &&
    value['keys'].every((key) => typeof key === 'string' && SHADOW_KEY.test(key))
  );
}

function isGateShadowWindowDto(value: unknown): value is GateShadowWindowDto {
  return (
    isRecord(value) &&
    (value['since'] === null || isTimestamp(value['since'])) &&
    isCount(value['mergedPrs']) &&
    isCount(value['days']) &&
    (value['lastMismatch'] === null || isGateShadowMismatchDto(value['lastMismatch'])) &&
    typeof value['met'] === 'boolean'
  );
}

export function isGateSourceStatusDto(value: unknown): value is GateSourceStatusDto {
  if (!isRecord(value) || !isGateSource(value['gateSource'])) {
    return false;
  }
  const { readiness, shadow } = value;
  return (
    isRecord(readiness) &&
    typeof readiness['ready'] === 'boolean' &&
    Array.isArray(readiness['runners']) &&
    readiness['runners'].every(isGateReadinessRunnerDto) &&
    isGateShadowWindowDto(shadow)
  );
}

/** Why the switch to the console gate is held back, in the order the owner fixes them; empty when it is open. */
export type GateSwitchBlocker = 'no-runner' | 'role-keys' | 'shadow-window';

export function gateSwitchBlockersOf(status: GateSourceStatusDto): GateSwitchBlocker[] {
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

const GATE_ROLES: readonly GateVerdictRole[] = ['QA', 'REVIEW', 'SECURITY'];
const isGateRole = (value: unknown): value is GateVerdictRole =>
  (GATE_ROLES as readonly unknown[]).includes(value);
const GATE_CI_STATES: readonly GateCiDto['state'][] = ['pass', 'fail', 'pending', 'unknown'];

function isGateVerdictDto(value: unknown): value is GateVerdictDto {
  return (
    isRecord(value) &&
    (value['verdict'] === 'APPROVED' || value['verdict'] === 'CHANGES REQUESTED') &&
    typeof value['current'] === 'boolean' &&
    (value['at'] === null || typeof value['at'] === 'string')
  );
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * The fields the console renders; `policy` is passed through unchecked beyond being an object or `null`, since the
 * console shows none of it.
 */
export function isGateDto(value: unknown): value is GateDto {
  if (!isRecord(value)) {
    return false;
  }
  const { verdicts, why, ci } = value;
  return (
    typeof value['passed'] === 'boolean' &&
    Array.isArray(value['required']) &&
    value['required'].every(isGateRole) &&
    isRecord(verdicts) &&
    Object.entries(verdicts).every(([role, verdict]) => isGateRole(role) && isGateVerdictDto(verdict)) &&
    isStringList(value['missing']) &&
    (why === null ||
      (isRecord(why) &&
        GATE_ROLES.every((role) => {
          const requirement = why[role];
          return (
            isRecord(requirement) &&
            typeof requirement['required'] === 'boolean' &&
            typeof requirement['why'] === 'string'
          );
        }))) &&
    (value['policy'] === null || isRecord(value['policy'])) &&
    isRecord(ci) &&
    (GATE_CI_STATES as readonly unknown[]).includes(ci['state']) &&
    typeof value['base'] === 'string' &&
    typeof value['head_sha'] === 'string' &&
    isStringList(value['security_reasons']) &&
    value['source'] === 'console' &&
    isGateSource(value['gate_source'])
  );
}
