import { Hono } from 'hono';
import {
  VERDICT_MAX_AGE_SECONDS,
  VERDICT_MAX_SKEW_SECONDS,
  checkSubmitVerdictInput,
  isCanonicalVerdictText,
  isReviewTargetDto,
  runnerAudienceOf,
  verdictPullRequestRefOf,
  type SubmitVerdictInput,
  type VerdictProblemType,
} from '@shared/contracts';
import {
  bytesOfBase64url,
  newUlid,
  problem,
  sha256Hex,
  type WorkerContext,
  type WorkerHonoEnv,
} from '@worker/core';
import {
  JOB_LINEAGE_MAX_DEPTH,
  JobsRepo,
  RoleKeysRepo,
  VerdictsRepo,
  type NewVerdict,
  type VerdictRecord,
} from '@worker/db';
import {
  policyActorOfContext,
  trackerAccess,
  trackerProjectOfContext,
} from '../auth/tracker-access.middleware';
import type { ApiEnv } from '../env';
import { jsonBody } from '../json-body';
import { trackerProjectOf } from '../projects/lookup';
import { bodySecretRefusal } from '../tracker/body-secret';
import { invalid, trackerWriteRefusal } from '../tracker/context';
import { writeLimit } from '../tracker/http';
import { jobAuditOf } from './jobs';
import { verdictDtoOf } from './pr-gate';
import { pullRequestNumberOf } from './pull-requests';

type Context = WorkerContext<ApiEnv>;

/** A submission is a payload (≤ 1 KB), a signature, a key id and a body of at most 16 KB: 24 KB bounds it in any script. */
const VERDICT_WRITE_MAX_BYTES = 24 * 1024;

/** Only the kind that never pushes may stand above a review job until 3b records pushes (note on #446, §3 check 5). */
const NON_PUSHING_ANCESTOR_KINDS: ReadonlySet<string> = new Set(['orchestrate']);

function refused(
  c: Context,
  type: Exclude<
    VerdictProblemType,
    'body-secret' | 'tracker-not-cut-over' | 'verdict-role' | 'verdict-invalid'
  >,
  status: 403 | 404 | 409 | 422,
  detail: string,
): Response {
  // The slug and the status only: never the payload, the signature, the body or the token (the log sentinel spec).
  c.get('logger').warn('verdict refused', { type, status });
  return problem(c, {
    type,
    title:
      status === 404
        ? 'Not found'
        : status === 422
          ? 'Invalid request'
          : status === 403
            ? 'Forbidden'
            : 'Conflict',
    status,
    detail,
  });
}

/** The answer to a job that gave its verdict before: the row for the same submission, a refusal for another one. */
function answerGiven(c: Context, given: VerdictRecord, submission: SubmitVerdictInput): Response {
  if (
    given.payload !== submission.payload ||
    given.signature !== submission.signature ||
    given.roleKeyId !== submission.roleKeyId
  ) {
    return refused(
      c,
      'verdict-given',
      409,
      'The review job gave its verdict already; a new review gives a new one',
    );
  }
  c.get('logger').info('verdict sent again', { pr: given.prNumber, role: given.role });
  c.header('Cache-Control', 'no-store');
  return c.json(verdictDtoOf(given));
}

async function isSignedBy(
  key: { readonly kty: 'OKP'; readonly crv: 'Ed25519'; readonly x: string },
  signature: string,
  text: string,
): Promise<boolean> {
  const verifier = await crypto.subtle.importKey(
    'jwk',
    { kty: key.kty, crv: key.crv, x: key.x },
    { name: 'Ed25519' },
    false,
    ['verify'],
  );
  const bytes = bytesOfBase64url(signature);
  return bytes !== null && crypto.subtle.verify('Ed25519', verifier, bytes, new TextEncoder().encode(text));
}

/**
 * `POST /api/v1/projects/:slug/prs/:number/verdicts` (#1102, Phase 2-C S1; ADR 0006 "Role keys and the gate"): a
 * `review` job records its signed verdict on the pull request's head. The checks run in the order the architect note
 * on #446 fixes (§3), each with its own slug, and nothing is written on any refusal:
 *
 * 1. 403 `verdict-role` — the route matrix admits `qa|reviewer|security` jobs only, before the body is read.
 * 2. 409 `tracker-not-cut-over`; 404 `pull-request-not-found`; 409 `pull-request-not-open`; 409 `pull-request-fork`.
 * 3. 422 `verdict-invalid` → `verdict-not-canonical` → `body-secret` → `verdict-body`.
 * 4. 409 `verdict-binding` — the token's own running `review` job, its runner, its payload's pr/head/role.
 *    Then the job's stored verdict, if it gave one: the same signed text again (a lost answer) is answered with the
 *    row, 200, before the age and the key are judged; anything else is 409 `verdict-given`.
 * 5. 403 `verdict-lineage` — no ancestor that may have pushed to the head (kind-based until 3b).
 * 6. 403 `verdict-env`; 409 `verdict-expired`.
 * 7. 403 `verdict-key` — the named key is the token runner's live key for the role.
 * 8. 403 `verdict-signature`.
 * 9. 409 `verdict-given`, 409 `verdict-replay`, 409 `verdict-stale-head` (the head or the base moved) — judged inside
 *    the INSERT's batch.
 *
 * A recorded verdict wakes no job: the review job's `finish` wakes the orchestrator (#1039).
 */
export function createVerdictRoutes(now: () => number = () => Date.now()): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>().post(
    '/:slug/prs/:number/verdicts',
    trackerAccess('POST /api/v1/projects/:slug/prs/:number/verdicts'),
    writeLimit(VERDICT_WRITE_MAX_BYTES),
    async (c) => recordVerdict(c, now),
  );
}

async function recordVerdict(c: Context, now: () => number): Promise<Response> {
  const actor = policyActorOfContext(c);
  const identity = c.get('identity');
  if (actor.kind !== 'job' || identity.kind !== 'job') {
    // The matrix row admits verdict-role jobs only; anything else reaching here is a bug, never an open door.
    throw new Error('a verdict reached the handler without a job actor');
  }
  const number = pullRequestNumberOf(c);
  if (number instanceof Response) {
    return number;
  }
  const project = trackerProjectOfContext(c);

  // 2. The project and the pull request.
  const notCutOver = trackerWriteRefusal(c, trackerProjectOf(project), {
    detail: 'Verdicts are recorded once the project has moved to the console',
  });
  if (notCutOver !== null) {
    return notCutOver;
  }
  const verdicts = new VerdictsRepo(c.env.DB);
  const target = await verdicts.targetOf(project.slug, number);
  if (target === null) {
    return refused(c, 'pull-request-not-found', 404, 'The console holds no such pull request');
  }
  if (target.state !== 'open') {
    return refused(c, 'pull-request-not-open', 409, 'Verdicts are recorded on an open pull request only');
  }
  if (target.headFork === true) {
    return refused(c, 'pull-request-fork', 409, 'A head from a fork is never reviewed by the team');
  }

  // 3. The submission's shape, its canonical form, the body.
  const input = checkSubmitVerdictInput(await jsonBody(c));
  if (!input.ok) {
    return invalid(c, 'verdict-invalid', input.field, input.detail);
  }
  const submission = input.value;
  const signed = submission.parsed;
  if (!isCanonicalVerdictText(submission.payload, signed)) {
    return refused(c, 'verdict-not-canonical', 422, 'payload must be the canonical text the runner signed');
  }
  const secret = bodySecretRefusal(c, actor, { body: submission.body });
  if (secret !== null) {
    return secret;
  }
  if ((await sha256Hex(submission.body)) !== signed.body_sha256) {
    return refused(c, 'verdict-body', 422, 'body is not the text whose SHA-256 was signed');
  }

  // 4. The binding to the token's own review job.
  const job = await new JobsRepo(c.env.DB).findInProject(project.slug, identity.jobId);
  const review = job?.payload ?? null;
  // The base is the console's own word in the payload, never the job's or the runner's (`JobDto.review` omits it).
  const baseRef = review?.['base_ref'];
  const reviewTarget =
    review === null ? null : { pr: review['pr'], head_sha: review['head_sha'], role: review['role'] };
  if (
    job === null ||
    identity.source !== 'token' ||
    identity.runnerId === undefined ||
    identity.tokenHash === undefined ||
    job.kind !== 'review' ||
    job.state !== 'running' ||
    job.runnerId !== identity.runnerId ||
    !isReviewTargetDto(reviewTarget) ||
    typeof baseRef !== 'string' ||
    reviewTarget.pr !== number ||
    reviewTarget.head_sha !== signed.head_sha ||
    reviewTarget.role !== signed.role ||
    signed.role !== actor.role ||
    signed.job_id !== job.id ||
    signed.pr !== verdictPullRequestRefOf(project.repo, number)
  ) {
    return refused(
      c,
      'verdict-binding',
      409,
      'A verdict is recorded by the running review job it names, for the pull request, head and role it was given',
    );
  }

  const given = await verdicts.findByJob(job.id);
  if (given !== null) {
    return answerGiven(c, given, submission);
  }

  // 5. The lineage: nothing above the review may have pushed to the head.
  const ancestors = await verdicts.ancestorsOf(project.slug, job.id);
  if (
    ancestors.length > JOB_LINEAGE_MAX_DEPTH ||
    ancestors.some((ancestor) => !NON_PUSHING_ANCESTOR_KINDS.has(ancestor.kind))
  ) {
    return refused(
      c,
      'verdict-lineage',
      403,
      'A review requested under a job that may have pushed to the head cannot record a verdict',
    );
  }

  // 6. The environment and the age.
  if (signed.env !== runnerAudienceOf(c.env.ENVIRONMENT)) {
    return refused(c, 'verdict-env', 403, 'The verdict was signed for another environment');
  }
  const at = now();
  const issuedAt = Date.parse(signed.issued_at);
  if (issuedAt < at - VERDICT_MAX_AGE_SECONDS * 1000 || issuedAt > at + VERDICT_MAX_SKEW_SECONDS * 1000) {
    return refused(c, 'verdict-expired', 409, 'The signature is too old or dated in the future; sign again');
  }

  // 7. The key, 8. the signature.
  const key = await new RoleKeysRepo(c.env.DB).findOfRunner(identity.runnerId, submission.roleKeyId);
  if (key === null || key.role !== signed.role || key.revokedAt !== null) {
    return refused(c, 'verdict-key', 403, 'The key is not the runner’s live key for this role');
  }
  if (!(await isSignedBy(key.publicKeyJwk, submission.signature, submission.payload))) {
    return refused(c, 'verdict-signature', 403, 'The signature does not verify');
  }

  // 9. The write: replay, the head, the job and the key judged again inside the batch.
  const createdAt = new Date(at).toISOString();
  const verdict: NewVerdict = {
    id: newUlid(at),
    accountId: project.account_id,
    projectSlug: project.slug,
    pullRequestId: target.id,
    prNumber: number,
    headSha: signed.head_sha,
    baseRef,
    role: signed.role,
    verdict: signed.verdict,
    body: submission.body,
    bodySha256: signed.body_sha256,
    jobId: job.id,
    runnerId: identity.runnerId,
    roleKeyId: key.id,
    payload: submission.payload,
    signature: submission.signature,
    nonce: signed.nonce,
    env: signed.env,
    issuedAt: signed.issued_at,
    createdAt,
  };
  const outcome = await verdicts.record(
    verdict,
    identity.tokenHash,
    // Ids and enums only (CLAUDE.md): never the body, the payload or the signature.
    jobAuditOf(c, project.account_id, createdAt, 'verdict.recorded', verdict.id, {
      slug: project.slug,
      pr: number,
      role: verdict.role,
      verdict: verdict.verdict,
      job: job.id,
      runner: verdict.runnerId,
      roleKeyId: key.id,
    }),
  );
  switch (outcome) {
    case 'given':
    case 'replay': {
      // A concurrent submission of this job won between the read above and the write; which of the two guards spoke
      // first says nothing, so the job's row decides. Without one, the nonce is another job's.
      const winner = await verdicts.findByJob(job.id);
      return winner === null
        ? refused(
            c,
            'verdict-replay',
            409,
            'This signature was recorded before; sign again for a new verdict',
          )
        : answerGiven(c, winner, submission);
    }
    case 'stale':
      return refused(
        c,
        'verdict-stale-head',
        409,
        'The pull request moved past the reviewed head or base; review it again',
      );
    case 'key':
      return refused(c, 'verdict-key', 403, 'The key was rotated or revoked while the verdict was recorded');
    case 'binding':
      return refused(
        c,
        'verdict-binding',
        409,
        'The review job stopped running before the verdict was recorded',
      );
    case 'recorded':
      break;
  }
  c.get('logger').info('verdict recorded', { slug: project.slug, pr: number, role: verdict.role });
  c.header('Cache-Control', 'no-store');
  return c.json(verdictDtoOf(verdict), 201);
}
