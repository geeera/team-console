import { FakeGitHubOAuth } from './fake-github-oauth';

const PULLS = 'https://api.github.com/repos/geeera/team-console/pulls?state=open';

function fake(): FakeGitHubOAuth {
  return new FakeGitHubOAuth({ clientId: 'client', clientSecret: 'secret' });
}

describe('FakeGitHubOAuth pulls', () => {
  it('answers 404 for a repository never seeded, so the api mock keeps its list', async () => {
    const response = await fake().fetch(PULLS, { method: 'GET' });
    expect(response.status).toBe(404);
  });

  it('serves the seeded pull requests', async () => {
    const server = fake();
    server.seedPulls('geeera/team-console', [{ number: 177, state: 'open' }]);
    const response = await server.fetch(PULLS, { method: 'GET' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ number: 177, state: 'open' }]);
  });

  it('serves one seeded pull request by its number, and 404 for another (#1556)', async () => {
    const server = fake();
    server.seedPulls('geeera/team-console', [{ number: 177, state: 'open', body: '## For the owner\nx' }]);
    const one = await server.fetch('https://api.github.com/repos/geeera/team-console/pulls/177', {
      method: 'GET',
    });
    expect(one.status).toBe(200);
    expect(await one.json()).toEqual({ number: 177, state: 'open', body: '## For the owner\nx' });
    expect(
      (await server.fetch('https://api.github.com/repos/geeera/team-console/pulls/178', { method: 'GET' }))
        .status,
    ).toBe(404);
  });

  it('answers 404 again after clearPulls, whatever the repository case', async () => {
    const server = fake();
    server.seedPulls('geeera/team-console', [{ number: 177, state: 'open' }]);
    server.clearPulls('Geeera/Team-Console');
    const response = await server.fetch(PULLS, { method: 'GET' });
    expect(response.status).toBe(404);
  });

  it('leaves other repositories seeded on clearPulls', async () => {
    const server = fake();
    server.seedPulls('geeera/team-console', [{ number: 177, state: 'open' }]);
    server.seedPulls('geeera/other', [{ number: 1, state: 'open' }]);
    server.clearPulls('geeera/other');
    const response = await server.fetch(PULLS, { method: 'GET' });
    expect(response.status).toBe(200);
  });
});

describe('FakeGitHubOAuth repository-wide comments (#1327 S4)', () => {
  const LIST =
    'https://api.github.com/repos/geeera/history/issues/comments?sort=created&direction=asc&per_page=2';

  it('answers 404 for a repository with no seeded thread, so the api mock keeps its list', async () => {
    expect((await fake().fetch(LIST, { method: 'GET' })).status).toBe(404);
  });

  it('lists every thread oldest first with unique ids, the author id and the issue, paged', async () => {
    const server = fake();
    for (const number of [1, 2]) {
      server.seedIssue({ repo: 'geeera/history', number, title: `#${String(number)}`, author: 'geeera' });
    }
    server.addComment('geeera/history', 2, {
      body: '/approve',
      author: 'geeera',
      authorId: 1001,
      createdAt: 1_000,
    });
    server.addComment('geeera/history', 1, { body: '/reject', author: 'geeera', createdAt: 2_000 });
    server.addComment('geeera/history', 1, { body: 'later', author: 'other', authorId: 7, createdAt: 3_000 });
    const first = await server.fetch(LIST, { method: 'GET' });
    const page = (await first.json()) as Record<string, unknown>[];
    expect(page.map((comment) => comment['body'])).toEqual(['/approve', '/reject']);
    expect(page[0]?.['user']).toEqual({ login: 'geeera', id: 1001, type: 'User' });
    expect(page[1]?.['user']).toEqual({ login: 'geeera', type: 'User' });
    expect(page[0]?.['issue_url']).toBe('https://api.github.com/repos/geeera/history/issues/2');
    expect(new Set(page.map((comment) => comment['id'])).size).toBe(2);
    expect(first.headers.get('Link')).toContain('page=2');
    const second = await server.fetch(`${LIST}&page=2`, { method: 'GET' });
    expect(((await second.json()) as unknown[]).length).toBe(1);
    expect(second.headers.get('Link')).toBeNull();
  });

  it('forgets the seeded threads of one repository on clearIssues', async () => {
    const server = fake();
    server.seedIssue({ repo: 'geeera/history', number: 1, title: '#1', author: 'geeera' });
    server.seedIssue({ repo: 'geeera/other', number: 1, title: '#1', author: 'geeera' });
    server.clearIssues('Geeera/History');
    expect((await server.fetch(LIST, { method: 'GET' })).status).toBe(404);
    const other = 'https://api.github.com/repos/geeera/other/issues/1';
    expect((await server.fetch(other, { method: 'GET' })).status).toBe(200);
  });
});

describe('FakeGitHubOAuth commits (#1173)', () => {
  const SHA = 'a'.repeat(40);
  const TREE = `https://api.github.com/repos/geeera/design-board/git/trees/${SHA}?recursive=1`;
  const blobUrl = (sha: string): string =>
    `https://api.github.com/repos/geeera/design-board/git/blobs/${sha}`;

  it('answers 404 for a commit never seeded, so the api keeps the mock tree', async () => {
    expect((await fake().fetch(TREE, { method: 'GET' })).status).toBe(404);
  });

  it('lists only the changed files at the seeded sha and serves their bytes, raw or base64', async () => {
    const server = fake();
    await server.seedCommit('Geeera/Design-Board', SHA, { 'docs/x/design.json': '{"a":1}\n' });
    const tree = (await (await server.fetch(TREE, { method: 'GET' })).json()) as {
      sha: string;
      tree: { path: string; sha: string; size: number; type: string }[];
    };
    expect(tree.sha).toBe(SHA);
    expect(tree.tree).toHaveLength(1);
    const [entry] = tree.tree;
    expect(entry).toMatchObject({ path: 'docs/x/design.json', type: 'blob', size: 8 });

    const raw = await server.fetch(blobUrl(entry?.sha ?? ''), {
      method: 'GET',
      headers: { Accept: 'application/vnd.github.raw' },
    });
    expect(await raw.text()).toBe('{"a":1}\n');
    const json = (await (await server.fetch(blobUrl(entry?.sha ?? ''), { method: 'GET' })).json()) as {
      encoding: string;
      content: string;
    };
    expect(json.encoding).toBe('base64');
    expect(atob(json.content)).toBe('{"a":1}\n');
    expect((await server.fetch(blobUrl('b'.repeat(40)), { method: 'GET' })).status).toBe(404);
  });

  it('refuses a sha that is not 40 hex characters', async () => {
    await expect(fake().seedCommit('geeera/design-board', 'HEAD', {})).rejects.toThrow(/40 hex/);
  });
});
