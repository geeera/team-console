import { Hono } from 'hono';
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { PROBLEM_TYPE_PREFIX, isProblemDetails } from '@shared/contracts';
import { createWorkerApp, type WorkerHonoEnv } from '@worker/core';
import type { ApiEnv } from '../env';
import {
  accessEnv,
  createSigningKey,
  fetchApi,
  signAccessToken,
  stubJwksServer,
  uniqueTeamDomain,
} from '../testing/access-kit';
import type { Identity } from './auth.types';
import { ACCESS_OWNER_MEMBERSHIPS } from './scope';
import { csrfMiddleware } from './csrf.middleware';

// Threat model #8, row 5. No write route exists yet (#10 adds the first), so the rules are proven on a probe app
// with the same middleware, and the real app is checked for its seam and its lack of CORS headers.

const ORIGIN = 'https://team-console-dev.example.workers.dev';

// The probe stands where authMiddleware sits in the real app: the identity is set before csrfMiddleware runs.
function probeApp(identity: Identity): Hono<WorkerHonoEnv<ApiEnv>> {
  const app = createWorkerApp<ApiEnv>({ service: 'csrf-probe' });
  app.use('/api/*', async (c, next) => {
    c.set('identity', identity);
    await next();
  });
  app.use('/api/*', csrfMiddleware);
  app.all('/api/v1/probe', (c) => c.json({ reached: true }));
  return app;
}

const JOB: Identity = { kind: 'job', role: 'pm', projectSlug: 'acme', jobId: 'job-1', items: [] };

async function send(
  method: string,
  headers: Record<string, string>,
  body?: string | ReadableStream<Uint8Array>,
  identity: Identity = { kind: 'user', door: 'access', userId: null, memberships: ACCESS_OWNER_MEMBERSHIPS },
): Promise<Response> {
  const ctx = createExecutionContext();
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    init.body = body;
  }
  const response = await probeApp(identity).fetch(new Request(`${ORIGIN}/api/v1/probe`, init), env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

async function expectProblem(response: Response, slug: string, status: number): Promise<void> {
  expect(response.status).toBe(status);
  const body: unknown = await response.json();
  expect(isProblemDetails(body)).toBe(true);
  expect(body).toMatchObject({ type: `${PROBLEM_TYPE_PREFIX}${slug}`, status });
}

const JSON_TYPE = { 'Content-Type': 'application/json' };

describe('csrfMiddleware', () => {
  it.each(['GET', 'HEAD', 'OPTIONS'])('lets a safe %s through from anywhere', async (method) => {
    const response = await send(method, { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example' });
    expect(response.status).toBe(200);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('lets a same-origin JSON %s through', async (method) => {
    const response = await send(
      method,
      { 'Sec-Fetch-Site': 'same-origin', Origin: ORIGIN, ...JSON_TYPE },
      '{}',
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ reached: true });
  });

  it('accepts a JSON content type with parameters', async () => {
    const response = await send(
      'POST',
      { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'Application/JSON; charset=utf-8' },
      '{}',
    );
    expect(response.status).toBe(200);
  });

  it('accepts a same-origin POST without a body and without a content type', async () => {
    expect((await send('POST', { 'Sec-Fetch-Site': 'same-origin' })).status).toBe(200);
  });

  it('rejects Origin: https://evil.example with 403 csrf', async () => {
    await expectProblem(
      await send('POST', { Origin: 'https://evil.example', ...JSON_TYPE }, '{}'),
      'csrf',
      403,
    );
  });

  it.each(['cross-site', 'same-site', 'none'])('rejects Sec-Fetch-Site: %s with 403 csrf', async (site) => {
    await expectProblem(
      await send('POST', { 'Sec-Fetch-Site': site, Origin: ORIGIN, ...JSON_TYPE }, '{}'),
      'csrf',
      403,
    );
  });

  it('judges by Sec-Fetch-Site when present, even if Origin looks right', async () => {
    await expectProblem(
      await send('DELETE', { 'Sec-Fetch-Site': 'cross-site', Origin: ORIGIN }),
      'csrf',
      403,
    );
  });

  it('falls back to Origin equal to our own when Sec-Fetch-Site is absent', async () => {
    expect((await send('POST', { Origin: ORIGIN, ...JSON_TYPE }, '{}')).status).toBe(200);
  });

  it('rejects a write with neither Sec-Fetch-Site nor Origin', async () => {
    await expectProblem(await send('POST', JSON_TYPE, '{}'), 'csrf', 403);
  });

  it('rejects an Origin of "null" (sandboxed frames, data: URLs)', async () => {
    await expectProblem(await send('POST', { Origin: 'null', ...JSON_TYPE }, '{}'), 'csrf', 403);
  });

  it('rejects a text/plain body with 415', async () => {
    await expectProblem(
      await send('POST', { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'text/plain' }, '{}'),
      'unsupported-media-type',
      415,
    );
  });

  it.each(['application/x-www-form-urlencoded', 'multipart/form-data; boundary=x'])(
    'rejects a form body (%s) with 415',
    async (contentType) => {
      await expectProblem(
        await send('POST', { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': contentType }, 'a=1'),
        'unsupported-media-type',
        415,
      );
    },
  );

  it('rejects a body without a content type with 415', async () => {
    // A stream body, unlike a string, gets no implicit text/plain from the Request constructor.
    const body = new Blob(['{}']).stream();
    const response = await send('POST', { 'Sec-Fetch-Site': 'same-origin' }, body);
    await expectProblem(response, 'unsupported-media-type', 415);
  });

  // #444, ADR 0006 R4: a bearer identity is exempt from the origin check, a cookie-borne one never.
  it('lets a job (a bearer identity) write without Sec-Fetch-Site or Origin', async () => {
    const response = await send('POST', JSON_TYPE, '{}', JOB);
    expect(response.status).toBe(200);
  });

  it('still refuses a cross-site write by the owner and the local bypass', async () => {
    const crossSite = { 'Sec-Fetch-Site': 'cross-site', ...JSON_TYPE };
    await expectProblem(await send('POST', crossSite, '{}'), 'csrf', 403);
    await expectProblem(await send('POST', crossSite, '{}', { kind: 'local' }), 'csrf', 403);
    await expectProblem(
      await send('POST', crossSite, '{}', { kind: 'service', commonName: 'ci' }),
      'csrf',
      403,
    );
  });

  it('still requires a JSON body from a job', async () => {
    await expectProblem(
      await send('POST', { 'Content-Type': 'text/plain' }, '{}', JOB),
      'unsupported-media-type',
      415,
    );
  });
});

describe('the api app', () => {
  it('runs the CSRF check behind a verified token on /api/*', async () => {
    const teamDomain = uniqueTeamDomain();
    const key = await createSigningKey();
    const jwks = stubJwksServer();
    jwks.set(teamDomain, { keys: [key.publicJwk] });
    const token = await signAccessToken(key, teamDomain);

    const response = await fetchApi('/api/v1/projects', accessEnv(teamDomain), {
      method: 'POST',
      headers: {
        'Cf-Access-Jwt-Assertion': token,
        'Sec-Fetch-Site': 'cross-site',
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
      body: '{}',
    });

    await expectProblem(response, 'csrf', 403);
    vi.restoreAllMocks();
  });

  it.each([
    ['a preflight', 'OPTIONS', { 'Access-Control-Request-Method': 'POST' }],
    ['a GET', 'GET', {}],
    ['a POST', 'POST', { 'Content-Type': 'application/json' }],
  ])('sends no CORS headers for %s from another origin', async (_name, method, extra) => {
    const local = accessEnv(uniqueTeamDomain(), { ENVIRONMENT: 'local', AUTH_MODE: 'local' });
    const response = await fetchApi('/api/v1/healthz', local, {
      method,
      headers: { Origin: 'https://evil.example', ...extra },
    });

    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
  });
});

// #1555, threat model F10: the attachment part route is the one write that takes `application/octet-stream`.
describe('the attachment part exception', () => {
  const PART = '/api/v1/projects/acme/attachments/01M6YSNJ0000000000000000AT/parts/1';
  const OWNER: Identity = {
    kind: 'user',
    door: 'access',
    userId: null,
    memberships: ACCESS_OWNER_MEMBERSHIPS,
  };

  async function sendTo(path: string, method: string, headers: Record<string, string>): Promise<Response> {
    const app = createWorkerApp<ApiEnv>({ service: 'csrf-probe' });
    app.use('/api/*', async (c, next) => {
      c.set('identity', OWNER);
      await next();
    });
    app.use('/api/*', csrfMiddleware);
    app.all('/api/*', (c) => c.json({ reached: true }));
    const ctx = createExecutionContext();
    const response = await app.fetch(
      new Request(`${ORIGIN}${path}`, { method, headers, body: new Uint8Array([1, 2, 3]) }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return response;
  }

  const SAME = { 'Sec-Fetch-Site': 'same-origin' };
  const OCTETS = { 'Content-Type': 'application/octet-stream' };

  it('lets a same-origin PUT of octets reach the part route, parameters included', async () => {
    expect((await sendTo(PART, 'PUT', { ...SAME, ...OCTETS })).status).toBe(200);
    expect(
      (
        await sendTo(PART.replace(/1$/, '40'), 'PUT', {
          ...SAME,
          'Content-Type': 'Application/Octet-Stream; x=1',
        })
      ).status,
    ).toBe(200);
  });

  it('keeps the same-origin check binding on it', async () => {
    await expectProblem(
      await sendTo(PART, 'PUT', { 'Sec-Fetch-Site': 'cross-site', ...OCTETS }),
      'csrf',
      403,
    );
    await expectProblem(await sendTo(PART, 'PUT', { 'Sec-Fetch-Site': 'same-site', ...OCTETS }), 'csrf', 403);
    await expectProblem(
      await sendTo(PART, 'PUT', { Origin: 'https://evil.example', ...OCTETS }),
      'csrf',
      403,
    );
  });

  it.each([
    ['text/plain', { 'Content-Type': 'text/plain' }],
    ['a form', { 'Content-Type': 'application/x-www-form-urlencoded' }],
    ['multipart', { 'Content-Type': 'multipart/form-data; boundary=x' }],
    ['no type', {}],
  ])('refuses %s there with 415', async (_label, type) => {
    await expectProblem(await sendTo(PART, 'PUT', { ...SAME, ...type }), 'unsupported-media-type', 415);
  });

  it.each([
    ['POST', PART],
    ['PATCH', PART],
    ['PUT', PART.replace(/1$/, '0')],
    ['PUT', PART.replace(/1$/, '41')],
    ['PUT', PART.replace(/1$/, '01')],
    // One trailing slash is the same route (`strict: false` strips it before `c.req.path`); two are no route.
    ['PUT', `${PART}//`],
    ['PUT', PART.replace('01M6YSNJ0000000000000000AT', '01M6YSNJ0000000000000000aT')],
    ['PUT', PART.replace('01M6YSNJ0000000000000000AT', '01M6YSNJ0000000000000000ATX')],
    ['PUT', PART.replace('/acme/', '/Acme/')],
    ['PUT', PART.replace('/parts/1', '/complete')],
    ['PUT', `/api/v1/projects/acme/items/1/parts/1`],
  ])('keeps every other write JSON only: %s %s', async (method, path) => {
    await expectProblem(await sendTo(path, method, { ...SAME, ...OCTETS }), 'unsupported-media-type', 415);
  });
});
