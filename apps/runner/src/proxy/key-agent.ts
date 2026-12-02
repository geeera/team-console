import { randomBytes, sign } from 'node:crypto';
import {
  VERDICT_PAYLOAD_VERSION,
  canonicalVerdictPayload,
  isVerdict,
  isVerdictPayload,
  verdictPullRequestOf,
  type VerdictPayload,
} from '@shared/contracts';
import type { RegisteredEntry } from './job-registry';

/**
 * `/ops/sign-verdict` (#1104, Phase 2-C S3; architect note on #446 §2; ADR 0006 "Key agent and proxy"): a `review`
 * job asks its runner to sign its verdict. The job states only what it judged — `{jobToken, pr, head_sha, verdict,
 * body_sha256}` — and the runner fills in who is signing (`env`, `job_id`, `role`, `issued_at`, a 128-bit `nonce`,
 * `v`) from its own claim and clock, canonicalises with the shared `canonicalVerdictPayload` and signs with that
 * job's role key only. Before anything is signed the request is held to the claim (the local `verdict-binding`): the
 * job must be a `review` of the role its key is for, on the pull request and head the console bound it to. The key
 * never leaves this process; the answer is `{payload, signature, roleKeyId}`, which the job then submits to
 * `POST …/prs/:number/verdicts` itself, where the console judges it all again.
 */

export interface SignVerdictAnswer {
  /** The exact text that was signed: the job submits it unchanged. */
  readonly payload: string;
  /** base64url Ed25519 over the payload's UTF-8 bytes. */
  readonly signature: string;
  readonly roleKeyId: number;
}

/** The refusal slugs of `/ops/sign-verdict`, each the problem `type` the job reads and the notice's `reason`. */
export const SIGN_REFUSALS = [
  'verdict-invalid',
  'verdict-token',
  'verdict-kind',
  'verdict-role',
  'verdict-binding',
  'role-key-unavailable',
] as const;
export type SignRefusal = (typeof SIGN_REFUSALS)[number];
export const isSignRefusal = (reason: string): reason is SignRefusal =>
  (SIGN_REFUSALS as readonly string[]).includes(reason);

export type SignOutcome =
  | { readonly ok: true; readonly answer: SignVerdictAnswer; readonly role: string }
  | { readonly ok: false; readonly status: 401 | 403 | 409 | 422 | 503; readonly reason: SignRefusal };

export interface KeyAgentDeps {
  /** The runner's enrolment audience, `team-console:<environment>`. */
  readonly audience: string;
  readonly now: () => Date;
  /** 16 random bytes; specs pin it. */
  readonly nonce?: () => Buffer;
}

const REQUEST_KEYS = ['jobToken', 'pr', 'head_sha', 'verdict', 'body_sha256'] as const;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const GIT_SHA = /^[0-9a-f]{40}$/;

const refused = (status: 401 | 403 | 409 | 422 | 503, reason: SignRefusal): SignOutcome => ({
  ok: false,
  status,
  reason,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Judges and signs one request of the job that owns `entry` (the socket already matched the Bearer to it).
 * `tokenOwner` is the registry's answer for the body's `jobToken`: it must be this same job.
 */
export function signVerdict(
  entry: RegisteredEntry,
  tokenOwner: RegisteredEntry | null,
  input: unknown,
  deps: KeyAgentDeps,
): SignOutcome {
  if (
    !isRecord(input) ||
    Object.keys(input).length !== REQUEST_KEYS.length ||
    !REQUEST_KEYS.every((key) => Object.hasOwn(input, key))
  ) {
    return refused(422, 'verdict-invalid');
  }
  if (tokenOwner === null || tokenOwner.job.id !== entry.job.id) {
    return refused(401, 'verdict-token');
  }
  const { job, signing } = entry;
  const review = job.review;
  if (job.kind !== 'review' || review === null) {
    return refused(403, 'verdict-kind');
  }
  if (job.role !== review.role || (signing !== null && signing.key.role !== review.role)) {
    return refused(403, 'verdict-role');
  }
  const { pr, head_sha: headSha, verdict, body_sha256: bodySha256 } = input;
  const target = verdictPullRequestOf(pr);
  if (
    typeof pr !== 'string' ||
    target === null ||
    typeof headSha !== 'string' ||
    !GIT_SHA.test(headSha) ||
    !isVerdict(verdict) ||
    typeof bodySha256 !== 'string' ||
    !SHA256_HEX.test(bodySha256)
  ) {
    return refused(422, 'verdict-invalid');
  }
  if (
    target.number !== review.pr ||
    headSha !== review.head_sha ||
    (signing !== null && signing.repo !== null && signing.repo.toLowerCase() !== target.repo.toLowerCase())
  ) {
    return refused(409, 'verdict-binding');
  }
  if (signing === null) {
    return refused(503, 'role-key-unavailable');
  }
  const payload: VerdictPayload = {
    body_sha256: bodySha256,
    env: deps.audience,
    head_sha: headSha,
    issued_at: deps.now().toISOString(),
    job_id: job.id,
    nonce: (deps.nonce ?? (() => randomBytes(16)))().toString('base64url'),
    pr,
    role: review.role,
    v: VERDICT_PAYLOAD_VERSION,
    verdict,
  };
  if (!isVerdictPayload(payload)) {
    // Every member came from a guard above or the runner itself; this only holds if one of those drifts.
    return refused(422, 'verdict-invalid');
  }
  const text = canonicalVerdictPayload(payload);
  const signature = sign(null, Buffer.from(text, 'utf8'), signing.key.privateKey).toString('base64url');
  return { ok: true, role: review.role, answer: { payload: text, signature, roleKeyId: signing.key.id } };
}
