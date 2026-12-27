import { fakeConsole, json, type FakeAnswer } from '../testing/fake-console';
import { gitHubRepositoryLookup } from './github-repository';

const lookupWith = (answer: FakeAnswer) => {
  const fake = fakeConsole(answer);
  return { lookup: gitHubRepositoryLookup(fake.fetch, 'https://api.example'), requests: fake.requests };
};
const body = { id: 7, full_name: 'acme/product', owner: { id: 70 } };

describe('gitHubRepositoryLookup (#1612)', () => {
  it('asks GitHub for the id with no credential and follows no redirect', async () => {
    const { lookup, requests } = lookupWith(() => json(200, body));
    await expect(lookup(7)).resolves.toEqual({ fullName: 'acme/product', ownerId: 70 });
    expect(requests[0]).toMatchObject({ url: 'https://api.example/repositories/7', redirect: 'manual' });
    expect(requests[0]?.headers).not.toHaveProperty('authorization');
  });

  it.each([
    ['another id', json(200, { ...body, id: 8 })],
    ['a name that is no repository', json(200, { ...body, full_name: '../x' })],
    ['no owner', json(200, { id: 7, full_name: 'acme/product' })],
    ['a private or missing repository', json(404, {})],
    ['a redirect', new Response(null, { status: 301, headers: { Location: 'https://elsewhere.example' } })],
    ['no JSON', new Response('<html>', { status: 200 })],
  ])('reads %s as not confirmed', async (_, response) => {
    await expect(lookupWith(() => response).lookup(7)).resolves.toBeNull();
  });

  it('reads no network as not confirmed', async () => {
    const lookup = gitHubRepositoryLookup(() => Promise.reject(new Error('offline')));
    await expect(lookup(7)).resolves.toBeNull();
  });
});
