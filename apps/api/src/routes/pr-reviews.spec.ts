import { env } from 'cloudflare:test';
import type { ReviewRequestDto } from '@shared/contracts';
import {
  cancelJob,
  commitDuringAuthentication,
  narrowRunner,
  revokeRunner,
  seedClaimedJob,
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
