import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { SettleJobReadTokenInput } from '@shared/contracts';
import type { IsolationBackend } from '../backends/backend';
import { NoneBackend } from '../backends/none';
import { RunnerApiError } from '../client/runner-client';
import { runGit, type GitRunner } from '../git/git';
import { mirrorPathOf } from '../git/workspace';
import { JobRegistry } from '../proxy/job-registry';
import { jobFixture, sentinels } from '../testing/fake-console';
import { basicAuthorizationOf, startGitHttpServer, type GitHttpServer } from '../testing/git-http-server';
import {
  SCENARIO,
  fixtureGit,
  makeRunnerHome,
  recordingConsole,
  runnerConfigFor,
} from '../testing/job-fixture';
import { specLaunchControls } from '../testing/launch-controls';
import { runJob, type JobReport, type JobRunDeps } from './run-job';

/**
 * A job on a repository only the console's token reads (#1695): `runJob` with the `none` backend under the `user`
 * backend's name, real git, and a git server that refuses every other caller in GitHub's place.
 */

const TOKEN = sentinels.githubToken;
const AUTHORIZATION = basicAuthorizationOf(TOKEN);
const PRODUCT = { id: 7, fullName: 'acme/product' };

describe('runJob: the read token of the runner’s fetch (#1695)', { timeout: 60_000 }, () => {
  let fixture: Awaited<ReturnType<typeof makeRunnerHome>>;
  let client: ReturnType<typeof recordingConsole>;
  let server: GitHttpServer;
  let shutdown: AbortController;
  let logs: string[];
  let order: string[];
  let settled: SettleJobReadTokenInput[];
  let atOpening: string[];
  let leaked: string[];

  beforeEach(async () => {
    fixture = await makeRunnerHome();
    fixtureGit(['clone', '-q', '--bare', fixture.repo, join(fixture.root, 'srv', 'acme', 'product.git')]);
    // An operator's own git config, which would take the address elsewhere: a git with the token must not read it.
    await mkdir(join(fixture.root, 'runner-home'));
    await writeFile(
      join(fixture.root, 'runner-home', '.gitconfig'),
      `[url "file://${join(fixture.root, 'nowhere')}/"]\n\tinsteadOf = https://github.com/\n`,
    );
    server = await startGitHttpServer(join(fixture.root, 'srv'), AUTHORIZATION);
    client = recordingConsole();
    shutdown = new AbortController();
    logs = [];
    order = [];
    settled = [];
    atOpening = [];
    leaked = [];
    client.onFinish = () => order.push('finish');
  });

  afterEach(async () => {
    await server.close();
    await fixture.done();
  });

  /** Files of the runner's home and the job's folder that hold the token, plain or as git sends it. */
  async function filesWithToken(): Promise<string[]> {
    const found: string[] = [];
    for (const entry of await readdir(fixture.home, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) {
        const path = join(entry.parentPath, entry.name);
        const text = await readFile(path, 'latin1');
        if (text.includes(TOKEN) || text.includes(AUTHORIZATION.slice('basic '.length))) {
          found.push(path);
        }
      }
    }
    return found;
  }

  function backendOf(overrides: Partial<IsolationBackend> = {}): IsolationBackend {
    const inner = new NoneBackend(fixture.home);
    const jobGit: GitRunner = async (args, env) => {
      order.push('job git');
      expect(JSON.stringify([args, env])).not.toContain('AUTHORIZATION');
      return await runGit(args, env);
    };
    return {
      kind: 'user',
      hasOwnJobUser: true,
      jobGit,
      preflight: () => inner.preflight(),
      prepare: (job) => inner.prepare(job),
      open: async (sandbox) => {
        order.push('open');
        atOpening = (await readdir(sandbox.root)).sort();
        leaked = await filesWithToken();
        await inner.open(sandbox);
      },
      launch: (sandbox, spec) => {
        expect(JSON.stringify([spec.argv, spec.env])).not.toContain(TOKEN);
        expect(Object.keys(spec.env).filter((name) => /^(GH_|GITHUB_|GIT_)/.test(name))).toEqual([]);
        return inner.launch(sandbox, spec);
      },
      launchCheck: (sandbox, spec) => inner.launchCheck(sandbox, spec),
      kill: (target) => inner.kill(target),
      cleanup: (sandbox) => inner.cleanup(sandbox),
      ...overrides,
    };
  }

  const reading = (): NonNullable<JobRunDeps['reading']> => ({
    console: {
      readToken: async () => {
        order.push('asked');
        return {
          kind: 'token',
          grant: {
            tokenId: '01JC0000000000000000000001',
            token: TOKEN,
            expiresAt: '2026-12-31T13:00:00.000Z',
            repository: PRODUCT,
          },
        };
      },
      settleReadToken: async (_jobId, _tokenId, input) => {
        order.push('settled');
        settled.push(input);
      },
    },
    github: {
      repository: async () => ({ fullName: 'acme/product', defaultBranch: 'main', ownerId: 70 }),
      revoke: async () => {
        order.push('revoked');
        return true;
      },
    },
    gitOrigin: server.origin,
  });

  const run = (overrides: Partial<JobRunDeps> = {}): Promise<JobReport> =>
    runJob(jobFixture({ items: [SCENARIO.ok] }), sentinels.jobToken, {
      home: fixture.home,
      config: runnerConfigFor(fixture.repo, { repositories: {} }),
      client,
      backend: backendOf(),
      registry: new JobRegistry(),
      sourceEnv: { PATH: process.env['PATH'], HOME: join(fixture.root, 'runner-home') },
      log: (line) => logs.push(line),
      now: () => new Date(),
      shutdown: shutdown.signal,
      limitStreak: 0,
      flushMs: 20,
      launchControls: specLaunchControls(fixture.root),
      repository: PRODUCT,
      repositoryLookup: async () => ({ fullName: 'acme/product', ownerId: 70 }),
      reading: reading(),
      ...overrides,
    });

  it('fetches with the token and ends it before the job’s user gets anything', async () => {
    await expect(run()).resolves.toMatchObject({ result: 'finished' });
    expect(order.slice(0, 4)).toEqual(['asked', 'revoked', 'settled', 'open']);
    expect(settled).toEqual([{ outcome: 'fetched', revoked: true }]);
    expect(atOpening).not.toContain('fetch-home');
    expect(server.authorizations.filter((value) => value !== AUTHORIZATION && value !== null)).toEqual([]);
    expect(server.authorizations).toContain(AUTHORIZATION);

    // A second job fetches into the mirror instead of cloning it: a new token, ended the same way.
    order = [];
    await expect(run()).resolves.toMatchObject({ result: 'finished' });
    expect(order.slice(0, 4)).toEqual(['asked', 'revoked', 'settled', 'open']);
  });

  it('leaves the token in no file, event or log line', async () => {
    await run();
    expect(leaked).toEqual([]);
    const said = JSON.stringify([client.sent, client.finished, logs]);
    expect(said).not.toContain(TOKEN);
    expect(said).not.toContain(AUTHORIZATION.slice('basic '.length));
    expect(client.sent.map(({ payload }) => payload)).toContainEqual({ repositoryAccess: 'console' });
    const config = await readFile(join(mirrorPathOf(fixture.home, 'team-console'), 'config'), 'utf8');
    expect(config).toContain('url = https://github.com/acme/product.git');
    expect(config).not.toMatch(/extraheader|insteadof/i);
  });

  it('refuses the job when GitHub refuses the token’s fetch, and never tries the computer’s own access', async () => {
    // The computer's own access would do.
    await writeFile(
      join(fixture.root, 'runner-home', '.gitconfig'),
      `[url "file://${join(fixture.root, 'srv')}/"]\n\tinsteadOf = https://github.com/\n`,
    );
    const refusing = await startGitHttpServer(join(fixture.root, 'srv'), 'another token');
    try {
      const report = await run({ reading: { ...reading(), gitOrigin: refusing.origin } });
      expect(report).toMatchObject({ result: 'failed', reason: 'repository-no-access' });
    } finally {
      await refusing.close();
    }
    expect(order).toEqual(['asked', 'revoked', 'settled', 'finish']);
    expect(settled).toEqual([{ outcome: 'failed', revoked: true }]);
  });

  it('uses the computer’s own access when the console gives no token', async () => {
    await writeFile(
      join(fixture.root, 'runner-home', '.gitconfig'),
      `[url "file://${join(fixture.root, 'srv')}/"]\n\tinsteadOf = https://github.com/\n`,
    );
    const { console: api, ...rest } = reading();
    const off = {
      ...rest,
      console: {
        ...api,
        readToken: () => Promise.reject(new RunnerApiError(503, 'read-token-disabled', 'switched off')),
      },
    };
    await expect(run({ reading: off })).resolves.toMatchObject({ result: 'finished' });
    expect(server.authorizations).toEqual([]);
    expect(settled).toEqual([]);
  });

  it.each<[string, () => Partial<JobRunDeps>]>([
    ['on another backend', () => ({ backend: backendOf({ kind: 'container' }) })],
    ['where slots share one job user', () => ({ backend: backendOf({ hasOwnJobUser: false }) })],
    [
      'for an address of config.json',
      () => ({ config: runnerConfigFor(fixture.repo), backend: backendOf() }),
    ],
  ])('asks for no token %s', async (_label, overrides) => {
    await run(overrides());
    expect(order).not.toContain('asked');
    expect(server.authorizations).toEqual([]);
  });

  /** Starts a job whose fetch reaches a server that never answers, and shuts the runner down once git is there. */
  async function stopDuringFetch(overridesFor: (origin: string) => Partial<JobRunDeps>): Promise<JobReport> {
    let asked = (): void => undefined;
    const fetching = new Promise<void>((resolve) => (asked = resolve));
    const silent = createServer(() => asked());
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const address = silent.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      const report = run(overridesFor(`http://127.0.0.1:${String(port)}`));
      await fetching;
      shutdown.abort();
      return await report;
    } finally {
      silent.closeAllConnections();
      await new Promise((resolve) => silent.close(resolve));
    }
  }

  it('ends git and the token at once when the runner stops during the fetch', async () => {
    const report = await stopDuringFetch((origin) => ({ reading: { ...reading(), gitOrigin: origin } }));
    expect(report).toMatchObject({ result: 'failed', reason: 'runner-shutdown' });
    expect(client.finished[0]?.summary).toBe('Stopped before the launch: runner-shutdown');
    expect(order).toEqual(['asked', 'revoked', 'settled', 'finish']);
    expect(settled).toEqual([{ outcome: 'failed', revoked: true }]);
  });

  it('ends git at once when the runner stops during a fetch with the computer’s own access', async () => {
    const report = await stopDuringFetch((origin) => ({
      config: runnerConfigFor(`${origin}/acme/product.git`),
    }));
    expect(report).toMatchObject({ result: 'failed', reason: 'runner-shutdown' });
    expect(client.finished[0]?.summary).toBe('Stopped before the launch: runner-shutdown');
    expect(order).toEqual(['finish']);
  });
});
