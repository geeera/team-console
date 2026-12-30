import { env } from 'cloudflare:test';
import { isGateMissingCode, isGateSecurityCode, type GateDto } from '@shared/contracts';
import { ApiGitHub } from '../github';
import { fetchApi } from '../testing/access-kit';
import { json, localEnv, stubGitHub, type GitHubCall, type StubGitHub } from '../testing/github-kit';
import { localJobHeader } from '../testing/local-job-kit';
import { seedAccountProject, seedSessionUser, sendAsSession } from '../testing/session-kit';
import { jobActor, seedGitHubProject } from '../testing/tracker-kit';
import { GITHUB_GATE_BUDGET } from './github-judgement';

// #1556 S1.1–S1.10: the merge judgement of a project still on GitHub Issues through the whole app — auth, the
// route, the scripted GitHub and the page cache. `@worker/gate` pins each rule; these cases pin what the route reads
// and answers.

const P = '/api/v1/projects';
const NUMBER = 7;
const HEAD = 'c'.repeat(40);
const NEW_HEAD = 'd'.repeat(40);
const BASE_SHA = 'e'.repeat(40);
const REVIEWER = 'acme-review[bot]';
const RECORDER = 'acme-team[bot]';
const CONSOLE_BOT = 'team-console-test[bot]';
const AT = '2026-12-20T10:00:00Z';
const CONFIG = `team:\n  reviewer_logins: [${REVIEWER}]\n`;

let repoIdCounter = 1_500_000;

interface World {
  readonly repoId: number;
  projectYml?: string | null;
  headSha?: string;
  draft?: boolean;
  mergeable?: boolean | null;
  state?: 'open' | 'closed';
  author?: string;
  body?: string;
  headRef?: string;
  baseRef?: string;
  headRepoId?: number;
  labels?: readonly string[];
  files?: readonly string[];
  moreFiles?: boolean;
  reviews?: readonly Record<string, unknown>[];
  /** Review pages: every page answers `reviews` and says another follows, up to this many. */
  reviewPages?: number;
  comments?: readonly Record<string, unknown>[];
  events?: Readonly<Record<number, readonly Record<string, unknown>[]>>;
  issues?: Readonly<Record<number, { readonly labels: readonly string[] }>>;
  checkRuns?: readonly Record<string, unknown>[];
  /** Check-run total GitHub claims (more than the runs listed: more pages). */
  checkRunTotal?: number;
  /** A path whose read answers 503. */
  failing?: RegExp;
  /** Review bodies whose edit history says they were edited. */
  editedBodies?: readonly string[];
  /** Edit-history pages: every page says another follows, up to this many. */
  historyPages?: number;
}

/** GitHub's GraphQL answer to the reviews' edit-history query, from the world's reviews. */
function historyAnswer(world: World, call: GitHubCall): Response {
  const request = JSON.parse(call.body ?? '{}') as { query?: string; variables?: { after?: string | null } };
  expect(request.query).toContain('reviews(first: 100, after: $after)');
  const after = request.variables?.after ?? null;
  const page = after === null ? 1 : Number(after.slice(1)) + 1;
  const pages = world.historyPages ?? 1;
  const nodes =
    page === 1
      ? (world.reviews ?? []).map((review) => {
          const user = review['user'] as { login: string; type: string };
          const edited = world.editedBodies?.includes(String(review['body'])) === true;
          return {
            fullDatabaseId: String(review['id']),
            state: review['state'],
            submittedAt: review['submitted_at'],
            author: {
              __typename: user.type,
              login: user.type === 'Bot' ? user.login.replace(/\[bot\]$/, '') : user.login,
            },
            lastEditedAt: edited ? '2026-12-20T12:00:00Z' : null,
            includesCreatedEdit: false,
            userContentEdits: { totalCount: edited ? 1 : 0 },
          };
        })
      : [];
  return json(200, {
    data: {
      repository: {
        databaseId: world.repoId,
        pullRequest: {
          reviews: { pageInfo: { hasNextPage: page < pages, endCursor: `c${String(page)}` }, nodes },
        },
      },
    },
  });
}

function review(body: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: Math.floor(Math.random() * 1_000_000) + 1,
    user: { login: REVIEWER, type: 'Bot' },
    state: 'COMMENTED',
    body,
    commit_id: HEAD,
    submitted_at: AT,
    ...extra,
  };
}

function record(item: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: item,
    user: { login: RECORDER, type: 'Bot' },
    body: `<!-- product-team:pr-link #${String(item)} -->\nLinked.`,
    created_at: AT,
    updated_at: AT,
    ...extra,
  };
}

/** Everything a passing judgement needs: a recorded link to #412, both approvals on the head, green CI. */
function passingWorld(repoId: number, overrides: Partial<World> = {}): World {
  return {
    repoId,
    projectYml: CONFIG,
    reviews: [review('QA: APPROVED'), review('REVIEW: APPROVED')],
    comments: [record(412)],
    issues: { 412: { labels: [] } },
    checkRuns: [{ name: 'build', status: 'completed', conclusion: 'success' }],
    ...overrides,
  };
}

function contentsOf(text: string): Response {
  const bytes = new TextEncoder().encode(text);
  return json(200, {
    type: 'file',
    size: bytes.length,
    sha: 'f'.repeat(40),
    encoding: 'base64',
    content: btoa(String.fromCharCode(...bytes)),
  });
}

function scriptedGitHub(world: World, repo: string): StubGitHub {
  return stubGitHub((call: GitHubCall) => {
    const path = call.url.pathname;
    const page = Number(call.url.searchParams.get('page') ?? '1');
    const R = `/repos/${repo}`;
    if (world.failing?.test(path) === true) {
      return json(503, { message: 'unavailable' });
    }
    if (path === R) {
      return json(200, { id: world.repoId, full_name: repo, default_branch: 'dev', private: true });
    }
    if (path === '/graphql') {
      return historyAnswer(world, call);
    }
    if (path === `${R}/pulls/${String(NUMBER)}`) {
      return json(200, {
        id: 50_007,
        number: NUMBER,
        title: 'A change',
        state: world.state ?? 'open',
        draft: world.draft ?? false,
        body: world.body ?? '',
        labels: (world.labels ?? []).map((name) => ({ name })),
        mergeable: world.mergeable === undefined ? true : world.mergeable,
        head: {
          ref: world.headRef ?? 'fix/412-change',
          sha: world.headSha ?? HEAD,
          repo: { id: world.headRepoId ?? world.repoId, full_name: repo },
        },
        base: { ref: world.baseRef ?? 'dev' },
        user: { login: world.author ?? 'dev-person' },
        merged_at: null,
        updated_at: AT,
        html_url: `https://github.com/${repo}/pull/${String(NUMBER)}`,
      });
    }
    if (path === `${R}/branches/${world.baseRef ?? 'dev'}`) {
      return json(200, { name: 'dev', commit: { sha: BASE_SHA }, protected: true });
    }
    if (path === `${R}/contents/.product-team/project.yml`) {
      expect(call.url.searchParams.get('ref'), 'project.yml is read at the base commit').toBe(BASE_SHA);
      return world.projectYml === null || world.projectYml === undefined
        ? json(404, { message: 'Not Found' })
        : contentsOf(world.projectYml);
    }
    if (path === `${R}/pulls/${String(NUMBER)}/files`) {
      const next = world.moreFiles === true ? { Link: `<${call.url.origin}${path}?page=2>; rel="next"` } : {};
      const files = (world.files ?? ['docs/a.md']).map((filename) => ({
        filename,
        status: 'modified',
        additions: 1,
        deletions: 0,
      }));
      return json(200, files, next);
    }
    if (path === `${R}/pulls/${String(NUMBER)}/reviews`) {
      const pages = world.reviewPages ?? 1;
      const next =
        page < pages ? { Link: `<${call.url.origin}${path}?page=${String(page + 1)}>; rel="next"` } : {};
      return json(200, page === 1 ? (world.reviews ?? []) : [], next);
    }
    if (path === `${R}/issues/${String(NUMBER)}/comments`) {
      return json(200, world.comments ?? []);
    }
    const events = /\/issues\/(\d+)\/events$/.exec(path);
    if (events !== null) {
      return json(200, world.events?.[Number(events[1])] ?? []);
    }
    const issue = /\/issues\/(\d+)$/.exec(path);
    if (issue !== null) {
      const found = world.issues?.[Number(issue[1])];
      return found === undefined
        ? json(404, { message: 'Not Found' })
        : json(200, { number: Number(issue[1]), labels: found.labels.map((name) => ({ name })) });
    }
    if (path.endsWith('/check-runs')) {
      const runs = world.checkRuns ?? [];
      return json(200, {
        total_count: world.checkRunTotal ?? runs.length,
        check_runs: page === 1 ? runs : [],
      });
    }
    if (path.endsWith('/statuses')) {
      return json(200, []);
    }
    if (path.endsWith('/check-suites')) {
      return json(200, { total_count: 0, check_suites: [] });
    }
    return json(404, { message: 'Not Found' });
  });
}

/** A project on GitHub Issues with its repository id recorded, as setup leaves it. */
async function githubProject(): Promise<{ slug: string; repo: string; repoId: number }> {
  const slug = await seedGitHubProject();
  repoIdCounter += 1;
  await env.DB.prepare('UPDATE projects SET repo_id = ?2 WHERE slug = ?1').bind(slug, repoIdCounter).run();
  return { slug, repo: `acme/${slug}`, repoId: repoIdCounter };
}

const recordersFor = (repoId: number): string => JSON.stringify({ [String(repoId)]: RECORDER });

interface Read {
  readonly response: Response;
  readonly stub: StubGitHub;
}

async function readGate(
  project: { slug: string; repo: string; repoId: number },
  world: World,
  options: { readonly github?: ApiGitHub; readonly query?: string; readonly recorders?: string | null } = {},
): Promise<Read & { readonly github: ApiGitHub }> {
  const stub = scriptedGitHub(world, project.repo);
  const github = options.github ?? new ApiGitHub({ fetch: stub.fetch });
  if (options.github !== undefined) {
    // A shared ApiGitHub keeps its own fetch; the world is swapped behind it.
    current.stub = stub;
  }
  const recorders = options.recorders === undefined ? recordersFor(project.repoId) : options.recorders;
  const response = await fetchApi(
    `${P}/${project.slug}/prs/${String(NUMBER)}/gate${options.query ?? ''}`,
    localEnv(recorders === null ? { LINK_RECORDERS: undefined } : { LINK_RECORDERS: recorders }),
    { github },
  );
  return { response, stub: options.github === undefined ? stub : current.stub, github };
}

/** An ApiGitHub whose GitHub is whichever world the last `readGate` set: one isolate's cache across reads. */
const current: { stub: StubGitHub } = { stub: stubGitHub(() => json(404, {})) };
const sharedGitHub = (): ApiGitHub =>
  new ApiGitHub({ fetch: async (input, init) => current.stub.fetch(input, init) });

async function gateOf(
  project: { slug: string; repo: string; repoId: number },
  world: World,
): Promise<GateDto> {
  const { response } = await readGate(project, world);
  expect(response.status).toBe(200);
  return (await response.json()) as GateDto;
}

describe('GET …/prs/:number/gate for a project on GitHub Issues (#1556)', () => {
  it('passes with both current approvals, a recorded link and green CI, judged by the GitHub-era gate (S1.1)', async () => {
    const project = await githubProject();
    const body = await gateOf(project, passingWorld(project.repoId));
    expect(body).toMatchObject({
      passed: true,
      required: ['QA', 'REVIEW'],
      missing: [],
      security_reasons: [],
      ci: { state: 'pass' },
      base: 'dev',
      head_sha: HEAD,
      base_sha: BASE_SHA,
      source: 'github',
      gate_source: 'github',
      mergeable: 'clean',
      draft: false,
      missing_codes: [],
      security_codes: [],
      merge_blockers: ['off'],
      // No review block on the base: the plugin's defaults, QA and REVIEW always.
      policy: { configured: false, qa: 'always', reviewer: 'always' },
    });
    expect(Number.isNaN(Date.parse(body.judged_at))).toBe(false);
  });

  it('keeps 409 tracker-not-cut-over for a job, which the plugin reads as “judge it yourself”', async () => {
    const project = await githubProject();
    const path = `${P}/${project.slug}/prs/${String(NUMBER)}/gate`;
    const stub = scriptedGitHub(passingWorld(project.repoId), project.repo);
    const response = await fetchApi(path, localEnv(), {
      github: new ApiGitHub({ fetch: stub.fetch }),
      headers: { Authorization: localJobHeader(jobActor('qa'), path) },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ type: expect.stringMatching(/\/tracker-not-cut-over$/) });
    expect(stub.reads(), 'a refused job read reaches no GitHub').toHaveLength(0);
  });

  it('refuses with a code for project.yml saying tracker: console, or unreadable (S1.2)', async () => {
    const project = await githubProject();
    const consoleTracker = await gateOf(
      project,
      passingWorld(project.repoId, { projectYml: `${CONFIG}tracker: console\n` }),
    );
    expect(consoleTracker).toMatchObject({ passed: false, missing_codes: ['refused-tracker-console'] });

    const unreadable = await gateOf(project, passingWorld(project.repoId, { failing: /\/contents\// }));
    expect(unreadable).toMatchObject({ passed: false, missing_codes: ['refused-config-unreadable'] });
  });

  it('refuses without a counted reviewer, never counting the author or the console’s own bot (S1.3)', async () => {
    const project = await githubProject();
    const none = await gateOf(project, passingWorld(project.repoId, { projectYml: '' }));
    expect(none).toMatchObject({ passed: false, missing_codes: ['refused-no-reviewers'] });

    const ownBot = await gateOf(
      project,
      passingWorld(project.repoId, { projectYml: `team:\n  reviewer_logins: [${CONSOLE_BOT}]\n` }),
    );
    expect(ownBot.missing_codes).toEqual(['refused-no-reviewers']);

    const author = await gateOf(project, passingWorld(project.repoId, { author: REVIEWER }));
    expect(author.missing_codes).toEqual(['refused-no-reviewers']);
  });

  it('counts a dismissed CHANGES REQUESTED over an older approval and refuses past three pages (S1.4)', async () => {
    const project = await githubProject();
    const dismissed = await gateOf(
      project,
      passingWorld(project.repoId, {
        reviews: [
          review('QA: APPROVED', { id: 1 }),
          review('REVIEW: APPROVED', { id: 2 }),
          review('QA: CHANGES REQUESTED', {
            id: 3,
            state: 'DISMISSED',
            submitted_at: '2026-12-20T11:00:00Z',
          }),
        ],
      }),
    );
    expect(dismissed).toMatchObject({ passed: false, missing_codes: ['qa-changes'] });

    const long = await gateOf(project, passingWorld(project.repoId, { reviewPages: 4 }));
    expect(long).toMatchObject({ passed: false, missing_codes: ['refused-reviews-unread'] });
  });

  it('names failing and pending checks as one clean line each (#1567)', async () => {
    const project = await githubProject();
    const body = await gateOf(
      project,
      passingWorld(project.repoId, {
        checkRuns: [
          { name: 'lint\n  and\u200b more', status: 'completed', conclusion: 'failure' },
          { name: 'e2e\n desktop', status: 'queued', conclusion: null },
        ],
      }),
    );
    expect(body.ci).toEqual({ state: 'fail', failing: ['lint and more'], pending: ['e2e desktop'] });
  });

  it('never passes on CI it could not read whole, and blocks drafts and conflicts (S1.5)', async () => {
    const project = await githubProject();
    const noChecks = await gateOf(project, passingWorld(project.repoId, { checkRuns: [] }));
    // No check at all is CI missing, as `pr gate` words it: pending, never passed.
    expect(noChecks).toMatchObject({
      passed: false,
      ci: { state: 'pending' },
      missing_codes: ['ci-pending'],
    });

    const morePages = await gateOf(project, passingWorld(project.repoId, { checkRunTotal: 1000 }));
    expect(morePages).toMatchObject({ passed: false, ci: { state: 'unknown' } });

    const draft = await gateOf(project, passingWorld(project.repoId, { draft: true, mergeable: false }));
    expect(draft).toMatchObject({ passed: false, draft: true, mergeable: 'conflict' });
    expect(draft.missing_codes).toEqual(['pr-draft', 'pr-conflict']);

    const fork = await gateOf(project, passingWorld(project.repoId, { headRepoId: 1 }));
    expect(fork.missing_codes).toEqual(['fork-head']);
  });

  it('requires SECURITY when the link records cannot be trusted or there is no recorder (S1.6)', async () => {
    const project = await githubProject();
    const edited = await gateOf(
      project,
      passingWorld(project.repoId, { comments: [record(412, { updated_at: '2026-12-21T10:00:00Z' })] }),
    );
    expect(edited).toMatchObject({ passed: false, required: ['QA', 'REVIEW', 'SECURITY'] });
    expect(edited.security_codes).toEqual(['links-untrusted']);

    const deleted = await gateOf(
      project,
      passingWorld(project.repoId, { events: { [NUMBER]: [{ event: 'comment_deleted' }] } }),
    );
    expect(deleted.security_codes).toEqual(['links-untrusted']);

    const removedLabel = await gateOf(
      project,
      passingWorld(project.repoId, {
        events: { 412: [{ event: 'unlabeled', label: { name: 'security' } }] },
      }),
    );
    expect(removedLabel.security_codes).toEqual(['security-label-removed']);

    const named = await gateOf(
      project,
      passingWorld(project.repoId, {
        body: 'Closes #99',
        issues: { 412: { labels: [] }, 99: { labels: [] } },
      }),
    );
    expect(named.security_codes).toEqual(['link-unrecorded']);

    for (const recorders of [null, 'not json', JSON.stringify({ '1': RECORDER })]) {
      const { response } = await readGate(project, passingWorld(project.repoId), { recorders });
      const body = (await response.json()) as GateDto;
      expect(body.security_codes, String(recorders)).toEqual(['links-untrusted']);
      expect(body.passed).toBe(false);
    }
  });

  it('requires SECURITY for a labelled linked issue and for files past the first hundred', async () => {
    const project = await githubProject();
    const labelled = await gateOf(
      project,
      passingWorld(project.repoId, { issues: { 412: { labels: ['security'] } } }),
    );
    expect(labelled.security_codes).toEqual(['security-label']);

    const long = await gateOf(project, passingWorld(project.repoId, { moreFiles: true }));
    expect(long.security_codes).toContain('files-unlisted');
  });

  it('answers a read within 60 s from the page cache, unless the head moved or ?fresh=1 asks (S1.9)', async () => {
    const project = await githubProject();
    const github = sharedGitHub();
    const first = await readGate(project, passingWorld(project.repoId), { github });
    expect(first.response.status).toBe(200);

    const cached = await readGate(project, passingWorld(project.repoId, { checkRuns: [] }), { github });
    expect(((await cached.response.json()) as GateDto).ci.state, 'the cached judgement').toBe('pass');
    expect(cached.stub.reads().map((call) => call.url.pathname)).toEqual([
      `/repos/${project.repo}`,
      `/repos/${project.repo}/pulls/${String(NUMBER)}`,
    ]);

    const moved = await readGate(
      project,
      passingWorld(project.repoId, { headSha: NEW_HEAD, checkRuns: [] }),
      { github },
    );
    expect(((await moved.response.json()) as GateDto).head_sha).toBe(NEW_HEAD);

    const fresh = await readGate(project, passingWorld(project.repoId, { checkRuns: [] }), {
      github,
      query: '?fresh=1',
    });
    // #1567: anything but a pass comes with the names behind it.
    expect(((await fresh.response.json()) as GateDto).ci).toMatchObject({
      state: 'pending',
      failing: [],
      pending: expect.any(Array) as unknown,
    });

    const invalid = await readGate(project, passingWorld(project.repoId), { github, query: '?fresh=yes' });
    expect(invalid.response.status).toBe(400);
  });

  it('judges again when the PR is retargeted at the same head (S1.9)', async () => {
    const project = await githubProject();
    const github = sharedGitHub();
    const loose = await readGate(project, passingWorld(project.repoId, { baseRef: 'loose' }), { github });
    expect((await loose.response.json()) as GateDto).toMatchObject({ passed: true, base: 'loose' });

    const strict = 'security_paths: ["docs/**"]\n' + CONFIG;
    const back = await readGate(project, passingWorld(project.repoId, { projectYml: strict }), { github });
    expect((await back.response.json()) as GateDto).toMatchObject({
      passed: false,
      base: 'dev',
      missing_codes: ['security-none'],
    });
  });

  it.each([/\/statuses$/, /\/check-suites$/])(
    'never passes when CI at %s cannot be read (S1.5)',
    async (failing) => {
      const project = await githubProject();
      const { response } = await readGate(project, passingWorld(project.repoId, { failing }));
      expect((await response.json()) as GateDto).toMatchObject({
        passed: false,
        missing_codes: ['ci-unknown'],
      });
    },
  );

  it('never caches a judgement resting on a failed read', async () => {
    const project = await githubProject();
    const github = sharedGitHub();
    const failed = await readGate(project, passingWorld(project.repoId, { failing: /\/reviews$/ }), {
      github,
    });
    expect(((await failed.response.json()) as GateDto).missing_codes).toEqual(['refused-reviews-unread']);
    const next = await readGate(project, passingWorld(project.repoId), { github });
    expect(((await next.response.json()) as GateDto).passed).toBe(true);
  });

  it('reads the edit history after the reviews, one query, and passes on verdicts as they were posted', async () => {
    const project = await githubProject();
    const { response, stub } = await readGate(project, passingWorld(project.repoId));
    expect(((await response.json()) as GateDto).passed).toBe(true);
    const paths = stub.reads().map((call) => call.url.pathname);
    const history = paths.indexOf('/graphql');
    expect(paths.filter((path) => path === '/graphql')).toHaveLength(1);
    expect(history).toBeGreaterThan(
      paths.lastIndexOf(`/repos/${project.repo}/pulls/${String(NUMBER)}/reviews`),
    );
    expect(stub.reads()[history]?.method).toBe('POST');
  });

  it('counts no verdict up to an edited review, with per-role codes, and a verdict posted again counts', async () => {
    const project = await githubProject();
    const edited = await gateOf(
      project,
      passingWorld(project.repoId, { editedBodies: ['REVIEW: APPROVED'] }),
    );
    expect(edited).toMatchObject({ passed: false, missing_codes: ['qa-unchecked', 'review-unchecked'] });
    expect(edited.missing[0]).toMatch(
      /^QA: no verdict that can be checked as posted \(review \d+ by acme-review\[bot\] at 2026-12-20T10:00:00Z: it was edited after it was posted, so no verdict submitted up to it counts\): post a new one$/,
    );
    const later = '2026-12-20T11:00:00Z';
    const reposted = await gateOf(
      project,
      passingWorld(project.repoId, {
        editedBodies: ['REVIEW: APPROVED'],
        reviews: [
          review('QA: APPROVED'),
          review('REVIEW: APPROVED'),
          review('QA: APPROVED\n', { submitted_at: later }),
          review('REVIEW: APPROVED\n', { submitted_at: later }),
        ],
      }),
    );
    expect(reposted).toMatchObject({ passed: true, missing_codes: [] });
  });

  it('sends no GraphQL query when no counted login submitted a review', async () => {
    const project = await githubProject();
    const { response, stub } = await readGate(
      project,
      passingWorld(project.repoId, {
        reviews: [review('QA: APPROVED', { user: { login: 'dev-lead', type: 'User' } })],
      }),
    );
    expect(((await response.json()) as GateDto).missing_codes).toEqual(['qa-none', 'review-none']);
    expect(stub.reads().some((call) => call.url.pathname === '/graphql')).toBe(false);
  });

  it('counts no verdict when the edit history cannot be read, and never caches that judgement', async () => {
    const project = await githubProject();
    const github = sharedGitHub();
    const failed = await readGate(project, passingWorld(project.repoId, { failing: /^\/graphql$/ }), {
      github,
    });
    const body = (await failed.response.json()) as GateDto;
    expect(body).toMatchObject({
      passed: false,
      verdicts: {},
      missing_codes: ['qa-history-unread', 'review-history-unread'],
    });
    expect(body.missing[0]).toBe(
      "QA: no verdict that can be checked as posted (the reviews' edit history could not be read: unavailable): " +
        "try again, and if it keeps failing run the gate where GitHub's GraphQL API is reachable",
    );
    const next = await readGate(project, passingWorld(project.repoId), { github });
    expect(((await next.response.json()) as GateDto).passed).toBe(true);
  });

  it('counts no verdict when the edit history runs past three pages', async () => {
    const project = await githubProject();
    const body = await gateOf(project, passingWorld(project.repoId, { historyPages: 4 }));
    expect(body.missing_codes).toEqual(['qa-history-unread', 'review-history-unread']);
    expect(body.missing[0]).toContain('could not be read: more than 300 reviews');
  });

  it('stays within its subrequest budget on the longest read it allows', async () => {
    const project = await githubProject();
    const { response, stub } = await readGate(
      project,
      passingWorld(project.repoId, {
        reviewPages: 3,
        historyPages: 3,
        body: 'Closes #1, closes #2, closes #3',
        comments: [record(412), record(413), record(414)],
        issues: {
          412: { labels: [] },
          413: { labels: [] },
          414: { labels: [] },
          1: { labels: [] },
          2: { labels: [] },
          3: { labels: [] },
        },
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as GateDto;
    // Every read answered within the budget: reviews read whole, CI read whole, the named issues read.
    expect(body.ci.state).toBe('pass');
    expect(body.missing_codes).toEqual(['security-none']);
    expect(body.security_codes).toEqual(['link-unrecorded', 'link-unrecorded', 'link-unrecorded']);
    expect(stub.reads().filter((call) => call.url.pathname === '/graphql')).toHaveLength(3);
    expect(stub.calls.length).toBeLessThanOrEqual(GITHUB_GATE_BUDGET);
  });

  it('answers 404 for a pull request GitHub does not have and a 5xx when the pull request cannot be read', async () => {
    const project = await githubProject();
    const stub = stubGitHub((call) =>
      call.url.pathname === `/repos/${project.repo}`
        ? json(200, { id: project.repoId, full_name: project.repo, default_branch: 'dev', private: true })
        : json(404, { message: 'Not Found' }),
    );
    const missing = await fetchApi(`${P}/${project.slug}/prs/${String(NUMBER)}/gate`, localEnv(), {
      github: new ApiGitHub({ fetch: stub.fetch }),
    });
    expect(missing.status).toBe(404);

    const { response } = await readGate(project, passingWorld(project.repoId, { failing: /\/pulls\/7$/ }));
    expect(response.status).toBeGreaterThanOrEqual(500);
  });

  it('every code it answers is a known one', async () => {
    const project = await githubProject();
    const body = await gateOf(
      project,
      passingWorld(project.repoId, {
        draft: true,
        checkRuns: [],
        body: 'Closes #99',
        files: ['auth/login.ts'],
      }),
    );
    expect(body.missing_codes.length).toBeGreaterThan(0);
    expect(body.missing_codes.every(isGateMissingCode)).toBe(true);
    expect(body.security_codes.every(isGateSecurityCode)).toBe(true);
    expect(body.missing_codes).toHaveLength(body.missing.length);
    expect(body.security_codes).toHaveLength(body.security_reasons.length);
  });
});

describe('who reads the GitHub-tracker judgement (S1.10)', () => {
  it('a member of the account reads it; another account gets 404 and no GitHub read', async () => {
    const member = await seedSessionUser('member');
    repoIdCounter += 1;
    const repoId = repoIdCounter;
    const { slug } = await seedAccountProject(member.account, { repoId });
    const stub = scriptedGitHub(passingWorld(repoId), `acme/${slug}`);
    const path = `${P}/${slug}/prs/${String(NUMBER)}/gate`;
    const read = await sendAsSession(member, 'GET', path, undefined, {
      github: new ApiGitHub({ fetch: stub.fetch }),
    });
    expect(read.status).toBe(200);
    expect(((await read.json()) as GateDto).source).toBe('github');

    const stranger = await seedSessionUser('owner');
    const otherStub = scriptedGitHub(passingWorld(repoId), `acme/${slug}`);
    const refused = await sendAsSession(stranger, 'GET', path, undefined, {
      github: new ApiGitHub({ fetch: otherStub.fetch }),
    });
    expect(refused.status).toBe(404);
    expect(otherStub.reads()).toHaveLength(0);
  });
});
