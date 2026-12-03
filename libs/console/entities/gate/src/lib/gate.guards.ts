import {
  SPRINT_CI_STATES,
  isGateSource,
  isReviewJobRole,
  isVerdictDto,
  type GateCiDto,
  type GateDto,
  type GateReadinessRunnerDto,
  type GateShadowMismatchDto,
  type GateShadowWindowDto,
  type GateSourceStatusDto,
  type GateVerdictDto,
  type GateVerdictRole,
  type PullRequestDto,
  type PullRequestStateDto,
  type VerdictListDto,
  type VerdictShadowDto,
} from '@shared/contracts';

/*
 * The console's guards of the gate reads (#1106). They live here, in the lazy chunks that read the gate, not in
 * `@shared/contracts`: every module of that barrel lands in the app's initial bundle.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));
const GIT_SHA = /^[0-9a-f]{40}$/;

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

const PULL_REQUEST_STATES: readonly PullRequestStateDto[] = ['open', 'closed', 'merged'];

/** The members the console reads of `GET …/prs/:number`; the URL is never taken from it (see `githubPullRequestUrlOf`). */
export function isPullRequestDto(value: unknown): value is PullRequestDto {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const pr = value as Record<string, unknown>;
  return (
    typeof pr['number'] === 'number' &&
    Number.isSafeInteger(pr['number']) &&
    pr['number'] >= 1 &&
    typeof pr['title'] === 'string' &&
    (PULL_REQUEST_STATES as readonly unknown[]).includes(pr['state']) &&
    typeof pr['draft'] === 'boolean' &&
    typeof pr['headRef'] === 'string' &&
    typeof pr['headSha'] === 'string' &&
    GIT_SHA.test(pr['headSha']) &&
    typeof pr['baseRef'] === 'string' &&
    (pr['author'] === null || typeof pr['author'] === 'string') &&
    typeof pr['url'] === 'string' &&
    (SPRINT_CI_STATES as readonly unknown[]).includes(pr['ci']) &&
    typeof pr['ciStale'] === 'boolean' &&
    typeof pr['updatedAt'] === 'string' &&
    typeof pr['syncedAt'] === 'string'
  );
}

function isVerdictShadowDto(value: unknown): value is VerdictShadowDto {
  return (
    isRecord(value) &&
    typeof value['agree'] === 'boolean' &&
    Array.isArray(value['keys']) &&
    value['keys'].every((key) => typeof key === 'string' && SHADOW_KEY.test(key)) &&
    isTimestamp(value['at'])
  );
}

export function isVerdictListDto(value: unknown): value is VerdictListDto {
  return (
    isRecord(value) &&
    isCount(value['number']) &&
    value['number'] >= 1 &&
    typeof value['headSha'] === 'string' &&
    GIT_SHA.test(value['headSha']) &&
    Array.isArray(value['verdicts']) &&
    value['verdicts'].every(isVerdictDto) &&
    (value['shadow'] === null || isVerdictShadowDto(value['shadow']))
  );
}

/** `owner/name` as GitHub spells a repository. */
const GITHUB_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const isDotSegment = (repo: string): boolean => repo.split('/').some((part) => part === '.' || part === '..');

/** A pull request's page on GitHub, built from the registry's repository and the number alone; `null` otherwise. */
export function githubPullRequestUrlOf(repo: string | null, number: number): string | null {
  return repo !== null &&
    GITHUB_REPO.test(repo) &&
    !isDotSegment(repo) &&
    Number.isSafeInteger(number) &&
    number >= 1
    ? `https://github.com/${repo}/pull/${String(number)}`
    : null;
}
