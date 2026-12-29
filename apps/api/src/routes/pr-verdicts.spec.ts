import verdictsRecorded from '../../fixtures/tracker/verdicts.recorded.json';
import verdictsNotFound from '../../fixtures/tracker/verdicts.not-found.json';
import verdictsNotOpen from '../../fixtures/tracker/verdicts.not-open.json';
import verdictsFork from '../../fixtures/tracker/verdicts.fork.json';
import verdictsNotCanonical from '../../fixtures/tracker/verdicts.not-canonical.json';
import verdictsBodySecret from '../../fixtures/tracker/verdicts.body-secret.json';
import verdictsBody from '../../fixtures/tracker/verdicts.body.json';
import verdictsLineage from '../../fixtures/tracker/verdicts.lineage.json';
import verdictsEnv from '../../fixtures/tracker/verdicts.env.json';
import verdictsExpired from '../../fixtures/tracker/verdicts.expired.json';
import verdictsKey from '../../fixtures/tracker/verdicts.key.json';
import verdictsSignature from '../../fixtures/tracker/verdicts.signature.json';
import verdictsGiven from '../../fixtures/tracker/verdicts.given.json';
import verdictsResent from '../../fixtures/tracker/verdicts.resent.json';
import verdictsReplay from '../../fixtures/tracker/verdicts.replay.json';
import verdictsStaleHead from '../../fixtures/tracker/verdicts.stale-head.json';
import { env } from 'cloudflare:test';
import { runnerAudienceOf, type JobDto, type VerdictDto } from '@shared/contracts';
import { newUlid } from '@worker/core';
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
  type Submission,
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

/** The submission's row as another review job of the pull request would have left it, with the same nonce. */
async function recordUnderAnotherJob(world: ReviewWorld, submission: Submission): Promise<void> {
  const jobId = newUlid(Date.now());
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, created_at, finished_at)
       SELECT ?1, account_id, project_slug, kind, role, requested_by, 'finished', created_at, created_at
       FROM jobs WHERE id = ?2`,
    ).bind(jobId, world.reviewJobId),
    env.DB.prepare(
      `INSERT INTO verdicts (id, account_id, project_slug, pull_request_id, pr_number, head_sha, role, verdict, body,
         body_sha256, job_id, runner_id, role_key_id, payload, signature, nonce, env, issued_at, created_at, base_ref)
       SELECT ?1, account_id, project_slug, id, number, head_sha, ?2, 'approved', ?3, ?4, ?1, ?5, ?6, ?7, ?8, ?9, 'x',
         ?10, ?10, base_ref
       FROM (SELECT p.*, r.account_id FROM pull_requests p JOIN projects r ON r.slug = p.project_slug)
       WHERE project_slug = ?11`,
    ).bind(
      jobId,
      world.role,
      submission.body,
      'c'.repeat(64),
      world.reviewer.id,
      world.roleKey.id,
      submission.payload,
      submission.signature,
      (JSON.parse(submission.payload) as { nonce: string }).nonce,
      new Date().toISOString(),
      world.project.slug,
    ),
  ]);
}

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

    it('refuses a review job the console gave no base', async () => {
      const world = await seedReviewWorld();
      await env.DB.prepare(`UPDATE jobs SET payload = json_remove(payload, '$.base_ref') WHERE id = ?1`)
        .bind(world.reviewJobId)
        .run();
      await expectRefused(
        world,
        await submitVerdict(world, await signedSubmission(world)),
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

  describe('one verdict per job', () => {
    it('answers the same submission again with the recorded row (200), even once its age or key would refuse it', async () => {
      const world = await seedReviewWorld();
      const submission = await signedSubmission(world, {
        payload: { issued_at: new Date(Date.now() - 9.9 * 60_000).toISOString() },
      });
      const first = await submitVerdict(world, submission);
      expect(first.status).toBe(201);
      await registerRoleKey(world.reviewer, world.role, await generateRoleKey(), true);
      const again = await submitVerdict(world, submission);
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual(await first.json());
      expect(await verdictCount(world.project.slug)).toBe(1);
      const audits = await env.DB.prepare(
        `SELECT count(*) AS n FROM audit_events WHERE kind = 'verdict.recorded' AND actor = ?1`,
      )
        .bind(world.reviewJobId)
        .first<{ n: number }>();
      expect(audits?.n).toBe(1);
    });

    it.each<[string, Parameters<typeof signedSubmission>[1]]>([
      ['the other verdict', { verdict: 'changes-requested' }],
      ['the same verdict signed anew', {}],
    ])('answers 409 verdict-given for %s, keeping the first', async (_label, options) => {
      const world = await seedReviewWorld();
      const first = (await (await submitVerdict(world, await signedSubmission(world))).json()) as VerdictDto;
      const second = await submitVerdict(world, await signedSubmission(world, options));
      expect({ status: second.status, slug: await slugOf(second) }).toEqual({
        status: 409,
        slug: 'verdict-given',
      });
      const { results } = await env.DB.prepare(`SELECT id, verdict, base_ref FROM verdicts WHERE job_id = ?1`)
        .bind(world.reviewJobId)
        .all();
      expect(results).toEqual([{ id: first.id, verdict: 'approved', base_ref: 'dev' }]);
    });

    it('answers 409 verdict-given for the stored text under another signature', async () => {
      const world = await seedReviewWorld();
      const submission = await signedSubmission(world);
      expect((await submitVerdict(world, submission)).status).toBe(201);
      const other = await signedSubmission(world, { key: await generateRoleKey() });
      const second = await submitVerdict(world, { ...submission, signature: other.signature });
      expect({ status: second.status, slug: await slugOf(second) }).toEqual({
        status: 409,
        slug: 'verdict-given',
      });
      expect(await verdictCount(world.project.slug)).toBe(1);
    });

    it('answers a submission sent twice at the same time with one row', async () => {
      const world = await seedReviewWorld();
      const submission = await signedSubmission(world);
      const answers = await Promise.all([1, 2].map(() => submitVerdict(world, submission)));
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 201]);
      const [one, other] = await Promise.all(answers.map((answer) => answer.json()));
      expect(one).toEqual(other);
      expect(await verdictCount(world.project.slug)).toBe(1);
    });

    it('records one of two submissions sent at the same time', async () => {
      const world = await seedReviewWorld();
      const submissions = [
        await signedSubmission(world),
        await signedSubmission(world, { verdict: 'changes-requested' }),
      ];
      const statuses = await Promise.all(
        submissions.map(async (submission) => (await submitVerdict(world, submission)).status),
      );
      expect(statuses.sort()).toEqual([201, 409]);
      expect(await verdictCount(world.project.slug)).toBe(1);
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
    it('answers 409 verdict-replay for a nonce another job used', async () => {
      const world = await seedReviewWorld();
      const submission = await signedSubmission(world);
      await recordUnderAnotherJob(world, submission);
      const response = await submitVerdict(world, submission);
      expect({ status: response.status, slug: await slugOf(response) }).toEqual({
        status: 409,
        slug: 'verdict-replay',
      });
      expect(await verdictCount(world.project.slug)).toBe(1);
    });

    it('answers 409 verdict-stale-head when the pull request got another base', async () => {
      const world = await seedReviewWorld();
      await env.DB.prepare(`UPDATE pull_requests SET base_ref = 'main' WHERE project_slug = ?1`)
        .bind(world.project.slug)
        .run();
      await expectRefused(
        world,
        await submitVerdict(world, await signedSubmission(world)),
        409,
        'verdict-stale-head',
      );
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
    expect((await submitVerdict(world, submission, { logSink })).status).toBe(200);
    const second = await signedSubmission(world);
    expect((await submitVerdict(world, second, { logSink })).status).toBe(409);
    const other = await seedReviewWorld();
    const forged = await signedSubmission(other, { key: await generateRoleKey() });
    expect((await submitVerdict(other, forged, { logSink })).status).toBe(403);
    const text = lines.join('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of [
      world.reviewToken,
      submission.signature,
      second.signature,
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

/*
 * The contract fixtures the plugin's `pr review` (S4) is coded against for what a stand-in job cannot reach: the 201
 * and every refusal judged on a real token, key and signature. A fixture's request body shows the shape only (its
 * values are fixed); each case here signs a fresh submission, and the answer is compared with ids, instants and hashes
 * fixed as `contract-fixtures.spec.ts` fixes them. To update one, run this spec and copy the printed `actual`.
 */
interface VerdictFixture {
  readonly route: string;
  readonly response: { readonly status: number; readonly body: Record<string, unknown> };
}

type Scenario = (world: ReviewWorld) => Promise<Response>;

const submitWith =
  (
    options: Parameters<typeof signedSubmission>[1] = {},
    before?: (world: ReviewWorld) => Promise<unknown>,
  ): Scenario =>
  async (world) => {
    const submission = await signedSubmission(world, options);
    await before?.(world);
    return submitVerdict(world, submission);
  };

const FIXTURE_SCENARIOS: Readonly<
  Record<string, readonly [string, Scenario, Parameters<typeof seedReviewWorld>[0]?]>
> = {
  recorded: ['reviewer', submitWith()],
  'not-found': [
    'reviewer',
    async (world) =>
      sendAsJob(
        world.reviewer,
        world.reviewToken,
        'POST',
        world.path.replace(`/prs/${String(VERDICT_PR)}/`, '/prs/6/'),
        await signedSubmission(world),
      ),
  ],
  'not-open': [
    'reviewer',
    submitWith({}, (world) =>
      env.DB.prepare(`UPDATE pull_requests SET state = 'merged' WHERE project_slug = ?1`)
        .bind(world.project.slug)
        .run(),
    ),
  ],
  fork: [
    'reviewer',
    submitWith({}, (world) =>
      env.DB.prepare(`UPDATE pull_requests SET head_fork = 1 WHERE project_slug = ?1`)
        .bind(world.project.slug)
        .run(),
    ),
  ],
  'not-canonical': [
    'reviewer',
    async (world) => {
      const submission = await signedSubmission(world);
      return submitVerdict(world, {
        ...submission,
        payload: JSON.stringify(JSON.parse(submission.payload) as unknown, null, 1),
      });
    },
  ],
  'body-secret': ['reviewer', submitWith({ body: `Found ${GITHUB_TOKEN} in the diff.` })],
  body: [
    'reviewer',
    async (world) => submitVerdict(world, { ...(await signedSubmission(world)), body: 'Something else.' }),
  ],
  lineage: ['reviewer', submitWith(), { parentKind: 'task' }],
  env: ['reviewer', submitWith({ payload: { env: runnerAudienceOf('production') } })],
  expired: [
    'reviewer',
    submitWith({ payload: { issued_at: new Date(Date.now() - 11 * 60_000).toISOString() } }),
  ],
  key: [
    'reviewer',
    submitWith({}, async (world) =>
      registerRoleKey(world.reviewer, world.role, await generateRoleKey(), true),
    ),
  ],
  signature: [
    'reviewer',
    async (world) => submitVerdict(world, await signedSubmission(world, { key: await generateRoleKey() })),
  ],
  replay: [
    'reviewer',
    async (world) => {
      const submission = await signedSubmission(world);
      await recordUnderAnotherJob(world, submission);
      return submitVerdict(world, submission);
    },
  ],
  given: [
    'reviewer',
    async (world) => {
      await submitVerdict(world, await signedSubmission(world));
      return submitVerdict(world, await signedSubmission(world, { verdict: 'changes-requested' }));
    },
  ],
  resent: [
    'reviewer',
    async (world) => {
      const submission = await signedSubmission(world);
      await submitVerdict(world, submission);
      return submitVerdict(world, submission);
    },
  ],
  'stale-head': [
    'reviewer',
    submitWith({}, (world) =>
      env.DB.prepare(`UPDATE pull_requests SET head_sha = ?2 WHERE project_slug = ?1`)
        .bind(world.project.slug, 'd'.repeat(40))
        .run(),
    ),
  ],
};

/** Ids, instants, hashes and the body's own text fixed, as the tracker fixtures fix them. */
function stabilisedVerdictAnswer(body: Record<string, unknown>, world: ReviewWorld): Record<string, unknown> {
  const fixed: Record<string, unknown> = { ...body };
  if ('instance' in fixed) fixed['instance'] = 'request-id';
  if (fixed['jobId'] === world.reviewJobId) fixed['jobId'] = '00000000000000000000000001';
  if (fixed['runnerId'] === world.reviewer.id) fixed['runnerId'] = '00000000000000000000000002';
  if (typeof fixed['id'] === 'string') fixed['id'] = '00000000000000000000000003';
  if (typeof fixed['roleKeyId'] === 'number') fixed['roleKeyId'] = 1;
  for (const at of ['issuedAt', 'createdAt']) {
    if (at in fixed) fixed[at] = '2026-11-12T10:00:00.000Z';
  }
  return fixed;
}

describe('the verdict contract fixtures (#1102)', () => {
  const fixtures: Readonly<Record<string, VerdictFixture>> = {
    recorded: verdictsRecorded,
    'not-found': verdictsNotFound,
    'not-open': verdictsNotOpen,
    fork: verdictsFork,
    'not-canonical': verdictsNotCanonical,
    'body-secret': verdictsBodySecret,
    body: verdictsBody,
    lineage: verdictsLineage,
    env: verdictsEnv,
    expired: verdictsExpired,
    key: verdictsKey,
    signature: verdictsSignature,
    replay: verdictsReplay,
    given: verdictsGiven,
    resent: verdictsResent,
    'stale-head': verdictsStaleHead,
  };
  const signed = Object.keys(FIXTURE_SCENARIOS);

  it('has a scenario for every signed fixture', () => {
    expect(Object.keys(fixtures).sort()).toEqual([...signed].sort());
  });

  it.each(signed)('verdicts.%s answers as the fixture says', async (name) => {
    const [role, scenario, options] = FIXTURE_SCENARIOS[name] ?? ['reviewer', submitWith()];
    const fixture = fixtures[name];
    const world = await seedReviewWorld({ role: role as 'reviewer', ...options });
    const response = await scenario(world);
    const actual = {
      status: response.status,
      body: stabilisedVerdictAnswer((await response.json()) as Record<string, unknown>, world),
    };
    if (JSON.stringify(actual) !== JSON.stringify(fixture?.response)) {
      console.log(`VERDICT FIXTURE ${name} ${JSON.stringify(actual)}`);
    }
    expect(fixture?.route).toBe('POST /api/v1/projects/:slug/prs/:number/verdicts');
    expect(actual).toEqual(fixture?.response);
  });
});
