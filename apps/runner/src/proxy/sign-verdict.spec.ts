import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verdictPayloadOf } from '@shared/contracts';
import { JOB_ID, OTHER_JOB_ID } from '../testing/fake-console';
import { sendOnSocket } from '../testing/socket-request';
import { JobRegistry } from './job-registry';
import { startJobSocket, type JobSocket, type ProxyNotice } from './socket-server';

/**
 * `/ops/sign-verdict` on the job's socket (#1104): the Bearer still decides whose socket it is, the body's token
 * must be the same job's, refusals are notices on that job, nothing is forwarded to the console, and the answer is
 * the signed payload.
 */

const HEAD = 'c'.repeat(40);
const token = `tcj_${'r'.repeat(43)}`;
const otherToken = `tcj_${'o'.repeat(43)}`;
const { privateKey } = generateKeyPairSync('ed25519');

describe('job socket: /ops/sign-verdict (#1104)', () => {
  let dir: string;
  let socket: JobSocket | null;
  let registry: JobRegistry;
  let notices: ProxyNotice[];
  let signed: { role: string; roleKeyId: number }[];
  let forwarded: number;

  const socketPath = (): string => join(dir, 'jobs', JOB_ID.slice(-6), 'sock', 'tc.sock');

  async function open(withKeyAgent = true): Promise<void> {
    socket = await startJobSocket({
      socketPath: socketPath(),
      job: { id: JOB_ID, projectSlug: 'team-console' },
      registry,
      forwarder: {
        forwardForProject: async () => {
          forwarded += 1;
          return { status: 200, headers: {}, body: Buffer.from('{}') };
        },
        forwardFile: async () => {
          throw new Error('no file is read here');
        },
        forwardForRunnerJob: async () => {
          forwarded += 1;
          return { status: 201, headers: {}, body: Buffer.from('{}') };
        },
      },
      notice: async (_jobId, notice) => {
        notices.push(notice);
      },
      onError: (error) => {
        throw error;
      },
      keyAgent: withKeyAgent ? { audience: 'team-console:dev', now: () => new Date() } : undefined,
      onSigned: (_jobId, info) => signed.push(info),
    });
  }

  const sign = (body: unknown, bearer = token, contentType = 'application/json') =>
    sendOnSocket(socketPath(), {
      method: 'POST',
      path: '/ops/sign-verdict',
      headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': contentType },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  const requestBody = (overrides: Record<string, unknown> = {}) => ({
    jobToken: token,
    pr: 'github:geeera/team-console#9',
    head_sha: HEAD,
    verdict: 'changes-requested',
    body_sha256: createHash('sha256').update('two findings', 'utf8').digest('hex'),
    ...overrides,
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tcr-'));
    await mkdir(join(dir, 'jobs', JOB_ID.slice(-6)), { recursive: true, mode: 0o700 });
    socket = null;
    registry = new JobRegistry();
    registry.register(
      {
        id: JOB_ID,
        projectSlug: 'team-console',
        kind: 'review',
        role: 'security',
        review: { pr: 9, head_sha: HEAD, role: 'security' },
      },
      token,
    );
    registry.attachSigning(JOB_ID, {
      key: { id: 3, role: 'security', privateKey },
      repo: 'geeera/team-console',
    });
    registry.register(
      {
        id: OTHER_JOB_ID,
        projectSlug: 'team-console',
        kind: 'review',
        role: 'qa',
        review: { pr: 9, head_sha: HEAD, role: 'qa' },
      },
      otherToken,
    );
    notices = [];
    signed = [];
    forwarded = 0;
  });

  afterEach(async () => {
    await socket?.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('answers the signed payload, its signature and the key id, and records the signing as ids only', async () => {
    await open();
    const answer = await sign(requestBody());

    expect(answer.status).toBe(200);
    const body = JSON.parse(answer.body) as { payload: string; signature: string; roleKeyId: number };
    expect(Object.keys(body).sort()).toEqual(['payload', 'roleKeyId', 'signature']);
    expect(body.roleKeyId).toBe(3);
    expect(verdictPayloadOf(body.payload)).toMatchObject({
      role: 'security',
      job_id: JOB_ID,
      verdict: 'changes-requested',
    });
    expect(signed).toEqual([{ role: 'security', roleKeyId: 3 }]);
    expect(notices).toEqual([]);
    expect(forwarded).toBe(0);
  });

  it.each([
    ['a body token of another job', requestBody({ jobToken: otherToken }), 401, 'verdict-token'],
    ['an unknown body token', requestBody({ jobToken: `tcj_${'u'.repeat(43)}` }), 401, 'verdict-token'],
    ['another pull request', requestBody({ pr: 'github:geeera/team-console#10' }), 409, 'verdict-binding'],
    ['another head', requestBody({ head_sha: 'd'.repeat(40) }), 409, 'verdict-binding'],
    ['a bad verdict value', requestBody({ verdict: 'lgtm' }), 422, 'verdict-invalid'],
  ])('refuses %s with a notice on the job', async (_name, body, status, reason) => {
    await open();
    const answer = await sign(body);

    expect(answer.status).toBe(status);
    expect(JSON.parse(answer.body)).toMatchObject({ type: `https://team-console/problems/${reason}` });
    expect(notices).toEqual([{ proxy: 'refused', method: 'POST', pathClass: 'op', status, reason }]);
    expect(signed).toEqual([]);
    expect(forwarded).toBe(0);
  });

  it('refuses another job’s Bearer on this socket before the body is read', async () => {
    await open();
    const answer = await sign(requestBody({ jobToken: otherToken }), otherToken);
    expect(answer.status).toBe(401);
    expect(notices).toEqual([
      { proxy: 'refused', method: 'POST', pathClass: 'op', status: 401, reason: 'token-foreign' },
    ]);
  });

  it('refuses a job that is not a review, whatever it sends', async () => {
    registry.drop(JOB_ID);
    registry.register(
      { id: JOB_ID, projectSlug: 'team-console', kind: 'task', role: 'dev', review: null },
      token,
    );
    await open();
    const answer = await sign(requestBody());
    expect(answer.status).toBe(403);
    expect(notices).toMatchObject([{ reason: 'verdict-kind' }]);
  });

  it('refuses a review whose claim names another role than the job’s', async () => {
    registry.drop(JOB_ID);
    registry.register(
      {
        id: JOB_ID,
        projectSlug: 'team-console',
        kind: 'review',
        role: 'reviewer',
        review: { pr: 9, head_sha: HEAD, role: 'security' },
      },
      token,
    );
    await open();
    const answer = await sign(requestBody());
    expect(answer.status).toBe(403);
    expect(notices).toMatchObject([{ reason: 'verdict-role' }]);
  });

  it('refuses a body that is not JSON, and one past the bound', async () => {
    await open();
    expect((await sign('verdict=approved', token, 'text/plain')).status).toBe(415);
    expect((await sign({ ...requestBody(), pad: 'x'.repeat(5000) })).status).toBe(413);
    expect(notices.map((notice) => notice.reason)).toEqual(['body-not-json', 'body-too-large']);
  });

  it('answers 503 role-key-unavailable without a key agent', async () => {
    await open(false);
    const answer = await sign(requestBody());
    expect(answer.status).toBe(503);
    expect(notices).toMatchObject([{ reason: 'role-key-unavailable' }]);
  });

  it('takes POST only', async () => {
    await open();
    const answer = await sendOnSocket(socketPath(), {
      method: 'GET',
      path: '/ops/sign-verdict',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(answer.status).toBe(405);
  });
});
