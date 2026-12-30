import { env } from 'cloudflare:test';
import type { ReviewInputDto, ReviewJobRole } from '@shared/contracts';
import { newUlid } from '@worker/core';
import { ApiGitHub } from '../github';
import { json, stubGitHub, type GitHubCall, type StubGitHub } from '../testing/github-kit';
import { cancelJobsInFlight, inOneRateWindow, sendAsJob } from '../testing/runner-kit';
import { seedItem, seedPrLink, send, slugOf } from '../testing/tracker-kit';
import {
  VERDICT_HEAD,
  VERDICT_PR,
  generateRoleKey,
  registerRoleKey,
  seedReviewWorld,
  signedSubmission,
  submitVerdict,
  type ReviewWorld,
} from '../testing/verdict-kit';
import { REVIEW_INPUT_READS_PER_WINDOW } from './pr-review-input';

// #1567: what a review job reads of its own pull request without a GitHub key: who is answered, what is refused before
// any of the text, and what the answer leaves out. The world is `verdict-kit`'s: a real claimed and started review.

const MERGE_BASE = 'b'.repeat(40);

// Assembled at run time so the repository's secret scan never sees a token-shaped literal.
const GITHUB_TOKEN = ['gh', 's_', 'A1b2'.repeat(9)].join('');

interface GitHubWorld {
  readonly body?: string | null;
  readonly title?: string;
  readonly state?: 'open' | 'closed';
  readonly headSha?: string;
  readonly base?: string;
  readonly headRepository?: string;
  readonly missing?: boolean;
  /** `null`: GitHub finds no commit the head shares with the base. */
  readonly mergeBase?: string | null;
  readonly files?: readonly string[];
  /** `project.yml` of the base branch alone: a read of the head finds none. */
  readonly projectYml?: string;
  readonly headRef?: string;
  readonly runs?: readonly {
    readonly name: string;
    readonly status: string;
    readonly conclusion: string | null;
  }[];
  /** GitHub counts one more check run than it lists. */
  readonly moreRuns?: boolean;
  readonly checksStatus?: number;
}

function gitHubOf(
  repo: string,
  world: GitHubWorld,
): { readonly github: ApiGitHub; readonly stub: StubGitHub } {
  const base = world.base ?? 'dev';
  const stub = stubGitHub(async (call: GitHubCall) => {
    const path = call.url.pathname;
    if (path === `/repos/${repo}`) {
      const row = await env.DB.prepare('SELECT repo_id FROM projects WHERE repo = ?1')
        .bind(repo)
        .first<{ repo_id: number | null }>();
      return json(200, { id: row?.repo_id ?? 0, full_name: repo, default_branch: 'dev', private: true });
    }
    if (path === `/repos/${repo}/pulls/${String(VERDICT_PR)}` && world.missing !== true) {
      return json(200, {
        id: 70_005,
        number: VERDICT_PR,
        title: world.title ?? 'Board opens once',
        body: world.body === undefined ? '## Summary\nLoads once.' : world.body,
        state: world.state ?? 'open',
        draft: false,
        head: {
          ref: world.headRef ?? 'feature/x',
          sha: world.headSha ?? VERDICT_HEAD,
          repo: { id: 1, full_name: world.headRepository ?? repo },
        },
        base: { ref: base },
        user: { login: 'team-console-team' },
        labels: [],
        mergeable: true,
        merged_at: null,
        updated_at: '2026-12-25T10:00:00Z',
        html_url: `https://github.com/${repo}/pull/${String(VERDICT_PR)}`,
      });
    }
    if (path === `/repos/${repo}/compare/${base}...${VERDICT_HEAD}` && world.mergeBase !== null) {
      return json(200, { merge_base_commit: { sha: world.mergeBase ?? MERGE_BASE }, commits: [] });
    }
    if (path.endsWith('/files')) {
      return json(
        200,
        (world.files ?? ['apps/web/board.ts']).map((filename) => ({
          filename,
          status: 'modified',
          additions: 1,
          deletions: 0,
          changes: 1,
        })),
      );
    }
    if (
      path.includes('/contents/') &&
      world.projectYml !== undefined &&
      call.url.searchParams.get('ref') === base
    ) {
      return json(200, {
        type: 'file',
        encoding: 'base64',
        size: world.projectYml.length,
        content: btoa(world.projectYml),
        sha: 'c'.repeat(40),
      });
    }
    if (path.includes('/commits/') && world.checksStatus !== undefined) {
      return json(world.checksStatus, { message: 'Server Error' });
    }
    if (path.endsWith('/check-runs')) {
      const runs = world.runs ?? [{ name: 'lint', status: 'completed', conclusion: 'success' }];
      return json(200, { total_count: runs.length + (world.moreRuns === true ? 1 : 0), check_runs: runs });
    }
    if (path.endsWith('/statuses')) {
      return json(200, []);
    }
    if (path.endsWith('/check-suites')) {
      return json(200, { total_count: 0, check_suites: [] });
    }
    return json(404, { message: 'Not Found' });
  });
  return { github: new ApiGitHub({ fetch: stub.fetch }), stub };
}

const pathOf = (world: ReviewWorld, number: number | string = VERDICT_PR): string =>
  `/api/v1/projects/${world.project.slug}/prs/${String(number)}/review-input`;

async function read(world: ReviewWorld, gitHub: GitHubWorld = {}, path = pathOf(world)) {
  const { github, stub } = gitHubOf(world.repo, gitHub);
  const response = await sendAsJob(world.reviewer, world.reviewToken, 'GET', path, undefined, { github });
  return { response, stub };
}

async function inputOf(world: ReviewWorld, gitHub: GitHubWorld = {}): Promise<ReviewInputDto> {
  const { response } = await read(world, gitHub);
  expect(response.status).toBe(200);
  return (await response.json()) as ReviewInputDto;
}

/** Earlier verdicts of `role` on the world's pull request, oldest first, each from a finished job of its own. */
async function seedVerdicts(
  world: ReviewWorld,
  role: ReviewJobRole,
  bodies: readonly string[],
): Promise<void> {
  const roleKey =
    role === world.role
      ? world.roleKey
      : await registerRoleKey(world.reviewer, role, await generateRoleKey());
  for (const [index, body] of bodies.entries()) {
    const id = newUlid(Date.now());
    const at = `2026-12-2${String(index)}T10:00:00.000Z`;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, created_at, finished_at)
         SELECT ?1, account_id, project_slug, 'review', ?2, 'owner', 'finished', ?3, ?3 FROM jobs WHERE id = ?4`,
      ).bind(id, role, at, world.reviewJobId),
      env.DB.prepare(
        `INSERT INTO verdicts (id, account_id, project_slug, pull_request_id, pr_number, head_sha, role, verdict, body,
           body_sha256, job_id, runner_id, role_key_id, payload, signature, nonce, env, issued_at, created_at, base_ref)
         SELECT ?1, r.account_id, r.slug, p.id, p.number, p.head_sha, ?2, 'approved', ?3, ?4, ?1, ?5, ?6, '{}', ?7, substr(?1, 5), 'x',
           ?8, ?8, 'dev'
         FROM pull_requests p JOIN projects r ON r.slug = p.project_slug WHERE r.slug = ?9`,
      ).bind(
        id,
        role,
        body,
        'c'.repeat(64),
        world.reviewer.id,
        roleKey.id,
        's'.repeat(86),
        at,
        world.project.slug,
      ),
    ]);
  }
}

beforeEach(async () => {
  await cancelJobsInFlight();
});

describe('GET …/prs/:number/review-input', () => {
  it('answers the running review job what it reviews, uncached', async () => {
    const world = await seedReviewWorld({ role: 'security' });
    const { response } = await read(world, {
      title: 'Board  opens\nonce',
      files: ['apps/web/board.ts', 'apps/api/src/auth/session.ts'],
      runs: [
        { name: 'lint', status: 'completed', conclusion: 'success' },
        { name: 'e2e', status: 'in_progress', conclusion: null },
      ],
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const input = (await response.json()) as ReviewInputDto;
    expect(input).toMatchObject({
      number: VERDICT_PR,
      role: 'security',
      title: 'Board opens once',
      body: '## Summary\nLoads once.',
      body_truncated: false,
      base: 'dev',
      branch: 'feature/x',
      head_sha: VERDICT_HEAD,
      merge_base: MERGE_BASE,
      draft: false,
      checks: { state: 'pending', failing: [], pending: ['e2e'], passing: ['lint'] },
      items: [],
      previous_verdicts: [],
      previous_verdicts_more: false,
    });
    expect(input.security_reasons).toEqual([
      'sensitive path: apps/api/src/auth/session.ts',
      expect.stringContaining('linked to no item'),
    ]);
  });

  it('reads the merge base and the security paths of the base branch the review is for', async () => {
    const world = await seedReviewWorld({ role: 'security', baseRef: 'stage' });
    const { response } = await read(world, {
      base: 'stage',
      projectYml: 'security_paths:\n  - docs/**\n',
      files: ['docs/plan.md'],
    });
    expect(response.status).toBe(200);
    const input = (await response.json()) as ReviewInputDto;
    expect(input).toMatchObject({ base: 'stage', merge_base: MERGE_BASE });
    expect(input.security_reasons).toContainEqual(expect.stringContaining('docs/plan.md'));
  });

  it('names the linked items, and the base branch’s own security paths', async () => {
    const world = await seedReviewWorld();
    const { key } = await seedItem(world.project);
    await seedPrLink(world.project, key, VERDICT_PR);
    const input = await inputOf(world, { projectYml: 'security_paths:\n  - apps/web/**\n' });
    expect(input.items).toEqual([key]);
    expect(input.security_reasons).toEqual([expect.stringContaining('apps/web/board.ts')]);
  });

  it('leaves out the author’s section for the owner and masks secrets', async () => {
    const world = await seedReviewWorld();
    const input = await inputOf(world, {
      title: `Use ${GITHUB_TOKEN}`,
      body: `## Summary\nToken ${GITHUB_TOKEN}\n\n## For the owner\nOnly for you.\n\n## Tests\nRan them.\n\n## For the owner\nNot shown to you.`,
    });
    expect(JSON.stringify(input)).not.toContain(GITHUB_TOKEN);
    expect(input.body).toContain('[redacted:');
    expect(input.body).toContain('## Tests\nRan them.');
    expect(input.body).not.toContain('Only for you');
    // The page shows the owner the first section alone, so a second one is the reviewer's to see.
    expect(input.body).toContain('Not shown to you.');
  });

  it('cleans the branch name and its earlier verdicts like the rest', async () => {
    const world = await seedReviewWorld({ role: 'qa' });
    await seedVerdicts(world, 'qa', [`Saw ${GITHUB_TOKEN}`]);
    const input = await inputOf(world, { headRef: 'feature/\u202Ex' });
    expect(input.branch).toBe('feature/x');
    expect(input.previous_verdicts[0]?.body).toMatch(/^Saw \[redacted:/);
  });

  it('cuts a long body and says so; an empty one is empty', async () => {
    const world = await seedReviewWorld();
    const long = await inputOf(world, { body: 'x'.repeat(30_000) });
    expect(long.body_truncated).toBe(true);
    expect(Array.from(long.body)).toHaveLength(20_000);
    expect(await inputOf(world, { body: null })).toMatchObject({ body: '', body_truncated: false });
  });

  it('answers its own role’s earlier verdicts, newest first, and says when there are more', async () => {
    const world = await seedReviewWorld({ role: 'qa' });
    await seedVerdicts(world, 'security', ['of another role']);
    await seedVerdicts(world, 'qa', ['one', 'two']);
    const few = await inputOf(world);
    expect(few.previous_verdicts).toEqual([
      expect.objectContaining({ body: 'two', head_sha: VERDICT_HEAD, base: 'dev', verdict: 'approved' }),
      expect.objectContaining({ body: 'one' }),
    ]);
    expect(few.previous_verdicts_more).toBe(false);
    expect(JSON.stringify(few)).not.toContain('of another role');
  });

  it('answers at most five of them', async () => {
    const world = await seedReviewWorld({ role: 'qa' });
    await seedVerdicts(world, 'qa', ['1', '2', '3', '4', '5', '6']);
    const input = await inputOf(world);
    expect(input.previous_verdicts.map((verdict) => verdict.body)).toEqual(['6', '5', '4', '3', '2']);
    expect(input.previous_verdicts_more).toBe(true);
  });

  it('never takes checks it could not read whole as passing', async () => {
    const world = await seedReviewWorld();
    expect((await inputOf(world, { moreRuns: true })).checks.state).toBe('unknown');
    expect((await inputOf(world, { checksStatus: 500 })).checks).toEqual({
      state: 'unknown',
      failing: [],
      pending: [],
      passing: [],
    });
    const failed = [{ name: 'lint', status: 'completed', conclusion: 'failure' }];
    expect((await inputOf(world, { runs: failed, moreRuns: true })).checks.state).toBe('fail');
  });

  it('refuses another pull request the same way whether it exists or not, without reading GitHub', async () => {
    const world = await seedReviewWorld();
    await env.DB.prepare(
      `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url,
         updated_at, synced_at)
       SELECT project_slug, '77', 77, title, 'feature/y', head_sha, base_ref, state, url, updated_at, synced_at
       FROM pull_requests WHERE project_slug = ?1`,
    )
      .bind(world.project.slug)
      .run();
    const bodies: unknown[] = [];
    for (const number of [77, 78]) {
      const { response, stub } = await read(world, {}, pathOf(world, number));
      expect(response.status).toBe(403);
      const { type, title, detail } = (await response.json()) as Record<string, unknown>;
      bodies.push({ type, title, detail });
      expect(stub.calls).toEqual([]);
    }
    expect(bodies[0]).toEqual(bodies[1]);
  });

  it('refuses a review that is not started, and one that has ended', async () => {
    const claimed = await seedReviewWorld({ start: false });
    expect(await slugOf((await read(claimed)).response)).toBe('review-input-refused');
    await cancelJobsInFlight();
    expect((await read(claimed)).response.status).toBeGreaterThanOrEqual(401);
  });

  it('refuses the owner and the job that asked for the review', async () => {
    const world = await seedReviewWorld();
    const owner = await send('GET', pathOf(world));
    expect({ status: owner.status, slug: await slugOf(owner) }).toEqual({
      status: 403,
      slug: 'review-input-refused',
    });
    const parent = await sendAsJob(world.parent.runner, world.parent.jobToken, 'GET', pathOf(world));
    expect({ status: parent.status, slug: await slugOf(parent) }).toEqual({
      status: 403,
      slug: 'review-input-refused',
    });
  });

  it.each<[string, GitHubWorld, number, string]>([
    ['the head moved', { headSha: 'd'.repeat(40) }, 409, 'verdict-stale-head'],
    ['the base changed', { base: 'main' }, 409, 'verdict-stale-head'],
    ['it was closed', { state: 'closed' }, 409, 'pull-request-not-open'],
    ['its head is a fork’s', { headRepository: 'someone/fork' }, 409, 'pull-request-fork'],
    ['the head shares no commit with its base', { mergeBase: null }, 409, 'pull-request-no-merge-base'],
    ['GitHub has no such pull request', { missing: true }, 404, 'pull-request-not-found'],
  ])('answers none of the text when %s', async (_case, gitHub, status, slug) => {
    const world = await seedReviewWorld();
    const { response } = await read(world, { ...gitHub, title: 'Unseen', body: 'Unseen' });
    const text = await response.clone().text();
    expect({ status: response.status, slug: await slugOf(response) }).toEqual({ status, slug });
    expect(text).not.toContain('Unseen');
  });

  it('answers 404 when the console holds no such pull request, though GitHub does', async () => {
    const world = await seedReviewWorld();
    await env.DB.prepare(`DELETE FROM pull_requests WHERE project_slug = ?1`).bind(world.project.slug).run();
    const { response } = await read(world, { title: 'Unseen', body: 'Unseen' });
    const text = await response.clone().text();
    expect({ status: response.status, slug: await slugOf(response) }).toEqual({
      status: 404,
      slug: 'pull-request-not-found',
    });
    expect(text).not.toContain('Unseen');
  });

  it('limits the reads of one job', async () => {
    const world = await seedReviewWorld();
    await inOneRateWindow(async () => {
      await inputOf(world);
      await env.DB.prepare(`UPDATE rate_limits SET count = ?1 WHERE key = ?2`)
        .bind(REVIEW_INPUT_READS_PER_WINDOW, `review-input:job:${world.reviewJobId}`)
        .run();
      const { response, stub } = await read(world);
      expect(response.status).toBe(429);
      expect(response.headers.get('Retry-After')).not.toBeNull();
      expect(stub.calls).toEqual([]);
    });
  });

  it('answers the job its own verdict once it is given', async () => {
    const world = await seedReviewWorld();
    expect((await submitVerdict(world, await signedSubmission(world, { body: 'Given.' }))).status).toBe(201);
    expect((await inputOf(world)).previous_verdicts).toEqual([expect.objectContaining({ body: 'Given.' })]);
  });
});
