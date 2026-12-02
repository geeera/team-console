import { env } from 'cloudflare:test';
import { runnerAudienceOf, type JobDto, type VerdictDto } from '@shared/contracts';
import { cancelJobsInFlight, sendAsJob } from '../testing/runner-kit';
import { send, slugOf } from '../testing/tracker-kit';
import {
  VERDICT_HEAD,
  VERDICT_PR,
  generateRoleKey,
  registerRoleKey,
  seedReviewWorld,
  signedSubmission,
  submitVerdict,
  verdictCount,
  type ReviewWorld,
} from '../testing/verdict-kit';

// #1102 (2-C S1, architect note on #446 §3): `POST …/prs/:number/verdicts` — one case per problem slug, in the order
// the route judges them, each proving that nothing was written. The happy path runs the whole flow a real review
// takes: an `orchestrate` step requests the review, a second runner claims and starts it, registers the role key and
// signs the canonical payload.

// Assembled at run time so the repository's secret scan never sees a token-shaped literal.
const GITHUB_TOKEN = ['gh', 's_', 'A1b2'.repeat(9)].join('');

beforeEach(async () => {
  // Each case claims two jobs; the account's entitled concurrency (#746) is counted across the file's cases.
  await cancelJobsInFlight();
});

async function expectRefused(
  world: ReviewWorld,
  response: Response,
  status: number,
  slug: string,
): Promise<void> {
  expect({ status: response.status, slug: await slugOf(response) }).toEqual({ status, slug });
  expect(await verdictCount(world.project.slug)).toBe(0);
}

describe('POST /api/v1/projects/:slug/prs/:number/verdicts', () => {
  it('records a signed verdict (201), audited with ids and enums only, waking no job', async () => {
    const world = await seedReviewWorld({ role: 'security' });
    const submission = await signedSubmission(world, { verdict: 'changes-requested' });
    const jobsBefore = await env.DB.prepare(`SELECT count(*) AS n FROM jobs WHERE project_slug = ?1`)
      .bind(world.project.slug)
      .first<{ n: number }>();

    const response = await submitVerdict(world, submission);
    expect(response.status).toBe(201);
    const verdict = (await response.json()) as VerdictDto;
    expect(verdict).toMatchObject({
      number: VERDICT_PR,
      headSha: VERDICT_HEAD,
      role: 'security',
      verdict: 'changes-requested',
      body: submission.body,
      jobId: world.reviewJobId,
      runnerId: world.reviewer.id,
      roleKeyId: world.roleKey.id,
    });

    const row = await env.DB.prepare(`SELECT payload, signature, nonce FROM verdicts WHERE id = ?1`)
      .bind(verdict.id)
      .first<{ payload: string; signature: string; nonce: string }>();
    // The exact signed text and signature are kept, so the row can be verified again from `role_keys`.
    expect(row).toMatchObject({ payload: submission.payload, signature: submission.signature });

    const audit = await env.DB.prepare(
      `SELECT actor_kind, actor, details FROM audit_events WHERE kind = 'verdict.recorded' AND target = ?1`,
    )
      .bind(verdict.id)
      .first<{ actor_kind: string; actor: string; details: string }>();
    expect(audit).toMatchObject({ actor_kind: 'job', actor: world.reviewJobId });
    expect(JSON.parse(audit?.details ?? '{}')).toEqual({
      slug: world.project.slug,
      pr: VERDICT_PR,
      role: 'security',
      verdict: 'changes-requested',
      job: world.reviewJobId,
      runner: world.reviewer.id,
      roleKeyId: world.roleKey.id,
    });
    for (const secret of [submission.body, submission.signature, row?.nonce ?? '']) {
      expect(audit?.details).not.toContain(secret);
    }
    const jobsAfter = await env.DB.prepare(`SELECT count(*) AS n FROM jobs WHERE project_slug = ?1`)
      .bind(world.project.slug)
      .first<{ n: number }>();
    expect(jobsAfter?.n).toBe(jobsBefore?.n);
  });

  it('gives the review job its target on GET …/jobs/:id (JobDto.review) and no other kind one', async () => {
    const world = await seedReviewWorld({ role: 'qa' });
    const own = await sendAsJob(
      world.reviewer,
      world.reviewToken,
      'GET',
      `/api/v1/projects/${world.project.slug}/jobs/${world.reviewJobId}`,
    );
    expect(((await own.json()) as JobDto).review).toEqual({
      pr: VERDICT_PR,
      head_sha: VERDICT_HEAD,
      role: 'qa',
    });
    const parent = await send('GET', `/api/v1/projects/${world.project.slug}/jobs/${world.parent.jobId}`);
    expect('review' in ((await parent.json()) as JobDto)).toBe(false);
  });

  describe('1. 403 verdict-role, before the body is read', () => {
    it('refuses the orchestrator’s own token, even with a body that is not JSON', async () => {
      const world = await seedReviewWorld();
      const response = await sendAsJob(
        world.parent.runner,
        world.parent.jobToken,
        'POST',
        world.path,
        'not json{',
      );
      await expectRefused(world, response, 403, 'verdict-role');
    });

    it('refuses the owner', async () => {
      const world = await seedReviewWorld();
      const response = await send('POST', world.path, await signedSubmission(world));
      await expectRefused(world, response, 403, 'verdict-role');
    });
  });

  describe('2. the project and the pull request', () => {
    it('answers 409 tracker-not-cut-over on a project still on GitHub Issues', async () => {
      const world = await seedReviewWorld();
      const submission = await signedSubmission(world);
      await env.DB.prepare(`UPDATE projects SET tracker = 'github' WHERE slug = ?1`)
        .bind(world.project.slug)
        .run();
      await expectRefused(world, await submitVerdict(world, submission), 409, 'tracker-not-cut-over');
    });

    it('answers 404 pull-request-not-found for a number the console does not hold', async () => {
      const world = await seedReviewWorld();
      const response = await sendAsJob(
        world.reviewer,
        world.reviewToken,
        'POST',
        world.path.replace(`/prs/${String(VERDICT_PR)}/`, '/prs/6/'),
        await signedSubmission(world),
      );
      await expectRefused(world, response, 404, 'pull-request-not-found');
    });

    it('answers 409 pull-request-not-open for a closed pull request', async () => {
      const world = await seedReviewWorld();
      await env.DB.prepare(`UPDATE pull_requests SET state = 'closed' WHERE project_slug = ?1`)
        .bind(world.project.slug)
        .run();
      await expectRefused(
        world,
        await submitVerdict(world, await signedSubmission(world)),
        409,
        'pull-request-not-open',
      );
    });

    it('answers 409 pull-request-fork for a head from a fork', async () => {
      const world = await seedReviewWorld();
      await env.DB.prepare(`UPDATE pull_requests SET head_fork = 1 WHERE project_slug = ?1`)
        .bind(world.project.slug)
        .run();
      await expectRefused(
        world,
        await submitVerdict(world, await signedSubmission(world)),
        409,
        'pull-request-fork',
      );
    });
  });

  describe('3. the submission', () => {
    it.each<[string, (submission: Record<string, unknown>) => unknown]>([
      ['no body member', ({ body: _body, ...rest }) => rest],
      [
        'a verdict outside the enum',
        (s) => ({ ...s, payload: String(s['payload']).replace('"approved"', '"lgtm"') }),
      ],
      ['a body over 16384 bytes', (s) => ({ ...s, body: 'é'.repeat(8193) })],
      ['another member', (s) => ({ ...s, headSha: VERDICT_HEAD })],
    ])('answers 422 verdict-invalid for %s', async (_label, change) => {
      const world = await seedReviewWorld();
      const submission = { ...(await signedSubmission(world)) };
      await expectRefused(world, await submitVerdict(world, change(submission)), 422, 'verdict-invalid');
    });

    it('answers 422 verdict-not-canonical for a payload re-serialised with whitespace', async () => {
      const world = await seedReviewWorld();
      const submission = await signedSubmission(world);
      const spaced = JSON.stringify(JSON.parse(submission.payload) as unknown, null, 1);
      await expectRefused(
        world,
        await submitVerdict(world, { ...submission, payload: spaced }),
        422,
        'verdict-not-canonical',
      );
    });

    it('answers 422 body-secret for a credential in the body, never echoing it', async () => {
      const world = await seedReviewWorld();
      const submission = await signedSubmission(world, { body: `Found ${GITHUB_TOKEN} in the diff.` });
      const response = await submitVerdict(world, submission);
      expect(await response.clone().text()).not.toContain(GITHUB_TOKEN);
      await expectRefused(world, response, 422, 'body-secret');
    });

    it('answers 422 verdict-body when the body is not the signed text', async () => {
      const world = await seedReviewWorld();
      const submission = await signedSubmission(world);
      await expectRefused(
        world,
        await submitVerdict(world, { ...submission, body: 'Something else.' }),
        422,
        'verdict-body',
      );
    });
  });

  describe('4. 409 verdict-binding', () => {
    it.each<[string, Parameters<typeof signedSubmission>[1]]>([
      ['another job’s id', { payload: { job_id: '01M6YSNJ00000000000000NN01' } }],
      ['another head', { payload: { head_sha: 'c'.repeat(40) } }],
      ['another role', { payload: { role: 'qa' } }],
      ['another repository', { payload: { pr: `github:acme/elsewhere#${String(VERDICT_PR)}` } }],
      ['another pull request', { payload: { pr: `github:acme/elsewhere#${String(VERDICT_PR + 1)}` } }],
    ])('refuses %s in the signed payload', async (_label, options) => {
      const world = await seedReviewWorld();
      await expectRefused(
        world,
        await submitVerdict(world, await signedSubmission(world, options)),
        409,
        'verdict-binding',
      );
    });

    it('refuses a review job that was claimed but not started', async () => {
      const world = await seedReviewWorld({ start: false });
      await expectRefused(
        world,
        await submitVerdict(world, await signedSubmission(world)),
        409,
        'verdict-binding',
      );
    });
  });

  describe('5. 403 verdict-lineage (kind-based until 3b)', () => {
    it('refuses a review under a developer task', async () => {
      const world = await seedReviewWorld({ parentKind: 'task' });
      await expectRefused(
        world,
        await submitVerdict(world, await signedSubmission(world)),
        403,
        'verdict-lineage',
      );
    });

    it('refuses a review a GitHub-era slot requested (its subagents push in-process)', async () => {
      const world = await seedReviewWorld({ parentKind: 'slot-qa' });
      await expectRefused(
        world,
        await submitVerdict(world, await signedSubmission(world)),
        403,
        'verdict-lineage',
      );
    });

    it('records a review an orchestrate step requested', async () => {
      const world = await seedReviewWorld({ parentKind: 'orchestrate' });
      expect((await submitVerdict(world, await signedSubmission(world))).status).toBe(201);
    });
  });

  describe('6. environment and age', () => {
    it('answers 403 verdict-env for a signature made for another environment', async () => {
      const world = await seedReviewWorld();
      const submission = await signedSubmission(world, { payload: { env: runnerAudienceOf('production') } });
      await expectRefused(world, await submitVerdict(world, submission), 403, 'verdict-env');
    });

    it.each<[string, number]>([
      ['older than ten minutes', -11 * 60_000],
      ['dated more than a minute ahead', 2 * 60_000],
    ])('answers 409 verdict-expired for a signature %s', async (_label, offset) => {
      const world = await seedReviewWorld();
      const issued = new Date(Date.now() + offset).toISOString();
      const submission = await signedSubmission(world, { payload: { issued_at: issued } });
      await expectRefused(world, await submitVerdict(world, submission), 409, 'verdict-expired');
    });
  });

  describe('7. 403 verdict-key', () => {
    it('refuses a key rotated while the review ran', async () => {
      const world = await seedReviewWorld();
      const submission = await signedSubmission(world);
      await registerRoleKey(world.reviewer, world.role, await generateRoleKey(), true);
      await expectRefused(world, await submitVerdict(world, submission), 403, 'verdict-key');
    });

    it('refuses the key of another role and an unknown key id', async () => {
      const world = await seedReviewWorld({ role: 'reviewer' });
      const qa = await generateRoleKey();
      const qaKey = await registerRoleKey(world.reviewer, 'qa', qa);
      const otherRole = await signedSubmission(world, { key: qa, roleKeyId: qaKey.id });
      await expectRefused(world, await submitVerdict(world, otherRole), 403, 'verdict-key');
      const unknown = await signedSubmission(world, { roleKeyId: 999_999 });
      await expectRefused(world, await submitVerdict(world, unknown), 403, 'verdict-key');
    });

    it('refuses a key revoked by the owner', async () => {
      const world = await seedReviewWorld();
      const revoked = await send(
        'POST',
        `/api/v1/accounts/${world.reviewer.accountId}/runners/${world.reviewer.id}/keys/${String(world.roleKey.id)}/revoke`,
        {},
      );
      expect(revoked.status).toBe(200);
      await expectRefused(
        world,
        await submitVerdict(world, await signedSubmission(world)),
        403,
        'verdict-key',
      );
    });
  });

  it('answers 403 verdict-signature for a payload signed by another key', async () => {
    const world = await seedReviewWorld();
    const submission = await signedSubmission(world, { key: await generateRoleKey() });
    await expectRefused(world, await submitVerdict(world, submission), 403, 'verdict-signature');
  });

  describe('9. judged inside the write', () => {
    it('answers 409 verdict-replay for a signature recorded before', async () => {
      const world = await seedReviewWorld();
      const submission = await signedSubmission(world);
      expect((await submitVerdict(world, submission)).status).toBe(201);
      const again = await submitVerdict(world, submission);
      expect({ status: again.status, slug: await slugOf(again) }).toEqual({
        status: 409,
        slug: 'verdict-replay',
      });
      expect(await verdictCount(world.project.slug)).toBe(1);
    });

    it('answers 409 verdict-stale-head when the pull request moved past the reviewed head', async () => {
      const world = await seedReviewWorld();
      const submission = await signedSubmission(world);
      await env.DB.prepare(`UPDATE pull_requests SET head_sha = ?2 WHERE project_slug = ?1`)
        .bind(world.project.slug, 'd'.repeat(40))
        .run();
      await expectRefused(world, await submitVerdict(world, submission), 409, 'verdict-stale-head');
    });
  });

  it('never logs key material, a signature, the payload, the body or the job token', async () => {
    const world = await seedReviewWorld();
    const lines: string[] = [];
    const logSink = (line: string): void => void lines.push(line);
    const submission = await signedSubmission(world, { body: 'A body the log must not hold.' });
    expect((await submitVerdict(world, submission, { logSink })).status).toBe(201);
    expect((await submitVerdict(world, submission, { logSink })).status).toBe(409);
    const forged = await signedSubmission(world, { key: await generateRoleKey() });
    expect((await submitVerdict(world, forged, { logSink })).status).toBe(403);
    const text = lines.join('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of [
      world.reviewToken,
      submission.signature,
      forged.signature,
      submission.payload,
      submission.body,
      world.key.publicKeyJwk.x,
      JSON.parse(submission.payload).nonce as string,
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});
