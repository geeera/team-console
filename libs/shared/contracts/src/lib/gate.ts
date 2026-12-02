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
