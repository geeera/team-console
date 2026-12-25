import { createPublicKey, verify } from 'node:crypto';
import {
  checkSubmitVerdictInput,
  verdictPayloadOf,
  type JobDto,
  type RegisterRoleKeyInput,
  type RoleKeyDto,
} from '@shared/contracts';
import { NoneBackend } from '../backends/none';
import type { ForwardRequest } from '../client/runner-client';
import { MemoryRoleKeyStore } from '../config/role-key';
import { JobRegistry } from '../proxy/job-registry';
import { JOB_ID, jobFixture, sentinels } from '../testing/fake-console';
import { makeRunnerHome, recordingConsole, runnerConfigFor } from '../testing/job-fixture';
import { RoleKeyring } from './role-keyring';
import { runJob, type JobRunDeps } from './run-job';
import { specLaunchControls } from '../testing/launch-controls';

/**
 * A `review` job end to end on the runner side (#1104): the role key is made and registered before the launch, the
 * fake CLI reads its own review target, asks the socket to sign and submits the verdict through the proxy; the
 * console's answer decides the job's result. The runner's log and events carry no key, signature or token.
 */

const HEAD = 'e'.repeat(40);

describe('review job (#1104)', () => {
  let fixture: Awaited<ReturnType<typeof makeRunnerHome>>;
  let logs: string[];

  beforeEach(async () => {
    fixture = await makeRunnerHome();
    logs = [];
  });

  afterEach(async () => {
    await fixture.done();
  });

  const reviewJob = (overrides: Partial<JobDto> = {}): JobDto =>
    jobFixture({
      kind: 'review',
      role: 'qa',
      items: [],
      review: { pr: 17, head_sha: HEAD, role: 'qa' },
      ...overrides,
    });

  /** The console's side: the job read, the PR's items, the verdict submission; and the role-key routes. */
  function consoleFor(job: JobDto, verdictStatus: number) {
    const client = recordingConsole();
    const forwarded: ForwardRequest[] = [];
    const registered: RegisterRoleKeyInput[] = [];
    client.forwardForProject = async (_token, request) => {
      forwarded.push(request);
      if (request.pathAndQuery.endsWith(`/jobs/${job.id}`)) {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify(job)),
        };
      }
      if (request.pathAndQuery.endsWith('/items')) {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(
            JSON.stringify({ items: [], nextCursor: null, provider: 'github', repo: 'geeera/team-console' }),
          ),
        };
      }
      const answer =
        verdictStatus === 201
          ? { verdict: 'approved' }
          : { type: 'https://team-console/problems/verdict-key', title: 'Forbidden', status: verdictStatus };
      return {
        status: verdictStatus,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify(answer)),
      };
    };
    const keys = {
      self: async () => {
        throw new Error('a fresh store reads no self');
      },
      registerRoleKey: async (input: RegisterRoleKeyInput): Promise<RoleKeyDto> => {
        registered.push(input);
        return { id: 5, role: input.role, thumbprint: 'T'.repeat(43) };
      },
    };
    return { client, forwarded, registered, keys };
  }

  function depsFor(
    client: ReturnType<typeof recordingConsole>,
    keys: ConstructorParameters<typeof RoleKeyring>[1],
    store = new MemoryRoleKeyStore(),
  ): JobRunDeps {
    return {
      home: fixture.home,
      config: runnerConfigFor(fixture.repo),
      client,
      backend: new NoneBackend(fixture.home),
      registry: new JobRegistry(),
      sourceEnv: { PATH: process.env['PATH'], ANTHROPIC_API_KEY: sentinels.anthropicKey },
      log: (line) => logs.push(line),
      now: () => new Date(),
      shutdown: new AbortController().signal,
      limitStreak: 0,
      flushMs: 20,
      launchControls: specLaunchControls(fixture.root),
      reviewSigning: { keyring: new RoleKeyring(store, keys), audience: 'team-console:dev' },
    };
  }

  it('registers the role key before the launch, signs through the socket and submits the verdict', async () => {
    const job = reviewJob();
    const { client, forwarded, registered, keys } = consoleFor(job, 201);
    const store = new MemoryRoleKeyStore();
    const report = await runJob(job, sentinels.jobToken, depsFor(client, keys, store));

    expect(report.result).toBe('finished');
    expect(client.finished[0]?.summary).toBe('verdict 201 approved');
    expect(registered).toEqual([{ role: 'qa', publicKeyJwk: expect.any(Object), rotate: false }]);
    expect(client.sent).toContainEqual({
      level: 'info',
      kind: 'notice',
      payload: { roleKey: 'registered', role: 'qa', roleKeyId: 5, store: 'memory' },
    });
    expect(client.sent).toContainEqual({
      level: 'info',
      kind: 'notice',
      payload: { keyAgent: 'signed', role: 'qa', roleKeyId: 5 },
    });

    const submission = forwarded.find((request) => request.pathAndQuery.endsWith('/prs/17/verdicts'));
    const body: unknown = JSON.parse(submission?.body ?? 'null');
    const checked = checkSubmitVerdictInput(body);
    if (!checked.ok) {
      throw new Error(`not a submission: ${checked.detail}`);
    }
    expect(checked.value.parsed).toMatchObject({
      job_id: JOB_ID,
      role: 'qa',
      head_sha: HEAD,
      pr: 'github:geeera/team-console#17',
      env: 'team-console:dev',
    });
    const privateKey = await store.load('qa');
    if (privateKey === null) {
      throw new Error('no key held');
    }
    expect(
      verify(
        null,
        Buffer.from(checked.value.payload),
        createPublicKey(privateKey),
        Buffer.from(checked.value.signature, 'base64url'),
      ),
    ).toBe(true);

    // The log sentinel: no key material, signature or job token in the runner's log or the job's events.
    const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    const der = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    const everything = JSON.stringify({ logs, sent: client.sent, finished: client.finished });
    for (const secret of [checked.value.signature, sentinels.jobToken, pem, der, pem.split('\n')[1] ?? 'x']) {
      expect(everything).not.toContain(secret);
    }
    expect(verdictPayloadOf(checked.value.payload)).not.toBeNull();
  });

  it('fails cleanly when the console refuses the verdict (a key rotated mid-job: 403 verdict-key)', async () => {
    const job = reviewJob();
    const { client, keys } = consoleFor(job, 403);
    const report = await runJob(job, sentinels.jobToken, depsFor(client, keys));

    expect(report.result).toBe('failed');
    expect(client.finished[0]?.summary).toBe('verdict 403 verdict-key');
  });

  it('still launches a review whose key cannot be made ready; its sign request is refused with a notice', async () => {
    const job = reviewJob();
    const { client, keys } = consoleFor(job, 201);
    keys.registerRoleKey = async () => {
      throw new Error('console down');
    };
    const report = await runJob(job, sentinels.jobToken, depsFor(client, keys));

    expect(report.result).toBe('failed');
    expect(client.finished[0]?.summary).toBe('sign 503 role-key-unavailable');
    expect(client.sent).toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({ roleKey: 'unavailable', reason: 'role-key-console' }),
      }),
    );
    expect(client.sent).toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({ proxy: 'refused', reason: 'role-key-unavailable' }),
      }),
    );
  });

  it('makes no key for a job of another kind', async () => {
    const job = jobFixture({ items: [1] });
    const { client, registered, keys } = consoleFor(job, 201);
    await runJob(job, sentinels.jobToken, depsFor(client, keys));
    expect(registered).toEqual([]);
    expect(client.sent.some((event) => 'roleKey' in event.payload)).toBe(false);
  });

  it('makes no key when the claim’s role is not the review target’s', async () => {
    const job = reviewJob({ role: 'reviewer' });
    const { client, registered, keys } = consoleFor(job, 201);
    await runJob(job, sentinels.jobToken, depsFor(client, keys));
    expect(registered).toEqual([]);
    expect(client.sent).toContainEqual(
      expect.objectContaining({ payload: { roleKey: 'unavailable', reason: 'role-mismatch' } }),
    );
  });
});
