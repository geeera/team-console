import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  canonicalVerdictPayload,
  runnerAudienceOf,
  verdictPullRequestRefOf,
  type ClaimResponse,
  type Ed25519PublicJwk,
  type ReviewJobRole,
  type ReviewRequestDto,
  type RoleKeyDto,
  type Verdict,
  type VerdictPayload,
} from '@shared/contracts';
import { sha256Hex } from '@worker/core';
import type { ApiEnv } from '../env';
import { enrolRunner, seedClaimedJob, sendAsJob, sendAsRunner, type TestRunner } from './runner-kit';
import { seedPullRequest, seedTrackerProject, type SeededProject } from './tracker-kit';

/**
 * Test-only kit for #1102's verdicts: the whole path a real review takes — a console run's `orchestrate` step (the
 * parent), its review request, the review job claimed and started by a second runner, that runner's role key
 * registered through `POST /runner/keys`, and a payload signed with it exactly as the runner's `sign-verdict` will.
 * The role key's private half lives in the test's memory only.
 */

export const VERDICT_PR = 5;
export const VERDICT_HEAD = 'b'.repeat(40);

export interface RoleKeyPair {
  readonly privateKey: CryptoKey;
  readonly publicKeyJwk: Ed25519PublicJwk;
}

export async function generateRoleKey(): Promise<RoleKeyPair> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  if (typeof jwk.x !== 'string') {
    throw new Error('the generated role key has no x');
  }
  return { privateKey: pair.privateKey, publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: jwk.x } };
}

function base64urlOf(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function newNonce(): string {
  return base64urlOf(crypto.getRandomValues(new Uint8Array(16)));
}

export async function signText(privateKey: CryptoKey, text: string): Promise<string> {
  return base64urlOf(
    new Uint8Array(await crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(text))),
  );
}

/** `POST /runner/keys` as the runner sends it; the answer is the registered key. */
export async function registerRoleKey(
  runner: Pick<TestRunner, 'id' | 'privateKey'>,
  role: ReviewJobRole,
  key: RoleKeyPair,
  rotate = false,
): Promise<RoleKeyDto> {
  const response = await sendAsRunner(runner, 'POST', '/api/v1/runner/keys', {
    role,
    publicKeyJwk: key.publicKeyJwk,
    ...(rotate ? { rotate } : {}),
  });
  if (response.status !== 201) {
    throw new Error(`registering a role key answered ${String(response.status)}: ${await response.text()}`);
  }
  return (await response.json()) as RoleKeyDto;
}

async function requestReview(
  slug: string,
  parent: { readonly runner: TestRunner; readonly jobToken: string },
  role: ReviewJobRole,
): Promise<string> {
  const requested = await sendAsJob(
    parent.runner,
    parent.jobToken,
    'POST',
    `/api/v1/projects/${slug}/prs/${String(VERDICT_PR)}/reviews`,
    { roles: [role] },
  );
  if (requested.status !== 201) {
    throw new Error(`requesting a review answered ${String(requested.status)}: ${await requested.text()}`);
  }
  return ((await requested.json()) as ReviewRequestDto).jobs[0]?.id ?? '';
}

let seededJobs = 0;

/**
 * A review whose parent is a developer `task` (a job that pushes) under the run's step. No route mints that lineage —
 * the reviews route takes an orchestrator parent only — so it is written as rows, the shape a future route or a bug
 * would leave; the verdict route must refuse it all the same.
 */
async function seedReviewUnderTask(slug: string, stepId: string, role: ReviewJobRole): Promise<string> {
  seededJobs += 1;
  const tail = String(seededJobs).padStart(6, '0');
  const taskId = `01M6YSNJ0000000000VT${tail}`;
  const reviewId = `01M6YSNJ0000000000VR${tail}`;
  const at = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, parent_job_id, payload,
         created_at, finished_at)
       VALUES (?1, ?2, ?3, 'task', 'dev', ?4, 'finished', ?5, '{"items":[1]}', ?6, ?6)`,
    ).bind(taskId, OWNER_ACCOUNT_ID, slug, `job:${stepId}`, stepId, at),
    env.DB.prepare(
      `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, parent_job_id, payload, created_at)
       VALUES (?1, ?2, ?3, 'review', ?4, ?5, ?6, ?7, ?8)`,
    ).bind(
      reviewId,
      OWNER_ACCOUNT_ID,
      slug,
      role,
      `job:${taskId}`,
      taskId,
      JSON.stringify({ pr: VERDICT_PR, head_sha: VERDICT_HEAD, role }),
      at,
    ),
  ]);
  return reviewId;
}

export interface ReviewWorld {
  readonly project: SeededProject;
  readonly repo: string;
  readonly role: ReviewJobRole;
  readonly parent: { readonly jobId: string; readonly runner: TestRunner; readonly jobToken: string };
  readonly reviewJobId: string;
  readonly reviewer: TestRunner;
  readonly reviewToken: string;
  readonly key: RoleKeyPair;
  readonly roleKey: RoleKeyDto;
  readonly path: string;
}

/**
 * A cut-over project with pull request 5 open on `VERDICT_HEAD`, a running `review` job of `role` whose parent is a
 * claimed `parentKind` job (an `orchestrate` step unless a case wants another lineage), and the reviewer's role key.
 */
export async function seedReviewWorld(
  options: { readonly role?: ReviewJobRole; readonly parentKind?: string; readonly start?: boolean } = {},
): Promise<ReviewWorld> {
  const role = options.role ?? 'reviewer';
  const project = await seedTrackerProject();
  await seedPullRequest(project.slug, VERDICT_PR, { headSha: VERDICT_HEAD });
  const parentKind = options.parentKind ?? 'orchestrate';
  const parent = await seedClaimedJob(project.slug, parentKind === 'task' ? 'orchestrate' : parentKind);
  const reviewJobId =
    parentKind === 'task'
      ? await seedReviewUnderTask(project.slug, parent.jobId, role)
      : await requestReview(project.slug, parent, role);
  const reviewer = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
  const claimed = await sendAsRunner(reviewer, 'POST', '/api/v1/runner/jobs/claim', {});
  if (claimed.status !== 200) {
    throw new Error(`claiming the review answered ${String(claimed.status)}`);
  }
  const claim = (await claimed.json()) as ClaimResponse;
  if (claim.job.id !== reviewJobId) {
    throw new Error('the claim took another job than the review');
  }
  if (options.start !== false) {
    const started = await sendAsRunner(reviewer, 'POST', `/api/v1/runner/jobs/${reviewJobId}/events`, {
      events: [{ level: 'info', kind: 'started', payload: {} }],
    });
    if (started.status !== 201) {
      throw new Error(`starting the review answered ${String(started.status)}`);
    }
  }
  const key = await generateRoleKey();
  const roleKey = await registerRoleKey(reviewer, role, key);
  const row = await env.DB.prepare(`SELECT repo FROM projects WHERE slug = ?1`)
    .bind(project.slug)
    .first<{ repo: string }>();
  return {
    project,
    repo: row?.repo ?? '',
    role,
    parent,
    reviewJobId,
    reviewer,
    reviewToken: claim.jobToken,
    key,
    roleKey,
    path: `/api/v1/projects/${project.slug}/prs/${String(VERDICT_PR)}/verdicts`,
  };
}

export interface Submission {
  readonly payload: string;
  readonly signature: string;
  readonly roleKeyId: number;
  readonly body: string;
}

/** A submission as the job will send it: the payload the runner filled and signed, the body whose hash it carries. */
export async function signedSubmission(
  world: ReviewWorld,
  options: {
    readonly body?: string;
    readonly verdict?: Verdict;
    readonly payload?: Partial<VerdictPayload>;
    readonly key?: RoleKeyPair;
    readonly roleKeyId?: number;
  } = {},
): Promise<Submission> {
  const body = options.body ?? 'QA: APPROVED\n\nChecked the acceptance criteria.';
  const payload: VerdictPayload = {
    body_sha256: await sha256Hex(body),
    env: runnerAudienceOf('local'),
    head_sha: VERDICT_HEAD,
    issued_at: new Date().toISOString(),
    job_id: world.reviewJobId,
    nonce: newNonce(),
    pr: verdictPullRequestRefOf(world.repo, VERDICT_PR),
    role: world.role,
    v: 1,
    verdict: options.verdict ?? 'approved',
    ...options.payload,
  };
  const text = canonicalVerdictPayload(payload);
  return {
    payload: text,
    signature: await signText((options.key ?? world.key).privateKey, text),
    roleKeyId: options.roleKeyId ?? world.roleKey.id,
    body,
  };
}

/** The review job's `POST …/verdicts` through the proxy: its token with its runner's JWT. */
export function submitVerdict(
  world: ReviewWorld,
  body: unknown,
  options: { readonly logSink?: (line: string) => void; readonly bindings?: ApiEnv } = {},
): Promise<Response> {
  return sendAsJob(world.reviewer, world.reviewToken, 'POST', world.path, body, options);
}

export async function verdictCount(slug: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT count(*) AS n FROM verdicts WHERE project_slug = ?1`)
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? 0;
}
