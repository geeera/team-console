import { env } from 'cloudflare:test';
import type { Identity } from '../auth/auth.types';
import { cancelJobsInFlight } from '../testing/runner-kit';
import { VERDICT_HEAD, VERDICT_PR, seedReviewWorld, type ReviewWorld } from '../testing/verdict-kit';
import { runningReviewOf } from './review-job';

// #1567: the binding `POST …/verdicts` and `GET …/review-input` share. The sign-in and the route matrix refuse most of
// these before a route runs; the binding holds on its own.

type JobIdentity = Extract<Identity, { kind: 'job' }>;

function identityOf(world: ReviewWorld, change: Partial<JobIdentity> = {}): JobIdentity {
  return {
    kind: 'job',
    role: world.role,
    projectSlug: world.project.slug,
    jobId: world.reviewJobId,
    items: [],
    source: 'token',
    runnerId: world.reviewer.id,
    tokenHash: 'h'.repeat(64),
    ...change,
  };
}

const boundTo = (world: ReviewWorld, identity: Identity, number = VERDICT_PR) =>
  runningReviewOf(env.DB, world.project.slug, identity, number);

beforeEach(async () => {
  await cancelJobsInFlight();
});

describe('runningReviewOf', () => {
  it('answers what the console bound the running review to', async () => {
    const world = await seedReviewWorld({ role: 'qa' });
    expect(await boundTo(world, identityOf(world))).toEqual({
      jobId: world.reviewJobId,
      runnerId: world.reviewer.id,
      tokenHash: 'h'.repeat(64),
      target: { pr: VERDICT_PR, head_sha: VERDICT_HEAD, role: 'qa' },
      baseRef: 'dev',
    });
  });

  it('answers null for another runner, role, sign-in, pull request or kind of job', async () => {
    const world = await seedReviewWorld({ role: 'qa' });
    expect(await boundTo(world, identityOf(world, { runnerId: world.parent.runner.id }))).toBeNull();
    expect(await boundTo(world, identityOf(world, { role: 'security' }))).toBeNull();
    expect(await boundTo(world, identityOf(world, { source: 'stand-in' }))).toBeNull();
    expect(await boundTo(world, identityOf(world), VERDICT_PR + 1)).toBeNull();
    const step = identityOf(world, { jobId: world.parent.jobId, runnerId: world.parent.runner.id });
    expect(await boundTo(world, step)).toBeNull();
  });

  it('answers null for a job of another kind that carries a review’s payload', async () => {
    const world = await seedReviewWorld({ role: 'qa' });
    const id = `${world.reviewJobId.slice(0, -1)}${world.reviewJobId.endsWith('0') ? '1' : '0'}`;
    await env.DB.prepare(
      `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, runner_id, payload, created_at,
         claimed_at, started_at, lease_until, token_hash)
       SELECT ?1, account_id, project_slug, 'task', role, requested_by, state, runner_id, payload, created_at,
         claimed_at, started_at, lease_until, ?3
       FROM jobs WHERE id = ?2`,
    )
      .bind(id, world.reviewJobId, 'e'.repeat(64))
      .run();
    expect(await boundTo(world, identityOf(world, { jobId: id }))).toBeNull();
  });
});
