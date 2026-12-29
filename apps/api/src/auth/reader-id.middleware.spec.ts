import { Hono } from 'hono';
import { READER_ID_HEADER } from '@shared/contracts';
import type { WorkerHonoEnv } from '@worker/core';
import type { ApiEnv } from '../env';
import { accessEnv, fetchApi, uniqueTeamDomain } from '../testing/access-kit';
import { localEnv } from '../testing/github-kit';
import { seedSession, seedSessionUser, sendAsSession } from '../testing/session-kit';
import type { Identity } from './auth.types';
import { readerIdMiddleware } from './reader-id.middleware';

const PATH = '/api/v1/projects';

async function readerFor(identity: Identity, cacheControl?: string): Promise<string | null> {
  const app = new Hono<WorkerHonoEnv<ApiEnv>>();
  app.use(async (c, next) => {
    c.set('identity', identity);
    await next();
  });
  app.use(readerIdMiddleware);
  app.get('/', (c) => c.text('ok', 200, cacheControl === undefined ? {} : { 'Cache-Control': cacheControl }));
  return (await app.request('/')).headers.get(READER_ID_HEADER);
}

function person(userId: string | null): Identity {
  return { kind: 'user', door: userId === null ? 'access' : 'session', userId, memberships: [] };
}

describe('the reader id of an answer', () => {
  it('is the same on every answer and session of one person, and another for the next person', async () => {
    const alice = await seedSessionUser('owner');
    const bob = await seedSessionUser('member');
    const first = await sendAsSession(alice, 'GET', PATH);
    const again = await sendAsSession({ cookie: await seedSession(alice.userId) }, 'GET', PATH);
    const other = await sendAsSession(bob, 'GET', PATH);

    const id = first.headers.get(READER_ID_HEADER);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(again.headers.get(READER_ID_HEADER)).toBe(id);
    expect(other.headers.get(READER_ID_HEADER)).toMatch(/^[0-9a-f]{32}$/);
    expect(other.headers.get(READER_ID_HEADER)).not.toBe(id);
    expect(id).not.toContain(alice.userId);
  });

  it('comes only on answers the browser may not store, and is not exposed to other origins', async () => {
    const response = await sendAsSession(await seedSessionUser('owner'), 'GET', PATH);

    expect(response.status).toBe(200);
    expect(response.headers.get(READER_ID_HEADER)).not.toBeNull();
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(response.headers.get('Access-Control-Expose-Headers')).toBeNull();
  });

  it('is left off an answer the browser may keep', async () => {
    await expect(readerFor(person('A'), 'private, max-age=300')).resolves.toBeNull();
    await expect(readerFor(person('A'), 'no-cache')).resolves.toBeNull();
    await expect(readerFor(person('A'), 'private, no-store')).resolves.not.toBeNull();
  });

  it('never depends on what the request claims, and admits nobody', async () => {
    const alice = await seedSessionUser('owner');
    const bob = await seedSessionUser('owner');
    const aliceId = (await sendAsSession(alice, 'GET', PATH)).headers.get(READER_ID_HEADER) ?? '';
    const bobId = (await sendAsSession(bob, 'GET', PATH)).headers.get(READER_ID_HEADER);

    const claimed = await sendAsSession(bob, 'GET', PATH, undefined, {
      headers: { [READER_ID_HEADER]: aliceId },
    });
    expect(claimed.headers.get(READER_ID_HEADER)).toBe(bobId);

    const anonymous = await fetchApi(PATH, accessEnv(uniqueTeamDomain()), {
      headers: { [READER_ID_HEADER]: aliceId },
    });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get(READER_ID_HEADER)).toBeNull();
  });

  it('is in no log line', async () => {
    const logs: string[] = [];
    const response = await sendAsSession(await seedSessionUser('owner'), 'GET', PATH, undefined, {
      logSink: (line) => logs.push(line),
    });
    const id = response.headers.get(READER_ID_HEADER) ?? '';
    expect(id).not.toBe('');
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toContain(id);
  });

  it('names the owner without a user row and the local owner, each apart from any user', async () => {
    const accessOwner = await readerFor(person(null));
    const local = (await fetchApi(PATH, localEnv())).headers.get(READER_ID_HEADER);
    const named = await readerFor(person('access-owner'));
    expect(new Set([accessOwner, local, named]).size).toBe(3);
    expect([accessOwner, local, named]).not.toContain(null);
  });

  it.each<Identity>([
    { kind: 'service', commonName: 'ci' },
    { kind: 'enrolment' },
    { kind: 'job', role: 'pm', projectSlug: 'p', jobId: 'j', items: [] },
    {
      kind: 'runner',
      runnerId: 'r',
      accountId: 'a',
      projectScope: 'all',
      allowedProjects: [],
      isolation: 'none',
      capabilities: {},
    },
  ] as Identity[])('is absent for $kind', async (identity) => {
    await expect(readerFor(identity)).resolves.toBeNull();
  });
});
