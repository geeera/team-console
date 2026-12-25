import { GitHubError, parseRepoName, type FetchLike, type ScopedMintAudit } from '@worker/github';
import { ApiGitHub, fakeGitHubFetch, localIssueThreads, mapGitHubError, setupWriteOf } from './github';
import { localEnv } from './testing/github-kit';

function recording(): { fetch: FetchLike; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetch: async (input) => {
      urls.push(input);
      return new Response(null, { status: 204 });
    },
  };
}

describe('fakeGitHubFetch (GITHUB_FAKE_ORIGIN, local runs only)', () => {
  it('is the real fetch when the variable is not set', () => {
    const base = recording();
    expect(fakeGitHubFetch(localEnv(), base.fetch)).toBe(base.fetch);
  });

  it('is ignored outside ENVIRONMENT=local', () => {
    const base = recording();
    const env = localEnv({ ENVIRONMENT: 'dev', GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' });
    expect(fakeGitHubFetch(env, base.fetch)).toBe(base.fetch);
  });

  it('sends github.com and api.github.com to the fake as /<host><path>', async () => {
    const base = recording();
    const fetch = fakeGitHubFetch(localEnv({ GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' }), base.fetch);

    await fetch('https://github.com/login/oauth/access_token', { method: 'POST' });
    await fetch('https://api.github.com/user?x=1', {});

    expect(base.urls).toEqual([
      'http://127.0.0.1:9999/github.com/login/oauth/access_token',
      'http://127.0.0.1:9999/api.github.com/user?x=1',
    ]);
    await expect(fetch('https://evil.example/', {})).rejects.toThrow(TypeError);
  });

  it.each(['http://192.168.1.10:9999', 'https://fake.example', 'not a url', 'file:///etc/passwd'])(
    'refuses a non-loopback origin %s with 503 github-auth',
    (origin) => {
      expect(() => fakeGitHubFetch(localEnv({ GITHUB_FAKE_ORIGIN: origin }), recording().fetch)).toThrow(
        GitHubError,
      );
    },
  );
});

describe('localIssueThreads (GITHUB_MOCK + GITHUB_FAKE_ORIGIN, #114)', () => {
  const THREAD = 'https://api.github.com/repos/geeera/team-console/issues/22/comments';
  const answer = (status: number, body: unknown): Response => Response.json(body, { status });

  it('is the mock alone without a fake origin, and outside ENVIRONMENT=local', () => {
    const mock: FetchLike = async () => answer(200, []);
    expect(localIssueThreads(localEnv(), mock, recording().fetch)).toBe(mock);
    const dev = localEnv({ ENVIRONMENT: 'dev', GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' });
    expect(localIssueThreads(dev, mock, recording().fetch)).toBe(mock);
  });

  it('reads a thread the fake serves after the mock accepted the token; otherwise keeps the mock answer', async () => {
    const env = localEnv({ GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' });
    const seen: string[] = [];
    const fake: FetchLike = async (input) => {
      seen.push(input);
      return input.includes('/issues/22') ? answer(200, [{ id: 1 }]) : answer(404, {});
    };
    const mock: FetchLike = async (input) =>
      input.includes('/issues/401') ? answer(401, { message: 'Bad credentials' }) : answer(200, []);
    const fetch = localIssueThreads(env, mock, fake);

    await expect((await fetch(THREAD, {})).json()).resolves.toEqual([{ id: 1 }]);
    expect(seen).toEqual([
      'http://127.0.0.1:9999/api.github.com/repos/geeera/team-console/issues/22/comments',
    ]);
    await expect((await fetch(THREAD.replace('/22/', '/7/'), {})).json()).resolves.toEqual([]);
    expect((await fetch(THREAD.replace('/22/', '/401/'), {})).status).toBe(401);
    expect(seen).toHaveLength(2);
    await fetch('https://api.github.com/repos/geeera/team-console', {});
    expect(seen).toHaveLength(2);
  });

  it('reads the open pull requests from the fake once it serves the repository (#277), else the mock', async () => {
    const env = localEnv({ GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' });
    const fake: FetchLike = async (input) =>
      input.includes('geeera/team-console/pulls') ? answer(200, [{ number: 176 }]) : answer(404, {});
    const mock: FetchLike = async () => answer(200, [{ number: 92 }]);
    const fetch = localIssueThreads(env, mock, fake);

    const served = await fetch('https://api.github.com/repos/geeera/team-console/pulls?state=open', {});
    await expect(served.json()).resolves.toEqual([{ number: 176 }]);
    const other = await fetch('https://api.github.com/repos/geeera/fieldnote/pulls?state=open', {});
    await expect(other.json()).resolves.toEqual([{ number: 92 }]);
  });

  it('reads one pull request from the fake when it holds it and the mock let the token in (#1556), else the mock', async () => {
    const env = localEnv({ GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' });
    const fake: FetchLike = async (input) =>
      input.endsWith('geeera/team-console/pulls/176')
        ? answer(200, { number: 176, body: 'faked' })
        : answer(404, {});
    const mock: FetchLike = async (input) => {
      if (input.includes('geeera/locked')) {
        return answer(404, { message: 'Not Found' });
      }
      return input.includes('/pulls/') ? answer(404, { message: 'Not Found' }) : answer(200, { id: 1 });
    };
    const fetch = localIssueThreads(env, mock, fake);

    const one = await fetch('https://api.github.com/repos/geeera/team-console/pulls/176', {});
    await expect(one.json()).resolves.toEqual({ number: 176, body: 'faked' });
    expect((await fetch('https://api.github.com/repos/geeera/team-console/pulls/9', {})).status).toBe(404);
    // A token the mock does not let read the repository never reaches the fake's copy.
    const locked = await fetch('https://api.github.com/repos/geeera/locked/pulls/176', {});
    expect(locked.status).toBe(404);
  });

  it('lays a commit the fake holds over the mock tree, and reads its blobs from the fake (#1173)', async () => {
    const env = localEnv({ GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' });
    const commit = 'c'.repeat(40);
    const changed = 'd'.repeat(40);
    const accepts: (string | null)[] = [];
    const fake: FetchLike = async (input, init) => {
      accepts.push(new Headers(init.headers).get('Accept'));
      if (input.includes(`/git/trees/${commit}`)) {
        return answer(200, { sha: commit, tree: [{ path: 'docs/d.json', sha: changed }] });
      }
      return input.includes(`/git/blobs/${changed}`) ? new Response('{"v":2}') : answer(404, {});
    };
    const mock: FetchLike = async (input) => {
      if (input.includes('/git/trees/')) {
        return answer(200, {
          sha: 'x',
          tree: [
            { path: 'docs/d.json', sha: 'e'.repeat(40) },
            { path: 'docs/keep.png', sha: 'f'.repeat(40) },
          ],
          truncated: false,
        });
      }
      if (input.endsWith('/repos/geeera/design-board')) {
        return answer(200, {});
      }
      return input.includes(`/git/blobs/${'f'.repeat(40)}`) ? new Response('png') : answer(404, {});
    };
    const fetch = localIssueThreads(env, mock, fake);
    const repo = 'https://api.github.com/repos/geeera/design-board';

    const tree = await fetch(`${repo}/git/trees/${commit}?recursive=1`, {});
    await expect(tree.json()).resolves.toEqual({
      sha: 'x',
      tree: [
        { path: 'docs/keep.png', sha: 'f'.repeat(40) },
        { path: 'docs/d.json', sha: changed },
      ],
      truncated: false,
    });
    const other = await fetch(`${repo}/git/trees/${'0'.repeat(40)}?recursive=1`, {});
    expect(((await other.json()) as { tree: unknown[] }).tree).toHaveLength(2);

    const blob = await fetch(`${repo}/git/blobs/${changed}`, {
      headers: { Accept: 'application/vnd.github.raw' },
    });
    expect(await blob.text()).toBe('{"v":2}');
    expect(accepts.at(-1)).toBe('application/vnd.github.raw');
    // A blob the mock has never asks the fake.
    const calls = accepts.length;
    expect(await (await fetch(`${repo}/git/blobs/${'f'.repeat(40)}`, {})).text()).toBe('png');
    expect(accepts).toHaveLength(calls);
  });

  it.each([
    ['unset', undefined],
    ['dev', 'dev'],
    ['stage', 'stage'],
    ['production', 'production'],
    ['Local', 'Local'],
  ])('reads trees and blobs from the mock alone when ENVIRONMENT is %s (#1173)', async (_, environment) => {
    const env = { ...localEnv({ GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' }), ENVIRONMENT: environment };
    const asked: string[] = [];
    const fake: FetchLike = async (input) => {
      asked.push(input);
      return answer(200, { tree: [{ path: 'x', sha: 'y' }] });
    };
    const mock: FetchLike = async () => answer(404, { message: 'Not Found' });
    const fetch = localIssueThreads(env as Parameters<typeof localIssueThreads>[0], mock, fake);
    expect(fetch).toBe(mock);
    const repo = 'https://api.github.com/repos/o/r';
    expect((await fetch(`${repo}/git/trees/${'c'.repeat(40)}`, {})).status).toBe(404);
    expect((await fetch(`${repo}/git/blobs/${'d'.repeat(40)}`, {})).status).toBe(404);
    expect(asked).toEqual([]);
  });

  it('falls back to the mock only on the fake’s 404; another fake failure is not hidden (#1173)', async () => {
    const env = localEnv({ GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' });
    const fake: FetchLike = async () => answer(500, { message: 'boom' });
    const mock: FetchLike = async (input) =>
      input.endsWith('/repos/o/r') ? answer(200, {}) : answer(404, { message: 'Not Found' });
    const fetch = localIssueThreads(env, mock, fake);
    expect((await fetch(`https://api.github.com/repos/o/r/git/blobs/${'d'.repeat(40)}`, {})).status).toBe(
      500,
    );
  });

  it('keeps the mock answer when the mock refuses the token for a tree (#1173)', async () => {
    const env = localEnv({ GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' });
    const fake: FetchLike = async () => answer(200, { tree: [] });
    const mock: FetchLike = async () => answer(401, { message: 'Bad credentials' });
    const fetch = localIssueThreads(env, mock, fake);
    const tree = await fetch(`https://api.github.com/repos/o/r/git/trees/${'c'.repeat(40)}`, {});
    expect(tree.status).toBe(401);
  });

  it('keeps the mock answer when the mock refuses the token for a blob (#1273)', async () => {
    const env = localEnv({ GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' });
    const asked: string[] = [];
    const fake: FetchLike = async (input) => {
      asked.push(input);
      return new Response('seeded');
    };
    const mock: FetchLike = async () => answer(401, { message: 'Bad credentials' });
    const fetch = localIssueThreads(env, mock, fake);
    const blob = await fetch(`https://api.github.com/repos/o/r/git/blobs/${'d'.repeat(40)}`, {});
    expect(blob.status).toBe(401);
    expect(asked).toEqual([]);
  });

  it('serves a fake blob only to a token of that repository (#1273)', async () => {
    const asked: string[] = [];
    const github = new ApiGitHub({
      fetch: async (input) => {
        asked.push(input);
        return new Response('seeded');
      },
    });
    const { auth, fetch } = await github.connect(
      localEnv({ GITHUB_MOCK: 'true', GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' }),
    );
    const blob = `https://api.github.com/repos/geeera/design-board/git/blobs/${'d'.repeat(40)}`;
    const readAs = async (repo: string): Promise<Response> => {
      const token = await auth.tokenSourceFor(parseRepoName(repo)).getToken();
      return fetch(blob, { headers: { Authorization: `Bearer ${token}` } });
    };

    expect((await readAs('geeera/team-console')).status).toBe(404);
    expect(asked).toEqual([]);
    expect(await (await readAs('geeera/design-board')).text()).toBe('seeded');
  });

  it('reads the milestone list from the fake once it serves the repository (#218)', async () => {
    const env = localEnv({ GITHUB_FAKE_ORIGIN: 'http://127.0.0.1:9999' });
    const fake: FetchLike = async (input) =>
      input.includes('geeera/team-console') ? answer(200, [{ number: 4 }]) : answer(404, {});
    const mock: FetchLike = async () => answer(200, [{ number: 1 }]);
    const fetch = localIssueThreads(env, mock, fake);

    const served = await fetch('https://api.github.com/repos/geeera/team-console/milestones?state=all', {});
    await expect(served.json()).resolves.toEqual([{ number: 4 }]);
    const other = await fetch('https://api.github.com/repos/geeera/fieldnote/milestones?state=all', {});
    await expect(other.json()).resolves.toEqual([{ number: 1 }]);
  });
});

describe('ALLOW_ACTIONS_SETUP_WRITE, the kill switch of the Actions setup write (#759)', () => {
  // geeera/team-console of the mock world: installation 1001, repository id 900001, every new permission accepted.
  const TARGET = { installationId: 1001, repositoryId: 900001 };
  const noAudit: ScopedMintAudit = async () => undefined;

  it.each([
    [undefined, 'disabled'],
    ['false', 'disabled'],
    ['TRUE', 'disabled'],
    ['1', 'disabled'],
    ['true', 'enabled'],
  ] as const)('reads %s as %s', (value, expected) => {
    expect(setupWriteOf(value === undefined ? {} : { ALLOW_ACTIONS_SETUP_WRITE: value })).toBe(expected);
  });

  it('refuses the workflow-pr mint with 503 github-write-disabled while the switch is off', async () => {
    const github = new ApiGitHub();
    const { auth } = await github.connect(
      localEnv({ GITHUB_MOCK: 'true', ALLOW_ACTIONS_SETUP_WRITE: 'false' }),
    );
    const error = await auth.mintScoped('workflow-pr', TARGET, noAudit).catch((caught: unknown) => caught);
    expect(mapGitHubError(error)?.problem).toMatchObject({ type: 'github-write-disabled', status: 503 });
    // The read kind is not behind the switch.
    await expect(auth.mintScoped('environment-read', TARGET, noAudit)).resolves.toMatchObject({
      kind: 'environment-read',
    });
  });

  it('mints it once the switch is on, and switches back off with the variable', async () => {
    const github = new ApiGitHub();
    const on = await github.connect(localEnv({ GITHUB_MOCK: 'true', ALLOW_ACTIONS_SETUP_WRITE: 'true' }));
    const token = await on.auth.mintScoped('workflow-pr', TARGET, noAudit);
    expect(token.kind).toBe('workflow-pr');
    await on.auth.revokeScoped(token);

    // Unset is off (the spec bindings carry dev's `true`, hence the explicit `undefined`).
    const off = await github.connect(localEnv({ GITHUB_MOCK: 'true', ALLOW_ACTIONS_SETUP_WRITE: undefined }));
    await expect(off.auth.mintScoped('workflow-pr', TARGET, noAudit)).rejects.toBeInstanceOf(GitHubError);
  });
});
