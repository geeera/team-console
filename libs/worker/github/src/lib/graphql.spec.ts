import { installationToken, json, scriptedGitHub } from '../testing/github-kit';
import { GITHUB_GRAPHQL_MAX_BYTES, GitHubClient } from './client';
import { GitHubError } from './errors';
import { githubGraphql } from './graphql';
import type { RequestTokenSource } from './token-source';

const QUERY = githubGraphql`
  query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { databaseId } }
`;

interface Data {
  readonly repository: { readonly databaseId: number };
}
const isData = (value: unknown): value is Data =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { repository?: { databaseId?: unknown } }).repository?.databaseId === 'number';

function tokens(): RequestTokenSource & { invalidated: string[] } {
  const invalidated: string[] = [];
  let issued = 0;
  return {
    kind: 'installation',
    invalidated,
    getToken: async () => {
      issued += 1;
      return installationToken(`t${String(issued)}`);
    },
    invalidate: (value) => invalidated.push(value),
  };
}

async function rejection(promise: Promise<unknown>): Promise<GitHubError> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof GitHubError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a GitHubError');
}

describe('githubGraphql', () => {
  it('keeps the fixed text and refuses an interpolated value', () => {
    expect(QUERY.startsWith('query(')).toBe(true);
    const splice = githubGraphql as unknown as (
      literals: TemplateStringsArray,
      ...values: string[]
    ) => string;
    expect(() => splice`query { repository(name: "${'x'}") { id } }`).toThrow(/no interpolation/);
  });
});

describe('GitHubClient.graphql', () => {
  it('posts the fixed query and its variables to api.github.com/graphql and narrows data', async () => {
    const github = scriptedGitHub(() => json(200, { data: { repository: { databaseId: 7 } } }));
    const client = new GitHubClient(github.fetch, tokens());

    await expect(client.graphql(QUERY, { owner: 'acme', name: 'app' }, isData)).resolves.toEqual({
      repository: { databaseId: 7 },
    });
    const call = github.calls[0];
    expect(call?.url).toBe('https://api.github.com/graphql');
    expect(call?.method).toBe('POST');
    expect(call?.headers.get('authorization')).toBe(`Bearer ${installationToken('t1')}`);
    expect(JSON.parse(call?.body ?? '{}')).toEqual({
      query: QUERY,
      variables: { owner: 'acme', name: 'app' },
    });
    expect(call?.signal).toBeDefined();
  });

  it('fails on a 200 that carries errors, even with data, and never quotes them', async () => {
    const github = scriptedGitHub(() =>
      json(200, {
        data: { repository: { databaseId: 7 } },
        errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a PullRequest secret-text' }],
      }),
    );
    const error = await rejection(new GitHubClient(github.fetch, tokens()).graphql(QUERY, {}, isData));
    expect(error.problem).toMatchObject({ type: 'github-unexpected', status: 502 });
    expect(JSON.stringify(error.problem)).not.toContain('secret-text');
  });

  it('accepts an empty errors list', async () => {
    const github = scriptedGitHub(() => json(200, { data: { repository: { databaseId: 1 } }, errors: [] }));
    await expect(new GitHubClient(github.fetch, tokens()).graphql(QUERY, {}, isData)).resolves.toBeTruthy();
  });

  it.each([
    ['data the guard rejects', () => json(200, { data: { repository: null } })],
    ['no data', () => json(200, {})],
    ['a body that is not JSON', () => new Response('<html>', { status: 200 })],
    ['a body that is not an object', () => json(200, [1])],
  ])('answers 502 github-unexpected for %s', async (_name, answer) => {
    const github = scriptedGitHub(answer);
    const error = await rejection(new GitHubClient(github.fetch, tokens()).graphql(QUERY, {}, isData));
    expect(error.problem).toMatchObject({ type: 'github-unexpected', status: 502 });
  });

  it('refuses an answer over the size limit, declared or streamed', async () => {
    const big = `{"data":{"x":"${'a'.repeat(GITHUB_GRAPHQL_MAX_BYTES)}"}}`;
    const declared = scriptedGitHub(
      () =>
        new Response('{}', {
          status: 200,
          headers: { 'content-length': String(GITHUB_GRAPHQL_MAX_BYTES + 1) },
        }),
    );
    const streamed = scriptedGitHub(() => new Response(big, { status: 200 }));
    for (const github of [declared, streamed]) {
      const error = await rejection(new GitHubClient(github.fetch, tokens()).graphql(QUERY, {}, isData));
      expect(error.problem.detail).toContain('size limit');
    }
  });

  it('maps a non-2xx as a read does: 502 → github-unavailable, 403 → github-auth', async () => {
    const unavailable = scriptedGitHub(() => json(502, { message: 'Bad Gateway' }));
    expect(
      (await rejection(new GitHubClient(unavailable.fetch, tokens()).graphql(QUERY, {}, isData))).problem
        .type,
    ).toBe('github-unavailable');
    const forbidden = scriptedGitHub(() => json(403, { message: 'Forbidden' }));
    expect(
      (await rejection(new GitHubClient(forbidden.fetch, tokens()).graphql(QUERY, {}, isData))).problem.type,
    ).toBe('github-auth');
  });

  it('refreshes the token once on 401 and asks again, as a read', async () => {
    let calls = 0;
    const github = scriptedGitHub(() => {
      calls += 1;
      return calls === 1
        ? json(401, { message: 'Bad credentials' })
        : json(200, { data: { repository: { databaseId: 2 } } });
    });
    const source = tokens();
    await expect(new GitHubClient(github.fetch, source).graphql(QUERY, {}, isData)).resolves.toBeTruthy();
    expect(source.invalidated).toEqual([installationToken('t1')]);
    expect(github.calls[1]?.headers.get('authorization')).toBe(`Bearer ${installationToken('t2')}`);
  });

  it('refuses the installation-wide list token before any request', async () => {
    const github = scriptedGitHub(() => json(200, {}));
    const list = { kind: 'installation-list', getToken: async () => 'x', invalidate: () => undefined };
    const client = new GitHubClient(github.fetch, list as unknown as RequestTokenSource);
    await expect(client.graphql(QUERY, {}, isData)).rejects.toThrow(/refuses/);
    expect(github.calls).toHaveLength(0);
  });
});
