import {
  PULL_REQUEST_SUMMARY_MAX_CODE_POINTS,
  SPRINT_CI_STATES,
  isGateJudge,
  isGateMergeable,
  isGateMergeBlocker,
  isGateMissingCode,
  isGateSecurityCode,
  isGateSource,
  isReviewJobRole,
  isListedVerdictDto,
  type GateCiDto,
  type GateDto,
  type GateMergeEvidenceDto,
  type GateReadinessRunnerDto,
  type GateShadowMismatchDto,
  type GateShadowWindowDto,
  type GateSourceStatusDto,
  type GateVerdictDto,
  type GateVerdictRole,
  type PullRequestDto,
  type PullRequestStateDto,
  type PullRequestSummaryDto,
  type VerdictListDto,
  type VerdictShadowDto,
} from '@shared/contracts';

import type { GateAnswer, KnownCode } from './gate.model';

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

function isGateMergeEvidenceDto(value: unknown): value is GateMergeEvidenceDto {
  if (!isRecord(value)) {
    return false;
  }
  const { rehearsal } = value;
  return (
    (rehearsal === null ||
      (isRecord(rehearsal) &&
        typeof rehearsal['projectSlug'] === 'string' &&
        isTimestamp(rehearsal['at']))) &&
    isCount(value['confirmedMerges']) &&
    typeof value['hasSecurityMerge'] === 'boolean' &&
    typeof value['hasSentBackMerge'] === 'boolean' &&
    typeof value['met'] === 'boolean'
  );
}

export function isGateSourceStatusDto(value: unknown): value is GateSourceStatusDto {
  if (!isRecord(value) || !isGateSource(value['gateSource'])) {
    return false;
  }
  const { readiness, shadow, evidence } = value;
  return (
    isRecord(readiness) &&
    typeof readiness['ready'] === 'boolean' &&
    Array.isArray(readiness['runners']) &&
    readiness['runners'].every(isGateReadinessRunnerDto) &&
    isGateShadowWindowDto(shadow) &&
    isGateMergeEvidenceDto(evidence)
  );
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
 * The gate's answer as it arrives (#1556): its machine codes are any strings here, so a code a newer API added is let
 * through and read as `unknown` by `gateAnswerOf`, instead of failing the whole read.
 */
export type GateWireDto = Omit<
  GateDto,
  'missing_codes' | 'security_codes' | 'merge_blockers' | 'source' | 'mergeable'
> & {
  readonly source: string;
  readonly mergeable: string;
  readonly missing_codes: readonly string[];
  readonly security_codes: readonly string[];
  readonly merge_blockers: readonly string[];
};

/** A short machine word; a value a newer API added is read by `gateAnswerOf`, never shown. */
const isWord = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z][a-z-]{0,31}$/.test(value);

/** One code per entry, in the same order: a list of another length cannot be matched to its reasons. */
const isCodeListFor = (codes: unknown, entries: readonly string[]): codes is readonly string[] =>
  isStringList(codes) && codes.length === entries.length;

/**
 * The fields the console renders; `policy` is passed through unchecked beyond being an object or `null`, since the
 * console shows none of it. The #1556 fields are required: an answer without them (an older API) is a failed read,
 * never one the readiness card could take for ready.
 */
export function isGateDto(value: unknown): value is GateWireDto {
  if (!isRecord(value)) {
    return false;
  }
  const { verdicts, why, ci, missing } = value;
  return (
    typeof value['passed'] === 'boolean' &&
    Array.isArray(value['required']) &&
    value['required'].every(isGateRole) &&
    isRecord(verdicts) &&
    Object.entries(verdicts).every(([role, verdict]) => isGateRole(role) && isGateVerdictDto(verdict)) &&
    isStringList(missing) &&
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
    isWord(value['source']) &&
    isGateSource(value['gate_source']) &&
    isWord(value['mergeable']) &&
    typeof value['draft'] === 'boolean' &&
    isTimestamp(value['judged_at']) &&
    (value['base_sha'] === null ||
      (typeof value['base_sha'] === 'string' && GIT_SHA.test(value['base_sha']))) &&
    isCodeListFor(value['missing_codes'], missing) &&
    isCodeListFor(value['security_codes'], value['security_reasons']) &&
    isStringList(value['merge_blockers'])
  );
}

const knownOr =
  <T extends string>(isKnown: (value: unknown) => value is T) =>
  (code: string): KnownCode<T> =>
    isKnown(code) ? code : 'unknown';

/** The checked answer with every code this console does not know turned into `unknown`. */
export function gateAnswerOf(wire: GateWireDto): GateAnswer {
  return {
    ...wire,
    source: isGateJudge(wire.source) ? wire.source : 'unknown',
    mergeable: isGateMergeable(wire.mergeable) ? wire.mergeable : 'unrecognized',
    missing_codes: wire.missing_codes.map(knownOr(isGateMissingCode)),
    security_codes: wire.security_codes.map(knownOr(isGateSecurityCode)),
    merge_blockers: wire.merge_blockers.map(knownOr(isGateMergeBlocker)),
  };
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

/** #1556 slice 2: the author's text for the owner; longer than the contract's limit is not this API's answer. */
export function isPullRequestSummaryDto(value: unknown): value is PullRequestSummaryDto {
  if (!isRecord(value)) {
    return false;
  }
  const { number, text, truncated } = value;
  return (
    typeof number === 'number' &&
    Number.isSafeInteger(number) &&
    number >= 1 &&
    typeof truncated === 'boolean' &&
    (text === null ||
      (typeof text === 'string' &&
        text.length > 0 &&
        // Code units bound code points from above; the exact count only when that bound is passed.
        (text.length <= PULL_REQUEST_SUMMARY_MAX_CODE_POINTS ||
          Array.from(text).length <= PULL_REQUEST_SUMMARY_MAX_CODE_POINTS)))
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
    value['verdicts'].every(isListedVerdictDto) &&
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
