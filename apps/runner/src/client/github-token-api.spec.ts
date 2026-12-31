import { fakeConsole, json, sentinels, type FakeAnswer } from '../testing/fake-console';
import { gitHubTokenApi } from './github-token-api';

const token = sentinels.githubToken;
const apiWith = (answer: FakeAnswer) => {
  const fake = fakeConsole(answer);
  return { api: gitHubTokenApi(fake.fetch, 'https://api.example', 0), requests: fake.requests };
};

describe('GitHub calls of a push token (#1371)', () => {
  it('reads the repository by id, with the token in the header only and no redirect followed', async () => {
    const { api, requests } = apiWith(() =>
      json(200, { id: 7, full_name: 'acme/product', default_branch: 'dev', owner: { id: 70 } }),
    );
    await expect(api.repository(7, token)).resolves.toEqual({
      fullName: 'acme/product',
      defaultBranch: 'dev',
      ownerId: 70,
    });
    expect(requests[0]).toMatchObject({
      url: 'https://api.example/repositories/7',
      redirect: 'manual',
      headers: { authorization: `Bearer ${token}` },
    });
  });

  it.each([
    ['another id', json(200, { id: 8, full_name: 'acme/product', default_branch: 'dev', owner: { id: 70 } })],
    ['no owner', json(200, { id: 7, full_name: 'acme/product', default_branch: 'dev' })],
    [
      'a name that is no repository',
      json(200, { id: 7, full_name: '../x', default_branch: 'dev', owner: { id: 70 } }),
    ],
    ['a redirect', new Response(null, { status: 301, headers: { Location: 'https://elsewhere.example' } })],
    ['no JSON', new Response('<html>', { status: 200 })],
  ])('answers null for %s', async (_label, response) => {
    await expect(apiWith(() => response).api.repository(7, token)).resolves.toBeNull();
  });

  it.each([204, 401])('counts %i as revoked', async (status) => {
    const { api, requests } = apiWith(() => new Response(null, { status }));
    await expect(api.revoke(token)).resolves.toBe(true);
    expect(requests).toEqual([
      expect.objectContaining({ method: 'DELETE', url: 'https://api.example/installation/token' }),
    ]);
  });

  it('tries a revoke again and says so when GitHub never takes it', async () => {
    let calls = 0;
    const flaky = apiWith(() => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError('network');
      }
      return new Response(null, { status: calls === 2 ? 502 : 204 });
    });
    await expect(flaky.api.revoke(token)).resolves.toBe(true);

    const down = apiWith(() => new Response(null, { status: 503 }));
    await expect(down.api.revoke(token)).resolves.toBe(false);
    expect(down.requests).toHaveLength(3);
  });
});
