import { mkdir, realpath, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  CONSOLE_BLOCKED_REASON,
  JOB_LEASE_SECONDS,
  JOB_SUMMARY_MAX_LENGTH,
  isRepoFullName,
  isValidSlug,
  type RunnerIsolation,
  type FinishJobInput,
  type JobEventInput,
  type JobEventsResponse,
  type HeartbeatInput,
  type HeartbeatResponse,
  type JobWatchDto,
} from '@shared/contracts';
import { redactSecrets } from '@shared/redaction';
import {
  BackendError,
  type ExitStatus,
  type IsolationBackend,
  type RunningJob,
  type Sandbox,
} from '../backends/backend';
import { jobSocketPathOf } from '../backends/sandbox';
import { detectOutcome, type LimitReason } from '../budget/detect';
import type { RunnerPause } from '../budget/state';
import { launchPlanOf, teamConfigNoticeOf } from '../claude/job-team-config';
import { claudeLaunchArgv } from '../claude/launch-argv';
import { writeManagedSettings } from '../claude/managed-settings';
import { refuseProjectSettingsCommands } from '../claude/project-settings';
import { assertHostManagedSettings } from '../claude/host-managed-settings';
import { allowsChatAct, promptOf, toolControlsOf, withoutChatAct, withoutChatFiles } from '../claude/prompts';
import { withoutText, type StreamResult } from '../claude/stream-json';
import { stepNextMetricOf } from '../claude/step-next';
import { ConsoleRedirectedError, RunnerApiError, type ClaimedJob } from '../client/runner-client';
import { watchSettingsOf, type RunnerConfig } from '../config/config';
import { jobCredentialOf, type CredentialConfig } from '../env/credential';
import { scopeOfConfig, type RunnerScope } from './runner-scope';
import { DEFAULT_TOOLCHAIN_PATH, buildJobEnv } from '../env/env-builder';
import { jobGitEnvOf, runnerGitEnv, withReadToken } from '../git/git';
import { bundleArgsOf } from '../git/job-pack';
import { assertPatchedGit } from '../git/patched-git';
import {
  assertPluginAtLeast,
  chatActDecisionOf,
  chatFilesDecisionOf,
  type PluginCheckInput,
} from '../git/plugin-version';
import { gitHubRepositoryLookup, type GitHubRepositoryLookup } from '../client/github-repository';
import { projectRepositoryOf } from '../git/project-repository';
import { packMirror, prepareJobCode } from '../git/workspace';
import { JobLimits, limitResetOf, shapeLoggerOnce, signInOf } from '../limits/limits-state';
import type { StreamRateLimit } from '../limits/rate-limit-event';
import type { JobRegistry } from '../proxy/job-registry';
import { startJobSocket, type JobSocket, type ProxyForwarder } from '../proxy/socket-server';
import { assertCliFloor } from './claude-version';
import { EventQueue } from './event-queue';
import { JobEnd } from './job-end';
import { JobPusher, type JobPusherDeps } from './job-pusher';
import { runnerLaunchControls, type LaunchControls } from './launch-controls';
import { LeaseFence } from './lease-fence';
import { LaunchRefusal } from './refusal';
import { RepositoryReader, mayHoldReadToken, type ReadingDeps } from './repository-reader';
import { RoleKeyError, type RoleKeyring } from './role-keyring';
import { contextLimitOf } from '../watch/context-watch';
import { handoffFileOf } from '../watch/handoff';
import { JobWatch, runSessions, type SessionsOutcome } from '../watch/session-loop';

/**
 * One claimed job from `started` to `finish` (ADR 0006 "Run", ADR 0008 decisions 3–9; architect note on #468, PR 2):
 * the sandbox, mirror, clone, plugin and settings are prepared, the launch is refused on any env, credential or git
 * finding, the CLI runs with exactly the built env while a heartbeat holds the lease, and its stream becomes events.
 * It is killed at `maxMinutes`, on a lost lease (a refused heartbeat: the owner's cancel and Stop land here, ADR 0010),
 * when the console has accepted no heartbeat for almost a whole lease, and on shutdown. The job token is dropped from
 * the socket only after `finish`, and the sandbox is wiped whatever happened.
 */

export interface JobConsole extends ProxyForwarder {
  events(jobId: string, events: readonly JobEventInput[]): Promise<JobEventsResponse>;
  /** `input.watch` is the context watcher's report (#1320); a beat without one keeps the console's last. */
  heartbeat(jobId: string, input?: HeartbeatInput): Promise<HeartbeatResponse>;
  finish(jobId: string, input: FinishJobInput): Promise<void>;
}

/**
 * What one job reads of the runner's settings. An enrolled runner passes its `config.json`; an `actions-ephemeral` run
 * (#669) builds this from its env and the exchange, in memory only. `vcs` exists only here: config.json refuses it, so
 * a token never lands in a file.
 */
export type JobRunConfig = Pick<
  RunnerConfig,
  'apiUrl' | 'projectScope' | 'allowedProjects' | 'repositories' | 'toolchain' | 'env' | 'watch'
> & {
  readonly backend: RunnerIsolation;
  readonly credential?: CredentialConfig | undefined;
  /** The mirror fetch's read token for the upstream (an Actions run's `github.token`); the job never sees it. */
  readonly vcs?: { readonly readToken: string } | undefined;
};

export interface JobRunDeps {
  readonly home: string;
  readonly config: JobRunConfig;
  readonly client: JobConsole;
  readonly backend: IsolationBackend;
  readonly registry: JobRegistry;
  /** The runner's own environment: passthrough values and the runner's git only, never the job's env. */
  readonly sourceEnv: Readonly<Record<string, string | undefined>>;
  readonly log: (line: string) => void;
  readonly now: () => Date;
  /** Aborted on Ctrl-C / SIGTERM. */
  readonly shutdown: AbortSignal;
  /** Aborted when the console handed this job to this runner again: this attempt ends without another word about it. */
  readonly superseded?: AbortSignal;
  readonly limitStreak: number;
  /**
   * The scope the console answered last (#775): `GET /runner/self` at the loop's start, then each claim. The job's
   * project must be in its `projects`; without one the enrol-time copy in `config` is the fallback.
   */
  readonly scope?: RunnerScope;
  /** The claim's `repository`, unjudged (#1612): `projectRepositoryOf` decides whether this computer accepts it. */
  readonly repository?: unknown;
  /** `repositories` as config.json has them now, so an accepted repository needs no restart; `config`'s when absent. */
  readonly readRepositories?: () => Promise<RunnerConfig['repositories']>;
  /** GitHub's own word on a repository id; the live lookup by default. */
  readonly repositoryLookup?: GitHubRepositoryLookup;
  /**
   * Mirrors a limit's pause to the console before the finish (#596): the console leaves a limit failure out of the
   * project's failure streak only while the finishing runner holds a pause. Errors are the callee's to report.
   */
  readonly announcePause?: (pause: RunnerPause) => Promise<void>;
  /**
   * The key agent of a `review` job (#1104): the role keys and the enrolment audience a verdict names as its `env`.
   * Without it `/ops/sign-verdict` refuses every request (503 `role-key-unavailable`).
   */
  readonly reviewSigning?: { readonly keyring: RoleKeyring; readonly audience: string };
  /**
   * The runner's push of a `task` job's branch (#1371), on the `user` backend only. Without it, and for every other job,
   * `/ops/push` answers 501.
   */
  readonly pushing?: Pick<JobPusherDeps, 'console' | 'github' | 'gitOrigin'>;
  /**
   * Read tokens for the runner's own fetch of a repository the console names (#1695), only where the job cannot see the
   * runner's processes (`mayHoldReadToken`). Without it the computer's own git access is used.
   */
  readonly reading?: ReadingDeps;
  /** What the launch is judged against (#1567); the runner's own when absent. */
  readonly launchControls?: LaunchControls;
  readonly heartbeatMs?: number;
  /** The job's lease as the claim gave it; the contract's when absent. */
  readonly leaseMs?: number;
  /** When the claim was sent, which is where the lease starts; the job's start when absent. */
  readonly claimedAt?: Date;
  readonly flushMs?: number;
  /** One minute of `maxMinutes`; shorter in specs. */
  readonly minuteMs?: number;
  /**
   * Arms the max-minutes deadline: real `setTimeout`/`clearTimeout` by default. Specs may override this to fire
   * off an event (e.g. the backend's `launch` resolving) instead of a wall-clock margin, so the deadline always
   * lands on a running process regardless of how long setup took under load (#594).
   */
  readonly armDeadline?: (fire: () => void, ms: number) => () => void;
  /**
   * Arms the watchers' timers (#1320 S2: a session's silence checks, a nudge's backoff): real `setTimeout` by default.
   * Specs pass a fake clock with `now`, so minutes of silence or backoff pass without a spec sleeping.
   */
  readonly armWatchTimer?: (fire: () => void, ms: number) => () => void;
}

const armRealTimer = (fire: () => void, ms: number): (() => void) => {
  const id = setTimeout(fire, ms);
  return () => clearTimeout(id);
};

export type StopReason =
  'max-minutes' | 'runner-shutdown' | 'lease-lost' | 'console-unreachable' | 'superseded';

export interface JobReport {
  readonly result: FinishJobInput['result'];
  readonly reason: string | null;
  readonly limit: { readonly reason: LimitReason; readonly retryAt: string } | null;
}

const HEARTBEAT_MS = 60_000;
const FLUSH_MS = 2_000;
/** A token request still in flight (30 s), then three tries to revoke what it brought (10 s each), and the report. */
const TOKEN_END_MS = 75_000;

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function failed(summary: string, metrics: Record<string, unknown>): FinishJobInput {
  return { result: 'failed', summary: clip(summary, JOB_SUMMARY_MAX_LENGTH), metrics, acted: false };
}

/**
 * The console's answers that say the job is no longer this runner's to run: 409 (finished, cancelled or past its
 * lease), 404/410 (not this runner's job any more) and 401/403 (the runner or its hold on the job was revoked). A
 * cancelled job answers one of these on its next heartbeat, and that is the only signal a cancel sends the runner.
 */
const HEARTBEAT_REFUSALS: ReadonlySet<number> = new Set([401, 403, 404, 409, 410]);

/**
 * A refused heartbeat, as opposed to one that merely failed: a network error, a timeout, a 429 or a 5xx says nothing
 * about the job, so it is logged and the next beat tries again, until `LeaseFence` stops the job.
 */
const isHeartbeatRefused = (error: unknown): boolean =>
  error instanceof RunnerApiError && HEARTBEAT_REFUSALS.has(error.status);

/** A beat refused for its body: the console's 422, or the client's own contract check before sending. */
const isReportRefused = (error: unknown): boolean =>
  error instanceof RangeError || (error instanceof RunnerApiError && error.status === 422);

/** The first `rate_limit_event`'s shape, once per runner process (#1326: the live-shape check on the owner's runner). */
const logFirstShape = shapeLoggerOnce();

/**
 * `teamConfig` is the claim's resolved view, as it came off the wire: `undefined` when the claim carried none (an
 * older console, `ROLE_MODELS`), anything else is judged by the shared guard before it steers the launch.
 */
export async function runJob(
  job: ClaimedJob,
  jobToken: string,
  deps: JobRunDeps,
  teamConfig?: unknown,
): Promise<JobReport> {
  const { backend, client, config, registry } = deps;
  const log = (line: string): void => deps.log(redactSecrets(`job ${job.id}: ${line}`, 'loose'));
  const reportError = (error: unknown): void => {
    log(error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error');
  };
  registry.register(
    {
      id: job.id,
      projectSlug: job.projectSlug,
      kind: job.kind,
      role: job.role,
      review: job.kind === 'review' ? (job.review ?? null) : null,
    },
    jobToken,
  );
  const events = new EventQueue(client, job.id, reportError, deps.flushMs ?? FLUSH_MS);

  let stopReason: StopReason | null = null;
  let running: RunningJob | null = null;
  // Aborted with the stop: between processes (a nudge's backoff) there is nothing to kill, so the loop listens.
  const stopping = new AbortController();
  const stop = (reason: StopReason): void => {
    if (stopReason !== null) {
      return;
    }
    stopReason = reason;
    stopping.abort();
    log(`stopping: ${reason}`);
    if (running !== null) {
      backend.kill(running).catch(reportError);
    }
  };
  const onShutdown = (): void => stop('runner-shutdown');
  deps.shutdown.addEventListener('abort', onShutdown);
  const onSuperseded = (): void => {
    // The console tells the attempts apart by nothing the runner sends, so whatever this one still said would count for
    // the new one: its socket, beats, events and finish end here.
    registry.drop(job.id);
    clearInterval(heartbeat);
    events.discard();
    stop('superseded');
  };
  deps.superseded?.addEventListener('abort', onSuperseded);
  // Set once the CLI is about to start; every beat from then on carries the watch state (#1320).
  let jobWatch: JobWatch | null = null;
  // #1326: the usage-window report rides on the beat whenever it says something the console does not have yet.
  const limits = new JobLimits(signInOf(config.credential?.kind), deps.now);
  const lease = new LeaseFence({
    leaseMs: deps.leaseMs ?? JOB_LEASE_SECONDS * 1000,
    now: deps.now,
    heldFrom: deps.claimedAt,
    onLapse: () => stop('console-unreachable'),
  });
  const sendBeat = async (input: HeartbeatInput): Promise<void> => {
    // The CLI's last output is still read after the kill, and a limit in it asks for a beat.
    if (deps.superseded?.aborted) {
      return;
    }
    const sentAt = deps.now();
    try {
      await client.heartbeat(job.id, input);
      lease.held(sentAt);
      if (input.limits !== undefined) {
        limits.flushed(input.limits);
      }
    } catch (error: unknown) {
      reportError(error);
      if (isHeartbeatRefused(error)) {
        stop('lease-lost');
        return;
      }
      // A report the console (or the client's own check) refuses is dropped, never resent with every beat: the
      // lease must not lapse over a reading.
      if (input.limits !== undefined && isReportRefused(error)) {
        limits.flushed(input.limits);
        await sendBeat(input.watch === undefined ? {} : { watch: input.watch });
      }
    }
  };
  const beat = (watch?: JobWatchDto): void => {
    const report = limits.pending();
    sendBeat({
      ...(watch === undefined ? {} : { watch }),
      ...(report === undefined ? {} : { limits: report }),
    }).catch(reportError);
  };
  const heartbeat = setInterval(() => {
    beat(jobWatch?.dto());
  }, deps.heartbeatMs ?? HEARTBEAT_MS);
  const noticed = new Set<'first-reading' | 'unknown-window'>();
  const observeRateLimit = (event: StreamRateLimit): void => {
    logFirstShape(event, log);
    if (!noticed.has('first-reading')) {
      noticed.add('first-reading');
      const hasUtilization =
        event.utilization !== null || event.windows.some((window) => window.utilization !== null);
      events.push({
        level: 'info',
        kind: 'notice',
        payload: {
          limits: 'first-reading',
          windows: event.windows.length,
          hasUtilization: hasUtilization ? 1 : 0,
        },
      });
    }
    if (event.unknown > 0 && !noticed.has('unknown-window')) {
      noticed.add('unknown-window');
      events.push({ level: 'warn', kind: 'notice', payload: { limits: 'unknown-window' } });
    }
    if (limits.observe(event)) {
      beat(jobWatch?.dto());
    }
  };
  const armDeadline = deps.armDeadline ?? armRealTimer;
  const disarmDeadline = armDeadline(() => stop('max-minutes'), job.maxMinutes * (deps.minuteMs ?? 60_000));

  // Every way the job ends runs these once its processes are gone; register a step as soon as there is something to end.
  const end = new JobEnd(reportError);
  let sandbox: Sandbox | null = null;
  let socket: JobSocket | null = null;
  let finish: FinishJobInput;
  let limit: JobReport['limit'] = null;
  try {
    await client.events(job.id, [
      {
        level: 'info',
        kind: 'started',
        payload: { kind: job.kind, attempt: job.attempt, backend: backend.kind },
      },
    ]);
    if (deps.shutdown.aborted) {
      stop('runner-shutdown');
    }

    // Everything a launch may be refused on is judged before the CLI starts.
    const controls = deps.launchControls ?? runnerLaunchControls();
    const kind = controls.launchOf(job.kind);
    // The container backend's CLI reads the image's managed folder, which the Dockerfile pins, not the host's.
    const assertManagedSettings = async (): Promise<void> => {
      if (backend.kind !== 'container') {
        await assertHostManagedSettings(controls.managedSettings);
      }
    };
    if (!isValidSlug(job.projectSlug)) {
      throw new LaunchRefusal('repository-not-configured', 'the job names no valid project slug');
    }
    // The runner enforces its own project scope, whatever the console's claim filter let through: the scope the
    // console answered last (#775), never the copy `enrol` wrote, so a change on Settings needs no restart.
    const scope = deps.scope ?? scopeOfConfig(config);
    if (!scope.projects.includes(job.projectSlug)) {
      throw new LaunchRefusal(
        'project-not-allowed',
        `${job.projectSlug} is not among the projects this runner serves (${scope.source}: ${scope.projectScope})`,
      );
    }
    const plan = launchPlanOf(job.role, teamConfig);
    events.push({ level: 'info', kind: 'notice', payload: teamConfigNoticeOf(plan) });
    let reader: RepositoryReader | undefined;
    if (deps.reading !== undefined && mayHoldReadToken(backend)) {
      const opened = new RepositoryReader({
        ...deps.reading,
        jobId: job.id,
        stopped: stopping.signal,
        sourceEnv: deps.sourceEnv,
        notice: (payload) => events.push({ level: 'info', kind: 'notice', payload }),
        onError: reportError,
      });
      reader = opened;
      // Registered before a token is asked for, so that whatever ends the job ends the token.
      end.add('ending the read token', () => opened.close(), TOKEN_END_MS);
      stopping.signal.addEventListener('abort', () => {
        opened.revoke().catch(reportError);
      });
    }
    const publicLookup = deps.repositoryLookup ?? gitHubRepositoryLookup();
    const repository = await projectRepositoryOf({
      home: deps.home,
      slug: job.projectSlug,
      readConfigured: deps.readRepositories ?? (async () => config.repositories),
      offered: deps.repository,
      lookup: reader?.lookupOr(publicLookup) ?? publicLookup,
      onAccepted: ({ id, fullName }, renamed) => {
        events.push({
          level: 'info',
          kind: 'notice',
          payload: { repository: renamed ? 'renamed' : 'accepted', id, fullName },
        });
      },
    });
    const upstream = repository.url;
    await readySigning(job, upstream, deps, events);
    const runnerGit = runnerGitEnv(deps.sourceEnv);
    const pushing = job.kind === 'task' && backend.kind === 'user' ? deps.pushing : undefined;
    if (pushing !== undefined) {
      await assertPatchedGit(runnerGit);
    }
    const credential = await jobCredentialOf(deps.home, config.credential, config.backend, deps.sourceEnv);
    await assertManagedSettings();
    const prepared = await backend.prepare({ jobId: job.id, projectSlug: job.projectSlug });
    sandbox = prepared;
    // No limit: a settle left running would sweep what the next job of this user is just writing.
    end.add(
      'settling the sandbox',
      async () => {
        for (const payload of (await backend.settle?.(prepared)) ?? []) {
          events.push({ level: 'warn', kind: 'notice', payload });
        }
      },
      null,
    );
    const socketPath = jobSocketPathOf(sandbox);
    const toolchainPath = config.toolchain?.path ?? DEFAULT_TOOLCHAIN_PATH;
    const claudeCommand = config.toolchain?.claude ?? 'claude';
    const handoffFile = handoffFileOf(sandbox.socketDir);
    const { env, passedThrough } = buildJobEnv({
      jobId: job.id,
      jobToken,
      projectSlug: job.projectSlug,
      consoleUrl: config.apiUrl,
      socketPath,
      handoffFile,
      home: sandbox.home,
      tmp: sandbox.tmp,
      toolchainPath,
      dispatch: job.dispatch,
      credential,
      accessSource: plan.accessSource,
      passthrough: config.env?.passthrough ?? [],
      givesPassthrough: kind.takesPassthrough === true,
      source: deps.sourceEnv,
    });
    const gitEnvs = {
      jobGit: backend.jobGit,
      dirMode: backend.sharedDirMode,
      // Only the mirror fetch carries the token; the clone is made from the mirror with the job's env.
      runner: config.vcs === undefined ? runnerGit : withReadToken(runnerGit, upstream, config.vcs.readToken),
      job: jobGitEnvOf(runnerGit, sandbox.home),
    };
    const settingsPath = await writeManagedSettings(sandbox.root, plan.settings);
    // The last step before the fetch, so that a token no lookup above needed is asked for only now.
    const fetchHome = join(sandbox.root, 'fetch-home');
    await mkdir(fetchHome, { mode: 0o700 });
    const access =
      repository.accepted === null
        ? null
        : ((await reader?.accessTo(repository.accepted, fetchHome)) ?? null);
    const { mirror, plugin: pluginSource } = await prepareJobCode({
      home: deps.home,
      slug: job.projectSlug,
      upstream,
      sandbox,
      envs: {
        ...gitEnvs,
        upstream: access ?? { env: gitEnvs.runner, signal: stopping.signal, noAccess: reader?.noAccess },
      },
      fetched: async () => {
        await reader?.fetched();
        await rm(fetchHome, { recursive: true, force: true });
        if (access !== null) {
          await packMirror(deps.home, job.projectSlug, runnerGit).catch(reportError);
        }
      },
      open: () => backend.open(prepared),
    });
    await refuseProjectSettingsCommands(sandbox.clone);
    const pluginRoot = pluginSource.root;
    const pluginCheck: PluginCheckInput = {
      mirror,
      source: pluginSource,
      clone: sandbox.clone,
      skillPath: `.claude/skills/${kind.skill}/SKILL.md`,
      runnerEnv: gitEnvs.job,
      jobEnv: gitEnvs.job,
      jobGit: gitEnvs.jobGit,
      log,
    };
    if (kind.minPlugin !== undefined) {
      await assertPluginAtLeast(pluginCheck, kind.minPlugin);
    }
    // `chat act` only with a plugin that makes its own end marker, judged on what the turn runs (the clone).
    let launchKind = kind;
    if (allowsChatAct(kind)) {
      const chatAct = await chatActDecisionOf(pluginCheck);
      if (!chatAct.allowed) {
        launchKind = withoutChatAct(kind);
      }
      events.push({
        level: chatAct.allowed ? 'info' : 'warn',
        kind: 'notice',
        payload: chatAct.allowed ? { chatAct: 'allowed' } : { chatAct: 'withheld', reason: chatAct.reason },
      });
      // A later release than `chat act` needs, so a plugin refused above is not judged twice.
      const chatFiles = chatAct.allowed ? await chatFilesDecisionOf(pluginCheck) : chatAct;
      if (!chatFiles.allowed) {
        launchKind = withoutChatFiles(launchKind);
      }
      events.push({
        level: chatFiles.allowed ? 'info' : 'warn',
        kind: 'notice',
        payload: chatFiles.allowed
          ? { chatFiles: 'allowed' }
          : { chatFiles: 'withheld', reason: chatFiles.reason },
      });
    }
    // `files get` prints the path with its links resolved. The job's root is the runner's own and the temp folder in it
    // the job user's, so only the root is resolved. In a container the folder is mounted under the path as it is.
    const tempFolder =
      backend.kind === 'container' ? sandbox.tmp : join(await realpath(sandbox.root), basename(sandbox.tmp));
    if (passedThrough.length > 0) {
      events.push({ level: 'warn', kind: 'notice', payload: { passthrough: passedThrough } });
    }
    const projectCalls = watchProjectCalls(client);
    let pusher: JobPusher | undefined;
    if (pushing !== undefined) {
      const connected = new JobPusher({
        ...pushing,
        home: deps.home,
        job,
        isolation: backend.kind,
        mirror,
        upstreamRepo: githubRepoOfUpstream(upstream),
        bundle: () => bundleOfClone(backend, prepared, gitEnvs.job),
        sourceEnv: deps.sourceEnv,
        onError: reportError,
      });
      pusher = connected;
      end.add('closing the push', () => connected.close(), TOKEN_END_MS);
      // A stop does not wait for the job's processes to die: the token is revoked at once.
      stopping.signal.addEventListener('abort', () => {
        connected.close().catch(reportError);
      });
    }
    socket = await startJobSocket({
      socketPath,
      job: { id: job.id, projectSlug: job.projectSlug },
      registry,
      forwarder: projectCalls.forwarder,
      socketMode: sandbox.socketMode,
      notice: async (_jobId, notice) => {
        events.push({ level: 'warn', kind: 'notice', payload: { ...notice } });
      },
      keyAgent:
        deps.reviewSigning === undefined
          ? undefined
          : { audience: deps.reviewSigning.audience, now: deps.now },
      onSigned: (_jobId, signed) => {
        events.push({ level: 'info', kind: 'notice', payload: { keyAgent: 'signed', ...signed } });
      },
      pusher,
      onPushed: (_jobId, pushed) => {
        events.push({ level: 'info', kind: 'notice', payload: { push: 'pushed', ...pushed } });
      },
      onError: reportError,
    });

    if (stopReason !== null) {
      finish = failed(`Stopped before the launch: ${String(stopReason)}`, { reason: stopReason });
    } else {
      const watchSettings = watchSettingsOf(config);
      const startedWatch = new JobWatch(contextLimitOf(plan.model, watchSettings.contextTokens), deps.now);
      jobWatch = startedWatch;
      const outcome = await runSessions(
        {
          prompt: promptOf({ job, pluginRoot, launch: kind }),
          maxTurns: plan.maxTurns ?? undefined,
          limit: startedWatch.limit,
          maxRestarts: watchSettings.maxRestarts,
          canRestart: backend.kind === 'user' || backend.kind === 'none',
          handoffFile,
          job: { kind: job.kind, attempt: job.attempt, items: job.items },
          startedAt: deps.now(),
          stall: {
            silentMinutes: watchSettings.silentMinutes,
            stallMinutes: watchSettings.stallMinutes,
            maxNudges: watchSettings.maxNudges,
          },
        },
        {
          // Every session, resumed or fresh, is built by the one argv builder from the same controls (#639, #1320).
          launch: async (session) => {
            // Judged again before every session: the host or its CLI can change between two of one job.
            await assertCliFloor(
              { backend, sandbox: prepared, command: claudeCommand, path: toolchainPath, reportError },
              controls.cliFloor,
            );
            // Last before the launch: the version probe takes time in which the host's settings could change.
            await assertManagedSettings();
            const launched = await backend.launch(prepared, {
              command: claudeCommand,
              argv: claudeLaunchArgv({
                prompt: session.prompt,
                model: plan.model,
                settingsPath,
                ...(session.maxTurns === undefined ? {} : { maxTurns: session.maxTurns }),
                ...toolControlsOf(launchKind, { pluginRoot, tempFolder }),
                ...(session.resume === undefined ? {} : { resume: session.resume }),
              }),
              env,
              cwd: prepared.clone,
              maxMinutes: job.maxMinutes,
              readOnly: { plugin: pluginRoot, managedSettings: settingsPath },
            });
            running = launched;
            // A stop that fired while the spawn was awaited found nothing to kill; without this the job outlives it.
            if (stopReason !== null) {
              backend.kill(launched).catch(reportError);
            }
            return launched;
          },
          kill: (target) => backend.kill(target),
          push: (...pushed) =>
            events.push(...(kind.keepsTextPrivate === true ? withoutText(pushed) : pushed)),
          report: (watch) => beat(watch),
          observeRateLimit,
          stopped: () => stopReason !== null,
          stopSignal: stopping.signal,
          reportError,
          now: deps.now,
          armTimer: deps.armWatchTimer ?? armRealTimer,
          limitStreak: deps.limitStreak,
        },
        startedWatch,
      );
      ({ finish, limit } = finishOf(
        outcome,
        { kind: job.kind, keepsTextPrivate: kind.keepsTextPrivate === true },
        events,
        deps,
        stopReason,
        limitResetOf(limits.current()),
      ));
      if (stopReason === null && limit === null && projectCalls.blocked()) {
        finish = consoleBlocked(finish);
      }
    }
  } catch (error: unknown) {
    if (error instanceof LaunchRefusal) {
      log(`launch refused: ${error.reason}`);
      events.push({
        level: 'error',
        kind: 'notice',
        payload: { refused: error.reason, detail: clip(error.message, 500) },
      });
      finish = failed(`Launch refused: ${error.message}`, { reason: error.reason });
    } else if (stopping.signal.aborted && error === stopping.signal.reason) {
      finish = failed(`Stopped before the launch: ${String(stopReason)}`, { reason: stopReason });
    } else {
      reportError(error);
      finish = failed('The runner failed while preparing or running the job.', {
        reason: stopReason ?? 'runner-error',
      });
    }
  } finally {
    clearInterval(heartbeat);
    disarmDeadline();
    lease.disarm();
    deps.shutdown.removeEventListener('abort', onShutdown);
  }

  await end.run();
  if (limit !== null && deps.announcePause !== undefined) {
    await deps.announcePause({ reason: limit.reason, until: limit.retryAt }).catch(reportError);
  }
  // #1326: a reading the console does not have yet goes on one last beat, while the job still holds its lease.
  const unflushed = limits.pending();
  const isSuperseded = deps.superseded?.aborted === true;
  if (
    unflushed !== undefined &&
    !isSuperseded &&
    stopReason !== 'lease-lost' &&
    stopReason !== 'console-unreachable'
  ) {
    const watch = jobWatch?.dto();
    await sendBeat({ ...(watch === undefined ? {} : { watch }), limits: unflushed });
  }
  try {
    await events.close();
    if (deps.superseded?.aborted !== true) {
      await client.finish(job.id, finish);
    }
  } catch (error: unknown) {
    reportError(error);
  } finally {
    // Only now: a job's call on the socket keeps working until the console has its finish.
    registry.drop(job.id);
    await socket?.close().catch(reportError);
    if (sandbox !== null) {
      await backend.cleanup(sandbox).catch(reportError);
    }
  }
  const reason = typeof finish.metrics['reason'] === 'string' ? finish.metrics['reason'] : null;
  log(`${finish.result}${reason === null ? '' : ` (${reason})`}`);
  return { result: finish.result, reason, limit };
}

/**
 * The job's forwarder, and whether its last project call was turned away before the console (#1616). The last one, so a
 * single redirect that later calls got past does not fail a job that did its work.
 */
function watchProjectCalls(client: ProxyForwarder): {
  readonly forwarder: ProxyForwarder;
  readonly blocked: () => boolean;
} {
  let blocked = false;
  const watched = async <T>(call: Promise<T>): Promise<T> => {
    try {
      const answer = await call;
      blocked = false;
      return answer;
    } catch (error: unknown) {
      blocked = error instanceof ConsoleRedirectedError;
      throw error;
    }
  };
  return {
    blocked: () => blocked,
    forwarder: {
      forwardForProject: (job, request) => watched(client.forwardForProject(job, request)),
      forwardFile: (job, request) => watched(client.forwardFile(job, request)),
      forwardForRunnerJob: (request) => client.forwardForRunnerJob(request),
    },
  };
}

/** The job's user writes its clone's new commits to a pipe; the runner itself runs no git in the clone. */
async function bundleOfClone(
  backend: IsolationBackend,
  sandbox: Sandbox,
  env: Readonly<Record<string, string>>,
): ReturnType<JobPusherDeps['bundle']> {
  if (backend.launchCheck === undefined) {
    throw new BackendError(`the ${backend.kind} backend cannot hand over a job's commits`);
  }
  return await backend.launchCheck(sandbox, {
    command: 'git',
    argv: bundleArgsOf(sandbox.clone),
    env,
    cwd: '/',
  });
}

/** The CLI can exit 0 after telling nobody it could not answer, so the finish says it instead. */
function consoleBlocked(finish: FinishJobInput): FinishJobInput {
  return failed('The console address answered the job with a redirect to a sign-in page.', {
    ...finish.metrics,
    reason: CONSOLE_BLOCKED_REASON,
  });
}

/** `owner/name` when the upstream is a GitHub https URL, as the console's registry spells it; else null. */
export function githubRepoOfUpstream(upstream: string): string | null {
  let url: URL;
  try {
    url = new URL(upstream);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'github.com' ||
    url.username !== '' ||
    url.password !== ''
  ) {
    return null;
  }
  const repo = url.pathname.replace(/^\//, '').replace(/\.git$/, '');
  return isRepoFullName(repo) ? repo : null;
}

/**
 * A `review` job's role key, made ready before the launch (#1104): generated at the first review of its role,
 * registered unless the console already lists it live, then attached to the job's registry entry alone. A key that
 * cannot be made ready does not stop the review: the job still runs and posts what it can (the GitHub review, D4),
 * its sign requests are refused, and the notice says why (the reason and the role, never a key).
 */
async function readySigning(
  job: ClaimedJob,
  upstream: string,
  deps: JobRunDeps,
  events: EventQueue,
): Promise<void> {
  const review = job.kind === 'review' ? job.review : undefined;
  if (review === undefined || deps.reviewSigning === undefined) {
    if (job.kind === 'review') {
      events.push({
        level: 'warn',
        kind: 'notice',
        payload: {
          roleKey: 'unavailable',
          reason: review === undefined ? 'review-target-missing' : 'key-agent-off',
        },
      });
    }
    return;
  }
  if (job.role !== review.role) {
    events.push({
      level: 'warn',
      kind: 'notice',
      payload: { roleKey: 'unavailable', reason: 'role-mismatch' },
    });
    return;
  }
  const { keyring } = deps.reviewSigning;
  try {
    const { key, readiness } = await keyring.keyFor(review.role);
    deps.registry.attachSigning(job.id, { key, repo: githubRepoOfUpstream(upstream) });
    events.push({
      level: 'info',
      kind: 'notice',
      payload: { roleKey: readiness, role: key.role, roleKeyId: key.id, store: keyring.storeKind },
    });
  } catch (error: unknown) {
    if (!(error instanceof RoleKeyError)) {
      throw error;
    }
    deps.log(redactSecrets(`job ${job.id}: role key not ready: ${error.message}`, 'loose'));
    events.push({
      level: 'warn',
      kind: 'notice',
      payload: {
        roleKey: 'unavailable',
        role: review.role,
        reason: error.reason,
        detail: clip(error.message, 500),
      },
    });
  }
}

/** How the job ended, from its last process and the usage summed over its sessions. */
/** Why a session failed, told without its words. */
function wordlessFailureOf(final: StreamResult | null, exitCode: number | null): string {
  const error = final?.apiError ?? null;
  if (error === null) {
    return `The CLI exited with ${String(exitCode)}.`;
  }
  return `The Claude API refused the request: ${error.code}${error.status === null ? '' : ` (${String(error.status)})`}.`;
}

function finishOf(
  outcome: SessionsOutcome,
  { kind, keepsTextPrivate }: { readonly kind: ClaimedJob['kind']; readonly keepsTextPrivate: boolean },
  events: EventQueue,
  deps: JobRunDeps,
  stopped: StopReason | null,
  rateLimitResetAt: Date | null,
): { finish: FinishJobInput; limit: JobReport['limit'] } {
  const { status, metrics } = outcome;
  const exit: Pick<ExitStatus, 'exitCode' | 'signal'> = { exitCode: status.exitCode, signal: status.signal };
  const final: StreamResult | null = outcome.result;
  const words = keepsTextPrivate ? '' : (final?.text ?? '');
  if (stopped !== null) {
    return {
      finish: failed(`Stopped: ${stopped}`, { reason: stopped, ...exit, ...metrics }),
      limit: null,
    };
  }
  const detected = detectOutcome({
    exitCode: status.exitCode,
    result: final,
    texts: outcome.texts,
    limitStreak: deps.limitStreak,
    now: deps.now(),
    rateLimitResetAt,
  });
  switch (detected.kind) {
    case 'success':
      return {
        finish: {
          result: 'finished',
          summary: clip(words, JOB_SUMMARY_MAX_LENGTH),
          metrics: { exitCode: 0, ...metrics, ...stepNextMetricOf(kind, final?.text ?? '') },
          acted: false,
        },
        limit: null,
      };
    case 'limit': {
      const retryAt = detected.retryAt.toISOString();
      events.push({ level: 'warn', kind: 'paused', payload: { reason: detected.reason, retryAt } });
      return {
        finish: failed(`Claude ${detected.reason}: the runner pauses until ${retryAt}.`, {
          reason: detected.reason,
          retryAt,
          pattern: detected.pattern,
          ...exit,
          ...metrics,
        }),
        limit: { reason: detected.reason, retryAt },
      };
    }
    case 'failed':
      // A session the stall watcher killed after its nudges were spent has no result: say so, not "exited with null".
      if (outcome.escalated === 'silent' && (final === null || final.text === '')) {
        return {
          finish: failed('The session stayed silent past the stall limit and its nudges were spent.', {
            reason: 'stalled',
            ...exit,
            ...metrics,
          }),
          limit: null,
        };
      }
      return {
        finish: failed(words === '' ? wordlessFailureOf(final, status.exitCode) : words, {
          reason: 'exit',
          ...exit,
          ...metrics,
        }),
        limit: null,
      };
  }
}
