import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { JOB_PROJECT_DOOR_HEADER, JOB_PROJECT_DOOR_MARK, OWNER_ACCOUNT_ID } from '@shared/contracts';
import { JOB_TOKEN_PREFIX } from '@shared/redaction';
import { createLogger, type WorkerHonoEnv } from '@worker/core';
import type { ApiEnv } from '../env';
import { RUNNER_RATE_LIMIT_PER_MINUTE } from './runner-auth';
import { accessEnv, fetchApi } from '../testing/access-kit';
import { localEnv } from '../testing/github-kit';
import {
  cancelJob,
  cancelJobsInFlight,
  commitDuringAuthentication,
  enrolRunner,
  inOneRateWindow,
  rateBucketCount,
  runnerJwt,
  seedClaimedJob,
  sendAsJob,
  sendAsRunner,
  type TestRunner,
  withRateBucketAt,
} from '../testing/runner-kit';
import { newKey, seedItem, seedTrackerProject, slugOf, type SeededProject } from '../testing/tracker-kit';
import * as doorModule from './job-project-door';
import { jobProjectPathOf } from './job-project-door';

// #1616: a job's project calls under `/api/v1/runner/jobs/<job>/project/…`, the only path a perimeter may let through.

const JOB_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const door = (jobId: string, rest: string): string => `/api/v1/runner/jobs/${jobId}/project/${rest}`;

describe('jobProjectPathOf', () => {
  it('splits the job and the rest of the project path', () => {
    expect(jobProjectPathOf(door(JOB_ID, 'items'))).toEqual({ jobId: JOB_ID, rest: 'items' });
    // Only the first mark counts, so the rest may name a project of its own without becoming one.
    expect(jobProjectPathOf(door(JOB_ID, 'items/project/x'))).toEqual({
      jobId: JOB_ID,
      rest: 'items/project/x',
    });
  });

  it.each([
    ['nothing after the mark', door(JOB_ID, '')],
    ['no mark', `/api/v1/runner/jobs/${JOB_ID}/heartbeat`],
    ['a job id that is no ULID', door('claim', 'items')],
    ['an empty segment', door(JOB_ID, 'items//TC-1')],
    ['a trailing slash', door(JOB_ID, 'items/')],
    ['a dot segment', door(JOB_ID, '../other/items')],
    ['an encoded dot segment', door(JOB_ID, '%2e%2E/other/items')],
    ['an encoded slash', door(JOB_ID, '..%2Fother')],
    ['an encoded backslash', door(JOB_ID, '..%5cother')],
    ['a double encoding', door(JOB_ID, '%252e%252e/other')],
    ['a backslash', door(JOB_ID, '..\\other')],
    ['a control character', door(JOB_ID, 'items%00')],
    ['an encoded prefix', door(JOB_ID, 'items').replace('runner', '%72unner')],
    ['an encoded mark', door(JOB_ID, 'items').replace('project', 'proj%65ct')],
    ['another case', door(JOB_ID, 'items').replace('runner', 'Runner')],
  ])('refuses %s', (_case, path) => {
    expect(jobProjectPathOf(path)).toBeNull();
  });
});

describe('the job project door', () => {
  let project: SeededProject;
  let slug: string;
  let jobId: string;
  let runner: TestRunner;
  let jobToken: string;

  beforeEach(async () => {
    await cancelJobsInFlight();
    project = await seedTrackerProject();
    slug = project.slug;
    ({ jobId, runner, jobToken } = await seedClaimedJob(slug, 'slot-pm'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const both = async (
    method: string,
    rest: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => ({
    door: await sendAsJob(runner, jobToken, method, door(jobId, rest), body, { headers }),
    direct: await sendAsJob(runner, jobToken, method, `/api/v1/projects/${slug}/${rest}`, body, { headers }),
  });

  it('answers a read exactly as today’s path does, uncached, the query kept', async () => {
    await seedItem(project);
    const { door: viaDoor, direct } = await both('GET', 'items?state=open');
    expect(viaDoor.status).toBe(200);
    expect(viaDoor.headers.get('Cache-Control')).toBe('no-store');
    expect(await viaDoor.json()).toEqual(await direct.json());
  });

  it('answers HEAD without a body', async () => {
    const response = await sendAsJob(runner, jobToken, 'HEAD', door(jobId, 'items'));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
  });

  it.each([
    ['a route outside the matrix', 'GET', 'team/status', undefined],
    ['an owner’s write', 'POST', 'team/pause', {}],
    ['the setup read', 'GET', 'setup', undefined],
    ['an unknown route', 'GET', 'nope', undefined],
  ])('refuses %s with today’s answer', async (_case, method, rest, body) => {
    const { door: viaDoor, direct } = await both(method, rest, body);
    expect(viaDoor.status).toBe(direct.status);
    expect(viaDoor.ok).toBe(false);
    expect(await slugOf(viaDoor)).toBe(await slugOf(direct));
  });

  it('keeps a chat job to its own writes', async () => {
    const chatProject = await seedTrackerProject();
    const chat = await seedClaimedJob(chatProject.slug, 'chat');
    const response = await sendAsJob(chat.runner, chat.jobToken, 'POST', door(chat.jobId, 'items'), {
      kind: 'feature',
      title: 'No',
      body: '',
    });
    expect(response.status).toBe(403);
    expect(await slugOf(response)).toBe('chat-kind');
  });

  it('keeps the JSON rule for bodies', async () => {
    const response = await sendAsJob(runner, jobToken, 'POST', door(jobId, 'items'), 'a=b', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    expect(response.status).toBe(415);
  });

  it('writes as the job, and one idempotency key replays across both paths', async () => {
    const headers = { 'Idempotency-Key': newKey() };
    const item = { kind: 'feature', title: 'Through the door', body: '' };
    const { door: first, direct: second } = await both('POST', 'items', item, headers);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers.get('Idempotent-Replayed')).toBe('true');
    const events = await env.DB.prepare(
      `SELECT e.actor_kind AS kind, e.job_id AS job FROM item_events e JOIN items i ON i.id = e.item_id
       WHERE i.project_slug = ?1`,
    )
      .bind(slug)
      .all<{ kind: string; job: string }>();
    expect(events.results.length).toBeGreaterThan(0);
    expect(events.results.every((row) => row.kind === 'job' && row.job === jobId)).toBe(true);
  });

  it('never reaches another project, whatever the path says', async () => {
    const other = await seedTrackerProject();
    await seedItem(other);
    for (const up of ['../', '..%2f', '%2e%2e/', '..%5c', '../../../../../projects/']) {
      const rest = `${up}${other.slug}/items`;
      const response = await sendAsJob(runner, jobToken, 'GET', door(jobId, rest));
      expect(response.ok).toBe(false);
    }
  });

  it('403s a token on another job’s path', async () => {
    const response = await sendAsJob(runner, jobToken, 'GET', door(JOB_ID, 'items'));
    expect(response.status).toBe(403);
    expect(await slugOf(response)).toBe('job-path-mismatch');
  });

  it('refuses another runner, a missing runner JWT and a job that ended', async () => {
    const impostor = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [slug] });
    const foreign = await sendAsJob(impostor, jobToken, 'GET', door(jobId, 'items'));
    expect(await slugOf(foreign)).toBe('job-runner-mismatch');
    const alone = await fetchApi(door(jobId, 'items'), localEnv(), {
      headers: { Authorization: `Bearer ${jobToken}` },
    });
    expect(await slugOf(alone)).toBe('job-runner-missing');
    await cancelJob(jobId)();
    const ended = await sendAsJob(runner, jobToken, 'GET', door(jobId, 'items'));
    expect(ended.status).toBe(401);
  });

  // `localEnv` makes any caller without a bearer the owner on every other path: not here.
  it.each<[string, Record<string, string>, string]>([
    ['nothing', {}, 'job-token-missing'],
    ['a session cookie', { Cookie: `__Host-tc_session=${'a'.repeat(43)}` }, 'job-token-missing'],
    ['an Access header', { 'Cf-Access-Jwt-Assertion': 'a.b.c' }, 'job-token-missing'],
    ['the local stand-in', { Authorization: 'Bearer local-job.e30' }, 'job-token-invalid'],
    [
      'an unknown job token',
      { Authorization: `Bearer ${JOB_TOKEN_PREFIX}${'z'.repeat(43)}` },
      'job-runner-missing',
    ],
  ])('admits nobody by %s', async (_case, headers, slugExpected) => {
    const response = await fetchApi(door(jobId, 'items'), localEnv(), { headers });
    expect(response.status).toBe(401);
    expect(await slugOf(response)).toBe(slugExpected);
  });

  it('does not take the runner JWT as the bearer, nor a job token on the runner’s own routes', async () => {
    const asRunner = await sendAsRunner(runner, 'GET', door(jobId, 'items'));
    expect(await slugOf(asRunner)).toBe('job-token-invalid');
    const heartbeat = await sendAsJob(runner, jobToken, 'POST', `/api/v1/runner/jobs/${jobId}/heartbeat`, {});
    expect(heartbeat.status).toBe(401);
  });

  it('consumes the runner JWT once: the call counts once and a replay is refused', async () => {
    await inOneRateWindow(async () => {
      const before = await rateBucketCount(`runner:${runner.id}`);
      const jti = crypto.randomUUID();
      const first = await sendAsJob(runner, jobToken, 'GET', door(jobId, 'items'), undefined, {
        jwt: { jti },
      });
      expect(first.status).toBe(200);
      expect(await rateBucketCount(`runner:${runner.id}`)).toBe(before + 1);
      const replay = await sendAsJob(runner, jobToken, 'GET', door(jobId, 'items'), undefined, {
        jwt: { jti },
      });
      expect(await slugOf(replay)).toBe('runner-jwt-replayed');
    });
  });

  it('shares the runner’s rate limit', async () => {
    await inOneRateWindow(() =>
      withRateBucketAt(`runner:${runner.id}`, RUNNER_RATE_LIMIT_PER_MINUTE, async () => {
        const response = await sendAsJob(runner, jobToken, 'GET', door(jobId, 'items'));
        expect(response.status).toBe(429);
        expect(response.headers.get('Retry-After')).not.toBeNull();
      }),
    );
  });

  it('marks every answer, refusals included, so a runner can tell this door from an older console', async () => {
    const forged = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [slug] });
    const answers = [
      await sendAsJob(runner, jobToken, 'GET', door(jobId, 'items')),
      await sendAsJob(runner, jobToken, 'GET', door(jobId, 'nope')),
      await sendAsJob(runner, jobToken, 'GET', door('claim', 'items')),
      await sendAsJob(runner, jobToken, 'GET', door(JOB_ID, 'items')),
      // A bad runner JWT is what an older console answers to the same call.
      await sendAsJob(
        { id: runner.id, privateKey: forged.privateKey },
        jobToken,
        'GET',
        door(jobId, 'items'),
      ),
      await fetchApi(door(jobId, 'items'), localEnv()),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([200, 403, 404, 403, 401, 401]);
    for (const answer of answers) {
      expect(answer.headers.get(JOB_PROJECT_DOOR_HEADER)).toBe(JOB_PROJECT_DOOR_MARK);
    }
    const direct = await sendAsJob(runner, jobToken, 'GET', `/api/v1/projects/${slug}/items`);
    expect(direct.headers.has(JOB_PROJECT_DOOR_HEADER)).toBe(false);
  });

  it.each(['items%252e%252e/x', 'a%2Fb', 'a%5Cb', 'a//b', 'items/', '', 'items%00'])(
    '404s the spelling %j before it reads any credential',
    async (rest) => {
      const jti = crypto.randomUUID();
      const refused = await sendAsJob(runner, jobToken, 'GET', door(jobId, rest), undefined, {
        jwt: { jti },
      });
      expect(refused.status).toBe(404);
      // The JWT was not consumed: the same one still works.
      const next = await sendAsJob(runner, jobToken, 'GET', door(jobId, 'items'), undefined, {
        jwt: { jti },
      });
      expect(next.status).toBe(200);
    },
  );

  it('refuses a mark the router decodes', async () => {
    const path = door(jobId, 'items').replace('/project/', '/%70roject/');
    expect((await sendAsJob(runner, jobToken, 'GET', path)).status).toBe(404);
  });

  it('answers no preflight and no cookie-borne write', async () => {
    const preflight = await fetchApi(door(jobId, 'items'), localEnv(), {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    });
    expect(preflight.status).toBe(401);
    expect([...preflight.headers.keys()].filter((name) => name.startsWith('access-control-'))).toEqual([]);
    const write = await fetchApi(door(jobId, 'items'), localEnv(), {
      method: 'POST',
      headers: { Cookie: '__Host-tc_session=x', 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(write.status).toBe(401);
  });

  it('reads nothing from D1 for a call without a bearer', async () => {
    const DB = new Proxy(env.DB, {
      get: () => {
        throw new Error('D1 was read');
      },
    });
    const response = await fetchApi(door(jobId, 'items'), { ...localEnv(), DB });
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.has('WWW-Authenticate')).toBe(false);
  });

  it('gives its identity to its own request alone, and exports no way to give one', async () => {
    const deployed = accessEnv('https://team.cloudflareaccess.example', { ENVIRONMENT: 'local' });
    const [viaDoor, bare] = await Promise.all([
      sendAsJob(runner, jobToken, 'GET', door(jobId, 'items'), undefined, { bindings: deployed }),
      fetchApi(`/api/v1/projects/${slug}/items`, deployed),
    ]);
    expect(viaDoor.status).toBe(200);
    expect(bare.status).toBe(401);
    expect(Object.keys(doorModule).sort()).toEqual(['admittedJobOf', 'jobProjectDoor', 'jobProjectPathOf']);
    expect(doorModule.admittedJobOf(new Request('http://api.test/api/v1/projects/x/items'))).toBeNull();
  });

  it('sends the canonical request on without a credential, keeping where the call came from', async () => {
    const seen: Request[] = [];
    const app = new Hono<WorkerHonoEnv<ApiEnv>>();
    app.use(async (c, next) => {
      c.set('requestId', 'req-1');
      c.set(
        'logger',
        createLogger({ service: 'api', requestId: 'req-1' }, () => undefined),
      );
      await next();
    });
    app.use(
      '*',
      doorModule.jobProjectDoor((request) => {
        seen.push(request);
        return new Response('{}');
      }),
    );
    await app.request(
      `http://api.test${door(jobId, 'items?q=1')}`,
      {
        headers: {
          Authorization: `Bearer ${jobToken}`,
          'X-Runner-Jwt': await runnerJwt(runner),
          Cookie: 'a=b',
          'Cf-Access-Jwt-Assertion': 'a.b.c',
          'Cf-Access-Client-Id': 'id',
          'CF-IPCountry': 'PL',
          'CF-Connecting-IP': '192.0.2.1',
        },
      },
      localEnv(),
    );
    const [request] = seen;
    expect(request?.url).toBe(`http://api.test/api/v1/projects/${slug}/items?q=1`);
    const names = [...(request?.headers.keys() ?? [])];
    expect(names.sort()).toEqual(['cf-connecting-ip', 'cf-ipcountry', 'x-request-id']);
    expect(request === undefined ? null : doorModule.admittedJobOf(request)).toMatchObject({
      kind: 'job',
      jobId,
      projectSlug: slug,
      source: 'token',
      tokenHash: expect.any(String) as unknown,
    });
  });

  it('keeps the write guard: a job cancelled while its write runs writes nothing (#580)', async () => {
    commitDuringAuthentication(cancelJob(jobId));
    const response = await sendAsJob(runner, jobToken, 'POST', door(jobId, 'items'), {
      kind: 'feature',
      title: 'Too late',
      body: '',
    });
    expect(response.status).toBe(401);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM items WHERE project_slug = ?1')
      .bind(slug)
      .first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  it('logs one request id and no token', async () => {
    const lines: string[] = [];
    const jwt = await runnerJwt(runner);
    const response = await fetchApi(door(jobId, 'items?q=chat-text'), localEnv(), {
      headers: { Authorization: `Bearer ${jobToken}`, 'X-Runner-Jwt': jwt, 'X-Request-Id': 'req-1616' },
      logSink: (line) => lines.push(line),
    });
    expect(response.headers.get('X-Request-Id')).toBe('req-1616');
    const text = lines.join('\n');
    expect(text).toContain('req-1616');
    expect(text).not.toContain(jobToken);
    expect(text).not.toContain(jwt);
    expect(text).not.toContain('chat-text');
  });
});
