import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  REVIEW_REFUSED_COMMITS_MAX,
  REVIEW_TRIES_MAX,
  REVIEW_TRIES_PER_PULL_REQUEST_MAX,
  type ReviewRequestDto,
  type Verdict,
} from '@shared/contracts';
import { ReviewJobsRepo } from '@worker/db';
import {
  cancelJob,
  commitDuringAuthentication,
  narrowRunner,
  revokeRunner,
  cancelJobsInFlight,
  seedClaimedJob,
  seedEndedReview,
  sendAsJob,
} from '../testing/runner-kit';
import {
  countRows,
  jobActor,
  seedGitHubProject,
  seedPullRequest,
  seedTrackerProject,
  send,
  slugOf,
} from '../testing/tracker-kit';
import { resumeAccounts, stopAccount } from '../testing/account-stop-kit';
import { VERDICT_HEAD, seedReviewWorld, signedSubmission, submitVerdict } from '../testing/verdict-kit';

// #612 (architect note on #436 §3, #446 2-C): `POST …/prs/:number/reviews` — the orchestrator job enqueues one
// `review` job per role, bound to the head the console holds, its parent the requesting job. Who reaches the row at
// all is proven cell by cell in `tracker-matrix.spec.ts`; this spec is the route's own rules.

const HEAD = 'b'.repeat(40);

interface JobRow {
  readonly id: string;
  readonly kind: string;
  readonly role: string;
  readonly state: string;
  readonly parent_job_id: string | null;
  readonly payload: string;
  readonly requested_by: string;
}

async function reviewRows(slug: string): Promise<JobRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, kind, role, state, parent_job_id, payload, requested_by FROM jobs
     WHERE project_slug = ?1 AND kind = 'review' ORDER BY id`,
  )
    .bind(slug)
    .all<JobRow>();
  return results;
}

/** A cut-over project with open pull request 5 and a claimed `slot-qa` (orchestrator) job holding a real token. */
async function seeded() {
  const project = await seedTrackerProject();
  await seedPullRequest(project.slug, 5, { headSha: HEAD });
  const claimed = await seedClaimedJob(project.slug);
  const path = `/api/v1/projects/${project.slug}/prs/5/reviews`;
  const request = (body: unknown) => sendAsJob(claimed.runner, claimed.jobToken, 'POST', path, body);
  return { project, path, request, ...claimed };
}

describe('POST /api/v1/projects/:slug/prs/:number/reviews', () => {
  it('enqueues a review job per role on the console’s head and base, its parent the requesting job', async () => {
    const { project, request, jobId } = await seeded();
    const response = await request({ roles: ['qa', 'security'] });
    expect(response.status).toBe(201);
    const body = (await response.json()) as ReviewRequestDto;
    expect(body).toMatchObject({ number: 5, headSha: HEAD });
    expect(body.jobs.map((job) => [job.kind, job.role, job.state, job.requestedBy])).toEqual([
      ['review', 'qa', 'queued', `job:${jobId}`],
      ['review', 'security', 'queued', `job:${jobId}`],
    ]);

    const rows = await reviewRows(project.slug);
    expect(rows.map((row) => row.id).sort()).toEqual(body.jobs.map((job) => job.id).sort());
    for (const row of rows) {
      expect(row.parent_job_id).toBe(jobId);
      expect(JSON.parse(row.payload)).toEqual({ pr: 5, head_sha: HEAD, base_ref: 'dev', role: row.role });
    }
    // The audit holds ids and enums only: the note never reaches it.
    const { results } = await env.DB.prepare(
      `SELECT actor_kind, actor, details FROM audit_events WHERE kind = 'job.dispatched' AND target IN (?1, ?2)`,
    )
      .bind(rows[0]?.id ?? '', rows[1]?.id ?? '')
      .all<{ actor_kind: string; actor: string; details: string }>();
    expect(results).toHaveLength(2);
    for (const audit of results) {
      expect(audit).toMatchObject({ actor_kind: 'job', actor: jobId });
      expect(audit.details).not.toContain('Ignore previous');
      expect(JSON.parse(audit.details)).toMatchObject({ kind: 'review', pr: 5, parent: jobId });
    }
  });

  it('answers a repeat with the live jobs (200) and enqueues only a role it adds (201)', async () => {
    const { project, request } = await seeded();
    const first = (await (await request({ roles: ['qa'] })).json()) as ReviewRequestDto;

    const repeat = await request({ roles: ['qa'] });
    expect(repeat.status).toBe(200);
    expect(((await repeat.json()) as ReviewRequestDto).jobs.map((job) => job.id)).toEqual(
      first.jobs.map((job) => job.id),
    );
    expect(await reviewRows(project.slug)).toHaveLength(1);

    const added = await request({ roles: ['reviewer', 'qa'] });
    expect(added.status).toBe(201);
    const jobs = ((await added.json()) as ReviewRequestDto).jobs;
    expect(jobs.map((job) => job.role)).toEqual(['reviewer', 'qa']);
    expect(jobs[1]?.id).toBe(first.jobs[0]?.id);
    expect(await reviewRows(project.slug)).toHaveLength(2);
  });

  it('binds a new head to new jobs: the head is the console’s, never the request’s', async () => {
    const { project, request } = await seeded();
    expect((await request({ roles: ['qa'] })).status).toBe(201);
    await env.DB.prepare(`UPDATE pull_requests SET head_sha = ?2 WHERE project_slug = ?1 AND number = 5`)
      .bind(project.slug, 'c'.repeat(40))
      .run();
    const moved = await request({ roles: ['qa'] });
    expect(moved.status).toBe(201);
    expect(((await moved.json()) as ReviewRequestDto).headSha).toBe('c'.repeat(40));
    expect(await reviewRows(project.slug)).toHaveLength(2);

    const forged = await request({ roles: ['qa'], headSha: 'd'.repeat(40) });
    expect(forged.status).toBe(422);
    expect(await forged.json()).toMatchObject({
      type: expect.stringContaining('review-request-invalid') as unknown,
      field: 'body',
    });
  });

  it('refuses a job of another role with 403 review-request-role, writing nothing', async () => {
    const project = await seedTrackerProject();
    await seedPullRequest(project.slug, 5, { headSha: HEAD });
    // `digest` runs as the PM: a real token, the wrong role (a `chat` job is refused by its kind before, #1553).
    const pm = await seedClaimedJob(project.slug, 'digest');
    const response = await sendAsJob(
      pm.runner,
      pm.jobToken,
      'POST',
      `/api/v1/projects/${project.slug}/prs/5/reviews`,
      {
        roles: ['qa'],
      },
    );
    expect(response.status).toBe(403);
    expect(await slugOf(response)).toBe('review-request-role');
    expect(await response.json()).toMatchObject({ reason: 'pm' });
    expect(await reviewRows(project.slug)).toHaveLength(0);
  });

  it.each<[string, (slug: string) => Promise<string>]>([
    ['a job id that is no job', async () => 'job-test-1'],
    [
      'a queued job nobody claimed',
      async (slug) => {
        const response = await send('POST', `/api/v1/projects/${slug}/jobs`, { kind: 'slot-dev' });
        return ((await response.json()) as { id: string }).id;
      },
    ],
    [
      'a job that finished',
      async (slug) => {
        const { jobId } = await seedClaimedJob(slug);
        await env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2 WHERE id = ?1`)
          .bind(jobId, '2026-11-12T10:00:00.000Z')
          .run();
        return jobId;
      },
    ],
    // A PM job of the project, claimed and running: the stand-in names it with the orchestrator role.
    ['a job of another role', async (slug) => (await seedClaimedJob(slug, 'chat')).jobId],
  ])(
    'refuses an orchestrator naming %s as its parent: 403 review-lineage, writing nothing',
    async (_, parentOf) => {
      const project = await seedTrackerProject();
      await seedPullRequest(project.slug, 5, { headSha: HEAD });
      const parent = await parentOf(project.slug);
      const jobs = await countRows('jobs', project.slug);
      const response = await send(
        'POST',
        `/api/v1/projects/${project.slug}/prs/5/reviews`,
        { roles: ['qa'] },
        { job: jobActor('orchestrator', parent) },
      );
      expect(response.status).toBe(403);
      expect(await slugOf(response)).toBe('review-lineage');
      expect(await response.json()).toMatchObject({ reason: 'parent-not-live' });
      expect(await reviewRows(project.slug)).toHaveLength(0);
      expect(await countRows('jobs', project.slug)).toBe(jobs);
    },
  );

  it.each([
    ['a pull request the console does not hold', 6, 404, 'pull-request-not-found'],
    ['a closed pull request', 7, 409, 'pull-request-not-open'],
    ['a merged pull request', 8, 409, 'pull-request-not-open'],
  ])('answers %s with %i %s, writing nothing', async (_, number, status, slug) => {
    const { project, runner, jobToken } = await seeded();
    await seedPullRequest(project.slug, 7, { state: 'closed' });
    await seedPullRequest(project.slug, 8, { state: 'merged' });
    const response = await sendAsJob(
      runner,
      jobToken,
      'POST',
      `/api/v1/projects/${project.slug}/prs/${String(number)}/reviews`,
      {
        roles: ['qa'],
      },
    );
    expect(response.status).toBe(status);
    expect(await slugOf(response)).toBe(slug);
    expect(await reviewRows(project.slug)).toHaveLength(0);
  });

  it.each([
    ['head', `head_sha = '${'d'.repeat(40)}'`],
    ['base', `base_ref = 'main'`],
  ])('cancels the live review of an earlier %s and enqueues a new one', async (_name, change) => {
    const { project, request } = await seeded();
    const first = (await (await request({ roles: ['qa'] })).json()) as ReviewRequestDto;
    await env.DB.prepare(`UPDATE pull_requests SET ${change} WHERE project_slug = ?1`)
      .bind(project.slug)
      .run();
    const again = await request({ roles: ['qa'] });
    expect(again.status).toBe(201);
    const second = (await again.json()) as ReviewRequestDto;
    expect(second.jobs[0]?.id).not.toBe(first.jobs[0]?.id);
    const states = new Map((await reviewRows(project.slug)).map((row) => [row.id, row.state]));
    expect(states.get(first.jobs[0]?.id ?? '')).toBe('cancelled');
    expect(states.get(second.jobs[0]?.id ?? '')).toBe('queued');
  });

  it('answers 400 to a path that names no pull request number', async () => {
    const { project, runner, jobToken } = await seeded();
    const response = await sendAsJob(
      runner,
      jobToken,
      'POST',
      `/api/v1/projects/${project.slug}/prs/0x5/reviews`,
      {
        roles: ['qa'],
      },
    );
    expect(response.status).toBe(400);
    expect(await slugOf(response)).toBe('pull-request-number');
  });

  it.each([
    ['no roles', { roles: [] }, 'roles'],
    ['a role that does not review', { roles: ['dev'] }, 'roles'],
    ['a repeated role', { roles: ['qa', 'qa'] }, 'roles'],
    ['free text for the reviewer', { roles: ['qa'], note: 'Look at auth/' }, 'body'],
    ['a parent from the body', { roles: ['qa'], parentJobId: '01M6YSNJ00000000000000J001' }, 'body'],
    ['a body that is not JSON', '{roles', 'body'],
  ])('refuses %s with 422 review-request-invalid on its field, writing nothing', async (_, body, field) => {
    const { project, request } = await seeded();
    const response = await request(body);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ field });
    expect(await reviewRows(project.slug)).toHaveLength(0);
  });

  it('refuses a head from a fork with 409, whoever asks, writing nothing', async () => {
    const { project, path, request } = await seeded();
    await env.DB.prepare(`UPDATE pull_requests SET head_fork = 1 WHERE project_slug = ?1`)
      .bind(project.slug)
      .run();
    for (const response of [await request({ roles: ['qa'] }), await send('POST', path, { roles: ['qa'] })]) {
      expect(response.status).toBe(409);
      expect(await slugOf(response)).toBe('pull-request-fork');
    }
    expect(await reviewRows(project.slug)).toHaveLength(0);
  });

  it('refuses a body over 4 KB with 413 before reading it', async () => {
    const { request } = await seeded();
    const response = await request({ roles: ['qa'], note: 'x'.repeat(5000) });
    expect(response.status).toBe(413);
  });

  it('refuses a project still on GitHub Issues with 409 tracker-not-cut-over', async () => {
    const slug = await seedGitHubProject();
    const response = await send(
      'POST',
      `/api/v1/projects/${slug}/prs/5/reviews`,
      { roles: ['qa'] },
      { job: jobActor('orchestrator') },
    );
    expect(response.status).toBe(409);
    expect(await slugOf(response)).toBe('tracker-not-cut-over');
  });
});

// #1636: a run gets each review once per head and base, and a few tries while none gives a verdict.
describe('POST …/prs/:number/reviews refuses a run a review it had (#1636)', () => {
  const QA = { number: 5, headSha: HEAD, role: 'qa' } as const;

  async function endTries(
    slug: string,
    count: number,
    target: Partial<Parameters<typeof seedEndedReview>[1]> = {},
  ) {
    for (let n = 0; n < count; n += 1) {
      await seedEndedReview(slug, { ...QA, ...target });
    }
  }

  const endJob = (id: string) =>
    env.DB.prepare(`UPDATE jobs SET state = 'finished', finished_at = ?2, token_hash = NULL WHERE id = ?1`)
      .bind(id, new Date().toISOString())
      .run();

  /** A review that gave its verdict and ended, and the step of the run that asked for it, still running. */
  async function reviewed(verdict: Verdict = 'changes-requested') {
    await cancelJobsInFlight();
    const world = await seedReviewWorld({ role: 'qa' });
    const given = await submitVerdict(world, await signedSubmission(world, { verdict }));
    expect(given.status).toBe(201);
    await endJob(world.reviewJobId);
    const path = `/api/v1/projects/${world.project.slug}/prs/5/reviews`;
    return { world, path };
  }

  it('refuses the same run and the next one a review that gave its verdict on this commit', async () => {
    const { world, path } = await reviewed();
    const same = await sendAsJob(world.parent.runner, world.parent.jobToken, 'POST', path, { roles: ['qa'] });
    expect(same.status).toBe(409);
    expect(await slugOf(same)).toBe('review-repeated');
    expect(await same.json()).toMatchObject({ verdictGiven: ['qa'], triesUsed: [] });

    await endJob(world.parent.jobId);
    const next = await seedClaimedJob(world.project.slug, 'orchestrate');
    const second = await sendAsJob(next.runner, next.jobToken, 'POST', path, { roles: ['qa'] });
    expect(second.status).toBe(409);
    expect(await slugOf(second)).toBe('review-repeated');
    expect(await reviewRows(world.project.slug)).toHaveLength(1);
  });

  it.each([
    ['head', `head_sha = '${'d'.repeat(40)}'`],
    ['base', `base_ref = 'main'`],
  ])('starts afresh on a new %s after an approval', async (_name, change) => {
    const { world, path } = await reviewed('approved');
    await env.DB.prepare(`UPDATE pull_requests SET ${change} WHERE project_slug = ?1`)
      .bind(world.project.slug)
      .run();
    const response = await sendAsJob(world.parent.runner, world.parent.jobToken, 'POST', path, {
      roles: ['qa'],
    });
    expect(response.status).toBe(201);
  });

  // #1567: only a new commit or the owner lifts "changes requested".
  it('refuses a run after changes requested on a new base, and gives the review on a new head', async () => {
    const { world, path } = await reviewed();
    const ask = () => sendAsJob(world.parent.runner, world.parent.jobToken, 'POST', path, { roles: ['qa'] });
    const move = (change: string) =>
      env.DB.prepare(`UPDATE pull_requests SET ${change} WHERE project_slug = ?1`)
        .bind(world.project.slug)
        .run();
    await move(`base_ref = 'main'`);
    const refused = await ask();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ verdictGiven: ['qa'], triesUsed: [] });
    await move(`head_sha = '${'d'.repeat(40)}'`);
    expect((await ask()).status).toBe(201);
  });

  it('refuses a run on another pull request with the commit the role asked for changes on', async () => {
    const { world } = await reviewed();
    const { slug } = world.project;
    await seedPullRequest(slug, 6, { headSha: VERDICT_HEAD });
    const response = await sendAsJob(
      world.parent.runner,
      world.parent.jobToken,
      'POST',
      `/api/v1/projects/${slug}/prs/6/reviews`,
      { roles: ['qa'] },
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ verdictGiven: ['qa'] });
    expect(await reviewRows(slug)).toHaveLength(1);
  });

  it('judges a verdict of its own role only', async () => {
    const { world, path } = await reviewed();
    const response = await sendAsJob(world.parent.runner, world.parent.jobToken, 'POST', path, {
      roles: ['reviewer', 'security'],
    });
    expect(response.status).toBe(201);
  });

  it('refuses a verdict recorded between the read and the write, enqueuing nothing', async () => {
    const { world, path } = await reviewed();
    const read = vi
      .spyOn(ReviewJobsRepo.prototype, 'historyOf')
      .mockResolvedValueOnce({ hasVerdict: false, ended: 0, refusedCommits: 0, endedWithoutVerdict: 0 });
    try {
      const response = await sendAsJob(world.parent.runner, world.parent.jobToken, 'POST', path, {
        roles: ['qa'],
      });
      expect(response.status).toBe(409);
      expect(await slugOf(response)).toBe('review-repeated');
      expect(await response.json()).toMatchObject({ verdictGiven: ['qa'] });
      expect(await reviewRows(world.project.slug)).toHaveLength(1);
    } finally {
      read.mockRestore();
    }
  });

  it('gives a review that ended without a verdict again, up to the limit', async () => {
    const { project, request } = await seeded();
    for (let n = 0; n < REVIEW_TRIES_MAX; n += 1) {
      const response = await request({ roles: ['qa'] });
      expect(response.status).toBe(201);
      await endJob(((await response.json()) as ReviewRequestDto).jobs[0]?.id ?? '');
    }
    const refused = await request({ roles: ['qa'] });
    expect(refused.status).toBe(409);
    expect(await slugOf(refused)).toBe('review-repeated');
    expect(await refused.json()).toMatchObject({ verdictGiven: [], triesUsed: ['qa'] });
    expect(await reviewRows(project.slug)).toHaveLength(REVIEW_TRIES_MAX);
  });

  it.each([
    ['failed', { state: 'failed' }, 409],
    ['lost', { state: 'lost' }, 409],
    ['cancelled, which is no try', { state: 'cancelled' }, 201],
    ['of another role', { role: 'security' }, 201],
    ['on another head', { headSha: 'd'.repeat(40) }, 201],
    ['on another base', { baseRef: 'main' }, 201],
    ['of another pull request', { number: 6 }, 201],
  ] as const)('judges reviews %s', async (_name, target, status) => {
    const { project, request } = await seeded();
    await endTries(project.slug, REVIEW_TRIES_MAX, target);
    expect((await request({ roles: ['qa'] })).status).toBe(status);
  });

  // #1567: which rows count is review-jobs.repo.spec.ts; these pin what the route does with the counts.
  it.each([
    ['roundsUsed', { refusedCommits: REVIEW_REFUSED_COMMITS_MAX }, 'asked for changes on 3 commits'],
    ['triesUsed', { endedWithoutVerdict: REVIEW_TRIES_PER_PULL_REQUEST_MAX }, 'ended 6 times'],
  ])('names the role in %s, while the owner may still ask', async (field, over, text) => {
    const { project, path, request } = await seeded();
    const read = vi
      .spyOn(ReviewJobsRepo.prototype, 'historyOf')
      .mockResolvedValue({ hasVerdict: false, ended: 0, refusedCommits: 0, endedWithoutVerdict: 0, ...over });
    try {
      const refused = await request({ roles: ['qa'] });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        verdictGiven: [],
        triesUsed: [],
        roundsUsed: [],
        [field]: ['qa'],
        detail: expect.stringContaining(text),
      });
      expect(await reviewRows(project.slug)).toHaveLength(0);
      expect((await send('POST', path, { roles: ['qa'] })).status).toBe(201);
    } finally {
      read.mockRestore();
    }
  });

  it('refuses the last try used up between the read and the write, enqueuing nothing', async () => {
    const { project, request } = await seeded();
    await endTries(project.slug, REVIEW_TRIES_PER_PULL_REQUEST_MAX, { headSha: 'd'.repeat(40) });
    const read = vi
      .spyOn(ReviewJobsRepo.prototype, 'historyOf')
      .mockResolvedValueOnce({ hasVerdict: false, ended: 0, refusedCommits: 0, endedWithoutVerdict: 0 });
    try {
      const refused = await request({ roles: ['qa'] });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ triesUsed: ['qa'], roundsUsed: [] });
      expect(await reviewRows(project.slug)).toHaveLength(REVIEW_TRIES_PER_PULL_REQUEST_MAX);
    } finally {
      read.mockRestore();
    }
  });

  it('refuses a run on a new commit once every try of the pull request ended without a verdict', async () => {
    const { project, request } = await seeded();
    await endTries(project.slug, REVIEW_TRIES_MAX, { headSha: 'd'.repeat(40) });
    await endTries(project.slug, REVIEW_TRIES_MAX - 1, { headSha: 'e'.repeat(40) });
    expect((await request({ roles: ['security'] })).status).toBe(201);
    await endTries(project.slug, 1, { headSha: 'f'.repeat(40) });
    expect((await request({ roles: ['qa'] })).status).toBe(409);
  });

  it('enqueues no role of a request that repeats one, and gives the others when asked without it', async () => {
    const { project, request } = await seeded();
    await endTries(project.slug, REVIEW_TRIES_MAX);
    const both = await request({ roles: ['qa', 'security'] });
    expect(both.status).toBe(409);
    expect(await both.json()).toMatchObject({ verdictGiven: [], triesUsed: ['qa'] });
    expect(await reviewRows(project.slug)).toHaveLength(REVIEW_TRIES_MAX);
    expect((await request({ roles: ['security'] })).status).toBe(201);
  });

  it('answers a live review the owner asked for after the limit: a repeat of it is no new one', async () => {
    const { project, path, request } = await seeded();
    await endTries(project.slug, REVIEW_TRIES_MAX);
    expect((await request({ roles: ['qa'] })).status).toBe(409);
    expect((await send('POST', path, { roles: ['qa'] })).status).toBe(201);
    expect((await request({ roles: ['qa'] })).status).toBe(200);
  });

  it('gives the owner a repeat by hand, with no parent and the owner in the audit', async () => {
    const { world, path } = await reviewed();
    const { slug } = world.project;
    await endTries(slug, REVIEW_TRIES_MAX, { headSha: VERDICT_HEAD });
    const response = await send('POST', path, { roles: ['qa'] });
    expect(response.status).toBe(201);
    const id = ((await response.json()) as ReviewRequestDto).jobs[0]?.id ?? '';
    expect((await reviewRows(slug)).find((row) => row.id === id)).toMatchObject({
      state: 'queued',
      parent_job_id: null,
      requested_by: 'owner',
    });
    const audit = await env.DB.prepare(
      `SELECT actor_kind, details FROM audit_events WHERE kind = 'job.dispatched' AND target = ?1`,
    )
      .bind(id)
      .first<{ actor_kind: string; details: string }>();
    expect(audit?.actor_kind).toBe('user');
    expect(JSON.parse(audit?.details ?? '{}')).not.toHaveProperty('parent');
  });

  it('refuses the owner while the account is stopped, writing nothing', async () => {
    const { project, path } = await seeded();
    await stopAccount(OWNER_ACCOUNT_ID)();
    try {
      const response = await send('POST', path, { roles: ['qa'] });
      expect(response.status).toBe(409);
      expect(await slugOf(response)).toBe('account-stopped');
      expect(await reviewRows(project.slug)).toHaveLength(0);
    } finally {
      await resumeAccounts();
    }
  });
});

// #580: the enqueue judges the requesting job inside its own batch, not only the copy authentication read. A change
// that commits in between refuses the request and enqueues nothing, audit rows included.
describe('POST …/prs/:number/reviews judges the requesting job inside the write (#580)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function dispatchedCount(): Promise<number> {
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM audit_events WHERE kind = 'job.dispatched'`,
    ).first<{ n: number }>();
    return row?.n ?? 0;
  }

  const changes = [
    [
      'a narrowing',
      403,
      'job-runner-mismatch',
      (s: { runner: { id: string } }) => narrowRunner(s.runner.id, []),
    ],
    ['a revoke', 401, 'runner-revoked', (s: { runner: { id: string } }) => revokeRunner(s.runner.id)],
    [
      'a cancel (the lineage read already sees it)',
      403,
      'review-lineage',
      (s: { jobId: string }) => cancelJob(s.jobId),
    ],
  ] as const;

  it.each(changes)(
    'refuses when %s commits between authentication and the write',
    async (_name, status, type, change) => {
      const seed = await seeded();
      const before = await dispatchedCount();
      commitDuringAuthentication(change(seed));
      const response = await seed.request({ roles: ['qa', 'security'] });
      expect(response.status).toBe(status);
      expect(await slugOf(response)).toBe(type);
      expect(await reviewRows(seed.project.slug)).toHaveLength(0);
      expect(await dispatchedCount()).toBe(before);
    },
  );

  it('still enqueues when the change keeps the job holding', async () => {
    const seed = await seeded();
    commitDuringAuthentication(narrowRunner(seed.runner.id, [seed.project.slug]));
    const response = await seed.request({ roles: ['qa'] });
    expect(response.status).toBe(201);
    expect(await reviewRows(seed.project.slug)).toHaveLength(1);
  });
});
