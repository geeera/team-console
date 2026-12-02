import { isUlid } from './account';
import { isCount, isString, isTimestamp } from './guards';
import { isReviewJobRole, type ReviewJobRole } from './job';
import { isRepoFullName } from './repo-name';
import { isRoleKeyId } from './runner';
import { InputError, checked, isRecord, record, type InputCheck } from './tracker/inputs';

/**
 * Review verdicts and role keys (#1102, Phase 2-C S1; ADR 0006 "Role keys and the gate"). A verdict is a row only a
 * console-enqueued `review` job of the right role, on the right pull request head, could have written: its runner
 * signs the canonical payload below with that job's role key, and the API re-canonicalises and verifies it. This file
 * is the one copy of the payload's shape and bytes, shared by the runner (signs) and the API (verifies).
 */

export const VERDICTS = ['approved', 'changes-requested'] as const;
export type Verdict = (typeof VERDICTS)[number];
export const isVerdict = (value: unknown): value is Verdict =>
  (VERDICTS as readonly unknown[]).includes(value);

/** The payload format; a later one is a new number, never a reinterpretation of this one. */
export const VERDICT_PAYLOAD_VERSION = 1;
/** UTF-8 bytes of a verdict's free text; migration `0055_verdicts` CHECKs the same bound. */
export const VERDICT_BODY_MAX_BYTES = 16_384;
/** A signed payload is a few hundred bytes; anything far past that is not one. */
export const VERDICT_PAYLOAD_MAX_LENGTH = 1024;
/** `issued_at` older than this is 409 `verdict-expired`: a signature is spent within minutes or not at all. */
export const VERDICT_MAX_AGE_SECONDS = 600;
/** `issued_at` further ahead than this is 409 `verdict-expired` too (clock skew, not a post-dated signature). */
export const VERDICT_MAX_SKEW_SECONDS = 60;

/**
 * The signed statement, exactly ADR 0006's members. Snake case because these are the bytes that are signed, read by
 * the plugin's Python as well; the runner fills `env`, `issued_at`, `job_id`, `nonce`, `role` and `v` itself.
 */
export interface VerdictPayload {
  /** Lowercase hex SHA-256 of the verdict's `body` as UTF-8. */
  readonly body_sha256: string;
  /** The runner's enrolment audience, `runnerAudienceOf(environment)`: a dev signature never counts on production. */
  readonly env: string;
  readonly head_sha: string;
  /** `Date.prototype.toISOString()` form, UTC with milliseconds. */
  readonly issued_at: string;
  readonly job_id: string;
  /** 128 random bits, base64url: the replay guard (`verdicts.nonce` is UNIQUE). */
  readonly nonce: string;
  /** `verdictPullRequestRefOf`: `github:<owner>/<name>#<number>`. */
  readonly pr: string;
  readonly role: ReviewJobRole;
  readonly v: typeof VERDICT_PAYLOAD_VERSION;
  readonly verdict: Verdict;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;
const GIT_SHA = /^[0-9a-f]{40}$/;
const NONCE = /^[A-Za-z0-9_-]{22}$/;
const AUDIENCE = /^team-console:[a-z][a-z0-9-]{0,31}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const PR_REF = /^github:([^#]+)#([1-9][0-9]{0,9})$/;
/** An Ed25519 signature is 64 bytes: 86 base64url characters without padding. */
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;

const PAYLOAD_KEYS = [
  'body_sha256',
  'env',
  'head_sha',
  'issued_at',
  'job_id',
  'nonce',
  'pr',
  'role',
  'v',
  'verdict',
] as const satisfies readonly (keyof VerdictPayload)[];

/** The `pr` member for a pull request of a GitHub repository (`owner/name` as the registry holds it). */
export function verdictPullRequestRefOf(repo: string, number: number): string {
  return `github:${repo}#${String(number)}`;
}

/** The repository and number a `pr` member names, or `null` when it is not one. */
export function verdictPullRequestOf(
  ref: unknown,
): { readonly repo: string; readonly number: number } | null {
  if (typeof ref !== 'string') {
    return null;
  }
  const match = PR_REF.exec(ref);
  const repo = match?.[1];
  const number = match?.[2];
  return repo !== undefined && number !== undefined && isRepoFullName(repo)
    ? { repo, number: Number(number) }
    : null;
}

export function isVerdictNonce(value: unknown): value is string {
  return typeof value === 'string' && NONCE.test(value);
}

export function isVerdictSignature(value: unknown): value is string {
  return typeof value === 'string' && SIGNATURE.test(value);
}

function isIssuedAt(value: unknown): value is string {
  return typeof value === 'string' && ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value));
}

/** Exactly the payload's members, each in its own shape; nothing else, nothing missing. */
export function isVerdictPayload(value: unknown): value is VerdictPayload {
  if (!isRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return (
    keys.length === PAYLOAD_KEYS.length &&
    PAYLOAD_KEYS.every((key) => Object.hasOwn(value, key)) &&
    typeof value['body_sha256'] === 'string' &&
    SHA256_HEX.test(value['body_sha256']) &&
    typeof value['env'] === 'string' &&
    AUDIENCE.test(value['env']) &&
    typeof value['head_sha'] === 'string' &&
    GIT_SHA.test(value['head_sha']) &&
    isIssuedAt(value['issued_at']) &&
    isUlid(value['job_id']) &&
    isVerdictNonce(value['nonce']) &&
    verdictPullRequestOf(value['pr']) !== null &&
    isReviewJobRole(value['role']) &&
    value['v'] === VERDICT_PAYLOAD_VERSION &&
    isVerdict(value['verdict'])
  );
}

/**
 * The bytes that are signed (as UTF-8): the members in code-point order of their names, no whitespace, `v` a number,
 * every other value a JSON string. Every value is bounded to ASCII by `isVerdictPayload`, so `JSON.stringify` of
 * each one is the only escaping there is and no two runtimes disagree on it.
 */
export function canonicalVerdictPayload(payload: VerdictPayload): string {
  return `{${PAYLOAD_KEYS.map((key) => `${JSON.stringify(key)}:${JSON.stringify(payload[key])}`).join(',')}}`;
}

/** The payload a signed text carries, or `null` when the text is not JSON or not a payload. */
export function verdictPayloadOf(text: string): VerdictPayload | null {
  if (text.length > VERDICT_PAYLOAD_MAX_LENGTH) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
  return isVerdictPayload(parsed) ? parsed : null;
}

/**
 * `POST /api/v1/projects/:slug/prs/:number/verdicts`. `payload`, `signature` and `roleKeyId` are the runner's answer
 * to `/ops/sign-verdict` as it gave them: the payload as the exact text it signed, so the API judges the signed bytes,
 * never a re-serialised copy; the key id so a key rotated or revoked while the review ran is named as such
 * (403 `verdict-key`), never mistaken for a bad signature.
 */
export interface SubmitVerdictInput {
  readonly payload: string;
  readonly signature: string;
  readonly roleKeyId: number;
  readonly body: string;
}

/** A submission that passed the shape checks (422 `verdict-invalid` otherwise), with its payload parsed. */
export interface CheckedVerdictSubmission extends SubmitVerdictInput {
  readonly parsed: VerdictPayload;
}

const UTF8 = new TextEncoder();

/**
 * The shape of a submission: the three members, a payload that parses to `VerdictPayload` (the `verdict` enum
 * included), a signature of Ed25519's length, a body within `VERDICT_BODY_MAX_BYTES`. Whether the payload is in
 * canonical form is the next check (`isCanonicalVerdictText`, 422 `verdict-not-canonical`), not this one.
 */
export function checkSubmitVerdictInput(body: unknown): InputCheck<CheckedVerdictSubmission> {
  return checked(() => {
    const fields = record(body, ['payload', 'signature', 'roleKeyId', 'body']);
    const payload = fields['payload'];
    if (typeof payload !== 'string') {
      throw new InputError('payload', 'payload must be the signed text');
    }
    const parsed = verdictPayloadOf(payload);
    if (parsed === null) {
      throw new InputError('payload', 'payload must be a verdict payload');
    }
    const signature = fields['signature'];
    if (!isVerdictSignature(signature)) {
      throw new InputError('signature', 'signature must be a base64url Ed25519 signature');
    }
    const roleKeyId = fields['roleKeyId'];
    if (!isRoleKeyId(roleKeyId)) {
      throw new InputError('roleKeyId', 'roleKeyId must be the id of the role key that signed');
    }
    const text = fields['body'];
    if (typeof text !== 'string' || UTF8.encode(text).byteLength > VERDICT_BODY_MAX_BYTES) {
      throw new InputError(
        'body',
        `body must be a string of at most ${String(VERDICT_BODY_MAX_BYTES)} bytes`,
      );
    }
    return { payload, signature, roleKeyId, body: text, parsed };
  });
}

/** Whether the sent text is byte for byte the canonical form of what it parses to. */
export function isCanonicalVerdictText(text: string, parsed: VerdictPayload): boolean {
  return canonicalVerdictPayload(parsed) === text;
}

/** One recorded verdict (`verdicts` row) as the API answers it. Ids and enums, the body as plain text. */
export interface VerdictDto {
  readonly id: string;
  readonly number: number;
  readonly headSha: string;
  readonly role: ReviewJobRole;
  readonly verdict: Verdict;
  /** Plain text the reviewer wrote: render by interpolation only, never parse a verdict out of it. */
  readonly body: string;
  readonly bodySha256: string;
  readonly jobId: string;
  readonly runnerId: string;
  readonly roleKeyId: number;
  readonly issuedAt: string;
  readonly createdAt: string;
}

export function isVerdictDto(value: unknown): value is VerdictDto {
  return (
    isRecord(value) &&
    isUlid(value['id']) &&
    isCount(value['number']) &&
    value['number'] >= 1 &&
    typeof value['headSha'] === 'string' &&
    GIT_SHA.test(value['headSha']) &&
    isReviewJobRole(value['role']) &&
    isVerdict(value['verdict']) &&
    isString(value['body']) &&
    typeof value['bodySha256'] === 'string' &&
    SHA256_HEX.test(value['bodySha256']) &&
    isUlid(value['jobId']) &&
    isString(value['runnerId']) &&
    isRoleKeyId(value['roleKeyId']) &&
    isTimestamp(value['issuedAt']) &&
    isTimestamp(value['createdAt'])
  );
}

/**
 * `GET /api/v1/projects/:slug/prs/:number/verdicts` (#1106): every verdict on the pull request, newest first, for the
 * account's people only (no job reads another reviewer's text). `headSha` is the pull request's head now, so a row
 * names whether it was given on it.
 */
export interface VerdictListDto {
  readonly number: number;
  readonly headSha: string;
  readonly verdicts: readonly VerdictDto[];
  /** The newest shadow compare of this pull request an `orchestrate` step reported; `null` when none did. */
  readonly shadow: VerdictShadowDto | null;
}

/** One `gate-shadow` compare (#1105): whether the GitHub-era gate and the console's agreed, and on which keys not. */
export interface VerdictShadowDto {
  readonly agree: boolean;
  readonly keys: readonly string[];
  readonly at: string;
}

const SHADOW_KEY_NAME = /^[a-z_]{1,32}$/;

function isVerdictShadowDto(value: unknown): value is VerdictShadowDto {
  return (
    isRecord(value) &&
    typeof value['agree'] === 'boolean' &&
    Array.isArray(value['keys']) &&
    value['keys'].every((key) => typeof key === 'string' && SHADOW_KEY_NAME.test(key)) &&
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

/** The problem slugs of `POST …/prs/:number/verdicts`, in the order the route judges them (#1102). */
export const VERDICT_PROBLEM_TYPES = [
  'verdict-role',
  'tracker-not-cut-over',
  'pull-request-not-found',
  'pull-request-not-open',
  'pull-request-fork',
  'verdict-invalid',
  'verdict-not-canonical',
  'body-secret',
  'verdict-body',
  'verdict-binding',
  'verdict-lineage',
  'verdict-env',
  'verdict-expired',
  'verdict-key',
  'verdict-signature',
  'verdict-replay',
  'verdict-stale-head',
] as const;
export type VerdictProblemType = (typeof VERDICT_PROBLEM_TYPES)[number];
