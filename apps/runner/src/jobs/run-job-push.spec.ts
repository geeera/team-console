import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JobPushTokenDto, SettleJobPushTokenInput } from '@shared/contracts';
import type { CheckLaunchSpec, IsolationBackend, RunningJob } from '../backends/backend';
import { NoneBackend } from '../backends/none';
import { RunnerApiError } from '../client/runner-client';
import { JobRegistry } from '../proxy/job-registry';
import { JOB_ID, jobFixture, sentinels } from '../testing/fake-console';
import { until } from '../testing/fake-clock';
import { basicAuthorizationOf, startGitHttpServer, type GitHttpServer } from '../testing/git-http-server';
import {
  SCENARIO,
  fixtureGit,
  makeRunnerHome,
  recordingConsole,
  runnerConfigFor,
} from '../testing/job-fixture';
import { specLaunchControls } from '../testing/launch-controls';
import { sendOnSocket, type SocketAnswer } from '../testing/socket-request';
import { runJob, type JobReport, type JobRunDeps } from './run-job';

/**
 * A `task` job's socket pushes through its runner (#1371), and whatever ends the job ends the token: `runJob` with the
 * `none` backend under the `user` backend's name, real git and a git server in GitHub's place.
 */

const TOKEN = sentinels.githubToken;
const BRANCH = `feature/568-job-${JOB_ID.toLowerCase()}`;
const TOKEN_ID = '01JC0000000000000000000001';

describe('runJob: the push of a task job (#1371)', { timeout: 60_000 }, () => {
  let fixture: Awaited<ReturnType<typeof makeRunnerHome>>;
  let client: ReturnType<typeof recordingConsole>;
  let server: GitHttpServer;
  let remote: string;
  let shutdown: AbortController;
  let checks: CheckLaunchSpec[];
  let running: RunningJob[];
  let clone: string;
  /** What the console and GitHub were told, in order. */
  let order: string[];
  let settled: SettleJobPushTokenInput[];
  let whileTokenLives: () => Promise<void>;

  beforeEach(async () => {
    fixture = await makeRunnerHome();
    remote = join(fixture.root, 'srv', 'acme', 'product.git');
    fixtureGit(['clone', '-q', '--bare', fixture.repo, remote]);
    fixtureGit(['--git-dir', remote, 'config', 'http.receivepack', 'true']);
    // The runner's own git reaches "github.com" here; the job's never does.
    await mkdir(join(fixture.root, 'runner-home'));
    await writeFile(
      join(fixture.root, 'runner-home', '.gitconfig'),
      `[url "file://${join(fixture.root, 'srv')}/"]\n\tinsteadOf = https://github.com/\n`,
    );
    server = await startGitHttpServer(join(fixture.root, 'srv'), basicAuthorizationOf(TOKEN));
    client = recordingConsole();
    shutdown = new AbortController();
    checks = [];
    running = [];
    clone = '';
    order = [];
    settled = [];
    whileTokenLives = () => Promise.resolve();
    client.onFinish = () => order.push('finish');
  });

  afterEach(async () => {
    await server.close();
    await fixture.done();
  });

  function backendOf(
    kind: IsolationBackend['kind'],
    overrides: Partial<IsolationBackend> = {},
  ): IsolationBackend {
    const inner = new NoneBackend(fixture.home);
    return {
      kind,
      preflight: () => inner.preflight(),
      prepare: (job) => inner.prepare(job),
      open: (sandbox) => inner.open(sandbox),
      launch: async (sandbox, spec) => {
        const launched = await inner.launch(sandbox, spec);
        clone = sandbox.clone;
        running.push(launched);
        return launched;
      },
      launchCheck: (sandbox, spec) => {
        checks.push(spec);
        return inner.launchCheck(sandbox, spec);
      },
      kill: (target) => inner.kill(target),
      cleanup: (sandbox) => inner.cleanup(sandbox),
      ...overrides,
    };
  }

  const grant: JobPushTokenDto = {
    tokenId: TOKEN_ID,
    token: TOKEN,
    expiresAt: '2026-12-26T13:00:00.000Z',
    repository: { id: 7, fullName: 'acme/product' },
    branch: BRANCH,
    expectedHead: 'absent',
  };

  const pushing = (): NonNullable<JobRunDeps['pushing']> => ({
    console: {
      pushToken: async () => ({ kind: 'token', grant }),
      settlePushToken: async (_jobId, _tokenId, input) => {
        order.push('settled');
        settled.push(input);
      },
    },
    github: {
      repository: async () => {
        await whileTokenLives();
        return { fullName: 'acme/product', defaultBranch: 'main', ownerId: 70 };
      },
      revoke: async (token) => {
        order.push(`revoked ${token === TOKEN ? 'the token' : 'something else'}`);
        return true;
      },
    },
    gitOrigin: server.origin,
  });

  const run = (
    overrides: Partial<JobRunDeps> = {},
    job: Parameters<typeof jobFixture>[0] = {},
  ): Promise<JobReport> =>
    runJob(
      jobFixture({ kind: 'task', role: 'dev', items: [SCENARIO.hang, 568], ...job }),
      sentinels.jobToken,
      {
        home: fixture.home,
        config: runnerConfigFor(fixture.repo, {
          repositories: { 'team-console': 'https://github.com/acme/product.git' },
        }),
        client,
        backend: backendOf('user'),
        registry: new JobRegistry(),
        sourceEnv: { PATH: process.env['PATH'], HOME: join(fixture.root, 'runner-home') },
        log: () => undefined,
        now: () => new Date(),
        shutdown: shutdown.signal,
        limitStreak: 0,
        flushMs: 20,
        launchControls: specLaunchControls(fixture.root),
        pushing: pushing(),
        ...overrides,
      },
    );

  const launched = (): Promise<void> => until(() => running.length === 1, 30_000, 'the launch');

  async function commit(): Promise<string> {
    await writeFile(join(clone, 'one.txt'), 'one\n');
    fixtureGit(['add', '.'], clone);
    fixtureGit(['commit', '-q', '-m', 'one'], clone);
    return fixtureGit(['rev-parse', 'HEAD'], clone).trim();
  }

  const askToPush = (): Promise<SocketAnswer> =>
    sendOnSocket(join(fixture.home, 'jobs', JOB_ID, 'sock', 'tc.sock'), {
      method: 'POST',
      path: '/ops/push',
      headers: { Authorization: `Bearer ${sentinels.jobToken}` },
    });

  it('pushes the clone’s commit when the job asks, and says so in the job’s events', async () => {
    const report = run();
    await launched();
    const sha = await commit();

    const answer = await askToPush();

    expect({ status: answer.status, body: JSON.parse(answer.body) as unknown }).toEqual({
      status: 200,
      body: { branch: BRANCH, sha },
    });
    expect(fixtureGit(['--git-dir', remote, 'rev-parse', `refs/heads/${BRANCH}`]).trim()).toBe(sha);
    expect(settled).toEqual([{ outcome: 'pushed', sha, revoked: true }]);
    shutdown.abort();
    await report;
    expect(client.sent).toContainEqual(
      expect.objectContaining({ kind: 'notice', payload: { push: 'pushed', branch: BRANCH, sha } }),
    );
    expect(JSON.stringify([client.sent, client.finished, answer])).not.toContain(TOKEN);
    // The bundle is the one git run in the clone, and the backend starts it as it starts the job.
    const bundles = checks.filter((spec) => spec.command === 'git');
    expect(bundles).toHaveLength(1);
    expect(bundles[0]).toMatchObject({ argv: expect.arrayContaining(['bundle', clone]), cwd: '/' });
    expect(Object.keys(bundles[0]?.env ?? {}).sort()).toEqual([
      'GIT_TERMINAL_PROMPT',
      'HOME',
      'LC_ALL',
      'PATH',
    ]);
  });

  describe('a token in use is revoked before the finish, whatever ended the job', () => {
    /** Runs the job into a push that holds its token, then `end`s it. */
    async function endDuringPush(
      end: (() => void | Promise<void>) | null,
      overrides: Partial<JobRunDeps> = {},
    ): Promise<JobReport> {
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let live = false;
      whileTokenLives = () => {
        live = true;
        return held;
      };
      const report = run(overrides);
      await launched();
      await commit();
      const answer = askToPush().catch(() => null);
      await until(() => live, 30_000, 'the token');
      await end?.();
      // Revoked while the push is still held: nothing waits for it.
      await until(() => order.length > 0, 30_000, 'the revoke');
      expect(order).toEqual(['revoked the token']);
      release();
      const [ended] = await Promise.all([report, answer]);
      return ended;
    }

    const expectRevoked = (): void => {
      expect(order).toEqual(['revoked the token', 'settled', 'finish']);
      expect(settled).toEqual([{ outcome: 'unused', sha: null, revoked: true }]);
      expect(server.authorizations).toEqual([]);
    };

    it('the owner’s cancel or stop', async () => {
      let cancelled = false;
      client.heartbeat = async () => {
        if (cancelled) {
          throw new RunnerApiError(409, 'job-finished', 'x');
        }
        return { leaseUntil: new Date(Date.now() + 300_000).toISOString() };
      };
      const report = await endDuringPush(
        () => {
          cancelled = true;
        },
        { heartbeatMs: 100 },
      );
      expect(report.reason).toBe('lease-lost');
      expectRevoked();
    });

    it('a console out of reach', async () => {
      let reachable = true;
      client.heartbeat = async () => {
        if (!reachable) {
          throw new TypeError('fetch failed');
        }
        return { leaseUntil: new Date(Date.now() + 300_000).toISOString() };
      };
      const report = await endDuringPush(
        () => {
          reachable = false;
        },
        { heartbeatMs: 100, leaseMs: 3_000 },
      );
      expect(report.reason).toBe('console-unreachable');
      expectRevoked();
    });

    it('the runner’s shutdown', async () => {
      const report = await endDuringPush(() => shutdown.abort());
      expect(report.reason).toBe('runner-shutdown');
      expectRevoked();
    });

    it('the time limit', async () => {
      let expire = (): void => undefined;
      const report = await endDuringPush(() => expire(), {
        armDeadline: (fire) => {
          expire = fire;
          return () => undefined;
        },
      });
      expect(report.reason).toBe('max-minutes');
      expectRevoked();
    });

    it('its own exit', async () => {
      const report = await endDuringPush(() => {
        process.kill(-(running[0]?.pid ?? Number.NaN), 'SIGKILL');
      });
      expect(report.reason).toBe('exit');
      expectRevoked();
    });

    it('a stop whose kill hangs: the revoke does not wait for the processes', async () => {
      const inner = new NoneBackend(fixture.home);
      let killed = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        killed = resolve;
      });
      const backend = backendOf('user', {
        kill: async (target) => {
          await held;
          await inner.kill(target);
        },
      });
      let live = false;
      whileTokenLives = async () => {
        live = true;
      };
      const github = pushing().github;
      const report = run({
        backend,
        pushing: {
          ...pushing(),
          github: {
            ...github,
            repository: async (id, token) => {
              await github.repository(id, token);
              await until(() => order.length > 0, 30_000, 'the revoke');
              return null;
            },
          },
        },
      });
      await launched();
      await commit();
      const answer = askToPush();
      await until(() => live, 30_000, 'the token');
      shutdown.abort();
      expect((await answer).status).not.toBe(200);
      expect(order).toEqual(['revoked the token', 'settled']);
      killed();
      await report;
    });
  });

  it.each<[string, Partial<JobRunDeps> | (() => Partial<JobRunDeps>), Parameters<typeof jobFixture>[0]]>([
    ['another kind of job', {}, { kind: 'orchestrate', role: 'orchestrator' }],
    ['a container backend', () => ({ backend: backendOf('container') }), {}],
    ['a backend without a separate user', () => ({ backend: backendOf('none') }), {}],
  ])('gives %s no push', async (_label, overrides, job) => {
    const report = run(typeof overrides === 'function' ? overrides() : overrides, job);
    await launched();
    expect((await askToPush()).status).toBe(501);
    shutdown.abort();
    await report;
  });

  it('refuses the job before its sandbox when the runner’s git is not patched', async () => {
    const bin = join(fixture.root, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 'git'), '#!/bin/sh\necho "git version 2.39.5 (Apple Git-154)"\n');
    await chmod(join(bin, 'git'), 0o755);
    let prepared = 0;
    const report = await run({
      sourceEnv: { PATH: `${bin}:${process.env['PATH'] ?? ''}` },
      backend: backendOf('user', {
        prepare: () => {
          prepared += 1;
          return Promise.reject(new Error('not reached'));
        },
      }),
    });
    expect(report).toMatchObject({ result: 'failed', reason: 'git-too-old' });
    expect(prepared).toBe(0);
  });
});
