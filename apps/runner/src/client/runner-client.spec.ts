import { generateKeyPairSync } from 'node:crypto';
import { decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import { RUNNER_JWT_MAX_AGE_SECONDS, type JobEventInput } from '@shared/contracts';
import {
  CHECK_ID,
  JOB_ID,
  RUNNER_ID,
  fakeConsole,
  jobFixture,
  json,
  problem,
  sentinels,
  type FakeAnswer,
} from '../testing/fake-console';
import { ConsoleRedirectedError, RUNNER_JWT_HEADER, RunnerApiError, RunnerClient } from './runner-client';
import { RUNNER_JWT_LIFETIME_SECONDS, mintRunnerJwt } from './runner-jwt';

const API = 'https://console.example';
const AUDIENCE = 'team-console:dev';
const NOW = new Date('2026-11-13T12:00:00.000Z');

function clientWith(answer: FakeAnswer) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const fake = fakeConsole(answer);
  const client = new RunnerClient({
    apiUrl: API,
    runnerId: RUNNER_ID,
    audience: AUDIENCE,
    privateKey,
    fetch: fake.fetch,
    now: () => NOW,
  });
  return { client, publicKey, requests: fake.requests };
}

const bearerOf = (header: string | undefined): string => (header ?? '').replace(/^Bearer /, '');

describe('runner JWT (threat model C4 row 1)', () => {
  it('is EdDSA over the runner key with sub, aud, iat, exp and jti, verifiable by the enrolled public key', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const token = mintRunnerJwt({ privateKey, runnerId: RUNNER_ID, audience: AUDIENCE, now: NOW });

    const { payload, protectedHeader } = await jwtVerify(token, publicKey, {
      algorithms: ['EdDSA'],
      audience: AUDIENCE,
      subject: RUNNER_ID,
      currentDate: NOW,
      maxTokenAge: RUNNER_JWT_MAX_AGE_SECONDS,
      requiredClaims: ['sub', 'aud', 'iat', 'exp', 'jti'],
    });
    expect(protectedHeader).toEqual({ alg: 'EdDSA', typ: 'JWT' });
    expect(payload.iat).toBe(NOW.getTime() / 1000);
    expect(payload.exp).toBe(NOW.getTime() / 1000 + RUNNER_JWT_LIFETIME_SECONDS);
  });

  it('lives at most 300 seconds', () => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const token = mintRunnerJwt({ privateKey, runnerId: RUNNER_ID, audience: AUDIENCE, now: NOW });
    const { iat = 0, exp = Infinity } = decodeJwt(token);

    expect(exp - iat).toBeLessThanOrEqual(RUNNER_JWT_MAX_AGE_SECONDS);
    expect(exp).toBeGreaterThan(iat);
  });

  it.each([0, -1, 301, 3600, 1.5])('refuses a lifetime of %s seconds', (lifetimeSeconds) => {
    const { privateKey } = generateKeyPairSync('ed25519');
    expect(() =>
      mintRunnerJwt({ privateKey, runnerId: RUNNER_ID, audience: AUDIENCE, now: NOW, lifetimeSeconds }),
    ).toThrow(RangeError);
  });

  it('refuses a key that is not the Ed25519 private key', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const publicOnly = generateKeyPairSync('ed25519').publicKey;
    expect(() =>
      mintRunnerJwt({ privateKey: rsa, runnerId: RUNNER_ID, audience: AUDIENCE, now: NOW }),
    ).toThrow(TypeError);
    expect(() =>
      mintRunnerJwt({ privateKey: publicOnly, runnerId: RUNNER_ID, audience: AUDIENCE, now: NOW }),
    ).toThrow(TypeError);
  });

  it('carries a fresh jti on every call, so the console never sees one twice', async () => {
    const { client, requests } = clientWith(() => new Response(null, { status: 204 }));
    await client.claim();
    await client.claim();
    await client.release().catch(() => undefined);

    const jtis = requests.map((request) => decodeJwt(bearerOf(request.headers['authorization'])).jti);
    expect(jtis).toHaveLength(3);
    expect(new Set(jtis).size).toBe(3);
    expect(
      requests.every(
        (request) => decodeProtectedHeader(bearerOf(request.headers['authorization'])).alg === 'EdDSA',
      ),
    ).toBe(true);
  });
});

describe('RunnerClient', () => {
  it('claim: 204 is idle with the console’s Retry-After', async () => {
    const { client, requests } = clientWith(
      () => new Response(null, { status: 204, headers: { 'Retry-After': '45' } }),
    );

    await expect(client.claim()).resolves.toEqual({ kind: 'idle', retryAfterSeconds: 45 });
    expect(requests[0]).toMatchObject({
      url: `${API}/api/v1/runner/jobs/claim`,
      method: 'POST',
      redirect: 'manual',
    });
  });

  it('claim: 204 without a usable Retry-After waits the default minute', async () => {
    const { client } = clientWith(
      () => new Response(null, { status: 204, headers: { 'Retry-After': 'soon' } }),
    );
    await expect(client.claim()).resolves.toEqual({ kind: 'idle', retryAfterSeconds: 60 });
  });

  it('claim: 200 is the job, its token and the lease', async () => {
    const job = jobFixture();
    const { client } = clientWith(() => json(200, { job, jobToken: sentinels.jobToken, leaseSeconds: 300 }));

    await expect(client.claim()).resolves.toEqual({
      kind: 'job',
      job,
      jobToken: sentinels.jobToken,
      leaseSeconds: 300,
    });
  });

  // #1104: a review claim carries its target, judged with the review kind (it was refused as `slot-dev` before).
  it('claim: 200 with a review job keeps its review target', async () => {
    const job = jobFixture({
      kind: 'review',
      role: 'qa',
      items: [],
      review: { pr: 3, head_sha: 'a'.repeat(40), role: 'qa' },
    });
    const { client } = clientWith(() => json(200, { job, jobToken: sentinels.jobToken, leaseSeconds: 300 }));
    await expect(client.claim()).resolves.toMatchObject({ kind: 'job', job: { review: job.review } });
  });

  it('claim: a review target on another kind, or a malformed one, is an unexpected answer', async () => {
    for (const job of [
      jobFixture({ review: { pr: 3, head_sha: 'a'.repeat(40), role: 'qa' } }),
      { ...jobFixture({ kind: 'review', role: 'qa' }), review: { pr: 3, head_sha: 'short', role: 'qa' } },
    ]) {
      const { client } = clientWith(() =>
        json(200, { job, jobToken: sentinels.jobToken, leaseSeconds: 300 }),
      );
      await expect(client.claim()).rejects.toThrow('claim: unexpected answer');
    }
  });

  it('registerRoleKey: posts the public key and answers the registered key; a refusal carries its slug', async () => {
    const { publicKey } = generateKeyPairSync('ed25519');
    const jwk = publicKey.export({ format: 'jwk' });
    const publicKeyJwk = { kty: 'OKP' as const, crv: 'Ed25519' as const, x: String(jwk.x) };
    const answers = [
      json(201, { id: 4, role: 'security', thumbprint: 'T'.repeat(43) }),
      problem(409, 'role-key-exists'),
    ];
    const { client, requests } = clientWith(() => answers.shift() ?? problem(500, 'x'));
    await expect(client.registerRoleKey({ role: 'security', publicKeyJwk, rotate: false })).resolves.toEqual({
      id: 4,
      role: 'security',
      thumbprint: 'T'.repeat(43),
    });
    expect(requests[0]).toMatchObject({ url: `${API}/api/v1/runner/keys`, method: 'POST' });
    expect(JSON.parse(requests[0]?.body ?? 'null')).toEqual({
      role: 'security',
      publicKeyJwk,
      rotate: false,
    });
    await expect(
      client.registerRoleKey({ role: 'security', publicKeyJwk, rotate: false }),
    ).rejects.toMatchObject({
      status: 409,
      problem: 'role-key-exists',
    });
  });

  // #775: the declaration goes in the body; the scope comes back only when it is one.
  it('claim: sends the access sources it was given and hands the console’s scope on, dropping one that is not a scope', async () => {
    const job = jobFixture();
    const scope = { projectScope: 'all', allowedProjects: [], projects: ['team-console'] };
    const { client, requests } = clientWith(() =>
      json(200, { job, jobToken: sentinels.jobToken, leaseSeconds: 300, scope }),
    );
    await expect(client.claim({ accessSources: ['subscription'] })).resolves.toMatchObject({
      kind: 'job',
      scope,
    });
    expect(JSON.parse(requests[0]?.body ?? '{}')).toEqual({ accessSources: ['subscription'] });

    const forged = clientWith(() =>
      json(200, {
        job,
        jobToken: sentinels.jobToken,
        leaseSeconds: 300,
        scope: { projectScope: 'all', allowedProjects: ['x'], projects: ['../x'] },
      }),
    );
    const outcome = await forged.client.claim();
    expect(outcome.kind).toBe('job');
    expect(outcome).not.toHaveProperty('scope');
  });

  it('self: the runner’s row and served projects, refused when the answer is not the DTO', async () => {
    const self = {
      runner: {
        id: RUNNER_ID,
        name: 'Mac',
        accountId: '01M6YSNJ000000000000000001',
        projectScope: 'all',
        allowedProjects: [],
        isolation: 'user',
        version: '0.3.0',
        belowMinimum: false,
        pausedUntil: null,
        lastSeenAt: null,
      },
      projects: [{ slug: 'team-console', accessSource: 'subscription' }],
    };
    const { client, requests } = clientWith(() => json(200, self));
    await expect(client.self()).resolves.toEqual(self);
    expect(requests[0]).toMatchObject({ url: `${API}/api/v1/runner/self`, method: 'GET' });
    const bad = clientWith(() =>
      json(200, { ...self, runner: { ...self.runner, projectScope: 'everything' } }),
    );
    await expect(bad.client.self()).rejects.toMatchObject({ message: 'self: unexpected answer' });
  });

  it('claim: hands the teamConfig on unjudged, so a bad view is refused by the launch and the held job finished (#685)', async () => {
    const job = jobFixture();
    const forged = { schema: 'team-config/v1', roles: { pm: { model: 'opus' } } };
    const { client } = clientWith(() =>
      json(200, {
        job,
        jobToken: sentinels.jobToken,
        leaseSeconds: 300,
        teamConfig: forged,
        teamConfigRevision: 1,
      }),
    );
    await expect(client.claim()).resolves.toEqual({
      kind: 'job',
      job,
      jobToken: sentinels.jobToken,
      leaseSeconds: 300,
      teamConfig: forged,
    });
  });

  it('claim: hands the repository on unjudged, and names none when an older console sent none (#1612)', async () => {
    const body = { job: jobFixture(), jobToken: sentinels.jobToken, leaseSeconds: 300 };
    const forged = { id: 0, fullName: '../x' };
    const { client } = clientWith(() => json(200, { ...body, repository: forged }));
    await expect(client.claim()).resolves.toMatchObject({ kind: 'job', repository: forged });
    await expect(clientWith(() => json(200, body)).client.claim()).resolves.not.toHaveProperty('repository');
  });

  it('claim: hands on a job of a kind this release does not know, so the launch refuses and finishes it (#1039)', async () => {
    const job = { ...jobFixture(), kind: 'deploy' };
    const { client } = clientWith(() => json(200, { job, jobToken: sentinels.jobToken, leaseSeconds: 300 }));
    await expect(client.claim()).resolves.toMatchObject({ kind: 'job', job: { id: job.id, kind: 'deploy' } });
  });

  it.each([
    ['a kind that is not a string', { ...jobFixture(), kind: 7 }],
    ['no kind', { ...jobFixture(), kind: undefined }],
    ['an unknown kind on what is otherwise not a JobDto', { ...jobFixture(), kind: 'deploy', state: 'held' }],
  ])('claim: refuses a job with %s', async (_label, job) => {
    const { client } = clientWith(() => json(200, { job, jobToken: sentinels.jobToken, leaseSeconds: 300 }));
    await expect(client.claim()).rejects.toMatchObject({
      name: 'RunnerApiError',
      status: 200,
      problem: null,
    });
  });

  it.each([
    ['a job that is not a JobDto', { job: { id: 'x' }, jobToken: 'tcj_x', leaseSeconds: 300 }],
    ['a token of another shape', { job: jobFixture(), jobToken: 'not-a-token', leaseSeconds: 300 }],
    ['no lease', { job: jobFixture(), jobToken: `tcj_${'a'.repeat(43)}`, leaseSeconds: 0 }],
  ])('claim: refuses %s', async (_label, body) => {
    const { client } = clientWith(() => json(200, body));
    await expect(client.claim()).rejects.toMatchObject({
      name: 'RunnerApiError',
      status: 200,
      problem: null,
    });
  });

  it.each([
    [401, 'runner-jwt-replayed'],
    [401, 'runner-revoked'],
    [429, 'rate-limited'],
    [403, 'runner-isolation-none'],
  ])('claim: %i %s is an error naming the problem', async (status, slug) => {
    const { client } = clientWith(() => problem(status, slug));
    const failure = client.claim();

    await expect(failure).rejects.toBeInstanceOf(RunnerApiError);
    await expect(failure).rejects.toMatchObject({ status, problem: slug });
  });

  it('never follows a redirect (a Location could carry the JWT elsewhere)', async () => {
    const { client, requests } = clientWith(
      () => new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } }),
    );

    await expect(client.claim()).rejects.toMatchObject({ status: 302 });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.redirect).toBe('manual');
  });

  it('an error answer that is not JSON names the status, not the body', async () => {
    const { client } = clientWith(() => new Response('<html>secret page</html>', { status: 502 }));
    const failure = client.claim();
    await expect(failure).rejects.toMatchObject({ status: 502, problem: null });
    await expect(failure).rejects.not.toThrow(/secret page/);
  });

  it('release: the console’s release and minimum', async () => {
    const { client, requests } = clientWith(() => json(200, { version: '0.3.0', minimumVersion: '0.2.0' }));

    await expect(client.release()).resolves.toEqual({ version: '0.3.0', minimumVersion: '0.2.0' });
    expect(requests[0]).toMatchObject({ url: `${API}/api/v1/runner/release`, method: 'GET', body: null });
  });

  it('release: refuses an answer that is not a release', async () => {
    const { client } = clientWith(() => json(200, { version: 'not a version!' }));
    await expect(client.release()).rejects.toBeInstanceOf(RunnerApiError);
  });

  it('heartbeat: the new lease end', async () => {
    const { client, requests } = clientWith(() => json(200, { leaseUntil: '2026-11-13T12:05:00.000Z' }));

    await expect(client.heartbeat(JOB_ID)).resolves.toEqual({ leaseUntil: '2026-11-13T12:05:00.000Z' });
    expect(requests[0]?.url).toBe(`${API}/api/v1/runner/jobs/${JOB_ID}/heartbeat`);
  });

  it('heartbeat: 409 job-lease-expired is an error', async () => {
    const { client } = clientWith(() => problem(409, 'job-lease-expired'));
    await expect(client.heartbeat(JOB_ID)).rejects.toMatchObject({
      status: 409,
      problem: 'job-lease-expired',
    });
  });

  it.each(['../claim', 'x/../../projects', '', '01JC00000000000000000000J1/finish'])(
    'refuses a job id that is not a ULID (%s) before any request',
    async (jobId) => {
      const { client, requests } = clientWith(() => json(200, {}));
      await expect(client.heartbeat(jobId)).rejects.toThrow(TypeError);
      await expect(client.events(jobId, [{ level: 'info', kind: 'log', payload: {} }])).rejects.toThrow(
        TypeError,
      );
      await expect(
        client.finish(jobId, { result: 'finished', summary: '', metrics: {}, acted: false }),
      ).rejects.toThrow(TypeError);
      expect(requests).toHaveLength(0);
    },
  );

  it('events: sends batches of at most 50 and answers the last batch', async () => {
    let seq = 0;
    const { client, requests } = clientWith((request) => {
      const count = (JSON.parse(request.body ?? '{}') as { events: unknown[] }).events.length;
      seq += count;
      return json(201, { lastSeq: seq, capped: false });
    });
    const events: JobEventInput[] = Array.from({ length: 120 }, (_, index) => ({
      level: 'info',
      kind: 'log',
      payload: { line: index },
    }));

    await expect(client.events(JOB_ID, events)).resolves.toEqual({ lastSeq: 120, capped: false });
    expect(
      requests.map((request) => (JSON.parse(request.body ?? '{}') as { events: unknown[] }).events.length),
    ).toEqual([50, 50, 20]);
  });

  it('events: refuses an empty list and stops at the first refused batch', async () => {
    const { client, requests } = clientWith(() => problem(422, 'job-events-invalid'));
    await expect(client.events(JOB_ID, [])).rejects.toThrow(RangeError);
    await expect(
      client.events(
        JOB_ID,
        Array.from({ length: 60 }, () => ({ level: 'info', kind: 'log', payload: {} }) as const),
      ),
    ).rejects.toMatchObject({ status: 422, problem: 'job-events-invalid' });
    expect(requests).toHaveLength(1);
  });

  it('finish: posts the result and accepts 200', async () => {
    const { client, requests } = clientWith(() => json(200, jobFixture({ state: 'finished' })));

    await client.finish(JOB_ID, { result: 'finished', summary: 'done', metrics: { turns: 3 }, acted: true });
    expect(requests[0]?.url).toBe(`${API}/api/v1/runner/jobs/${JOB_ID}/finish`);
    expect(JSON.parse(requests[0]?.body ?? '{}')).toEqual({
      result: 'finished',
      summary: 'done',
      metrics: { turns: 3 },
      acted: true,
    });
  });

  it('finish: 409 is an error', async () => {
    const { client } = clientWith(() => problem(409, 'job-lease-expired'));
    await expect(
      client.finish(JOB_ID, { result: 'failed', summary: '', metrics: {}, acted: false }),
    ).rejects.toMatchObject({
      status: 409,
    });
  });

  it('forwardForProject: the job token as Bearer and a fresh runner JWT in X-Runner-Jwt; only safe response headers come back', async () => {
    const { client, requests, publicKey } = clientWith(
      () =>
        new Response('{"ok":true}', {
          status: 201,
          headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'tc=1', ETag: '"v1"' },
        }),
    );

    const answer = await client.forwardForProject(
      { id: JOB_ID, token: sentinels.jobToken },
      {
        method: 'POST',
        pathAndQuery: '/api/v1/projects/team-console/items',
        headers: { 'content-type': 'application/json' },
        body: '{"title":"x"}',
      },
    );

    expect(answer.status).toBe(201);
    expect(answer.headers).toEqual({ 'content-type': 'application/json', etag: '"v1"' });
    const sent = requests[0];
    expect(requests).toHaveLength(1);
    expect(sent?.url).toBe(`${API}/api/v1/runner/jobs/${JOB_ID}/project/items`);
    expect(sent?.headers['authorization']).toBe(`Bearer ${sentinels.jobToken}`);
    expect(sent?.redirect).toBe('manual');
    await expect(
      jwtVerify(sent?.headers[RUNNER_JWT_HEADER.toLowerCase()] ?? '', publicKey, {
        audience: AUDIENCE,
        currentDate: NOW,
      }),
    ).resolves.toBeDefined();
  });

  it('forwardForRunnerJob: the runner JWT is the Bearer and no job token is sent', async () => {
    const { client, requests } = clientWith(() => json(201, { lastSeq: 1, capped: false }));

    await client.forwardForRunnerJob({
      method: 'POST',
      pathAndQuery: `/api/v1/runner/jobs/${JOB_ID}/events`,
      headers: {},
      body: '{"events":[]}',
    });

    expect(decodeJwt(bearerOf(requests[0]?.headers['authorization'])).sub).toBe(RUNNER_ID);
    expect(requests[0]?.headers[RUNNER_JWT_HEADER.toLowerCase()]).toBeUndefined();
  });
});

// #1616: a perimeter lets the runner's own path through and nothing else.
describe('a job’s project calls and the runner path', () => {
  const credential = { id: JOB_ID, token: sentinels.jobToken };
  const DOOR = `${API}/api/v1/runner/jobs/${JOB_ID}/project/items?state=open`;
  const DIRECT = `${API}/api/v1/projects/team-console/items?state=open`;
  const marked = { 'X-Console-Door': 'job-project' };
  const call = (method = 'GET') => ({
    method,
    pathAndQuery: '/api/v1/projects/team-console/items?state=open',
    headers: {},
    body: method === 'GET' ? null : '{"title":"x"}',
  });
  const redirect = (status = 302) =>
    new Response(null, { status, headers: { Location: 'https://sign-in.example/?kid=hint' } });

  it('sends an older console’s refusal again on the project path, once, with a fresh JWT', async () => {
    const { client, requests } = clientWith((request) =>
      request.url === DOOR ? problem(401, 'runner-jwt-invalid') : json(201, { key: 'TC-1' }),
    );
    const answer = await client.forwardForProject(credential, call('POST'));

    expect(answer.status).toBe(201);
    expect(requests.map((request) => request.url)).toEqual([DOOR, DIRECT]);
    expect(requests[1]?.body).toBe('{"title":"x"}');
    const [first, second] = requests.map((request) => request.headers[RUNNER_JWT_HEADER.toLowerCase()]);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });

  it.each<[string, () => Response]>([
    [
      'the door’s own refusal',
      () =>
        json(
          401,
          { type: 'https://team-console/problems/runner-jwt-invalid', title: 'x', status: 401 },
          marked,
        ),
    ],
    ['another 401', () => problem(401, 'job-token-invalid')],
    ['a 401 that is no problem document', () => new Response('<html>', { status: 401 })],
    ['a 404', () => problem(404, 'not-found')],
    ['a 500', () => problem(500, 'internal')],
  ])('never repeats a call after %s', async (_case, answer) => {
    const { client, requests } = clientWith(answer);
    const { status } = await client.forwardForProject(credential, call('POST'));
    expect(status).toBe(answer().status);
    expect(requests.map((request) => request.url)).toEqual([DOOR]);
  });

  it.each([301, 302, 303, 307, 308])(
    'throws a %s without its target, and does not repeat it',
    async (status) => {
      const { client, requests } = clientWith(() => redirect(status));
      const failure = await client
        .forwardForProject(credential, call('POST'))
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ConsoleRedirectedError);
      expect(failure).toMatchObject({ status, olderConsole: false });
      expect(String(failure)).not.toContain('sign-in.example');
      expect(requests).toHaveLength(1);
    },
  );

  it('says the console is too old when its refusal leads to a redirect', async () => {
    const { client } = clientWith((request) =>
      request.url === DOOR ? problem(401, 'runner-jwt-invalid') : redirect(),
    );
    await expect(client.forwardForProject(credential, call())).rejects.toMatchObject({
      status: 302,
      olderConsole: true,
      message: expect.stringContaining('too old'),
    });
  });

  it('passes a 304 on, and throws a redirected run-log call too', async () => {
    const cached = clientWith(() => new Response(null, { status: 304, headers: { ETag: '"v1"' } }));
    expect(await cached.client.forwardForProject(credential, call())).toMatchObject({
      status: 304,
      headers: { etag: '"v1"' },
    });
    const { client } = clientWith(() => redirect());
    await expect(
      client.forwardForRunnerJob({
        method: 'POST',
        pathAndQuery: `/api/v1/runner/jobs/${JOB_ID}/events`,
        headers: {},
        body: '{}',
      }),
    ).rejects.toBeInstanceOf(ConsoleRedirectedError);
  });

  describe('probeProjectPath', () => {
    const PROBE = `${API}/api/v1/runner/jobs/${CHECK_ID}/project/chat/status`;
    const OLDER = `${API}/api/v1/projects/${CHECK_ID.toLowerCase()}/chat/status`;
    const refused = (headers = {}) =>
      json(401, { type: 'https://team-console/problems/x', title: 'x', status: 401 }, headers);

    it.each<[string, FakeAnswer, unknown, string[]]>([
      ['the door’s refusal', () => refused(marked), { kind: 'open', door: true }, [PROBE]],
      ['an older console', () => refused(), { kind: 'open', door: false }, [PROBE, OLDER]],
      ['a redirect', () => redirect(), { kind: 'redirected', status: 302, olderConsole: false }, [PROBE]],
      [
        'an older console behind a perimeter',
        (request) => (request.url === PROBE ? refused() : redirect()),
        { kind: 'redirected', status: 302, olderConsole: true },
        [PROBE, OLDER],
      ],
      [
        'a perimeter’s 403',
        () => new Response('no', { status: 403 }),
        { kind: 'unexpected', status: 403, olderConsole: false },
        [PROBE],
      ],
    ])('reads %s, sending no credential', async (_case, answer, expected, urls) => {
      const { client, requests } = clientWith(answer);
      expect(await client.probeProjectPath(CHECK_ID)).toEqual(expected);
      expect(requests.map((request) => request.url)).toEqual(urls);
      for (const { headers, redirect: mode } of requests) {
        expect(Object.keys(headers)).toEqual(['accept']);
        expect(mode).toBe('manual');
      }
    });
  });
});

// #571: the local pause mirrored to the console, on the runner's own door with its JWT.
describe('pause and resume', () => {
  it('posts the pause and its end with a fresh runner JWT, and nothing else', async () => {
    const { client, requests } = clientWith(() => json(200, { pause: null }));
    await client.pause({ reason: 'usage-limit', until: '2026-11-13T13:00:00.000Z' });
    await client.resume();
    expect(requests.map((request) => [request.method, request.url, request.body])).toEqual([
      [
        'POST',
        `${API}/api/v1/runner/pause`,
        JSON.stringify({ reason: 'usage-limit', until: '2026-11-13T13:00:00.000Z' }),
      ],
      ['POST', `${API}/api/v1/runner/resume`, '{}'],
    ]);
    const [first, second] = requests.map((request) => bearerOf(request.headers['authorization']));
    expect(first).not.toBe('');
    expect(first).not.toBe(second);
    expect(requests.every((request) => request.redirect === 'manual')).toBe(true);
  });

  it('throws the console’s refusal with its problem slug', async () => {
    const { client } = clientWith(() => problem(422, 'runner-pause-invalid'));
    await expect(
      client.pause({ reason: 'usage-limit', until: '2026-11-15T13:00:00.000Z' }),
    ).rejects.toMatchObject({
      status: 422,
      problem: 'runner-pause-invalid',
    });
    const revoked = clientWith(() => problem(401, 'runner-revoked'));
    await expect(revoked.client.resume()).rejects.toBeInstanceOf(RunnerApiError);
  });
});

// #1059 S2/T4: the check half of the claim answer names a kind and nothing else; the runner's table decides what runs.
describe('claim: a runner check', () => {
  const declared = { accessSources: ['subscription' as const], checks: ['smoke' as const] };
  const check = { id: CHECK_ID, kind: 'smoke', deadlineSeconds: 30 };

  it('is exactly {check: {id, kind, deadlineSeconds}} with a ULID and a kind this claim declared', async () => {
    const { client, requests } = clientWith(() => json(200, { check }));
    await expect(client.claim(declared)).resolves.toEqual({ kind: 'check', check });
    expect(JSON.parse(requests[0]?.body ?? '')).toEqual({
      accessSources: ['subscription'],
      checks: ['smoke'],
    });
  });

  it.each([
    ['an extra command', { check: { ...check, command: '/bin/sh' } }],
    ['an extra argv', { check: { ...check, argv: ['-c', 'id'] } }],
    ['an extra env', { check: { ...check, env: { LD_PRELOAD: '/x' } } }],
    ['an extra path', { check: { ...check, path: '/tmp/x' } }],
    ['a key beside the check', { check, scope: { projectScope: 'all' } }],
    ['a job beside the check', { check, job: jobFixture(), jobToken: sentinels.jobToken, leaseSeconds: 300 }],
    ['an unknown kind', { check: { ...check, kind: 'exec' } }],
    ['a path-shaped id', { check: { ...check, id: '../../x' } }],
    ['another non-ULID id', { check: { ...check, id: 'not-a-ulid-at-all-00000000' } }],
    ['a deadline past the runner’s own limit', { check: { ...check, deadlineSeconds: 3600 } }],
    ['a deadline that is not a positive integer', { check: { ...check, deadlineSeconds: 0.5 } }],
    ['a missing deadline', { check: { id: CHECK_ID, kind: 'smoke' } }],
  ])('refuses %s as an unexpected answer', async (_what, body) => {
    const { client } = clientWith(() => json(200, body));
    await expect(client.claim(declared)).rejects.toThrow('claim: unexpected answer');
  });

  it('refuses a check this claim did not declare (an old declaration, or none)', async () => {
    const { client } = clientWith(() => json(200, { check }));
    await expect(client.claim({ accessSources: ['subscription'] })).rejects.toThrow(
      'claim: unexpected answer',
    );
    await expect(client.claim()).rejects.toThrow('claim: unexpected answer');
  });

  it('leaves an old console’s answers as they were: a plain job, and a 204', async () => {
    const job = jobFixture();
    const jobs = clientWith(() => json(200, { job, jobToken: sentinels.jobToken, leaseSeconds: 300 }));
    await expect(jobs.client.claim(declared)).resolves.toEqual({
      kind: 'job',
      job,
      jobToken: sentinels.jobToken,
      leaseSeconds: 300,
    });
    const idle = clientWith(() => new Response(null, { status: 204, headers: { 'Retry-After': '10' } }));
    await expect(idle.client.claim(declared)).resolves.toEqual({ kind: 'idle', retryAfterSeconds: 10 });
  });

  it('finishCheck: posts exactly the report to the check’s own path and takes the 204', async () => {
    const { client, requests } = clientWith(() => new Response(null, { status: 204 }));
    await client.finishCheck(CHECK_ID, { result: 'passed', claudeVersion: '2.1.3', durationMs: 840 });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: `${API}/api/v1/runner/checks/${CHECK_ID}/finish`,
      method: 'POST',
      redirect: 'manual',
    });
    expect(JSON.parse(requests[0]?.body ?? '')).toEqual({
      result: 'passed',
      claudeVersion: '2.1.3',
      durationMs: 840,
    });
  });

  it('finishCheck: a 404 is an error with its slug, and a path-shaped id never leaves the runner', async () => {
    const { client, requests } = clientWith(() => problem(404, 'runner-check-not-found'));
    await expect(
      client.finishCheck(CHECK_ID, { result: 'failed', reason: 'timeout', durationMs: 30_000 }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      client.finishCheck('../../x', { result: 'failed', reason: 'timeout', durationMs: 1 }),
    ).rejects.toThrow('not a check id');
    expect(requests).toHaveLength(1);
  });
});

describe('push tokens (#1371)', () => {
  const TOKEN_ID = '01JC00000000000000000000T1';
  const grant = {
    tokenId: TOKEN_ID,
    token: sentinels.githubToken,
    expiresAt: '2026-11-13T13:00:00.000Z',
    repository: { id: 7, fullName: 'acme/product' },
    branch: 'feature/568-job-01jc00000000000000000000j1',
    expectedHead: 'absent',
  };

  it('asks without a body and takes a well-formed grant', async () => {
    const { client, requests } = clientWith(() => json(201, grant));
    await expect(client.pushToken(JOB_ID)).resolves.toEqual({ kind: 'token', grant });
    expect(requests).toEqual([
      expect.objectContaining({
        method: 'POST',
        url: `${API}/api/v1/runner/jobs/${JOB_ID}/vcs-token`,
        body: null,
        redirect: 'manual',
      }),
    ]);
  });

  it('names a live token of its own, so it can be settled', async () => {
    const { client } = clientWith(() =>
      json(409, {
        type: 'https://team-console/problems/vcs-token-live',
        title: 'Conflict',
        status: 409,
        tokenId: TOKEN_ID,
      }),
    );
    await expect(client.pushToken(JOB_ID)).resolves.toEqual({ kind: 'live', tokenId: TOKEN_ID });
  });

  it.each([
    [503, 'vcs-token-disabled'],
    [409, 'vcs-token-live'],
  ])('throws %i %s without a token id to settle', async (status, slug) => {
    const { client } = clientWith(() => problem(status, slug));
    await expect(client.pushToken(JOB_ID)).rejects.toMatchObject({ status, problem: slug });
  });

  it('never repeats a malformed grant in its error', async () => {
    const { client } = clientWith(() => json(201, { ...grant, branch: '../main' }));
    const error: unknown = await client.pushToken(JOB_ID).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(RunnerApiError);
    expect(String(error)).not.toContain(sentinels.githubToken);
  });

  it('settles a token by its id', async () => {
    const { client, requests } = clientWith(() => json(201, {}));
    const input = { outcome: 'pushed', sha: 'a'.repeat(40), revoked: true } as const;
    await client.settlePushToken(JOB_ID, TOKEN_ID, input);
    expect(requests[0]?.url).toBe(`${API}/api/v1/runner/jobs/${JOB_ID}/vcs-token/${TOKEN_ID}/settle`);
    expect(JSON.parse(requests[0]?.body ?? '')).toEqual(input);
    await expect(client.settlePushToken(JOB_ID, '../x', input)).rejects.toThrow(TypeError);
  });

  it('throws what the console answers a report it does not take', async () => {
    const { client } = clientWith(() => problem(409, 'vcs-token-settled'));
    await expect(
      client.settlePushToken(JOB_ID, TOKEN_ID, { outcome: 'unused', sha: null, revoked: false }),
    ).rejects.toMatchObject({ status: 409, problem: 'vcs-token-settled' });
  });
});

describe('read tokens (#1695)', () => {
  const TOKEN_ID = '01JC00000000000000000000T1';
  const grant = {
    tokenId: TOKEN_ID,
    token: sentinels.githubToken,
    expiresAt: '2026-12-31T13:00:00.000Z',
    repository: { id: 7, fullName: 'acme/product' },
  };

  it('asks its own route without a body and takes a well-formed grant', async () => {
    const { client, requests } = clientWith(() => json(201, grant));
    await expect(client.readToken(JOB_ID)).resolves.toEqual({ kind: 'token', grant });
    expect(requests).toEqual([
      expect.objectContaining({
        method: 'POST',
        url: `${API}/api/v1/runner/jobs/${JOB_ID}/read-token`,
        body: null,
        redirect: 'manual',
      }),
    ]);
  });

  it('names a live token of its own, and throws every other refusal', async () => {
    const live = { type: 'https://team-console/problems/read-token-live', title: 'Conflict', status: 409 };
    await expect(
      clientWith(() => json(409, { ...live, tokenId: TOKEN_ID })).client.readToken(JOB_ID),
    ).resolves.toEqual({ kind: 'live', tokenId: TOKEN_ID });
    await expect(clientWith(() => json(409, live)).client.readToken(JOB_ID)).rejects.toMatchObject({
      problem: 'read-token-live',
    });
    await expect(
      clientWith(() => problem(503, 'read-token-disabled')).client.readToken(JOB_ID),
    ).rejects.toMatchObject({ status: 503, problem: 'read-token-disabled' });
  });

  it('never repeats a malformed grant in its error', async () => {
    const { client } = clientWith(() => json(201, { ...grant, repository: { id: 0 } }));
    const error: unknown = await client.readToken(JOB_ID).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(RunnerApiError);
    expect(String(error)).not.toContain(sentinels.githubToken);
  });

  it('settles a token by its id', async () => {
    const { client, requests } = clientWith(() => json(201, {}));
    const input = { outcome: 'fetched', revoked: true } as const;
    await client.settleReadToken(JOB_ID, TOKEN_ID, input);
    expect(requests[0]?.url).toBe(`${API}/api/v1/runner/jobs/${JOB_ID}/read-token/${TOKEN_ID}/settle`);
    expect(JSON.parse(requests[0]?.body ?? '')).toEqual(input);
    await expect(client.settleReadToken(JOB_ID, '../x', input)).rejects.toThrow('not a read token id');
  });
});
