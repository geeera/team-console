import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  isClaimRepository,
  isResolvedTeamConfig,
  type JobDto,
  type JobEventInput,
  type ResolvedTeamConfigDto,
} from '@shared/contracts';
import type { IsolationBackend, LaunchSpec } from '../backends/backend';
import { NoneBackend } from '../backends/none';
import { RunnerClient } from '../client/runner-client';
import type { RunnerConfig } from '../config/config';
import { JobRegistry } from '../proxy/job-registry';
import { RUNNER_ID, fakeConsole, jobFixture, json, problem, sentinels } from '../testing/fake-console';
import { FakeClock, until } from '../testing/fake-clock';
import {
  CLAUDE_FAKE,
  SCENARIO,
  makeRunnerHome,
  recordingConsole,
  runnerConfigFor,
} from '../testing/job-fixture';
import { HANDOFF_PROMPT, RESTART_LINE, SILENT_PROMPT, STALL_PROMPT } from '../watch/prompts';
import { JobEnd } from './job-end';
import { runJob, type JobRunDeps } from './run-job';
import { specLaunchControls } from '../testing/launch-controls';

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
  readonly response: {
    readonly body: {
      readonly job: JobDto;
      readonly teamConfig: ResolvedTeamConfigDto;
      readonly repository: unknown;
    };
  };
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
      launchControls: specLaunchControls(fixture.root),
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
    expect(isClaimRepository(claim.response.body.repository)).toBe(true);
  });

  it('gives two jobs of one project at the same time nothing in common to read or write (#1554)', async () => {
    await plantApiKey();
    const backend = new RecordingBackend(fixture.home);
    const config = runnerConfigFor(fixture.repo, { credential: apiKeyCredential });
    const { teamConfig } = claim.response.body;
    const ids = ['01JAAAAAAAAAAAAAAAAAAAAAAA', '01JBBBBBBBBBBBBBBBBBBBBBBB'];
    const reports = await Promise.all(
      ids.map((id) =>
        runJob(
          { ...jobFixture({ items: [SCENARIO.launch] }), id },
          sentinels.jobToken,
          { ...depsFor(recordingConsole(), config), backend },
          teamConfig,
        ),
      ),
    );

    expect(reports.map((report) => report.result)).toEqual(['finished', 'finished']);
    expect(backend.launches).toHaveLength(2);
    for (const id of ids) {
      const root = join(fixture.home, 'jobs', id);
      const launched = backend.launches.find((spec) => spec.cwd.startsWith(root));
      const { HOME, TMPDIR, CLAUDE_CODE_TMPDIR, TC_RUNNER_SOCKET } = launched?.env ?? {};
      const paths = [
        launched?.readOnly.plugin,
        launched?.readOnly.managedSettings,
        ...[HOME, TMPDIR, CLAUDE_CODE_TMPDIR, TC_RUNNER_SOCKET],
      ];
      expect(paths.filter((path) => path?.startsWith(`${root}/`) !== true)).toEqual([]);
    }
  }, 30_000);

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

  describe('reviewer_context is told to the reviewer and never changes the clone', () => {
    it('a reviewer job gets the full clone and the status says applied', async () => {
      const { client, report } = await launch(claim.response.body.teamConfig, { role: 'reviewer' });
      expect(report).toMatchObject({
        shallow: false,
        promisor: null,
        readme: true,
        model: 'claude-sonnet-5',
      });
      expect(teamNoticeOf(client)).toMatchObject({
        cost: { reviewer_context: 'applied' },
      });
    }, 30_000);

    it.each(['security', 'qa'])(
      'a %s job always gets the full clone',
      async (role) => {
        const { client, report } = await launch(claim.response.body.teamConfig, { role });
        expect(report).toMatchObject({ shallow: false, promisor: null, readme: true });
        expect(teamNoticeOf(client)).toMatchObject({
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

const MINUTE = 60_000;
/** Under the default 10-minute silence notice: a fake clock fires every backoff (2, 5 minutes) on its own. */
const BELOW_SILENCE_MS = 10 * MINUTE;

const replayOf = (name: 'orchestrate' | 'task'): ClaimReplay =>
  JSON.parse(
    readFileSync(resolve(import.meta.dirname, `../../fixtures/claim.${name}.json`), 'utf8'),
  ) as ClaimReplay;

class RecordingBackend extends NoneBackend {
  readonly launches: LaunchSpec[] = [];
  /** `version` for each CLI-floor probe, `launch` for each session, in order (#1567). */
  readonly order: ('version' | 'launch')[] = [];

  override async launch(...args: Parameters<NoneBackend['launch']>): ReturnType<NoneBackend['launch']> {
    this.launches.push(args[1]);
    this.order.push('launch');
    return super.launch(...args);
  }

  override async launchCheck(
    ...args: Parameters<NoneBackend['launchCheck']>
  ): ReturnType<NoneBackend['launchCheck']> {
    this.order.push('version');
    return super.launchCheck(...args);
  }
}

/** The recording backend under another kind's name: it launches and kills exactly as `none` does. */
function reportingAs(kind: 'container', inner: RecordingBackend): IsolationBackend {
  return {
    kind,
    preflight: () => inner.preflight(),
    prepare: (job) => inner.prepare(job),
    open: (sandbox) => inner.open(sandbox),
    launch: (sandbox, spec) => inner.launch(sandbox, spec),
    launchCheck: (sandbox, spec) => inner.launchCheck(sandbox, spec),
    kill: (running) => inner.kill(running),
    cleanup: (sandbox) => inner.cleanup(sandbox),
  };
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
    /** Every heartbeat body the console got, in order (#1320). */
    readonly heartbeatBodies: readonly Record<string, unknown>[];
    readonly logs: readonly string[];
    /** Every request the console got, in order (#1326: a last beat lands before the finish). */
    readonly requests: readonly { readonly url: string; readonly body: string | null }[];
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
      /**
       * Answers a beat once the CLI runs; `launches` is how many processes the job has started so far, `state` the
       * watch state the beat reports (#1320).
       */
      readonly heartbeat?: (
        launches: number,
        state: string | undefined,
        body: Readonly<Record<string, unknown>>,
      ) => Response;
      readonly heartbeatMs?: number;
      readonly leaseMs?: number;
      /** What the backend does once the job's processes are gone. */
      readonly settle?: IsolationBackend['settle'];
      readonly shutdownAfterMs?: number;
      /** Runs the job on a backend that reports this kind (#1320: `container` only reports). */
      readonly backendKind?: 'container';
      /**
       * The watchers' clock (#1320 S2). By default a nudge's backoff passes at once and a silence never does; a spec
       * that moves the clock itself passes its own.
       */
      readonly clock?: FakeClock;
      /** Runs beside the job, with what the console has received so far: a spec moves the clock from here. */
      readonly drive?: (job: {
        readonly backend: RecordingBackend;
        readonly events: () => JobEventInput[];
      }) => Promise<void>;
    } = {},
  ): Promise<Replayed> {
    const { body } = replayOf(name).response;
    const backend = new RecordingBackend(fixture.home);
    if (options.settle !== undefined) {
      Object.assign(backend, { settle: options.settle });
    }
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
        const beatBody = JSON.parse(request.body || '{}') as { watch?: { state?: string } };
        return backend.launches.length === 0
          ? leaseHeld()
          : (options.heartbeat?.(backend.launches.length, beatBody.watch?.state, beatBody) ?? leaseHeld());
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
    const clock = options.clock ?? new FakeClock(BELOW_SILENCE_MS);
    const startedAt = performance.now();
    const eventsOf = (): JobEventInput[] =>
      fake.requests
        .filter((request) => request.url.endsWith(`/jobs/${claimed.job.id}/events`))
        .flatMap(
          (request) => (JSON.parse(request.body ?? '{"events":[]}') as { events: JobEventInput[] }).events,
        );
    const [report] = await Promise.all([
      runJob(
        claimed.job,
        claimed.jobToken,
        {
          home: fixture.home,
          config: runnerConfigFor(fixture.repo, options.config),
          client,
          backend: options.backendKind === 'container' ? reportingAs('container', backend) : backend,
          registry: new JobRegistry(),
          sourceEnv: { PATH: process.env['PATH'], ANTHROPIC_API_KEY: sentinels.anthropicKey },
          log: (line) => logs.push(line),
          // A spec about the lease needs a clock that runs; the others move theirs by hand.
          now:
            options.leaseMs === undefined
              ? clock.now
              : () => new Date(clock.at + performance.now() - startedAt),
          armWatchTimer: clock.arm,
          shutdown: shutdown.signal,
          limitStreak: 0,
          flushMs: 20,
          launchControls: specLaunchControls(fixture.root),
          ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
          // The clock here is moved by whole minutes; only a spec about the lease lets it run out.
          leaseMs: options.leaseMs ?? 24 * 60 * 60_000,
        },
        claimed.teamConfig,
      ),
      options.drive?.({ backend, events: eventsOf }),
    ]);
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
      heartbeatBodies: bodiesOf('/heartbeat') as Record<string, unknown>[],
      logs,
      requests: fake.requests.map((request) => ({ url: request.url, body: request.body ?? null })),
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
    // The scenario's final message has no `next:` line; without nudges the step finishes as it did before #1320 S2.
    const { report, backend, jobId, finish, events } = await replay('orchestrate', {
      config: { watch: { maxNudges: 0 } },
    });

    expect(report).toEqual({ result: 'finished', reason: null, limit: null });
    expect(finish).toMatchObject({ result: 'finished', summary: 'Done: nothing to do' });
    expect(backend.launches).toHaveLength(1);
    const launch = backend.launches[0];
    expect(disallowedOf(launch?.argv ?? [])).toEqual(['Agent', 'Task', 'WebFetch', 'WebSearch']);
    expect(launch?.env['TC_JOB_ID']).toBe(jobId);
    expect(launch?.env['TC_JOB_TOKEN']).toBe(sentinels.jobToken);
    expect(promptLinesOf(launch?.argv ?? []).slice(2)).toEqual([
      'Run the product-team skill `orchestrate` as the orchestrator role for project team-console.',
      expect.stringMatching(
        /^Its instructions are in \.claude\/skills\/orchestrate\/SKILL\.md: .* where it writes \.claude\/product-team\/scripts\/, write \/.+\/scripts\/ instead\./,
      ),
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

  it('reports no next for a step whose final message has no `next:` line, once its nudges are spent', async () => {
    const { finish, backend } = await replay('orchestrate');

    expect(finish.result).toBe('finished');
    expect(finish.metrics).not.toHaveProperty('next');
    expect(finish.metrics).toMatchObject({ stall: 'escalated', nudges: 2 });
    expect(backend.launches).toHaveLength(3);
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
    expect(disallowedOf(argv)).toEqual(expect.arrayContaining(['Agent', 'Task', 'WebFetch', 'WebSearch']));
    expect(argv[argv.indexOf('--model') + 1]).toBe('claude-opus-5-5');
    expect(launch?.env['TC_JOB_ID']).toBe(jobId);
    // The one folder outside the clone Read may open is the job's own.
    const readRules = argv.filter((arg) => arg.startsWith('Read('));
    expect(readRules).toHaveLength(1);
    expect(readRules[0]).toContain(`/${jobId}/`);
    expect(readRules[0]).toMatch(/\/tc-files\/\*\*\)$/);
    expect(promptLinesOf(argv).slice(2)).toEqual([
      'Run the product-team skill `task` as the dev role for project team-console.',
      expect.stringMatching(
        /^Its instructions are in \.claude\/skills\/task\/SKILL\.md: .* where it writes \.claude\/product-team\/scripts\/, write \/.+\/scripts\/ instead\./,
      ),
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
    expect(disallowedOf(argv)).toEqual(expect.arrayContaining(['Agent', 'Task', 'WebFetch', 'WebSearch']));
  }, 30_000);

  it.each<[string, string, string[] | null]>([
    ['chat', 'pm', ['Agent', 'Task', 'WebFetch', 'WebSearch']],
    // The spec's own launch for a kind the runner does not run (#1567): its subagent choice, every launch's web tools.
    ['review', 'reviewer', ['Agent', 'Task', 'WebFetch', 'WebSearch']],
    ['slot-dev', 'orchestrator', ['WebFetch', 'WebSearch']],
    ['slot-qa', 'orchestrator', ['WebFetch', 'WebSearch']],
    ['burn', 'orchestrator', ['WebFetch', 'WebSearch']],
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

  describe('the end of a job settles its sandbox once, before the finish', () => {
    it.each<[string, Parameters<typeof replay>[1], string | null]>([
      ['that finished', {}, null],
      ['whose launch was refused', { job: { kind: 'no-such-kind' } }, 'kind-unknown'],
      [
        'that was cancelled',
        {
          job: { items: [SCENARIO.hang] },
          heartbeat: () => problem(409, 'job-finished'),
          heartbeatMs: 200,
        },
        'lease-lost',
      ],
      [
        'that lost the console',
        {
          job: { items: [SCENARIO.hang] },
          heartbeat: () => problem(503, 'unavailable'),
          heartbeatMs: 150,
          leaseMs: 1_500,
        },
        'console-unreachable',
      ],
    ])(
      'of a job %s',
      async (_label, options, reason) => {
        let settled = 0;
        const { report, events } = await replay('task', {
          ...options,
          settle: async () => {
            settled += 1;
            return [{ sweep: 'removed', count: 1 }];
          },
        });
        expect(report.reason).toBe(reason);
        // Refused before the sandbox was made, a job has nothing to settle.
        expect(settled).toBe(reason === 'kind-unknown' ? 0 : 1);
        expect(events.filter((event) => event.payload['sweep'] === 'removed')).toHaveLength(settled);
      },
      30_000,
    );

    // `job-end.spec.ts` shows that a step without a limit is waited for.
    it('has no time limit: a sweep still running could touch the next job', async () => {
      const add = vi.spyOn(JobEnd.prototype, 'add');
      try {
        await replay('task', { settle: () => Promise.resolve([]) });
        expect(add).toHaveBeenCalledWith('settling the sandbox', expect.any(Function), null);
      } finally {
        add.mockRestore();
      }
    }, 30_000);
  });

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

    it.each<[string, () => Response]>([
      ['a 503', () => problem(503, 'unavailable')],
      [
        'a network failure',
        () => {
          throw new TypeError('fetch failed');
        },
      ],
    ])(
      '%s on every heartbeat stops the job before its lease runs out',
      async (_label, heartbeat) => {
        const { report, backend, finish } = await replay('task', {
          job: { items: [SCENARIO.hang] },
          heartbeat,
          heartbeatMs: 150,
          leaseMs: 1_500,
          shutdownAfterMs: 20_000,
        });

        expect(backend.launches).toHaveLength(1);
        expect(report).toEqual({ result: 'failed', reason: 'console-unreachable', limit: null });
        expect(finish.metrics).toMatchObject({ reason: 'console-unreachable', signal: 'SIGTERM' });
      },
      30_000,
    );

    it('a heartbeat accepted now and then keeps the job past many leases', async () => {
      let beats = 0;
      const { report, heartbeats } = await replay('task', {
        job: { items: [SCENARIO.hang] },
        heartbeat: () => {
          beats += 1;
          return beats % 3 === 0
            ? json(200, { leaseUntil: new Date(Date.now() + 300_000).toISOString() })
            : problem(503, 'unavailable');
        },
        heartbeatMs: 100,
        leaseMs: 1_500,
        shutdownAfterMs: 6_000,
      });
      expect(heartbeats).toBeGreaterThan(20);
      expect(report.reason).toBe('runner-shutdown');
    }, 30_000);

    it('a sleep of the host longer than the lease stops the job without waiting for a heartbeat', async () => {
      const clock = new FakeClock();
      const { report } = await replay('task', {
        job: { items: [SCENARIO.hang] },
        clock,
        leaseMs: 300_000,
        // The host slept through the lease: its clock went on, the runner's timers did not. No heartbeat is due before
        // the shutdown, a minute being the interval.
        drive: async ({ backend }) => {
          await until(() => backend.launches.length === 1, 20_000, 'the launch');
          clock.at += 15 * 60_000;
        },
        shutdownAfterMs: 25_000,
      });
      expect(report.reason).toBe('console-unreachable');
    }, 40_000);
  });
  const argvValue = (argv: readonly string[], name: string): string | undefined =>
    argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined;
  const statesOf = (bodies: readonly Record<string, unknown>[]): string[] =>
    bodies
      .map((body) => (body['watch'] as { state?: string } | undefined)?.state)
      .filter((state): state is string => state !== undefined)
      .filter((state, at, all) => at === 0 || all[at - 1] !== state);
  const watchNotices = (events: readonly JobEventInput[]) =>
    events
      .filter((event) => event.kind === 'notice' && 'watch' in event.payload)
      .map((event) => event.payload);

  /** Every value a watch notice may carry (#1320 S1, S2): a number, null, or one of the enums of `WatchNotice`. */
  const WATCH_ENUMS = new Set([
    'context',
    'compaction',
    'handoff',
    'restart',
    'restart-cap',
    'restart-unavailable',
    'manual',
    'auto',
    'unknown',
    'session',
    'fallback',
    'backend',
    'session-id',
    'silent',
    'nudge',
    'escalated',
    'no-marker',
  ]);
  const isNumbersAndEnums = (payload: Readonly<Record<string, unknown>>): boolean =>
    Object.values(payload).every(
      (value) =>
        value === null ||
        (typeof value === 'number' && Number.isFinite(value)) ||
        (typeof value === 'string' && WATCH_ENUMS.has(value)),
    );

  describe('the context watcher: threshold → handoff → restart (#1320)', () => {
    const CONTEXT = {
      restart: 12,
      noMarker: 13,
      handoffHangs: 14,
      alwaysGrows: 15,
      noToolResult: 19,
    } as const;
    const watchConfig = (maxRestarts = 3): Partial<RunnerConfig> => ({
      watch: { contextTokens: 50_000, maxRestarts },
    });
    const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

    /** The fake CLI behind a script: `onVersion` answers `--version`, `onSession` runs before a session starts. */
    async function restartingWith(onVersion: string, onSession: string): ReturnType<typeof replay> {
      const claude = join(fixture.root, 'claude-changing.sh');
      await writeFile(
        claude,
        `#!/bin/sh\nif [ "$1" = --version ]; then ${onVersion}; exit 0; fi\n${onSession}\nexec ${process.execPath} ${CLAUDE_FAKE} "$@"\n`,
      );
      await chmod(claude, 0o755);
      const toolchain = { path: `${dirname(process.execPath)}:/usr/bin:/bin`, claude };
      return replay('task', {
        job: { items: [CONTEXT.restart] },
        config: { ...watchConfig(), toolchain },
      });
    }

    it('refuses the next session when the host’s managed settings changed during the first', async () => {
      const folder = join(fixture.root, 'managed');
      const { report, backend } = await restartingWith(
        'echo "2.1.325 (Claude Code)"',
        `mkdir -p ${folder} && echo '{}' > ${folder}/managed-mcp.json`,
      );
      expect(report).toMatchObject({ result: 'failed', reason: 'managed-settings-refused' });
      expect(backend.launches).toHaveLength(1);
    });

    it('refuses a session when the host’s managed settings changed while the CLI’s version was read', async () => {
      const folder = join(fixture.root, 'managed');
      const { report, backend } = await restartingWith(
        `mkdir -p ${folder} && echo '{}' > ${folder}/managed-mcp.json; echo "2.1.325 (Claude Code)"`,
        ':',
      );
      expect(report).toMatchObject({ result: 'failed', reason: 'managed-settings-refused' });
      expect(backend.launches).toHaveLength(0);
    });

    it('refuses the next session when the CLI fell below the floor during the first', async () => {
      const ran = join(fixture.root, 'session-ran');
      const { report, backend } = await restartingWith(
        `if [ -f ${ran} ]; then echo "2.1.0 (Claude Code)"; else echo "2.1.325 (Claude Code)"; fi`,
        `touch ${ran}`,
      );
      expect(report).toMatchObject({ result: 'failed', reason: 'claude-version-refused' });
      expect(backend.launches).toHaveLength(1);
    });

    it('kills at the tool boundary, resumes for the handoff, and starts a fresh session that reads it', async () => {
      const {
        report,
        backend,
        finish,
        events,
        heartbeatBodies,
        logs: jobLogs,
      } = await replay('task', {
        job: { items: [CONTEXT.restart] },
        config: watchConfig(),
      });

      expect(report).toEqual({ result: 'finished', reason: null, limit: null });
      expect(backend.launches).toHaveLength(3);
      // The CLI floor is read again before the resume and before the fresh session (#1567).
      expect(backend.order).toEqual(['version', 'launch', 'version', 'launch', 'version', 'launch']);
      const [first, handoff, fresh] = backend.launches.map((launch) => launch.argv);
      // The second invocation resumes the first session with the constant handoff prompt and its own turn limit.
      const resumed = argvValue(handoff ?? [], '--resume');
      expect(resumed).toMatch(SESSION_ID);
      expect(argvValue(handoff ?? [], '-p')).toBe(HANDOFF_PROMPT);
      expect(argvValue(handoff ?? [], '--max-turns')).toBe('3');
      // Every control is passed again on the resume (fact 4).
      for (const control of [
        '--settings',
        '--setting-sources',
        '--strict-mcp-config',
        '--mcp-config',
        '--model',
      ]) {
        expect(argvValue(handoff ?? [], control)).toBe(argvValue(first ?? [], control));
      }
      expect(disallowedOf(handoff ?? [])).toEqual(disallowedOf(first ?? []));
      // The third is a fresh session: no resume, the job's prompt unchanged with RESTART_LINE as its last line.
      expect(fresh).not.toContain('--resume');
      const firstPrompt = argvValue(first ?? [], '-p') ?? '';
      expect(argvValue(fresh ?? [], '-p')).toBe(`${firstPrompt}\n${RESTART_LINE}`);
      expect(new Set(backend.launches.map((launch) => launch.env['TC_HANDOFF_FILE'])).size).toBe(1);

      const seen = JSON.parse(finish.summary) as Record<string, unknown>;
      expect(seen).toMatchObject({
        resume: null,
        lastLine: RESTART_LINE,
        hasSecret: false,
        redacted: true,
        complete: true,
        fallback: false,
      });
      expect(seen['handoffFile']).toMatch(/\/sock\/handoff\.md$/);

      expect(statesOf(heartbeatBodies)).toEqual(['ok', 'near-limit', 'handoff', 'restarting', 'ok']);
      expect(heartbeatBodies.at(-1)?.['watch']).toMatchObject({
        v: 1,
        state: 'ok',
        sessions: 2,
        restarts: 1,
        compactions: 1,
        contextLimit: 50_000,
        nudges: 0,
        silentForSeconds: null,
      });

      const notices = watchNotices(events);
      expect(notices.map((payload) => payload['watch'])).toEqual([
        'compaction',
        'context',
        'handoff',
        'restart',
      ]);
      expect(notices).toContainEqual({
        watch: 'handoff',
        outcome: 'session',
        bytes: expect.any(Number),
        tokens: 60_000,
      });
      expect(notices).toContainEqual({ watch: 'restart', n: 1, sessions: 2 });
      expect(notices.every(isNumbersAndEnums)).toBe(true);

      // The last result of each session, summed: 0.05 (the resumed session's whole total) + 0.02 (the fresh one).
      expect(finish.metrics).toMatchObject({
        exitCode: 0,
        total_cost_usd: 0.07,
        costUsd: 0.07,
        turns: 6,
        restarts: 1,
        sessions: 2,
        compactions: 1,
        contextTokensMax: 60_000,
        inputTokens: 100,
      });

      // The handoff and the secret it named reach no event, log or finish (sentinel).
      const wire = JSON.stringify([events, finish, heartbeatBodies, jobLogs]);
      expect(wire).not.toContain(sentinels.anthropicKey);
      expect(wire).not.toContain('writing the handoff');
      expect(wire).not.toContain('## Scope and status');
    }, 60_000);

    it('kills at the next text-only main-loop message when the stream carries no tool-result line (S1 follow-up)', async () => {
      const { report, backend, finish, events } = await replay('task', {
        job: { items: [CONTEXT.noToolResult] },
        config: watchConfig(),
      });

      expect(report).toEqual({ result: 'finished', reason: null, limit: null });
      // Killed, handed off and restarted: the first session never reached its own result after the 4 s wait.
      expect(backend.launches).toHaveLength(3);
      expect(argvValue(backend.launches[1]?.argv ?? [], '-p')).toBe(HANDOFF_PROMPT);
      expect(backend.launches[2]?.argv).not.toContain('--resume');
      expect(JSON.parse(finish.summary)).toMatchObject({ lastLine: RESTART_LINE, complete: true });
      expect(watchNotices(events)).toContainEqual({ watch: 'restart', n: 1, sessions: 2 });
    }, 60_000);

    it('writes the runner’s fallback when the handoff turn prints no marker', async () => {
      const { backend, finish, events } = await replay('task', {
        job: { items: [CONTEXT.noMarker] },
        config: watchConfig(),
      });

      expect(backend.launches).toHaveLength(3);
      expect(JSON.parse(finish.summary)).toMatchObject({ complete: false, fallback: true, hasSecret: false });
      expect(watchNotices(events)).toContainEqual(
        expect.objectContaining({ watch: 'handoff', outcome: 'fallback' }),
      );
    }, 60_000);

    it('at the cap says restart-cap and launches no further process', async () => {
      const { report, backend, finish, events } = await replay('task', {
        job: { items: [CONTEXT.alwaysGrows] },
        config: watchConfig(1),
      });

      expect(report.result).toBe('finished');
      expect(backend.launches).toHaveLength(3);
      expect(finish.summary).toBe('Finished without a restart.');
      expect(watchNotices(events)).toContainEqual({ watch: 'restart-cap', n: 1 });
      expect(finish.metrics).toMatchObject({ restarts: 1, sessions: 2 });
    }, 60_000);

    it('with maxRestarts 0 never kills: the session runs on and the notice says so', async () => {
      const { backend, events, finish } = await replay('task', {
        job: { items: [CONTEXT.restart] },
        config: watchConfig(0),
      });

      expect(backend.launches).toHaveLength(1);
      expect(watchNotices(events)).toContainEqual({ watch: 'restart-cap', n: 0 });
      expect(finish.metrics).toMatchObject({ restarts: 0, sessions: 1 });
    }, 60_000);

    it.each<[string, (launches: number) => Response | undefined, number, 'lease-lost' | 'runner-shutdown']>([
      [
        'a refused heartbeat (Stop, cancel)',
        (launches) => (launches >= 2 ? problem(409, 'job-finished') : undefined),
        200,
        'lease-lost',
      ],
    ])(
      '%s during the handoff turn ends the job with no fresh session',
      async (_label, answer, heartbeatMs, reason) => {
        const leaseHeld = (): Response =>
          json(200, { leaseUntil: new Date(Date.now() + 300_000).toISOString() });
        const { report, backend, finish } = await replay('task', {
          job: { items: [CONTEXT.handoffHangs] },
          config: watchConfig(),
          heartbeat: (launches) => answer(launches) ?? leaseHeld(),
          heartbeatMs,
        });

        expect(backend.launches).toHaveLength(2);
        expect(backend.launches[1]?.argv).toContain('--resume');
        expect(report).toEqual({ result: 'failed', reason, limit: null });
        expect(finish.metrics).toMatchObject({ reason, restarts: 0 });
      },
      60_000,
    );

    it('a runner shutdown during the handoff turn ends the job with no fresh session', async () => {
      const { report, backend } = await replay('task', {
        job: { items: [CONTEXT.handoffHangs] },
        config: watchConfig(),
        shutdownAfterMs: 2_500,
      });

      expect(backend.launches).toHaveLength(2);
      expect(report).toEqual({ result: 'failed', reason: 'runner-shutdown', limit: null });
    }, 60_000);

    it('on container only reports: no kill, no resume (owner decision D6)', async () => {
      const { report, backend, finish, events, heartbeatBodies } = await replay('task', {
        job: { items: [CONTEXT.restart] },
        config: watchConfig(),
        backendKind: 'container',
      });

      expect(report.result).toBe('finished');
      expect(backend.launches).toHaveLength(1);
      expect(finish.summary).toBe('Finished without a restart.');
      expect(watchNotices(events)).toContainEqual({ watch: 'restart-unavailable', reason: 'backend' });
      expect(statesOf(heartbeatBodies)).toEqual(['ok', 'near-limit']);
    }, 60_000);

    it('keeps a job under the limit to one session, and reports ok with the default 300k limit', async () => {
      const { backend, finish, heartbeatBodies, events } = await replay('task');

      expect(backend.launches).toHaveLength(1);
      expect(backend.launches[0]?.argv).not.toContain('--resume');
      expect(statesOf(heartbeatBodies)).toEqual(['ok']);
      expect(heartbeatBodies[0]?.['watch']).toMatchObject({
        contextLimit: 300_000,
        sessions: 1,
        restarts: 0,
      });
      expect(watchNotices(events)).toEqual([]);
      // A job the watcher never acted on finishes with exactly the CLI's own metrics: no watcher counts (#1320).
      expect(finish.metrics).toEqual({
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
      });
    }, 30_000);
  });

  describe('the stall watcher: nudge, backoff, escalate (#1320 S2)', () => {
    const STALL = { noMarker: 16, recovers: 17, silent: 18 } as const;
    const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const backoffsOf = (clock: FakeClock): number[] => clock.armed.filter((ms) => ms < BELOW_SILENCE_MS);
    const isLog = (event: JobEventInput, line: string): boolean =>
      event.kind === 'log' && event.payload['line'] === line;
    const hasNotice = (events: readonly JobEventInput[], watch: string): boolean =>
      watchNotices(events).some((payload) => payload['watch'] === watch);

    it('nudges a step that ended without `next:` twice after 2 and 5 minutes, then escalates', async () => {
      const clock = new FakeClock(BELOW_SILENCE_MS);
      const { report, backend, finish, events, heartbeatBodies } = await replay('orchestrate', {
        job: { items: [STALL.noMarker] },
        clock,
      });

      expect(report).toEqual({ result: 'finished', reason: null, limit: null });
      expect(backend.launches).toHaveLength(3);
      const [first, ...nudges] = backend.launches.map((launch) => launch.argv);
      const sessionId = argvValue(nudges[0] ?? [], '--resume');
      expect(sessionId).toMatch(SESSION_ID);
      for (const argv of nudges) {
        expect(argvValue(argv, '--resume')).toBe(sessionId);
        expect(argvValue(argv, '-p')).toBe(STALL_PROMPT);
        expect(argvValue(argv, '--max-turns')).toBe('3');
        // The same launch controls as the step's own launch (fact 4).
        for (const control of [
          '--settings',
          '--setting-sources',
          '--strict-mcp-config',
          '--mcp-config',
          '--model',
        ]) {
          expect(argvValue(argv, control)).toBe(argvValue(first ?? [], control));
        }
        expect(disallowedOf(argv)).toEqual(disallowedOf(first ?? []));
      }
      expect(backoffsOf(clock)).toEqual([2 * MINUTE, 5 * MINUTE]);

      expect(finish.summary).toBe('CI is still running.');
      expect(finish.metrics).not.toHaveProperty('next');
      expect(finish.metrics).toMatchObject({ exitCode: 0, stall: 'escalated', nudges: 2 });
      const notices = watchNotices(events);
      expect(notices).toEqual([
        { watch: 'nudge', n: 1, reason: 'no-marker', backoffSeconds: 120 },
        { watch: 'nudge', n: 2, reason: 'no-marker', backoffSeconds: 300 },
        { watch: 'escalated', reason: 'no-marker', nudges: 2 },
      ]);
      expect(notices.every(isNumbersAndEnums)).toBe(true);
      expect(statesOf(heartbeatBodies)).toEqual(['ok', 'nudged', 'escalated']);
      expect(heartbeatBodies.at(-1)?.['watch']).toMatchObject({ state: 'escalated', nudges: 2, sessions: 1 });
      // Neither prompt nor the step's own text reaches a notice or a heartbeat.
      const wire = JSON.stringify([notices, heartbeatBodies]);
      expect(wire).not.toContain('Your previous turn');
      expect(wire).not.toContain('CI is still running');
    }, 60_000);

    it('finishes with next and stall nudged when the first nudge writes the line', async () => {
      const { backend, finish, events } = await replay('orchestrate', { job: { items: [STALL.recovers] } });

      expect(backend.launches).toHaveLength(2);
      expect(argvValue(backend.launches[1]?.argv ?? [], '-p')).toBe(STALL_PROMPT);
      expect(finish).toMatchObject({
        result: 'finished',
        metrics: { next: 'review', stall: 'nudged', nudges: 1 },
      });
      expect(hasNotice(events, 'escalated')).toBe(false);
    }, 60_000);

    it('escalates at once with maxNudges 0', async () => {
      const { backend, finish, events } = await replay('orchestrate', {
        job: { items: [STALL.noMarker] },
        config: { watch: { maxNudges: 0 } },
      });

      expect(backend.launches).toHaveLength(1);
      expect(finish.metrics).toMatchObject({ stall: 'escalated', nudges: 0 });
      expect(watchNotices(events)).toEqual([{ watch: 'escalated', reason: 'no-marker', nudges: 0 }]);
    }, 60_000);

    it('never nudges a task: its final message has no machine-checkable line', async () => {
      const { backend, finish, events } = await replay('task', { job: { items: [STALL.noMarker] } });

      expect(backend.launches).toHaveLength(1);
      expect(finish.result).toBe('finished');
      expect(finish.metrics).not.toHaveProperty('stall');
      expect(finish.metrics).not.toHaveProperty('nudges');
      expect(watchNotices(events)).toEqual([]);
    }, 60_000);

    it('reports a silent session at 10 minutes, kills it at 20 and resumes it with SILENT_PROMPT', async () => {
      const clock = new FakeClock();
      const { backend, finish, events, heartbeatBodies } = await replay('orchestrate', {
        job: { items: [STALL.silent] },
        clock,
        drive: async ({ events: sent, backend: running }) => {
          await until(
            () => sent().some((event) => isLog(event, 'running the test suite')),
            20_000,
            'the line',
          );
          clock.advance(10 * MINUTE);
          await until(() => hasNotice(sent(), 'silent'), 20_000, 'the silent notice');
          // Reported, not yet killed.
          expect(running.launches).toHaveLength(1);
          clock.advance(10 * MINUTE);
        },
      });

      expect(backend.launches).toHaveLength(2);
      const resumed = backend.launches[1]?.argv ?? [];
      expect(argvValue(resumed, '--resume')).toMatch(SESSION_ID);
      expect(argvValue(resumed, '-p')).toBe(SILENT_PROMPT);
      // A silence nudge continues the cut-off work under the role's own limit, not the stall nudge's 3 turns.
      expect(argvValue(resumed, '--max-turns')).toBe(
        argvValue(backend.launches[0]?.argv ?? [], '--max-turns'),
      );
      expect(finish).toMatchObject({
        result: 'finished',
        metrics: { next: 'review', stall: 'nudged', nudges: 1 },
      });
      expect(watchNotices(events)).toEqual([
        { watch: 'silent', seconds: 600 },
        { watch: 'nudge', n: 1, reason: 'silent', backoffSeconds: 0 },
      ]);
      expect(statesOf(heartbeatBodies)).toEqual(['ok', 'silent', 'nudged']);
      expect(
        heartbeatBodies.find((body) => (body['watch'] as { state?: string }).state === 'silent')?.['watch'],
      ).toMatchObject({
        silentForSeconds: 600,
      });
    }, 60_000);

    it('kills a silent session and fails it as stalled when no nudge is left', async () => {
      const clock = new FakeClock();
      const { report, backend, finish, events } = await replay('orchestrate', {
        job: { items: [STALL.silent] },
        config: { watch: { maxNudges: 0 } },
        clock,
        drive: async ({ events: sent }) => {
          await until(
            () => sent().some((event) => isLog(event, 'running the test suite')),
            20_000,
            'the line',
          );
          clock.advance(20 * MINUTE);
        },
      });

      expect(backend.launches).toHaveLength(1);
      expect(report).toEqual({ result: 'failed', reason: 'stalled', limit: null });
      expect(finish.metrics).toMatchObject({ reason: 'stalled', stall: 'escalated', nudges: 0 });
      expect(watchNotices(events)).toContainEqual({ watch: 'escalated', reason: 'silent', nudges: 0 });
    }, 60_000);

    it('on container only reports a silence: no kill, no resume (owner decision D6)', async () => {
      const clock = new FakeClock();
      const { report, backend, events } = await replay('orchestrate', {
        job: { items: [STALL.silent] },
        clock,
        backendKind: 'container',
        shutdownAfterMs: 8_000,
        drive: async ({ events: sent }) => {
          await until(
            () => sent().some((event) => isLog(event, 'running the test suite')),
            20_000,
            'the line',
          );
          clock.advance(10 * MINUTE);
          await until(() => hasNotice(sent(), 'silent'), 20_000, 'the silent notice');
          clock.advance(10 * MINUTE);
        },
      });

      expect(backend.launches).toHaveLength(1);
      expect(report).toEqual({ result: 'failed', reason: 'runner-shutdown', limit: null });
      expect(watchNotices(events)).toEqual([
        { watch: 'silent', seconds: 600 },
        { watch: 'restart-unavailable', reason: 'backend' },
      ]);
    }, 60_000);

    it('a refused heartbeat during the backoff ends the job with no nudge', async () => {
      const { report, backend, finish } = await replay('orchestrate', {
        job: { items: [STALL.noMarker] },
        // The backoff never passes on its own here: only the refused beat (the owner's Stop) can end it.
        clock: new FakeClock(),
        heartbeat: (_launches, state) =>
          state === 'nudged'
            ? problem(409, 'job-finished')
            : json(200, { leaseUntil: new Date(Date.now() + 300_000).toISOString() }),
        heartbeatMs: 200,
      });

      expect(backend.launches).toHaveLength(1);
      expect(report).toEqual({ result: 'failed', reason: 'lease-lost', limit: null });
      expect(finish.metrics).toMatchObject({ reason: 'lease-lost', stall: 'nudged', nudges: 1 });
    }, 60_000);
  });

  // #1326 S1: the usage-window report rides on the heartbeat; numbers and enums only; the structured reset pins a pause.
  describe('plan-limit readings (#1326)', () => {
    const LIMITS_REPORT = 20;
    const LIMITS_REJECTED = 21;
    type Reading = { window: string; status: string; utilization: number | null; resetsAt: string | null };
    type LimitsBody = { v: number; signIn: string; readings: Reading[] };
    const limitsOf = (body: Readonly<Record<string, unknown>>): LimitsBody | undefined =>
      body['limits'] as LimitsBody | undefined;
    const fiveHourOf = (limits: LimitsBody): Reading | undefined =>
      limits.readings.find((reading) => reading.window === 'five_hour');
    // The console bounds a reading's time to the real clock, so these jobs run on it too.
    const realClock = (): FakeClock => new FakeClock(BELOW_SILENCE_MS, Date.now());

    it('beats each changed report once, never an unchanged one, and the last before the finish', async () => {
      const { finish, events, heartbeatBodies, requests } = await replay('task', {
        job: { items: [LIMITS_REPORT] },
        clock: realClock(),
      });

      expect(finish.result).toBe('finished');
      const sent = heartbeatBodies.flatMap((body) => {
        const limits = limitsOf(body);
        return limits === undefined ? [] : [limits];
      });
      expect(sent.every((limits) => limits.v === 1 && limits.signIn === 'subscription')).toBe(true);
      const fiveHour = sent.map((limits) => fiveHourOf(limits)?.utilization);
      // Each value once; the repeated 0.42 event sent nothing.
      expect([...new Set(fiveHour)]).toEqual([0.42, 0.81, 0.85]);
      expect(fiveHour.filter((value) => value === 0.42)).toHaveLength(1);
      expect(sent[0]?.readings.map((reading) => reading.window)).toEqual(['five_hour', 'seven_day']);
      const lastLimits = requests.findLastIndex(
        (request) => request.url.endsWith('/heartbeat') && (request.body ?? '').includes('"limits"'),
      );
      const finishAt = requests.findIndex((request) => request.url.endsWith('/finish'));
      expect(lastLimits).toBeGreaterThan(-1);
      expect(lastLimits).toBeLessThan(finishAt);
      expect(events).toContainEqual({
        level: 'info',
        kind: 'notice',
        payload: { limits: 'first-reading', windows: 2, hasUtilization: 1 },
      });
      expect(events.some((event) => event.payload['limits'] === 'unknown-window')).toBe(false);
      const shape = logs.filter((line) => line.includes('first rate_limit_event shape'));
      expect(shape).toHaveLength(1);
      expect(shape[0]).toContain('rateLimitType:string');
      expect(shape[0]).toContain('unifiedWindows{five_hour{');
      // The shape log says names and types, never a value.
      expect(shape[0]).not.toMatch(/0\.42|allowed|five_hour:/);
    }, 30_000);

    it('resends an unflushed report on one last beat before the finish', async () => {
      let refusedFinal = false;
      const { finish, heartbeatBodies, requests } = await replay('task', {
        job: { items: [LIMITS_REPORT] },
        clock: realClock(),
        // The change beat of the final reading fails as an outage does; the report stays unflushed.
        heartbeat: (_launches, _state, body) => {
          const limits = limitsOf(body);
          if (!refusedFinal && limits !== undefined && fiveHourOf(limits)?.utilization === 0.85) {
            refusedFinal = true;
            return problem(503, 'unavailable');
          }
          return json(200, { leaseUntil: new Date(Date.now() + 300_000).toISOString() });
        },
      });

      expect(finish.result).toBe('finished');
      const finals = heartbeatBodies.filter((body) => {
        const limits = limitsOf(body);
        return limits !== undefined && fiveHourOf(limits)?.utilization === 0.85;
      });
      expect(finals).toHaveLength(2);
      const lastBeat = requests.findLastIndex((request) => request.url.endsWith('/heartbeat'));
      expect(lastBeat).toBeLessThan(requests.findIndex((request) => request.url.endsWith('/finish')));
    }, 30_000);

    it('drops a report the console refuses with 422 and keeps the lease with a beat without it', async () => {
      const { finish, heartbeatBodies } = await replay('task', {
        job: { items: [LIMITS_REPORT] },
        clock: realClock(),
        heartbeat: (_launches, _state, body) =>
          limitsOf(body) === undefined
            ? json(200, { leaseUntil: new Date(Date.now() + 300_000).toISOString() })
            : problem(422, 'job-heartbeat-invalid'),
      });

      expect(finish.result).toBe('finished');
      const withLimits = heartbeatBodies.filter((body) => limitsOf(body) !== undefined).length;
      const without = heartbeatBodies.filter((body) => limitsOf(body) === undefined).length;
      expect(withLimits).toBeGreaterThanOrEqual(3);
      expect(without).toBeGreaterThanOrEqual(withLimits);
      // A refused report is never retried: each value went once.
      const values = heartbeatBodies.flatMap((body) => {
        const limits = limitsOf(body);
        return limits === undefined ? [] : [fiveHourOf(limits)?.utilization];
      });
      expect(new Set(values).size).toBe(values.length);
    }, 30_000);

    it('pauses until the rejected window’s reset when the limit text names none (regression of the pause path)', async () => {
      const { report, finish, heartbeatBodies } = await replay('task', {
        job: { items: [LIMITS_REJECTED] },
        clock: realClock(),
      });

      const reset = heartbeatBodies
        .flatMap((body) => {
          const limits = limitsOf(body);
          return limits === undefined ? [] : [fiveHourOf(limits)];
        })
        .find((reading) => reading?.status === 'rejected')?.resetsAt;
      expect(reset).toEqual(expect.any(String));
      expect(report).toEqual({
        result: 'failed',
        reason: 'usage-limit',
        limit: { reason: 'usage-limit', retryAt: reset },
      });
      expect(finish.metrics).toMatchObject({
        reason: 'usage-limit',
        pattern: 'hit-your-limit',
        retryAt: reset,
      });
    }, 30_000);
  });
});
