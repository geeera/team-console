import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  isResolvedTeamConfig,
  type JobDto,
  type JobEventInput,
  type ResolvedTeamConfigDto,
} from '@shared/contracts';
import type { LaunchSpec } from '../backends/backend';
import { NoneBackend } from '../backends/none';
import { RunnerClient } from '../client/runner-client';
import type { RunnerConfig } from '../config/config';
import { JobRegistry } from '../proxy/job-registry';
import { RUNNER_ID, fakeConsole, jobFixture, json, problem, sentinels } from '../testing/fake-console';
import { SCENARIO, makeRunnerHome, recordingConsole, runnerConfigFor } from '../testing/job-fixture';
import { runJob, type JobRunDeps } from './run-job';

/**
 * The launch from the claim's resolved team configuration (ADR 0009 d.5, d.6, d.10; #685; threat model T5, T7, T11):
 * the console's own `claim.with-config` fixture is fed to `runJob` against the `none` backend and the fake CLI, which
 * reports the argv, the settings file, the env's names and the clone's shape it was started with.
 */

const CLAIM_FIXTURE = resolve(
  import.meta.dirname,
  '../../../api/fixtures/team-config/claim.with-config.json',
);

interface ClaimFixture {
  readonly response: { readonly body: { readonly job: JobDto; readonly teamConfig: ResolvedTeamConfigDto } };
}

const claim = JSON.parse(readFileSync(CLAIM_FIXTURE, 'utf8')) as ClaimFixture;

const REMOVE = Symbol('remove');

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A deep copy of the fixture's view with the member at `path` set (or removed): the fixture itself never changes. */
function viewWith(path: string, value: unknown): unknown {
  const view: unknown = JSON.parse(JSON.stringify(claim.response.body.teamConfig));
  const keys = path.split('.');
  const last = keys.pop() ?? '';
  let at: unknown = view;
  for (const key of keys) {
    at = isObject(at) ? at[key] : undefined;
  }
  if (!isObject(at)) {
    throw new Error(`no member ${path} in the fixture`);
  }
  if (value === REMOVE) {
    delete at[last];
  } else {
    at[last] = value;
  }
  return view;
}

interface LaunchReport {
  readonly model: string | null;
  readonly maxTurns: string | null;
  readonly settings: Record<string, unknown> | null;
  readonly envNames: readonly string[];
  readonly shallow: boolean;
  readonly promisor: string | null;
  readonly readme: boolean;
  readonly prompt: string;
}

describe('runJob with the claim’s team configuration (#685)', () => {
  let fixture: Awaited<ReturnType<typeof makeRunnerHome>>;
  let logs: string[];

  beforeEach(async () => {
    fixture = await makeRunnerHome();
    logs = [];
  });

  afterEach(async () => {
    await fixture.done();
  });

  const apiKeyCredential = { kind: 'api-key' as const, file: 'credentials/anthropic.key' };

  async function plantApiKey(): Promise<void> {
    await mkdir(join(fixture.home, 'credentials'), { mode: 0o700 });
    await writeFile(join(fixture.home, 'credentials', 'anthropic.key'), sentinels.anthropicKey, {
      mode: 0o600,
    });
  }

  function depsFor(client: ReturnType<typeof recordingConsole>, config: RunnerConfig): JobRunDeps {
    return {
      home: fixture.home,
      config,
      client,
      backend: new NoneBackend(fixture.home),
      registry: new JobRegistry(),
      sourceEnv: { PATH: process.env['PATH'], ANTHROPIC_API_KEY: sentinels.anthropicKey },
      log: (line) => logs.push(line),
      now: () => new Date(),
      shutdown: new AbortController().signal,
      limitStreak: 0,
      flushMs: 20,
    };
  }

  async function launch(
    teamConfig: unknown,
    options: { readonly role?: string; readonly credential?: boolean } = {},
  ): Promise<{ client: ReturnType<typeof recordingConsole>; report: LaunchReport | null; result: string }> {
    if (options.credential !== false) {
      await plantApiKey();
    }
    const client = recordingConsole();
    const config = runnerConfigFor(
      fixture.repo,
      options.credential === false ? {} : { credential: apiKeyCredential },
    );
    const job = jobFixture({
      items: [SCENARIO.launch],
      ...(options.role === undefined ? {} : { role: options.role }),
    });
    const outcome = await runJob(job, sentinels.jobToken, depsFor(client, config), teamConfig);
    const finished = client.finished[0];
    return {
      client,
      result: outcome.result,
      report: finished?.result === 'finished' ? (JSON.parse(finished.summary) as LaunchReport) : null,
    };
  }

  const teamNoticeOf = (client: ReturnType<typeof recordingConsole>) =>
    client.sent.find((event) => event.kind === 'notice' && 'cost' in event.payload)?.payload;

  it('feeds a fixture the shared guard accepts', () => {
    expect(isResolvedTeamConfig(claim.response.body.teamConfig)).toBe(true);
  });

  it('launches with the view’s model, turn limit and effort, as separate argv elements', async () => {
    const { client, report } = await launch(claim.response.body.teamConfig);
    const orchestrator = claim.response.body.teamConfig.roles.orchestrator;
    expect(report).toMatchObject({ model: orchestrator.model, maxTurns: String(orchestrator.max_turns) });
    expect(report?.settings).toEqual({
      disableAllHooks: true,
      env: { DISABLE_AUTOUPDATER: '1' },
      effortLevel: orchestrator.effort,
    });
    expect(client.finished[0]?.metrics).toMatchObject({
      exitCode: 0,
      total_cost_usd: 0.0123,
      inputTokens: 1200,
      outputTokens: 340,
      cacheReadInputTokens: 9000,
      cacheCreationInputTokens: 800,
    });
  }, 30_000);

  it('emits the cost.* status event for the job, enums and numbers only', async () => {
    const { client } = await launch(claim.response.body.teamConfig);
    expect(teamNoticeOf(client)).toEqual({
      teamConfig: {
        revision: 1,
        source: 'api_key',
        model: 'claude-sonnet-5',
        maxTurns: 400,
        effort: 'medium',
        clone: 'full',
      },
      cost: { prompt_caching: 'applied', batch_api: 'off', reviewer_context: 'not-applicable' },
    });
  }, 30_000);

  it('turns prompt caching off only when the api_key project says so, and reports batch_api unsupported', async () => {
    const { client, report } = await launch(
      viewWith('cost', { prompt_caching: false, batch_api: true, reviewer_context: 'repo' }),
    );
    expect(report?.settings).toMatchObject({
      env: { DISABLE_AUTOUPDATER: '1', DISABLE_PROMPT_CACHING: '1' },
    });
    expect(teamNoticeOf(client)?.['cost']).toEqual({
      prompt_caching: 'off',
      batch_api: 'unsupported',
      reviewer_context: 'off',
    });
  }, 30_000);

  it('runs a claim without a view on ROLE_MODELS, without a turn limit or effort (an older console)', async () => {
    const { client, report } = await launch(undefined, { credential: false });
    expect(report).toMatchObject({ model: 'claude-opus-5-5', maxTurns: null });
    expect(report?.settings).toEqual({ disableAllHooks: true, env: { DISABLE_AUTOUPDATER: '1' } });
    expect(teamNoticeOf(client)).toEqual({
      teamConfig: { view: 'absent', model: 'claude-opus-5-5' },
      cost: { prompt_caching: 'not-applied', batch_api: 'not-applied', reviewer_context: 'not-applied' },
    });
  }, 30_000);

  describe('T5: a view the shared guard refuses never launches', () => {
    const marker = (): string => join(fixture.root, 'cli-started');

    async function refusedWith(teamConfig: unknown): Promise<ReturnType<typeof recordingConsole>> {
      await plantApiKey();
      const cli = join(fixture.root, 'cli.sh');
      await writeFile(cli, `#!/bin/sh\ntouch ${marker()}\n`);
      await chmod(cli, 0o755);
      const client = recordingConsole();
      const config = runnerConfigFor(fixture.repo, {
        credential: apiKeyCredential,
        toolchain: { path: '/usr/bin:/bin', claude: cli },
      });
      const report = await runJob(
        jobFixture({ items: [SCENARIO.launch] }),
        sentinels.jobToken,
        depsFor(client, config),
        teamConfig,
      );
      expect(report).toMatchObject({ result: 'failed', reason: 'team-config-invalid' });
      expect(client.finished[0]).toMatchObject({
        result: 'failed',
        metrics: { reason: 'team-config-invalid' },
      });
      expect(client.sent).toContainEqual(
        expect.objectContaining({
          kind: 'notice',
          payload: expect.objectContaining({ refused: 'team-config-invalid' }),
        }),
      );
      await expect(readdir(fixture.root)).resolves.not.toContain('cli-started');
      return client;
    }

    it('a model outside the allow-list, shaped as a second flag', async () => {
      const injected = 'claude-opus-5-5 --dangerously-skip-permissions';
      const client = await refusedWith(viewWith('roles.orchestrator.model', injected));
      const wire = JSON.stringify([client.sent, client.finished]);
      expect(wire).not.toContain('--dangerously-skip-permissions');
    });

    it.each<[string, string, unknown]>([
      ['an alias', 'roles.orchestrator.model', 'opus'],
      ['Fable for security', 'roles.security.model', 'claude-fable-5-1'],
      ['a turn limit past its bound', 'roles.orchestrator.max_turns', 1001],
      ['a numeric string turn limit', 'roles.orchestrator.max_turns', '400'],
      ['an effort outside the enum', 'roles.orchestrator.effort', 'max'],
      ['an unknown member', 'budget', { monthly_usd: 400 }],
      ['a missing role', 'roles.reviewer', REMOVE],
      ['another schema', 'schema', 'team-config/v2'],
      ['an unknown access source', 'access.source', 'oauth'],
    ])('%s', async (_label, path, value) => {
      await refusedWith(viewWith(path, value));
    });

    it.each([null, 'team-config/v1', [], 42])('a view that is not an object (%j)', async (value) => {
      await refusedWith(value);
    });
  });

  describe('T7: the credential kind must match access.source', () => {
    it('subscription with an api-key credential is refused by kind name only (sentinel)', async () => {
      const { client, result } = await launch(viewWith('access.source', 'subscription'));
      expect(result).toBe('failed');
      expect(client.finished[0]?.metrics).toMatchObject({ reason: 'credential-source-mismatch' });
      const refusal = client.sent.find((event) => event.payload['refused'] === 'credential-source-mismatch');
      expect(refusal?.payload['detail']).toBe(
        "the api-key credential does not match the project's subscription access source",
      );
      const everything = JSON.stringify([client.sent, client.finished, logs]);
      expect(everything).not.toContain(sentinels.anthropicKey);
    }, 30_000);

    it('api_key without a credential is refused: the host’s Claude login never runs a BYOK project', async () => {
      const { client } = await launch(claim.response.body.teamConfig, { credential: false });
      expect(client.finished[0]?.metrics).toMatchObject({ reason: 'credential-source-mismatch' });
    }, 30_000);

    it('api_key launches with the key and no Claude login variable', async () => {
      const { report } = await launch(claim.response.body.teamConfig);
      expect(report?.envNames).toContain('ANTHROPIC_API_KEY');
      expect(report?.envNames).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
      expect(report?.envNames).not.toContain('CLAUDE_CONFIG_DIR');
    }, 30_000);

    it('subscription on the host’s own sign-in launches with no API-account variable', async () => {
      const { report } = await launch(viewWith('access.source', 'subscription'), {
        credential: false,
      });
      for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL']) {
        expect(report?.envNames).not.toContain(name);
      }
    }, 30_000);
  });

  describe('T11: reviewer_context diff narrows the reviewer’s clone only', () => {
    it('a reviewer job gets a blob-less, one-commit clone and the status says applied', async () => {
      const { client, report } = await launch(claim.response.body.teamConfig, { role: 'reviewer' });
      expect(report).toMatchObject({
        shallow: true,
        promisor: 'true',
        readme: true,
        model: 'claude-sonnet-5',
      });
      expect(teamNoticeOf(client)).toMatchObject({
        teamConfig: { clone: 'diff' },
        cost: { reviewer_context: 'applied' },
      });
    }, 30_000);

    it.each(['security', 'qa'])(
      'a %s job always gets the full clone',
      async (role) => {
        const { client, report } = await launch(claim.response.body.teamConfig, { role });
        expect(report).toMatchObject({ shallow: false, promisor: null, readme: true });
        expect(teamNoticeOf(client)).toMatchObject({
          teamConfig: { clone: 'full' },
          cost: { reviewer_context: 'not-applicable' },
        });
      },
      30_000,
    );

    it('a reviewer on a subscription project gets the full clone: the levers apply under api_key only', async () => {
      const { client, report } = await launch(viewWith('access.source', 'subscription'), {
        role: 'reviewer',
        credential: false,
      });
      expect(report).toMatchObject({ shallow: false, promisor: null });
      expect(teamNoticeOf(client)?.['cost']).toEqual({
        prompt_caching: 'not-applied',
        batch_api: 'not-applied',
        reviewer_context: 'not-applied',
      });
    }, 30_000);
  });
});

/**
 * A console run's jobs (ADR 0010 decisions 4 and 6; #1039): the claims of a step and of a child are replayed through
 * the runner's own client against the fake console, then run on the `none` backend with the fake CLI. The backend
 * records what it was asked to launch, so the argv and the env are the ones the process got.
 */

interface ClaimReplay {
  readonly response: { readonly body: Readonly<Record<string, unknown>> & { readonly job: JobDto } };
}

const replayOf = (name: 'orchestrate' | 'task'): ClaimReplay =>
  JSON.parse(
    readFileSync(resolve(import.meta.dirname, `../../fixtures/claim.${name}.json`), 'utf8'),
  ) as ClaimReplay;

class RecordingBackend extends NoneBackend {
  readonly launches: LaunchSpec[] = [];

  override async launch(...args: Parameters<NoneBackend['launch']>): ReturnType<NoneBackend['launch']> {
    this.launches.push(args[1]);
    return super.launch(...args);
  }
}

describe('runJob for a console run’s step and child (#1039)', () => {
  let fixture: Awaited<ReturnType<typeof makeRunnerHome>>;
  let logs: string[];

  beforeEach(async () => {
    fixture = await makeRunnerHome();
    logs = [];
  });

  afterEach(async () => {
    await fixture.done();
  });

  interface Replayed {
    readonly report: Awaited<ReturnType<typeof runJob>>;
    readonly backend: RecordingBackend;
    readonly jobId: string;
    /** The one finish the console got. */
    readonly finish: { result: string; summary: string; metrics: Record<string, unknown> };
    readonly events: readonly JobEventInput[];
    readonly heartbeats: number;
  }

  /**
   * Claims the fixture's job from the fake console and runs it. `heartbeat` answers each beat once the CLI runs (or
   * throws, as a network failure does); `shutdownAfterMs` ends a job that would otherwise hang.
   */
  async function replay(
    name: 'orchestrate' | 'task',
    options: {
      readonly job?: Readonly<Record<string, unknown>>;
      readonly teamConfig?: unknown;
      readonly config?: Partial<RunnerConfig>;
      readonly heartbeat?: () => Response;
      readonly heartbeatMs?: number;
      readonly shutdownAfterMs?: number;
    } = {},
  ): Promise<Replayed> {
    const { body } = replayOf(name).response;
    const backend = new RecordingBackend(fixture.home);
    const leaseHeld = (): Response => json(200, { leaseUntil: new Date(Date.now() + 300_000).toISOString() });
    const fake = fakeConsole((request) => {
      if (request.url.endsWith('/jobs/claim')) {
        return json(200, {
          ...body,
          job: { ...body.job, ...options.job },
          // The fixture's token is a placeholder; a claim carries a token of the real shape.
          jobToken: sentinels.jobToken,
          ...(options.teamConfig === undefined ? {} : { teamConfig: options.teamConfig }),
        });
      }
      if (request.url.endsWith('/events')) {
        return json(201, { lastSeq: 1, capped: false });
      }
      if (request.url.endsWith('/heartbeat')) {
        // Before the launch a refusal ends the job with nothing to kill; these specs are about a running process.
        return backend.launches.length === 0 ? leaseHeld() : (options.heartbeat?.() ?? leaseHeld());
      }
      return json(200, {});
    });
    const client = new RunnerClient({
      apiUrl: 'https://console.example',
      runnerId: RUNNER_ID,
      audience: 'team-console:dev',
      privateKey: generateKeyPairSync('ed25519').privateKey,
      fetch: fake.fetch,
    });
    const claimed = await client.claim({ checks: ['smoke'] });
    if (claimed.kind !== 'job') {
      throw new Error(`the claim answered ${claimed.kind}`);
    }
    const shutdown = new AbortController();
    const timer =
      options.shutdownAfterMs === undefined
        ? null
        : setTimeout(() => shutdown.abort(), options.shutdownAfterMs);
    const report = await runJob(
      claimed.job,
      claimed.jobToken,
      {
        home: fixture.home,
        config: runnerConfigFor(fixture.repo, options.config),
        client,
        backend,
        registry: new JobRegistry(),
        sourceEnv: { PATH: process.env['PATH'], ANTHROPIC_API_KEY: sentinels.anthropicKey },
        log: (line) => logs.push(line),
        now: () => new Date(),
        shutdown: shutdown.signal,
        limitStreak: 0,
        flushMs: 20,
        ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
      },
      claimed.teamConfig,
    );
    if (timer !== null) {
      clearTimeout(timer);
    }
    const bodiesOf = (suffix: string): unknown[] =>
      fake.requests
        .filter((request) => request.url.endsWith(suffix))
        .map((request) => JSON.parse(request.body ?? 'null') as unknown);
    const finishes = bodiesOf(`/jobs/${claimed.job.id}/finish`) as Replayed['finish'][];
    expect(finishes).toHaveLength(1);
    const finish = finishes[0];
    if (finish === undefined) {
      throw new Error('no finish reached the console');
    }
    return {
      report,
      backend,
      jobId: claimed.job.id,
      finish,
      events: (bodiesOf(`/jobs/${claimed.job.id}/events`) as { events: JobEventInput[] }[]).flatMap(
        (batch) => batch.events,
      ),
      heartbeats: fake.requests.filter((request) => request.url.endsWith('/heartbeat')).length,
    };
  }

  /** The values after `--disallowedTools`, up to the next flag; `null` when the flag is absent. */
  function disallowedOf(argv: readonly string[]): string[] | null {
    const at = argv.indexOf('--disallowedTools');
    if (at === -1) {
      return null;
    }
    const rest = argv.slice(at + 1);
    const end = rest.findIndex((arg) => arg.startsWith('--'));
    return rest.slice(0, end === -1 ? rest.length : end);
  }

  const promptLinesOf = (argv: readonly string[]): string[] =>
    (argv[argv.indexOf('-p') + 1] ?? '').split('\n');

  it('launches the step of claim.orchestrate.json without the subagent tool and with its own job id', async () => {
    const { report, backend, jobId, finish, events } = await replay('orchestrate');

    expect(report).toEqual({ result: 'finished', reason: null, limit: null });
    expect(finish).toMatchObject({ result: 'finished', summary: 'Done: nothing to do' });
    expect(backend.launches).toHaveLength(1);
    const launch = backend.launches[0];
    expect(disallowedOf(launch?.argv ?? [])).toEqual(['Agent', 'Task']);
    expect(launch?.env['TC_JOB_ID']).toBe(jobId);
    expect(launch?.env['TC_JOB_TOKEN']).toBe(sentinels.jobToken);
    expect(promptLinesOf(launch?.argv ?? []).slice(2)).toEqual([
      'Run the product-team skill `orchestrate` as the orchestrator role for project team-console.',
      'No items were named.',
    ]);
    // The process itself saw the variable: the fake CLI lists its env's names.
    const envLine = events.find((event) => String(event.payload['line']).startsWith('env: '));
    expect(String(envLine?.payload['line']).split(/[ ,]/)).toContain('TC_JOB_ID');
    expect(events[0]).toMatchObject({ kind: 'started', payload: { kind: 'orchestrate' } });
  }, 30_000);

  it('reports the step’s last `next:` line as metrics.next (#1035)', async () => {
    const { finish } = await replay('orchestrate', { job: { items: [10] } });

    expect(finish).toMatchObject({ result: 'finished', metrics: { exitCode: 0, next: 'owner' } });
  }, 30_000);

  it('reports no next for a step whose final message has no `next:` line', async () => {
    const { finish } = await replay('orchestrate');

    expect(finish.result).toBe('finished');
    expect(finish.metrics).not.toHaveProperty('next');
  }, 30_000);

  it('reports no next for a task child, whatever its final message says', async () => {
    const { finish } = await replay('task', { job: { items: [10] } });

    expect(finish.result).toBe('finished');
    expect(finish.metrics).not.toHaveProperty('next');
  }, 30_000);

  it('launches the child of claim.task.json as its developer role, on the role’s model, without the subagent tool', async () => {
    const { report, backend, jobId } = await replay('task');

    expect(report).toEqual({ result: 'finished', reason: null, limit: null });
    const launch = backend.launches[0];
    const argv = launch?.argv ?? [];
    expect(disallowedOf(argv)).toEqual(['Agent', 'Task']);
    expect(argv[argv.indexOf('--model') + 1]).toBe('claude-opus-5-5');
    expect(launch?.env['TC_JOB_ID']).toBe(jobId);
    expect(promptLinesOf(argv).slice(2)).toEqual([
      'Run the product-team skill `task` as the dev role for project team-console.',
      'Items: #1.',
    ]);
  }, 30_000);

  it('takes a child’s model and turn limit from the claim’s team configuration', async () => {
    await mkdir(join(fixture.home, 'credentials'), { mode: 0o700 });
    await writeFile(join(fixture.home, 'credentials', 'anthropic.key'), sentinels.anthropicKey, {
      mode: 0o600,
    });
    const view = claim.response.body.teamConfig;
    const { backend } = await replay('task', {
      job: { role: 'dev-light' },
      teamConfig: view,
      config: { credential: { kind: 'api-key', file: 'credentials/anthropic.key' } },
    });

    const argv = backend.launches[0]?.argv ?? [];
    expect(argv[argv.indexOf('--model') + 1]).toBe(view.roles['dev-light'].model);
    expect(argv[argv.indexOf('--max-turns') + 1]).toBe(String(view.roles['dev-light'].max_turns));
    expect(disallowedOf(argv)).toEqual(['Agent', 'Task']);
  }, 30_000);

  it.each<[string, string, string[] | null]>([
    ['review', 'reviewer', ['Agent', 'Task']],
    ['slot-dev', 'orchestrator', null],
    ['slot-qa', 'orchestrator', null],
    ['burn', 'orchestrator', null],
  ])(
    'a %s job (%s) launches with --disallowedTools %j',
    async (kind, role, expected) => {
      const { backend } = await replay('orchestrate', { job: { kind, role } });
      expect(disallowedOf(backend.launches[0]?.argv ?? [])).toEqual(expected);
    },
    30_000,
  );

  it('fails a claim of a kind this release has no skill for with kind-unknown, without a launch', async () => {
    const marker = join(fixture.root, 'cli-started');
    const cli = join(fixture.root, 'cli.sh');
    await writeFile(cli, `#!/bin/sh\ntouch ${marker}\n`);
    await chmod(cli, 0o755);
    const { report, backend, finish, events } = await replay('orchestrate', {
      job: { kind: 'deploy' },
      config: { toolchain: { path: '/usr/bin:/bin', claude: cli } },
    });

    expect(report).toEqual({ result: 'failed', reason: 'kind-unknown', limit: null });
    expect(finish).toMatchObject({ result: 'failed', metrics: { reason: 'kind-unknown' } });
    expect(finish.summary).toBe(
      'Launch refused: this runner release has no skill for the job kind deploy; update the runner',
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        level: 'error',
        kind: 'notice',
        payload: expect.objectContaining({ refused: 'kind-unknown' }),
      }),
    );
    expect(backend.launches).toEqual([]);
    await expect(readdir(fixture.root)).resolves.not.toContain('cli-started');
  }, 30_000);

  describe('a refused heartbeat is the cancel path', () => {
    it.each([
      [401, 'runner-revoked'],
      [403, 'forbidden'],
      [404, 'job-not-found'],
      [409, 'job-finished'],
    ])(
      'the console answering %i %s stops the running process',
      async (status, slug) => {
        const started = Date.now();
        const { report, backend, finish } = await replay('task', {
          job: { items: [SCENARIO.hang] },
          heartbeat: () => problem(status, slug),
          heartbeatMs: 200,
        });

        expect(backend.launches).toHaveLength(1);
        expect(report).toEqual({ result: 'failed', reason: 'lease-lost', limit: null });
        // Killed by the runner, not ended by itself: the scenario never exits on its own.
        expect(finish.metrics).toMatchObject({ reason: 'lease-lost', signal: 'SIGTERM' });
        expect(Date.now() - started).toBeLessThan(15_000);
      },
      30_000,
    );

    it.each<[string, () => Response]>([
      ['a 500', () => problem(500, 'internal')],
      ['a 503 that is not JSON', () => new Response('<html>bad gateway</html>', { status: 503 })],
      ['a 429', () => problem(429, 'rate-limited')],
      [
        'a network failure',
        () => {
          throw new TypeError('fetch failed');
        },
      ],
    ])(
      '%s on the heartbeat leaves the job running',
      async (_label, heartbeat) => {
        const { report, heartbeats, finish } = await replay('task', {
          job: { items: [SCENARIO.hang] },
          heartbeat,
          heartbeatMs: 150,
          shutdownAfterMs: 2_500,
        });

        // Several beats failed and the job was still there for the shutdown to end.
        expect(heartbeats).toBeGreaterThanOrEqual(3);
        expect(report).toEqual({ result: 'failed', reason: 'runner-shutdown', limit: null });
        expect(finish.metrics).toMatchObject({ reason: 'runner-shutdown' });
        expect(logs.join('\n')).not.toContain('stopping: lease-lost');
      },
      30_000,
    );
  });
});
