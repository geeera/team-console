import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import type { IsolationBackend } from '../backends/backend';
import { NoneBackend } from '../backends/none';
import { loadRunnerState, saveRunnerState } from '../budget/state';
import { ConsoleRedirectedError, RunnerClient } from '../client/runner-client';
import type { RunnerConfig } from '../config/config';
import { JobRegistry } from '../proxy/job-registry';
import {
  CHECK_ID,
  JOB_ID,
  RUNNER_ID,
  fakeConsole,
  jobFixture,
  json,
  sentinels,
} from '../testing/fake-console';
import {
  SCENARIO,
  fixtureGit,
  makeRunnerHome,
  recordingConsole,
  runnerConfigFor,
} from '../testing/job-fixture';
import { runLoop } from './loop';
import { runJob, type JobConsole, type JobRunDeps } from './run-job';
import { specLaunchControls } from '../testing/launch-controls';

/**
 * The job loop against the `none` backend and the fake CLI (architect note on #468, PR 2): threat model C4 "job
 * outlives lease" (kill at `maxMinutes`, token dropped after finish), Ctrl-C, the usage budget, the launch refusals
 * and the sentinel on the wire and in the log.
 */

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** `claude-fake.mjs`'s `CHAT_TWO_READS` (#1616). */
const TWO_READS = 26;
/** Its `CHAT_FILE_READ`: a project call, then an attached file. */
const FILE_READ = 27;

describe('job lifecycle', () => {
  let fixture: Awaited<ReturnType<typeof makeRunnerHome>>;
  let logs: string[];

  beforeEach(async () => {
    fixture = await makeRunnerHome();
    logs = [];
  });

  afterEach(async () => {
    await fixture.done();
  });

  function depsFor<C extends JobConsole>(
    client: C,
    overrides: Partial<Omit<JobRunDeps, 'client' | 'config'>> & { config?: RunnerConfig } = {},
  ): JobRunDeps & { client: C; config: RunnerConfig } {
    return {
      home: fixture.home,
      config: runnerConfigFor(fixture.repo),
      client,
      backend: new NoneBackend(fixture.home),
      registry: new JobRegistry(),
      sourceEnv: {
        PATH: process.env['PATH'],
        ANTHROPIC_API_KEY: sentinels.anthropicKey,
        PT_TEAM_APP_ID: '1234567',
      },
      log: (line) => logs.push(line),
      now: () => new Date(),
      shutdown: new AbortController().signal,
      limitStreak: 0,
      flushMs: 20,
      launchControls: specLaunchControls(fixture.root),
      ...overrides,
    };
  }

  const job = (scenario: number, maxMinutes = 5) => jobFixture({ items: [scenario], maxMinutes });

  it('runs the CLI with the built env and finishes with its metrics', async () => {
    const client = recordingConsole();
    const report = await runJob(job(SCENARIO.ok), sentinels.jobToken, depsFor(client));

    expect(report).toEqual({ result: 'finished', reason: null, limit: null });
    expect(client.sent[0]).toMatchObject({ kind: 'started', payload: { kind: 'slot-dev', backend: 'none' } });
    const envLine = client.sent.find((event) => String(event.payload['line']).startsWith('env: '));
    expect(envLine?.payload['line']).toBe(
      'env: CLAUDE_CODE_TMPDIR,DISABLE_AUTOUPDATER,HOME,LANG,PATH,TC_API_URL,TC_CONSOLE_URL,TC_HANDOFF_FILE,TC_JOB_ID,TC_JOB_TOKEN,TC_PROJECT,TC_RUNNER_SOCKET,TMPDIR,TZ' +
        (process.platform === 'darwin' ? ',__CF_USER_TEXT_ENCODING' : ''),
    );
    expect(client.sent.some((event) => event.payload['tool'] === 'Bash')).toBe(true);
    expect(client.finished).toEqual([
      {
        result: 'finished',
        summary: 'Done: nothing to do',
        metrics: {
          exitCode: 0,
          costUsd: 0.0123,
          total_cost_usd: 0.0123,
          turns: 3,
          durationMs: 1500,
          modelUsage: [
            {
              model: 'claude-opus-5-5',
              usd: 0.0123,
              tokens: { input: 12, output: 340, cacheRead: 5600, cacheWrite: 78 },
            },
          ],
        },
        acted: false,
      },
    ]);
    expect(await readdir(join(fixture.home, 'jobs'))).toEqual([]);
  });

  // #1612: config.json names no repository, as on a computer connected through the console and never touched again.
  describe('a repository the console names', () => {
    const repository = { id: 7, fullName: 'acme/product' };

    /** The operator's own git config sends the GitHub address to the fixture, so the whole path runs offline. */
    async function depsWithoutConfig<C extends JobConsole>(client: C) {
      const operator = join(fixture.root, 'operator');
      await mkdir(operator);
      await writeFile(
        join(operator, '.gitconfig'),
        `[url "${fixture.repo}"]\n\tinsteadOf = https://github.com/acme/product.git\n`,
      );
      const base = depsFor(client, { config: runnerConfigFor(fixture.repo, { repositories: {} }) });
      return {
        ...base,
        sourceEnv: { ...base.sourceEnv, HOME: operator },
        repositoryLookup: async () => ({ fullName: 'acme/product', ownerId: 70 }),
      };
    }

    it('runs the job with no file edited on the computer, and says once which repository it accepted', async () => {
      const client = recordingConsole();
      const deps = { ...(await depsWithoutConfig(client)), repository };
      await expect(runJob(job(SCENARIO.ok), sentinels.jobToken, deps)).resolves.toMatchObject({
        result: 'finished',
      });
      await expect(runJob(job(SCENARIO.ok), sentinels.jobToken, deps)).resolves.toMatchObject({
        result: 'finished',
      });
      expect(client.sent.filter((event) => event.payload['repository'] !== undefined)).toEqual([
        { level: 'info', kind: 'notice', payload: { repository: 'accepted', ...repository } },
      ]);
    });

    it('refuses a changed repository before anything is fetched, with the reason alone in the metrics', async () => {
      const client = recordingConsole();
      const deps = await depsWithoutConfig(client);
      await runJob(job(SCENARIO.ok), sentinels.jobToken, { ...deps, repository });
      const report = await runJob(job(SCENARIO.ok), sentinels.jobToken, {
        ...deps,
        repository: { id: 8, fullName: 'acme/other' },
      });
      expect(report).toMatchObject({ result: 'failed', reason: 'repository-changed' });
      expect(client.finished[1]?.metrics).toEqual({ reason: 'repository-changed' });
    });

    it('refuses as before when an older console names none', async () => {
      const client = recordingConsole();
      const deps = await depsWithoutConfig(client);
      await expect(runJob(job(SCENARIO.ok), sentinels.jobToken, deps)).resolves.toMatchObject({
        reason: 'repository-not-configured',
      });
    });
  });

  describe('a console that answers the job with a redirect (#1616)', () => {
    const chatJob = () => jobFixture({ kind: 'chat', role: 'pm', items: [] });

    it('finishes failed with console-blocked although the CLI exited 0', async () => {
      const client = recordingConsole();
      client.forwardForProject = async () => {
        throw new ConsoleRedirectedError(302, false);
      };
      const report = await runJob(chatJob(), sentinels.jobToken, depsFor(client));

      expect(report).toEqual({ result: 'failed', reason: 'console-blocked', limit: null });
      expect(client.finished).toHaveLength(1);
      expect(client.finished[0]).toMatchObject({
        result: 'failed',
        summary: 'The console address answered the job with a redirect to a sign-in page.',
        metrics: { reason: 'console-blocked', exitCode: 0, total_cost_usd: 0.0123 },
      });
      expect(client.sent.map((event) => event.payload)).toContainEqual({
        proxy: 'refused',
        method: 'GET',
        pathClass: 'project',
        status: 502,
        reason: 'console-redirected',
      });
    });

    it('counts an attached file as a project call', async () => {
      const client = recordingConsole();
      client.forwardFile = async () => {
        throw new ConsoleRedirectedError(302, false);
      };
      const report = await runJob(
        jobFixture({ kind: 'chat', role: 'pm', items: [FILE_READ] }),
        sentinels.jobToken,
        depsFor(client),
      );
      expect(report).toEqual({ result: 'failed', reason: 'console-blocked', limit: null });
    });

    it('keeps the result of a job whose later calls got through', async () => {
      const client = recordingConsole();
      let calls = 0;
      client.forwardForProject = async () => {
        calls += 1;
        if (calls === 1) {
          throw new ConsoleRedirectedError(302, false);
        }
        return { status: 200, headers: {}, body: Buffer.from('{"messages":[]}') };
      };
      const report = await runJob(
        jobFixture({ kind: 'chat', role: 'pm', items: [TWO_READS] }),
        sentinels.jobToken,
        depsFor(client),
      );
      expect(calls).toBe(2);
      expect(report).toEqual({ result: 'finished', reason: null, limit: null });
    });
  });

  describe('chat act only with a plugin that makes its own end marker (#1553)', () => {
    const CHAT_ACT = 'Bash(.claude/product-team/scripts/chat act --body-file -)';
    const CHAT_REPLY = 'Bash(.claude/product-team/scripts/chat reply --body-file -)';

    async function runChat(
      manifest: string | null,
      scenario: number = SCENARIO.ok,
    ): Promise<{ argv: string[]; client: ReturnType<typeof recordingConsole> }> {
      if (manifest !== null) {
        await mkdir(join(fixture.repo, '.claude', 'skills', 'pm-chat'), { recursive: true });
        await writeFile(join(fixture.repo, '.claude', 'product-team', 'MANIFEST.json'), manifest);
        await writeFile(join(fixture.repo, '.claude', 'skills', 'pm-chat', 'SKILL.md'), 'skill\n');
        fixtureGit(['add', '-A', '.'], fixture.repo);
        fixtureGit(['commit', '-q', '-m', 'plugin'], fixture.repo);
      }
      const argvs: string[][] = [];
      class Recording extends NoneBackend {
        override async launch(...args: Parameters<NoneBackend['launch']>): ReturnType<NoneBackend['launch']> {
          argvs.push([...args[1].argv]);
          return await super.launch(...args);
        }
      }
      const client = recordingConsole();
      // The fake CLI's default scenario; only the launch is judged here, never refused for the plugin.
      const report = await runJob(
        jobFixture({ kind: 'chat', role: 'pm', items: [scenario] }),
        sentinels.jobToken,
        depsFor(client, { backend: new Recording(fixture.home) }),
      );
      expect(report.reason).not.toBe('launch-refused');
      expect(argvs).toHaveLength(1);
      return { argv: argvs[0] ?? [], client };
    }

    it('allows it with plugin 0.16.0 and says so once', async () => {
      const { argv, client } = await runChat(JSON.stringify({ version: '0.16.0' }));
      expect(argv).toContain(CHAT_ACT);
      expect(client.sent.filter((event) => 'chatAct' in event.payload).map((event) => event.payload)).toEqual(
        [{ chatAct: 'allowed' }],
      );
    });

    it.each([
      ['0.15.0', JSON.stringify({ version: '0.15.0' }), 'version-below'],
      ['no manifest', null, 'manifest-missing'],
    ])('withholds it with %s and still answers', async (_what, manifest, reason) => {
      const { argv, client } = await runChat(manifest);
      expect(argv).not.toContain(CHAT_ACT);
      expect(argv).toContain(CHAT_REPLY);
      expect(client.sent.filter((event) => 'chatAct' in event.payload).map((event) => event.payload)).toEqual(
        [{ chatAct: 'withheld', reason }],
      );
    });

    const CHAT_FILES = 'Bash(.claude/product-team/scripts/chat files:*)';
    const readRulesOf = (argv: readonly string[]) => argv.filter((part) => part.startsWith('Read('));
    const filesNotices = (client: ReturnType<typeof recordingConsole>) =>
      client.sent.filter((event) => 'chatFiles' in event.payload).map((event) => event.payload);

    it('opens the attached files of its own job with plugin 0.19.0 (#1555)', async () => {
      const { argv, client } = await runChat(JSON.stringify({ version: '0.19.0' }));
      expect(argv).toContain(CHAT_FILES);
      expect(readRulesOf(argv)).toEqual([
        expect.stringMatching(/^Read\(\/\/.+\/jobs\/[^/]+\/tmp\/tc-files\/\*\*\)$/),
      ]);
      expect(filesNotices(client)).toEqual([{ chatFiles: 'allowed' }]);
    });

    it.each([
      ['0.18.0', JSON.stringify({ version: '0.18.0' }), 'version-below', true],
      ['0.15.0', JSON.stringify({ version: '0.15.0' }), 'version-below', false],
      ['no manifest', null, 'manifest-missing', false],
    ])('answers as before with %s: no files, no read rule (#1555)', async (_what, manifest, reason, acts) => {
      const { argv, client } = await runChat(manifest);
      expect(argv).not.toContain(CHAT_FILES);
      expect(readRulesOf(argv)).toEqual([]);
      expect(argv).toContain(CHAT_REPLY);
      expect(argv.includes(CHAT_ACT)).toBe(acts);
      expect(filesNotices(client)).toEqual([{ chatFiles: 'withheld', reason }]);
    });

    it('keeps what the session writes out of its events and its summary (#1555)', async () => {
      const { client } = await runChat(JSON.stringify({ version: '0.19.0' }));
      expect(client.sent.some((event) => 'line' in event.payload)).toBe(false);
      expect(client.sent.some((event) => 'cli' in event.payload)).toBe(true);
      expect(client.finished.at(-1)).toMatchObject({ result: 'finished', summary: '' });
    });

    it('tells an API error by its code, in the events and the summary, with none of the text (#1555)', async () => {
      const { client } = await runChat(JSON.stringify({ version: '0.19.0' }), SCENARIO.apiError);
      expect(client.sent.map((event) => event.payload)).toContainEqual({
        apiError: 'billing_error',
        status: 400,
      });
      expect(client.finished.at(-1)).toMatchObject({
        result: 'failed',
        summary: 'The Claude API refused the request: invalid_request_error (400).',
      });
      expect(JSON.stringify([client.sent, client.finished])).not.toMatch(/invoice|Credit balance/);
    });

    it('judges no other kind, and logs its text', async () => {
      const client = recordingConsole();
      await runJob(job(SCENARIO.ok), sentinels.jobToken, depsFor(client));
      expect(client.sent.some((event) => 'chatAct' in event.payload || 'chatFiles' in event.payload)).toBe(
        false,
      );
      expect(client.sent.some((event) => 'line' in event.payload)).toBe(true);
    });
  });

  it('drops the job token only after finish', async () => {
    const client = recordingConsole();
    const registry = new JobRegistry();
    let heldAtFinish: unknown = 'unset';
    client.onFinish = () => {
      heldAtFinish = registry.jobOfToken(sentinels.jobToken);
    };
    await runJob(job(SCENARIO.ok), sentinels.jobToken, depsFor(client, { registry }));
    expect(heldAtFinish).toMatchObject({ id: JOB_ID, projectSlug: 'team-console' });
    expect(registry.jobOfToken(sentinels.jobToken)).toBeNull();
  });

  it('kills the CLI at maxMinutes and finishes it failed', async () => {
    const client = recordingConsole();
    // Arm the deadline off the backend's `launch` resolving instead of a wall-clock margin: under CPU
    // contention the setup phase (mirror sync, clone, env build) can outrun any fixed margin and the
    // deadline fires before a process exists to kill, losing the `signal` this test checks for (#594).
    let fireDeadline: (() => void) | null = null;
    class LaunchThenDeadline extends NoneBackend {
      override async launch(...args: Parameters<NoneBackend['launch']>): ReturnType<NoneBackend['launch']> {
        const launched = await super.launch(...args);
        fireDeadline?.();
        return launched;
      }
    }
    const started = Date.now();
    const report = await runJob(
      job(SCENARIO.hang, 1),
      sentinels.jobToken,
      depsFor(client, {
        backend: new LaunchThenDeadline(fixture.home),
        armDeadline: (fire) => {
          fireDeadline = fire;
          return () => {
            fireDeadline = null;
          };
        },
      }),
    );
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(report).toMatchObject({ result: 'failed', reason: 'max-minutes' });
    expect(client.finished[0]?.metrics).toMatchObject({ reason: 'max-minutes', signal: 'SIGTERM' });
  }, 30_000);

  it('kills the CLI at maxMinutes through the default deadline timer (#663)', async () => {
    // The spec above overrides `armDeadline`; this one exercises the real `setTimeout`/`clearTimeout`
    // default and `stop()`'s kill-of-a-running-process branch, with a fake clock so the wait is instant.
    vi.useFakeTimers();
    try {
      const client = recordingConsole();
      let launchedPid: number | null = null;
      // A deferred the override settles once `launch` returns or throws: `launch` is driven by real
      // process events (not fake timers), so this is guaranteed to settle and the wait below can't hang (#664).
      let settleLaunch: (() => void) | null = null;
      const launchSettled = new Promise<void>((resolve) => {
        settleLaunch = resolve;
      });
      class RecordingLaunch extends NoneBackend {
        override async launch(...args: Parameters<NoneBackend['launch']>): ReturnType<NoneBackend['launch']> {
          try {
            const launched = await super.launch(...args);
            launchedPid = launched.pid;
            return launched;
          } finally {
            settleLaunch?.();
          }
        }
      }
      const reportPromise = runJob(
        job(SCENARIO.hang, 1),
        sentinels.jobToken,
        depsFor(client, { backend: new RecordingLaunch(fixture.home), minuteMs: 1_000 }),
      );
      // Fake timers don't block the real spawn; flush microtasks until the override has settled.
      let hasSettled = false;
      void launchSettled.then(() => {
        hasSettled = true;
      });
      while (!hasSettled) {
        await vi.advanceTimersByTimeAsync(0);
      }
      if (launchedPid === null) {
        throw new Error('backend.launch rejected before producing a pid; see the job report for the cause');
      }
      expect(isAlive(launchedPid)).toBe(true);
      // One maxMinutes * minuteMs past launch: the default deadline timer fires stop('max-minutes').
      await vi.advanceTimersByTimeAsync(1_010);
      const report = await reportPromise;
      expect(report).toMatchObject({ result: 'failed', reason: 'max-minutes' });
      expect(client.finished[0]?.metrics).toMatchObject({ reason: 'max-minutes', signal: 'SIGTERM' });
      expect(isAlive(launchedPid)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it('finishes a running job failed with runner-shutdown on Ctrl-C', async () => {
    const client = recordingConsole();
    const shutdown = new AbortController();
    setTimeout(() => shutdown.abort(), 1_500);
    const report = await runJob(
      job(SCENARIO.hang),
      sentinels.jobToken,
      depsFor(client, { shutdown: shutdown.signal }),
    );
    expect(report).toMatchObject({ result: 'failed', reason: 'runner-shutdown' });
    expect(client.finished[0]?.metrics).toMatchObject({ reason: 'runner-shutdown' });
  }, 30_000);

  it('kills the CLI when the stop lands while the launch is awaited (#590)', async () => {
    const client = recordingConsole();
    const shutdown = new AbortController();
    // Ctrl-C between the last stop check and `running` being set: the stop finds nothing to kill yet.
    class AbortingLaunch extends NoneBackend {
      override async launch(...args: Parameters<NoneBackend['launch']>): ReturnType<NoneBackend['launch']> {
        const launched = await super.launch(...args);
        shutdown.abort();
        return launched;
      }
    }
    const started = Date.now();
    const report = await runJob(
      job(SCENARIO.hang),
      sentinels.jobToken,
      depsFor(client, { shutdown: shutdown.signal, backend: new AbortingLaunch(fixture.home) }),
    );
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(report).toMatchObject({ result: 'failed', reason: 'runner-shutdown' });
    expect(client.finished[0]?.metrics).toMatchObject({ reason: 'runner-shutdown', signal: 'SIGTERM' });
  }, 30_000);

  it('stops on a lost lease', async () => {
    const client = recordingConsole();
    const { RunnerApiError } = await import('../client/runner-client');
    client.heartbeat = async () => {
      throw new RunnerApiError(409, 'job-lease-expired', 'heartbeat: 409');
    };
    const report = await runJob(
      job(SCENARIO.hang),
      sentinels.jobToken,
      depsFor(client, { heartbeatMs: 300 }),
    );
    expect(report).toMatchObject({ result: 'failed', reason: 'lease-lost' });
  }, 30_000);

  it('holds the job no longer than the lease its claim gave', async () => {
    const client = Object.assign(recordingConsole(), {
      claim: async () => ({
        kind: 'job' as const,
        job: job(SCENARIO.hang),
        jobToken: sentinels.jobToken,
        leaseSeconds: 2,
      }),
    });
    // No heartbeat is due within two seconds, so only the claim's lease can end this job.
    const end = await runLoop('once', {
      ...depsFor(client),
      slots: [new NoneBackend(fixture.home)],
      timing: { flushMs: 20 },
    });
    expect(end).toBe('ran');
    expect(client.finished[0]?.metrics).toMatchObject({ reason: 'console-unreachable' });
  }, 30_000);

  it('heartbeats while the CLI runs', async () => {
    const client = recordingConsole();
    const shutdown = new AbortController();
    setTimeout(() => shutdown.abort(), 1_200);
    await runJob(
      job(SCENARIO.hang),
      sentinels.jobToken,
      depsFor(client, { shutdown: shutdown.signal, heartbeatMs: 200 }),
    );
    expect(client.heartbeats).toBeGreaterThanOrEqual(3);
  }, 30_000);

  it('on a usage limit: finishes failed with reason and retryAt, posts paused, and the loop stops claiming', async () => {
    const client = Object.assign(recordingConsole(), {
      claims: 0,
      claim: async () => {
        client.claims += 1;
        return {
          kind: 'job' as const,
          job: job(SCENARIO.usageLimit),
          jobToken: sentinels.jobToken,
          leaseSeconds: 300,
        };
      },
    });
    let pausesAtFinish = -1;
    client.onFinish = () => {
      pausesAtFinish = client.pauses.length;
    };
    const deps = depsFor(client);
    const end = await runLoop('once', {
      ...deps,
      slots: [new NoneBackend(fixture.home)],
      timing: { flushMs: 20 },
    });
    expect(end).toBe('ran');
    const finish = client.finished[0];
    expect(finish).toMatchObject({
      result: 'failed',
      metrics: { reason: 'usage-limit', costUsd: 0.5, turns: 7 },
    });
    const retryAt = String(finish?.metrics['retryAt']);
    expect(Date.parse(retryAt)).toBeGreaterThan(Date.now() + 50 * 60_000);
    expect(client.sent.filter((event) => event.kind === 'paused')).toEqual([
      { level: 'warn', kind: 'paused', payload: { reason: 'usage-limit', retryAt } },
    ]);
    expect(await loadRunnerState(fixture.home)).toEqual({
      schema: 1,
      pause: { reason: 'usage-limit', until: retryAt },
      limitStreak: 1,
    });
    // Mirrored to the console (#571) before the finish (#596), so the streak sees the pause backing the limit; once.
    expect(client.pauses).toEqual([{ reason: 'usage-limit', until: retryAt }]);
    expect(pausesAtFinish).toBe(1);

    // A restart reads state.json and claims nothing until retryAt.
    const again = await runLoop('once', { ...deps, slots: [new NoneBackend(fixture.home)] });
    expect(again).toBe('paused');
    expect(client.claims).toBe(1);
    // A new process mirrors the pause from state.json again: a post lost before the restart is made good.
    expect(client.pauses).toEqual([
      { reason: 'usage-limit', until: retryAt },
      { reason: 'usage-limit', until: retryAt },
    ]);
    expect(logs.some((line) => line.includes(`paused (usage-limit) until ${retryAt}`))).toBe(true);
  }, 30_000);

  it('backs off a rate limit from the streak in state.json, and a success resets it', async () => {
    await saveRunnerState(fixture.home, { schema: 1, pause: null, limitStreak: 2 });
    let next = SCENARIO.rateLimit as number;
    const client = Object.assign(recordingConsole(), {
      claim: async () => ({
        kind: 'job' as const,
        job: job(next),
        jobToken: sentinels.jobToken,
        leaseSeconds: 300,
      }),
    });
    const before = Date.now();
    await runLoop('once', {
      ...depsFor(client),
      slots: [new NoneBackend(fixture.home)],
      timing: { flushMs: 20 },
    });
    const state = await loadRunnerState(fixture.home);
    expect(state.limitStreak).toBe(3);
    const pausedFor = Date.parse(state.pause?.until ?? '') - before;
    expect(pausedFor).toBeGreaterThanOrEqual(20 * 60_000);
    expect(pausedFor).toBeLessThan(21 * 60_000);

    await saveRunnerState(fixture.home, { ...state, pause: null });
    next = SCENARIO.ok;
    await runLoop('once', {
      ...depsFor(client),
      slots: [new NoneBackend(fixture.home)],
      timing: { flushMs: 20 },
    });
    expect(await loadRunnerState(fixture.home)).toEqual({ schema: 1, pause: null, limitStreak: 0 });
  }, 30_000);

  it('lengthens the back-off at every limit in a row with one slot, up to its longest', async () => {
    const shutdown = new AbortController();
    let clockMs = Date.now();
    const pausedMinutes: number[] = [];
    const client = Object.assign(recordingConsole(), {
      claim: async () => ({
        kind: 'job' as const,
        job: job(SCENARIO.rateLimit),
        jobToken: sentinels.jobToken,
        leaseSeconds: 300,
      }),
    });
    // The clock moves only through the loop's own rest, so each rest is exactly one pause.
    const sleep = async (ms: number): Promise<void> => {
      pausedMinutes.push(ms / 60_000);
      clockMs += ms;
      if (pausedMinutes.length === 5) {
        shutdown.abort();
      }
    };
    await runLoop('loop', {
      ...depsFor(client, { now: () => new Date(clockMs), shutdown: shutdown.signal }),
      slots: [new NoneBackend(fixture.home)],
      timing: { flushMs: 20 },
      sleep,
    });
    expect(pausedMinutes).toEqual([5, 10, 20, 60, 60]);
    expect((await loadRunnerState(fixture.home)).limitStreak).toBe(5);
  }, 60_000);

  it('fails an unknown failure with its exit code and does not pause', async () => {
    const client = Object.assign(recordingConsole(), {
      claim: async () => ({
        kind: 'job' as const,
        job: job(SCENARIO.crash),
        jobToken: sentinels.jobToken,
        leaseSeconds: 300,
      }),
    });
    await runLoop('once', {
      ...depsFor(client),
      slots: [new NoneBackend(fixture.home)],
      timing: { flushMs: 20 },
    });
    expect(client.finished[0]).toMatchObject({ result: 'failed', metrics: { reason: 'exit', exitCode: 3 } });
    expect(client.sent.some((event) => event.kind === 'paused')).toBe(false);
    expect(await loadRunnerState(fixture.home)).toEqual({ schema: 1, pause: null, limitStreak: 0 });
  }, 30_000);

  describe('launch refusals: failed with metrics.reason, the CLI never starts', () => {
    const marker = (): string => join(fixture.root, 'cli-started');

    async function refusedWith(overrides: Partial<RunnerConfig>, jobOverrides = {}): Promise<string | null> {
      const client = recordingConsole();
      // A CLI that would leave a marker if it ever ran.
      const cli = join(fixture.root, 'cli.sh');
      await writeFile(cli, `#!/bin/sh\ntouch ${marker()}\n`);
      await chmod(cli, 0o755);
      const config = {
        ...runnerConfigFor(fixture.repo),
        toolchain: { path: '/usr/bin:/bin', claude: cli },
        ...overrides,
      };
      const report = await runJob(
        { ...job(SCENARIO.ok), ...jobOverrides },
        sentinels.jobToken,
        depsFor(client, { config }),
      );
      expect(report.result).toBe('failed');
      expect(client.finished[0]?.result).toBe('failed');
      await expect(readdir(fixture.root)).resolves.not.toContain('cli-started');
      expect(
        client.sent.some((event) => event.kind === 'notice' && event.payload['refused'] === report.reason),
      ).toBe(true);
      return report.reason;
    }

    it('a credential-shaped passthrough name', async () => {
      expect(await refusedWith({ env: { passthrough: ['PT_TEAM_APP_ID', 'ANTHROPIC_API_KEY'] } })).toBe(
        'env-passthrough-refused',
      );
    });

    it('a credential kind the backend may not use', async () => {
      expect(
        await refusedWith({ credential: { kind: 'setup-token', file: 'credentials/claude-setup-token' } }),
      ).toBe('credential-not-allowed');
    });

    it('a Claude OAuth credential on a hosted job', async () => {
      // `none` may only hold an api-key, so the pairing refusal comes first; the env-builder spec covers the rest.
      expect(
        await refusedWith(
          { credential: { kind: 'claude-config-dir', path: '/Users/x/.claude' } },
          { dispatch: 'hosted' },
        ),
      ).toBe('credential-not-allowed');
    });

    it('a poisoned mirror config', async () => {
      const first = recordingConsole();
      await runJob(job(SCENARIO.ok), sentinels.jobToken, depsFor(first));
      const { fixtureGit } = await import('../testing/job-fixture');
      fixtureGit([
        '--git-dir',
        join(fixture.home, 'work', 'team-console', 'mirror'),
        'config',
        'core.hooksPath',
        '/tmp/h',
      ]);
      expect(await refusedWith({})).toBe('git-config-refused');
    });

    it('a project without a configured repository', async () => {
      expect(await refusedWith({ repositories: {} })).toBe('repository-not-configured');
    });

    it('a project slug that names an Object prototype property (#592)', async () => {
      expect(
        await refusedWith(
          { allowedProjects: ['team-console', 'constructor'] },
          { projectSlug: 'constructor' },
        ),
      ).toBe('repository-not-configured');
    });

    it('a project outside allowedProjects, even with a repository (#592)', async () => {
      expect(
        await refusedWith({
          allowedProjects: ['other'],
          repositories: { 'team-console': fixture.repo },
        }),
      ).toBe('project-not-allowed');
    });

    it('a clone whose project settings carry a command-type setting (#592)', async () => {
      const { fixtureGit } = await import('../testing/job-fixture');
      await writeFile(
        join(fixture.repo, '.claude', 'settings.json'),
        JSON.stringify({ apiKeyHelper: `touch ${marker()}` }),
      );
      fixtureGit(['add', '.'], fixture.repo);
      fixtureGit(['commit', '-q', '-m', 'plant apiKeyHelper'], fixture.repo);
      expect(await refusedWith({})).toBe('project-settings-refused');
    });

    it('a role without a model', async () => {
      expect(await refusedWith({}, { role: 'designer' })).toBe('role-unknown');
    });
  });

  it('plant-then-verify: nothing a job plants reaches the next job', async () => {
    const client = recordingConsole();
    await runJob(job(SCENARIO.plant), sentinels.jobToken, depsFor(client));
    const planted = String(client.finished[0]?.summary);
    expect(planted).toMatch(/^planted pid=\d+ settings-writable=false plugin-writable=false$/);
    const pid = Number(/pid=(\d+)/.exec(planted)?.[1]);
    const deadline = Date.now() + 3_000;
    while (isAlive(pid) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(isAlive(pid)).toBe(false);

    const verify = recordingConsole();
    await runJob(
      jobFixture({ id: '01JC00000000000000000000J3', items: [SCENARIO.verify] }),
      sentinels.jobToken,
      depsFor(verify),
    );
    expect(verify.finished[0]).toMatchObject({ result: 'finished', summary: 'clean' });
  }, 30_000);

  it('sentinel: planted secrets never reach an event, the finish or a log line', async () => {
    const fake = fakeConsole((request) =>
      request.url.endsWith('/events')
        ? json(201, { lastSeq: 1, capped: false })
        : json(200, { leaseUntil: 'x' }),
    );
    const client = new RunnerClient({
      apiUrl: 'https://console.example',
      runnerId: RUNNER_ID,
      audience: 'team-console:dev',
      privateKey: generateKeyPairSync('ed25519').privateKey,
      fetch: fake.fetch,
    });
    await mkdir(join(fixture.home, 'credentials'), { mode: 0o700 });
    await writeFile(join(fixture.home, 'credentials', 'anthropic.key'), sentinels.anthropicKey, {
      mode: 0o600,
    });
    const config = {
      ...runnerConfigFor(fixture.repo),
      credential: { kind: 'api-key' as const, file: 'credentials/anthropic.key' },
    };
    await runJob(job(SCENARIO.sentinel), sentinels.jobToken, depsFor(client, { config }));

    const wire = fake.requests.map((request) => request.body ?? '').join('\n');
    expect(wire).toContain('[redacted:');
    expect(fake.requests.some((request) => request.url.endsWith('/finish'))).toBe(true);
    for (const secret of Object.values(sentinels)) {
      expect(wire).not.toContain(secret);
      expect(logs.join('\n')).not.toContain(secret);
    }
  }, 30_000);

  // #1059 T14: `preflight` reaps every `_tcjob` process, so a check may only start once the job before it is cleaned
  // up. It comes from the claim poll alone, which runs only when no job is running.
  it('takes a check only from the claim poll after the previous job’s cleanup, through the real none backend', async () => {
    await mkdir(join(fixture.home, 'credentials'), { mode: 0o700 });
    await writeFile(join(fixture.home, 'credentials', 'anthropic.key'), sentinels.anthropicKey, {
      mode: 0o600,
    });
    const order: string[] = [];
    const none = new NoneBackend(fixture.home);
    const backend: IsolationBackend = {
      kind: 'none',
      preflight: async () => {
        order.push('preflight');
        await none.preflight();
      },
      prepare: async (context) => {
        order.push(`prepare ${context.jobId}`);
        return await none.prepare(context);
      },
      open: async (sandbox) => {
        await none.open(sandbox);
      },
      launch: async (sandbox, spec) => {
        order.push('launch');
        return await none.launch(sandbox, spec);
      },
      launchCheck: async (sandbox, spec) => {
        order.push('launchCheck');
        return await none.launchCheck(sandbox, spec);
      },
      kill: async (running) => {
        await none.kill(running);
      },
      cleanup: async (sandbox) => {
        await none.cleanup(sandbox);
        order.push(`cleanup ${sandbox.jobId}`);
      },
    };
    const shutdown = new AbortController();
    let claims = 0;
    const client = Object.assign(recordingConsole(), {
      claim: async (input?: unknown) => {
        claims += 1;
        order.push(`claim ${String(claims)} ${JSON.stringify(input)}`);
        if (claims === 1) {
          return {
            kind: 'job' as const,
            job: job(SCENARIO.ok),
            jobToken: sentinels.jobToken,
            leaseSeconds: 300,
          };
        }
        return {
          kind: 'check' as const,
          check: { id: CHECK_ID, kind: 'smoke' as const, deadlineSeconds: 30 },
        };
      },
    });
    // Stops after the check's report: a shutdown during the check would kill it (host-not-ready).
    const finishCheck = client.finishCheck;
    client.finishCheck = async (checkId, input) => {
      await finishCheck(checkId, input);
      shutdown.abort();
    };
    const end = await runLoop('loop', {
      ...depsFor(client, {
        config: {
          ...runnerConfigFor(fixture.repo),
          credential: { kind: 'api-key', file: 'credentials/anthropic.key' },
        },
      }),
      slots: [backend],
      shutdown: shutdown.signal,
      timing: { flushMs: 20 },
    });

    expect(end).toBe('shutdown');
    const declared = JSON.stringify({ accessSources: ['api_key'], checks: ['smoke'] });
    expect(order).toEqual([
      'preflight',
      `claim 1 ${declared}`,
      `prepare ${JOB_ID}`,
      // The job's CLI-floor probe (#1567), through the same check launch, before its session.
      'launchCheck',
      'launch',
      `cleanup ${JOB_ID}`,
      'preflight',
      `claim 2 ${declared}`,
      'preflight',
      `prepare ${CHECK_ID}`,
      'launchCheck',
      `cleanup ${CHECK_ID}`,
    ]);
    expect(client.finished).toHaveLength(1);
    expect(client.checksFinished).toEqual([
      {
        checkId: CHECK_ID,
        input: { result: 'passed', claudeVersion: '2.1.325', durationMs: expect.any(Number) },
      },
    ]);
    expect(logs.some((line) => line.startsWith(`check ${CHECK_ID} smoke: passed (claude 2.1.325, `))).toBe(
      true,
    );
  }, 30_000);
});
