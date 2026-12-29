import {
  GitHubAppAuth,
  MOCK_FIXTURES,
  createMockGitHub,
  requestBudgetError,
  type FetchLike,
  type MockFixtures,
} from '@worker/github';
import { VcsError, type RepoRef } from '@worker/vcs';
import { GitHubVcsAdapter } from './adapter';

// #463 against @worker/github's mock GitHub: the real app flow (JWT, installation lookup, read-only per-repository
// mint) with only the transport faked. Every read and every refusal of the adapter.

const EDGE = 'geeera/vcs-edge';
const SHA = 'abcdefabcdefabcdefabcdefabcdefabcdefabcd';

const edgeFixtures: MockFixtures = {
  repositories: {
    ...MOCK_FIXTURES.repositories,
    [EDGE]: {
      installationId: 1001,
      repository: {
        id: 900077,
        full_name: EDGE,
        private: true,
        default_branch: 'main',
        html_url: `https://github.com/${EDGE}`,
        owner: { login: 'geeera', id: 100001 },
      },
      files: { 'big.txt': 'x'.repeat(64), 'bin.dat': 'ÿ' },
      pulls: [
        {
          id: 77,
          number: 7,
          title: 'A pull request with an unexpected shape',
          state: 'open',
          updated_at: '2026-11-01T00:00:00Z',
          head: { ref: 'feature/x', sha: 'not-a-sha' },
          base: { ref: 'main' },
        },
      ],
    },
  },
};

interface Harness {
  readonly adapter: GitHubVcsAdapter;
  /** Requests that were not the app's own (installation lookup, mint). */
  readonly reads: () => string[];
}

async function harness(world: MockFixtures = edgeFixtures): Promise<Harness> {
  const mock = await createMockGitHub(world);
  const calls: string[] = [];
  const counted: FetchLike = async (input, init) => {
    calls.push(`${init.method ?? 'GET'} ${new URL(input).pathname}${new URL(input).search}`);
    return mock.fetch(input, init);
  };
  const auth = new GitHubAppAuth(mock.credentials, { fetch: mock.fetch });
  return {
    adapter: new GitHubVcsAdapter({ fetch: counted, auth }),
    reads: () => calls.filter((call) => call.startsWith('GET /repos/') && !call.endsWith('/installation')),
  };
}

const ref = (fullName: string, externalId: string | null = null): RepoRef => {
  const [owner = '', name = ''] = fullName.split('/');
  return { provider: 'github', owner, name, externalId };
};

const TC = ref('geeera/team-console', '900001');

async function vcsError(promise: Promise<unknown>): Promise<VcsError> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof VcsError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a VcsError');
}

describe('GitHubVcsAdapter reads', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await harness();
  });

  it('describes the provider', () => {
    expect(h.adapter.provider).toBe('github');
    expect(h.adapter.capabilities()).toEqual({
      mergeMethods: ['merge', 'squash', 'rebase'],
      draft: true,
      checkRuns: true,
      fileSizeLimit: 1024 * 1024,
    });
  });

  it('reads the repository, with its page built from the name', async () => {
    await expect(h.adapter.repository(TC)).resolves.toEqual({
      externalId: '900001',
      fullName: 'geeera/team-console',
      defaultBranch: 'dev',
      visibility: 'public',
      htmlUrl: 'https://github.com/geeera/team-console',
    });
    await expect(h.adapter.repository(ref(EDGE))).resolves.toMatchObject({ visibility: 'private' });
  });

  it('refuses a repository whose id is no longer the registered one (409 vcs-repository-changed)', async () => {
    const error = await vcsError(h.adapter.repository(ref('geeera/team-console', '123')));
    expect(error.kind).toBe('conflict');
    expect(error.problem).toMatchObject({ type: 'vcs-repository-changed', status: 409 });
  });

  it('reads a branch, null for one that does not exist or is not a branch name', async () => {
    const branch = await h.adapter.branches.get(TC, 'dev');
    expect(branch).toMatchObject({ name: 'dev', protected: false });
    expect(branch?.sha).toMatch(/^[0-9a-f]{40}$/);
    await expect(h.adapter.branches.get(TC, 'nope')).resolves.toBeNull();
    const before = h.reads().length;
    await expect(h.adapter.branches.get(TC, '../../issues')).resolves.toBeNull();
    expect(h.reads().length, 'an invalid name is never sent').toBe(before);
  });

  it('lists branches one page at a time', async () => {
    const page = await h.adapter.branches.list(TC);
    expect(page.items.map((branch) => branch.name)).toEqual(['dev']);
    expect(page.nextPage).toBeNull();
    expect(h.reads().at(-1)).toBe('GET /repos/geeera/team-console/branches?per_page=30&page=1');
  });

  it('reads a file at a revision as bytes and text', async () => {
    const file = await h.adapter.files.read(TC, '.product-team/project.yml', 'dev', 64 * 1024);
    expect(file).not.toBe('not-found');
    expect(file).not.toBe('too-large');
    if (typeof file === 'string') {
      return;
    }
    expect(file.path).toBe('.product-team/project.yml');
    expect(file.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(file.text).toContain('name: Team Console');
    expect(file.bytes.byteLength).toBe(file.size);
    expect(h.reads().at(-1)).toBe(
      'GET /repos/geeera/team-console/contents/.product-team/project.yml?ref=dev',
    );
  });

  it('answers not-found for a missing path or a directory, too-large past max', async () => {
    await expect(h.adapter.files.read(TC, 'no/such.md', 'dev', 1024)).resolves.toBe('not-found');
    await expect(h.adapter.files.read(TC, '.product-team', 'dev', 1024)).resolves.toBe('not-found');
    await expect(h.adapter.files.read(ref(EDGE), 'big.txt', 'main', 63)).resolves.toBe('too-large');
    await expect(h.adapter.files.read(ref(EDGE), 'big.txt', 'main', 64)).resolves.toMatchObject({ size: 64 });
    await expect(h.adapter.files.read(ref(EDGE), 'bin.dat', 'main', 64)).resolves.toMatchObject({
      size: 2,
      text: '\u00ff',
    });
  });

  it('refuses a traversal, an empty segment or a bad revision before any request', async () => {
    const before = h.reads().length;
    await expect(h.adapter.files.read(TC, '../secrets', 'dev', 10)).rejects.toThrow();
    await expect(h.adapter.files.read(TC, 'docs//x', 'dev', 10)).rejects.toThrow();
    await expect(h.adapter.files.read(TC, 'a.md', 'dev?x=1', 10)).rejects.toThrow(RangeError);
    await expect(h.adapter.files.read(TC, 'a.md', 'dev', -1)).rejects.toThrow(RangeError);
    expect(h.reads().length).toBe(before);
  });

  it('reads one pull request whatever its state, null for an unknown number', async () => {
    await expect(h.adapter.pullRequests.get(TC, 92)).resolves.toEqual({
      externalId: '920001',
      number: 92,
      title: 'feat(#131): CI state for each open pull request on the board',
      state: 'open',
      draft: false,
      headRef: 'feature/board-ci-state',
      headSha: '92b1ab0092b1ab0092b1ab0092b1ab0092b1ab00',
      baseRef: 'dev',
      headRepository: 'geeera/team-console',
      authorLogin: 'geeera',
      url: 'https://github.com/geeera/team-console/pull/92',
      updatedAt: '2026-10-03T12:00:00.000Z',
      openedAt: null,
      mergedAt: null,
    });
    await expect(h.adapter.pullRequests.get(TC, 38)).resolves.toMatchObject({
      state: 'merged',
      mergedAt: '2026-09-20T11:00:00.000Z',
    });
    await expect(h.adapter.pullRequests.get(TC, 9999)).resolves.toBeNull();
    await expect(h.adapter.pullRequests.get(TC, 0)).rejects.toThrow(RangeError);
  });

  it('lists pull requests by state and base, one page, with the next page when GitHub names one', async () => {
    const open = await h.adapter.pullRequests.list(TC, { state: 'open' }, { perPage: 2 });
    expect(open.items.map((pull) => pull.number)).toEqual([176, 92]);
    expect(open.nextPage).toBe(2);
    const last = await h.adapter.pullRequests.list(TC, { state: 'open' }, { perPage: 2, page: 3 });
    expect(last.items.map((pull) => pull.number)).toEqual([40]);
    expect(last.nextPage).toBeNull();
    const closed = await h.adapter.pullRequests.list(TC, { state: 'closed', base: 'dev' });
    expect(closed.items.map((pull) => [pull.number, pull.state])).toEqual([[38, 'merged']]);
    await expect(h.adapter.pullRequests.list(TC, { state: 'all', base: 'main' })).resolves.toEqual({
      items: [],
      nextPage: null,
    });
    expect(h.reads().at(-1)).toBe(
      'GET /repos/geeera/team-console/pulls?state=all&base=main&per_page=30&page=1',
    );
  });

  it('refuses a page size past 100 and a bad base before any request', async () => {
    const before = h.reads().length;
    await expect(h.adapter.pullRequests.list(TC, { state: 'open' }, { perPage: 101 })).rejects.toThrow(
      RangeError,
    );
    await expect(h.adapter.pullRequests.list(TC, { state: 'open' }, { page: 0 })).rejects.toThrow(RangeError);
    await expect(h.adapter.pullRequests.list(TC, { state: 'open', base: 'a..b' })).rejects.toThrow(
      RangeError,
    );
    expect(h.reads().length).toBe(before);
  });

  it('lists the changed files of a pull request', async () => {
    const page = await h.adapter.pullRequests.files(TC, 92, { perPage: 100 });
    expect(page.items).toEqual([
      {
        path: 'libs/worker/read-models/src/lib/ci-state.ts',
        previousPath: null,
        status: 'added',
        additions: 80,
        deletions: 0,
      },
      {
        path: 'apps/api/src/read-models/project-reads.ts',
        previousPath: null,
        status: 'modified',
        additions: 40,
        deletions: 3,
      },
      {
        path: 'apps/console/src/old-ci.ts',
        previousPath: 'apps/console/src/ci.ts',
        status: 'renamed',
        additions: 0,
        deletions: 0,
      },
    ]);
    await expect(h.adapter.pullRequests.files(TC, 91)).resolves.toEqual({ items: [], nextPage: null });
    expect((await vcsError(h.adapter.pullRequests.files(TC, 9999))).kind).toBe('not-found');
  });

  it("summarises a head's CI from its latest check runs", async () => {
    await expect(h.adapter.ci.status(TC, '92b1ab0092b1ab0092b1ab0092b1ab0092b1ab00')).resolves.toBe(
      'pending',
    );
    await expect(h.adapter.ci.status(TC, '45a1c0de45a1c0de45a1c0de45a1c0de45a1c0de')).resolves.toBe(
      'success',
    );
    await expect(h.adapter.ci.status(TC, '40fa11ed40fa11ed40fa11ed40fa11ed40fa11ed')).resolves.toBe(
      'failure',
    );
    await expect(h.adapter.ci.status(TC, SHA)).resolves.toBe('none');
    await expect(h.adapter.ci.status(TC, 'HEAD')).rejects.toThrow(RangeError);
  });

  it('answers 502 github-unexpected (unavailable) for an item GitHub sent in another shape', async () => {
    const error = await vcsError(h.adapter.pullRequests.get(ref(EDGE), 7));
    expect(error.kind).toBe('unavailable');
    expect(error.problem).toMatchObject({ type: 'github-unexpected', status: 502 });
  });

  it('is forbidden on a repository the app is not installed on (409 github-app-not-installed)', async () => {
    const error = await vcsError(h.adapter.repository(ref('geeera/not-installed')));
    expect(error.kind).toBe('forbidden');
    expect(error.problem.type).toBe('github-app-not-installed');
  });

  it('refuses a ref of another provider', async () => {
    await expect(h.adapter.repository({ ...TC, provider: 'gitlab' })).rejects.toThrow(TypeError);
  });
});

describe('GitHubVcsAdapter error kinds', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await harness();
  });

  it.each([
    ['geeera/mock-rate-limited', 'rate-limited', 'github-rate-limit', 429],
    ['geeera/mock-unavailable', 'unavailable', 'github-unavailable', 502],
    ['geeera/mock-redirect-off-host', 'unavailable', 'github-unexpected', 502],
  ] as const)('%s → %s (%s %d)', async (repo, kind, type, status) => {
    const error = await vcsError(h.adapter.pullRequests.list(ref(repo), { state: 'open' }));
    expect(error.kind).toBe(kind);
    expect(error.problem).toMatchObject({ type, status });
  });

  it('keeps the rate limit wait', async () => {
    const error = await vcsError(h.adapter.repository(ref('geeera/mock-rate-limited')));
    expect(error.retryAfter).toBe(42);
  });

  it('is forbidden when GitHub keeps refusing the token', async () => {
    const error = await vcsError(h.adapter.repository(ref('geeera/mock-token-rejected')));
    expect(error.kind).toBe('forbidden');
    expect(error.problem.type).toBe('github-auth');
  });

  describe('the merge base of a head and its base branch (#1567)', () => {
    const HEAD = 'a'.repeat(40);
    const BASE = 'b'.repeat(40);

    async function comparing(status: number, body: unknown) {
      const mock = await createMockGitHub(edgeFixtures);
      const asked: string[] = [];
      const adapter = new GitHubVcsAdapter({
        auth: new GitHubAppAuth(mock.credentials, { fetch: mock.fetch }),
        fetch: async (input) => {
          const url = new URL(input);
          asked.push(`${url.pathname}${url.search}`);
          return new Response(JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json' },
          });
        },
      });
      return { adapter, asked };
    }

    it('reads it without the changed files, the branch name as one path segment', async () => {
      // Page 2 of a short branch lists no commits, and still names the merge base.
      const { adapter, asked } = await comparing(200, { merge_base_commit: { sha: BASE }, commits: [] });
      await expect(adapter.pullRequests.mergeBase(TC, 'release/1.x', HEAD)).resolves.toBe(BASE);
      expect(asked).toEqual([`/repos/geeera/team-console/compare/release%2F1.x...${HEAD}?per_page=1&page=2`]);
    });

    it('is null when GitHub finds none', async () => {
      const { adapter } = await comparing(404, { message: 'No common ancestor' });
      await expect(adapter.pullRequests.mergeBase(TC, 'dev', HEAD)).resolves.toBeNull();
    });

    it('refuses an answer without a commit sha', async () => {
      for (const body of [{}, { merge_base_commit: null }, { merge_base_commit: { sha: 'dev' } }]) {
        const { adapter } = await comparing(200, body);
        const error = await vcsError(adapter.pullRequests.mergeBase(TC, 'dev', HEAD));
        expect(error.problem).toMatchObject({ type: 'github-unexpected', status: 502 });
      }
    });

    it('asks nothing for a bad branch name or sha', async () => {
      const { adapter, asked } = await comparing(200, {});
      await expect(adapter.pullRequests.mergeBase(TC, 'dev...main', HEAD)).rejects.toThrow(RangeError);
      await expect(adapter.pullRequests.mergeBase(TC, 'dev', 'main')).rejects.toThrow(RangeError);
      expect(asked).toEqual([]);
    });
  });

  it('answers github-unexpected for a next link off api.github.com, never a last page (#481)', async () => {
    const mock = await createMockGitHub(edgeFixtures);
    const auth = new GitHubAppAuth(mock.credentials, { fetch: mock.fetch });
    const adapter = new GitHubVcsAdapter({
      auth,
      fetch: async (input, init) => {
        const response = await mock.fetch(input, init);
        const link = response.headers.get('link');
        if (link === null) {
          return response;
        }
        const headers = new Headers(response.headers);
        headers.set('link', link.replace('https://api.github.com', 'https://evil.example'));
        return new Response(response.body, { status: response.status, headers });
      },
    });
    const error = await vcsError(adapter.pullRequests.list(TC, { state: 'open' }, { perPage: 2 }));
    expect(error.kind).toBe('unavailable');
    expect(error.problem).toMatchObject({ type: 'github-unexpected', status: 502 });
    // The page with no next link at all is still the last one.
    await expect(
      adapter.pullRequests.list(TC, { state: 'open' }, { perPage: 2, page: 3 }),
    ).resolves.toMatchObject({
      nextPage: null,
    });
  });

  it('passes a budget that refuses as unavailable, without a request', async () => {
    const mock = await createMockGitHub(edgeFixtures);
    const auth = new GitHubAppAuth(mock.credentials, { fetch: mock.fetch });
    let sent = 0;
    const adapter = new GitHubVcsAdapter({
      auth,
      fetch: async (input, init) => {
        if (new URL(input).pathname.startsWith('/repos/geeera/team-console/pulls')) {
          throw requestBudgetError();
        }
        sent += 1;
        return mock.fetch(input, init);
      },
    });
    const error = await vcsError(adapter.pullRequests.list(TC, { state: 'open' }));
    expect(error.kind).toBe('unavailable');
    expect(error.problem.type).toBe('github-request-budget');
    expect(sent).toBe(0);
  });
});

describe('GitHubVcsAdapter writes (until #309 3b)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await harness();
  });

  it.each([
    [
      'pullRequests.create',
      (a: GitHubVcsAdapter) =>
        a.pullRequests.create(TC, { head: 'feature/x', base: 'dev', title: 't', body: 'b' }),
    ],
    ['pullRequests.updateBranch', (a: GitHubVcsAdapter) => a.pullRequests.updateBranch(TC, 92)],
    ['pullRequests.comment', (a: GitHubVcsAdapter) => a.pullRequests.comment(TC, 92, 'hello')],
    [
      'pullRequests.merge',
      (a: GitHubVcsAdapter) => a.pullRequests.merge(TC, 92, { method: 'squash', expectedHeadSha: SHA }),
    ],
    ['credentials.gitToken', (a: GitHubVcsAdapter) => a.credentials.gitToken(TC, 'write', 3600)],
  ] as const)('%s throws 403 vcs-write-forbidden and sends nothing', async (operation, call) => {
    const before = h.reads().length;
    const error = await vcsError(call(h.adapter));
    expect(error.kind).toBe('forbidden');
    expect(error.problem).toMatchObject({
      type: 'vcs-write-forbidden',
      status: 403,
      detail: `${operation} is not available yet`,
    });
    expect(h.reads().length).toBe(before);
  });
});

// #1556: the merge judgement's live reads, over a scripted GitHub behind the mock's real token flow.
describe('GitHubVcsAdapter reads for the merge judgement', () => {
  type Scripted = (path: string, search: URLSearchParams) => Response | null;

  async function scripted(answer: Scripted): Promise<{ adapter: GitHubVcsAdapter; reads: string[] }> {
    const mock = await createMockGitHub(edgeFixtures);
    const auth = new GitHubAppAuth(mock.credentials, { fetch: mock.fetch });
    const reads: string[] = [];
    const adapter = new GitHubVcsAdapter({
      auth,
      fetch: async (input, init) => {
        const url = new URL(input);
        const scriptedAnswer = new Headers(init.headers).has('authorization')
          ? answer(url.pathname, url.searchParams)
          : null;
        if (scriptedAnswer === null) {
          return mock.fetch(input, init);
        }
        reads.push(`${url.pathname}${url.search}`);
        return scriptedAnswer;
      },
    });
    return { adapter, reads };
  }

  const json = (body: unknown, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
  const P = '/repos/geeera/team-console';
  const pull = {
    id: 7001,
    number: 7,
    title: 'A change',
    state: 'open',
    draft: true,
    body: 'Closes #412',
    labels: [{ name: 'security' }, { name: 'kind:feature' }],
    mergeable: false,
    updated_at: '2026-12-20T10:00:00Z',
    head: { ref: 'fix/412-x', sha: SHA, repo: { id: 900001, full_name: 'geeera/team-console' } },
    base: { ref: 'dev' },
    user: { login: 'acme-team[bot]' },
  };

  it('reads a pull request with its body, labels, mergeability and head repository id', async () => {
    const { adapter } = await scripted((path) => (path === `${P}/pulls/7` ? json(pull) : null));
    await expect(adapter.pullRequests.detail(TC, 7)).resolves.toMatchObject({
      number: 7,
      draft: true,
      body: 'Closes #412',
      labels: ['security', 'kind:feature'],
      mergeable: false,
      headRepositoryId: '900001',
      authorLogin: 'acme-team[bot]',
    });
    const computing = await scripted((path) =>
      path === `${P}/pulls/7` ? json({ ...pull, mergeable: null, body: null, labels: [] }) : null,
    );
    await expect(computing.adapter.pullRequests.detail(TC, 7)).resolves.toMatchObject({
      mergeable: null,
      body: '',
      labels: [],
    });
  });

  it('refuses a pull request of an unexpected shape rather than reading it partly', async () => {
    const { adapter } = await scripted((path) =>
      path === `${P}/pulls/7` ? json({ ...pull, mergeable: 'yes' }) : null,
    );
    const error = await vcsError(adapter.pullRequests.detail(TC, 7));
    expect(error.problem.type).toBe('github-unexpected');
  });

  it('pages reviews, comments and events by number and keeps the times as sent', async () => {
    const { adapter, reads } = await scripted((path) => {
      if (path === `${P}/pulls/7/reviews`) {
        return json(
          [
            {
              id: 1,
              user: { login: 'acme-review[bot]', type: 'Bot' },
              state: 'APPROVED',
              body: 'QA: APPROVED',
              commit_id: SHA,
              submitted_at: '2026-12-20T10:00:00Z',
            },
            { id: 2, user: null, state: 'PENDING', body: null, commit_id: SHA },
          ],
          { link: `<https://api.github.com${P}/pulls/7/reviews?per_page=100&page=2>; rel="next"` },
        );
      }
      if (path === `${P}/issues/7/comments`) {
        return json([
          {
            id: 5,
            user: { login: 'acme-team[bot]', type: 'Bot' },
            body: 'x',
            created_at: '2026-12-20T10:00:00Z',
            updated_at: '2026-12-20T10:00:00Z',
          },
        ]);
      }
      if (path === `${P}/issues/7/events`) {
        return json([{ event: 'unlabeled', label: { name: 'security' } }, { event: 'comment_deleted' }]);
      }
      return null;
    });
    const reviews = await adapter.pullRequests.reviews(TC, 7, { perPage: 100 });
    expect(reviews.nextPage).toBe(2);
    expect(reviews.items).toEqual([
      {
        id: 1,
        login: 'acme-review[bot]',
        userType: 'Bot',
        state: 'APPROVED',
        body: 'QA: APPROVED',
        commitId: SHA,
        submittedAt: '2026-12-20T10:00:00Z',
      },
      { id: 2, login: null, userType: null, state: 'PENDING', body: '', commitId: SHA, submittedAt: null },
    ]);
    await expect(adapter.issues.comments(TC, 7, { perPage: 100 })).resolves.toEqual({
      items: [
        {
          id: 5,
          login: 'acme-team[bot]',
          userType: 'Bot',
          body: 'x',
          createdAt: '2026-12-20T10:00:00Z',
          updatedAt: '2026-12-20T10:00:00Z',
        },
      ],
      nextPage: null,
    });
    await expect(adapter.issues.events(TC, 7, { perPage: 100 })).resolves.toEqual({
      items: [
        { event: 'unlabeled', labelName: 'security' },
        { event: 'comment_deleted', labelName: null },
      ],
      nextPage: null,
    });
    expect(reads).toEqual([
      `${P}/pulls/7/reviews?per_page=100&page=1`,
      `${P}/issues/7/comments?per_page=100&page=1`,
      `${P}/issues/7/events?per_page=100&page=1`,
    ]);
  });

  it('reads an issue, telling a pull request apart, and null for none', async () => {
    const { adapter } = await scripted((path) => {
      if (path === `${P}/issues/412`) {
        return json({ number: 412, labels: [{ name: 'security' }] });
      }
      if (path === `${P}/issues/9`) {
        return json({ number: 9, labels: [], pull_request: { url: 'x' } });
      }
      if (path === `${P}/issues/10`) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      return null;
    });
    await expect(adapter.issues.get(TC, 412)).resolves.toEqual({
      number: 412,
      isPullRequest: false,
      labels: ['security'],
    });
    await expect(adapter.issues.get(TC, 9)).resolves.toMatchObject({ isPullRequest: true });
    await expect(adapter.issues.get(TC, 10)).resolves.toBeNull();
  });

  it('reads check runs, statuses and suites up to the page limit and says when GitHub had more', async () => {
    const runs = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        name: `job-${String(from + i)}`,
        status: 'completed',
        conclusion: 'success',
      }));
    const { adapter, reads } = await scripted((path, search) => {
      const page = Number(search.get('page'));
      if (path === `${P}/commits/${SHA}/check-runs`) {
        return json({ total_count: 301, check_runs: runs((page - 1) * 100, 100) });
      }
      if (path === `${P}/commits/${SHA}/statuses`) {
        return json([{ context: 'deploy', state: 'success' }]);
      }
      if (path === `${P}/commits/${SHA}/check-suites`) {
        return json({
          total_count: 1,
          check_suites: [{ id: 3, app: { slug: 'github-actions' }, status: 'queued' }],
        });
      }
      return null;
    });
    const checks = await adapter.ci.checks(TC, SHA, 3);
    expect(checks.runs.items).toHaveLength(300);
    expect(checks.runs.complete).toBe(false);
    expect(checks.statuses).toEqual({ items: [{ context: 'deploy', state: 'success' }], complete: true });
    expect(checks.suites).toEqual({
      items: [{ id: 3, appSlug: 'github-actions', status: 'queued' }],
      complete: true,
    });
    expect(reads.filter((read) => read.includes('/check-runs'))).toEqual([
      `${P}/commits/${SHA}/check-runs?filter=latest&per_page=100&page=1`,
      `${P}/commits/${SHA}/check-runs?filter=latest&per_page=100&page=2`,
      `${P}/commits/${SHA}/check-runs?filter=latest&per_page=100&page=3`,
    ]);
  });

  it('refuses a sha or a page limit it cannot use before any request', async () => {
    const { adapter, reads } = await scripted(() => json({}));
    await expect(adapter.ci.checks(TC, 'not-a-sha', 3)).rejects.toThrow(RangeError);
    await expect(adapter.ci.checks(TC, SHA, 0)).rejects.toThrow(RangeError);
    expect(reads).toEqual([]);
  });
});

describe('GitHubVcsAdapter review edit history (#1556)', () => {
  interface GraphqlCall {
    readonly query: string;
    readonly variables: Record<string, unknown>;
  }

  async function graphqlScripted(
    answer: (call: GraphqlCall, index: number) => Response,
  ): Promise<{ adapter: GitHubVcsAdapter; calls: GraphqlCall[] }> {
    const mock = await createMockGitHub(edgeFixtures);
    const auth = new GitHubAppAuth(mock.credentials, { fetch: mock.fetch });
    const calls: GraphqlCall[] = [];
    const adapter = new GitHubVcsAdapter({
      auth,
      fetch: async (input, init) => {
        if (new URL(input).pathname !== '/graphql') {
          return mock.fetch(input, init);
        }
        expect(init.method).toBe('POST');
        const call = JSON.parse(String(init.body)) as GraphqlCall;
        calls.push(call);
        return answer(call, calls.length - 1);
      },
    });
    return { adapter, calls };
  }

  const json = (body: unknown): Response =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

  const node = (id: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    fullDatabaseId: String(id),
    state: 'COMMENTED',
    submittedAt: '2026-12-20T10:00:00Z',
    author: { __typename: 'Bot', login: 'acme-review' },
    lastEditedAt: null,
    includesCreatedEdit: false,
    userContentEdits: { totalCount: 0 },
    ...extra,
  });

  const page = (
    nodes: readonly unknown[],
    next: string | null = null,
    databaseId = 900001,
  ): Record<string, unknown> => ({
    data: {
      repository: {
        databaseId,
        pullRequest: {
          reviews: { pageInfo: { hasNextPage: next !== null, endCursor: next ?? 'end' }, nodes },
        },
      },
    },
  });

  it('reads one fixed query per 100 reviews with variables, and spells a bot as REST does', async () => {
    const { adapter, calls } = await graphqlScripted((_call, index) =>
      index === 0 ? json(page([node(6506847355)], 'c1')) : json(page([node(2, { author: null })])),
    );
    const read = await adapter.pullRequests.reviewEdits(TC, 7, 3);
    expect(read).toEqual({
      complete: true,
      items: [
        {
          id: 6506847355,
          login: 'acme-review[bot]',
          state: 'COMMENTED',
          submittedAt: '2026-12-20T10:00:00Z',
          edited: false,
        },
        { id: 2, login: null, state: 'COMMENTED', submittedAt: '2026-12-20T10:00:00Z', edited: false },
      ],
    });
    expect(calls.map((call) => call.variables)).toEqual([
      { owner: 'geeera', name: 'team-console', number: 7, after: null },
      { owner: 'geeera', name: 'team-console', number: 7, after: 'c1' },
    ]);
    expect(calls[0]?.query).toBe(calls[1]?.query);
    expect(calls[0]?.query).toContain('reviews(first: 100, after: $after)');
    expect(calls[0]?.query).not.toContain('geeera');
  });

  it.each([
    ['lastEditedAt', { lastEditedAt: '2026-12-20T11:00:00Z' }],
    ['includesCreatedEdit', { includesCreatedEdit: true }],
    ['a user content edit', { userContentEdits: { totalCount: 1 } }],
    ['no edit count', { userContentEdits: null }],
  ])('takes %s alone as an edit', async (_name, mark) => {
    const { adapter } = await graphqlScripted(() => json(page([node(1, mark)])));
    const read = await adapter.pullRequests.reviewEdits(TC, 7, 3);
    expect(read.items[0]?.edited).toBe(true);
  });

  it('keeps a human login as sent and a node without an id as id null; a null node is edited', async () => {
    const { adapter } = await graphqlScripted(() =>
      json(
        page([
          node(1, { author: { __typename: 'User', login: 'dev-lead' } }),
          node(2, { fullDatabaseId: null }),
          null,
        ]),
      ),
    );
    const read = await adapter.pullRequests.reviewEdits(TC, 7, 3);
    expect(read.items.map((item) => [item.id, item.login, item.edited])).toEqual([
      [1, 'dev-lead', false],
      [null, 'acme-review[bot]', false],
      [null, null, true],
    ]);
  });

  it('says when GitHub had more than the pages read', async () => {
    const { adapter, calls } = await graphqlScripted((_call, index) =>
      json(page([node(index + 1)], `c${String(index + 1)}`)),
    );
    const read = await adapter.pullRequests.reviewEdits(TC, 7, 3);
    expect(read.complete).toBe(false);
    expect(read.items).toHaveLength(3);
    expect(calls).toHaveLength(3);
  });

  it('refuses a repository whose id is not the registered one (409 vcs-repository-changed)', async () => {
    const { adapter } = await graphqlScripted(() => json(page([node(1)], null, 123)));
    const error = await vcsError(adapter.pullRequests.reviewEdits(TC, 7, 3));
    expect(error.kind).toBe('conflict');
    expect(error.problem.type).toBe('vcs-repository-changed');
  });

  it.each([
    ['GraphQL errors at 200', () => json({ data: null, errors: [{ type: 'NOT_FOUND', message: 'x' }] })],
    ['no pull request', () => json({ data: { repository: { databaseId: 900001, pullRequest: null } } })],
    ['no repository', () => json({ data: { repository: null } })],
    [
      'a next page without a cursor',
      () =>
        json({
          data: {
            repository: {
              databaseId: 900001,
              pullRequest: { reviews: { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [] } },
            },
          },
        }),
    ],
    ['a node of another shape', () => json(page([node(1, { fullDatabaseId: 1.5 })]))],
    ['an id past a safe integer', () => json(page([node(1, { fullDatabaseId: '99999999999999999' })]))],
    ['an outage', () => new Response('{}', { status: 502 })],
  ])('fails as unavailable on %s', async (_name, answer) => {
    const { adapter } = await graphqlScripted(answer);
    const error = await vcsError(adapter.pullRequests.reviewEdits(TC, 7, 3));
    expect(error.kind).toBe('unavailable');
  });

  it('refuses a number or a page limit it cannot use before any request', async () => {
    const { adapter, calls } = await graphqlScripted(() => json({}));
    await expect(adapter.pullRequests.reviewEdits(TC, 0, 3)).rejects.toThrow(RangeError);
    await expect(adapter.pullRequests.reviewEdits(TC, 7, 0)).rejects.toThrow(RangeError);
    expect(calls).toEqual([]);
  });
});
