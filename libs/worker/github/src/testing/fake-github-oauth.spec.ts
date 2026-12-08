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
