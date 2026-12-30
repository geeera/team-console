import type { ClaimRunnerInput, PauseRunnerInput, RunnerSelfDto } from '@shared/contracts';
import { redactSecrets } from '@shared/redaction';
import type { IsolationBackend } from '../backends/backend';
import { MAX_PAUSE_MS } from '../budget/detect';
import {
  activePause,
  loadRunnerState,
  saveRunnerState,
  type RunnerPause,
  type RunnerState,
} from '../budget/state';
import type { ClaimOutcome } from '../client/runner-client';
import type { RunnerConfig } from '../config/config';
import { accessSourcesOf } from '../env/credential';
import { JobRegistry } from '../proxy/job-registry';
import { DECLARED_CHECKS, runCheck, type CheckConsole, type CheckRunDeps } from './run-check';
import { sweepPushLeftovers } from './job-pusher';
import { runJob, type JobConsole, type JobReport, type JobRunDeps } from './run-job';
import { scopeOfClaim, scopeOfConfig, scopeOfSelf, type RunnerScope } from './runner-scope';
import { Slots } from './slots';

/**
 * `run-once` and `run --loop` (architect note on #468, PR 2): claim, run, repeat. The local pause of decision 9 is
 * honoured before every claim, including across restarts (`state.json`). A claimed job runs in a slot (`slots.ts`) and the
 * loop claims again while a slot is free; today every backend has one slot, so one job runs at a time. The slot's
 * preflight runs before each claim, so a job never starts while the previous one's process remains.
 * The pause is mirrored to the console (#571) so its claim skips this runner too and Settings › Runners shows it.
 * The scope the runner holds itself to comes from the console (#775): `GET /runner/self` at the start and the scope
 * in every claim, never the enrol-time copy, so a change on Settings › Runners applies without a restart.
 * Every claim declares the checks this release runs (#1059); a check comes only from that claim poll, so it starts
 * after the previous job's cleanup and never beside a job (T14).
 */

export interface LoopConsole extends JobConsole, CheckConsole {
  claim(input?: ClaimRunnerInput): Promise<ClaimOutcome>;
  pause(input: PauseRunnerInput): Promise<void>;
  resume(): Promise<void>;
  /** Absent on a console that predates `/runner/self`; the loop then starts from the enrol-time copy. */
  self?(): Promise<RunnerSelfDto>;
}

export interface LoopDeps {
  readonly home: string;
  readonly config: RunnerConfig;
  readonly client: LoopConsole;
  /** One backend per job slot. */
  readonly slots: readonly IsolationBackend[];
  readonly sourceEnv: Readonly<Record<string, string | undefined>>;
  readonly log: (line: string) => void;
  readonly now: () => Date;
  readonly shutdown: AbortSignal;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly timing?: Pick<JobRunDeps, 'heartbeatMs' | 'flushMs' | 'minuteMs'>;
  /**
   * Called before each claim. `true` while no job runs ends the loop (`update.policy = auto` installed a release);
   * `true` beside a running job (`isIdle` false) holds claims back until the runner is idle, so the update can go in.
   */
  readonly beforeClaim?: (isIdle: boolean) => Promise<boolean>;
  /** The role keys of `review` jobs (#1104); the CLI opens them on the home's key store. */
  readonly reviewSigning?: JobRunDeps['reviewSigning'];
  /** The runner's push for `task` jobs (#1371); without it `/ops/push` answers 501. */
  readonly pushing?: JobRunDeps['pushing'];
  /** Read tokens for the runner's own fetch (#1695); without it the computer's own git access is used. */
  readonly reading?: JobRunDeps['reading'];
  /** A runner check's clock and time limit; specs only. */
  readonly checkTiming?: Pick<CheckRunDeps, 'clock' | 'armTimeout'>;
  /** What a job's launch is judged against (#1567); the runner's own when absent. */
  readonly launchControls?: JobRunDeps['launchControls'];
  /** Read before each job (#1612): `repository accept` works while the service runs. */
  readonly readRepositories?: JobRunDeps['readRepositories'];
  /** GitHub's word on a repository the console names (#1612); the live lookup when absent. */
  readonly repositoryLookup?: JobRunDeps['repositoryLookup'];
}

export type LoopEnd = 'ran' | 'idle' | 'paused' | 'shutdown' | 'updated';

const abortableSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, Math.max(0, ms));
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done);
  });

/** The loop's own lines pass the redactor, as every job line does: a claim error can quote what the console sent. */
const redactedLogOf =
  (deps: LoopDeps) =>
  (line: string): void =>
    deps.log(redactSecrets(line, 'loose'));

/**
 * The state after a job: a limit pauses and counts, a success resets the back-off, another failure keeps it. A pause in
 * force when the job ends came from a job beside it: only a limit that lasts longer changes it, and it counts once.
 */
export function stateAfter(state: RunnerState, report: JobReport): RunnerState {
  if (state.pause !== null) {
    return report.limit !== null && Date.parse(report.limit.retryAt) > Date.parse(state.pause.until)
      ? { ...state, pause: { reason: report.limit.reason, until: report.limit.retryAt } }
      : state;
  }
  if (report.limit !== null) {
    return {
      schema: 1,
      pause: { reason: report.limit.reason, until: report.limit.retryAt },
      limitStreak: state.limitStreak + 1,
    };
  }
  return report.result === 'finished'
    ? { schema: 1, pause: null, limitStreak: 0 }
    : { ...state, pause: null };
}

/** Room for the runner's clock running ahead of the console's: the console refuses an `until` past 24 h. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/** The pause as the console takes it: never further ahead than its 24 h bound, less the skew allowance. */
export function mirroredPauseOf(pause: RunnerPause, now: Date): PauseRunnerInput {
  const latest = now.getTime() + MAX_PAUSE_MS - CLOCK_SKEW_MS;
  return { reason: pause.reason, until: new Date(Math.min(Date.parse(pause.until), latest)).toISOString() };
}

/**
 * Posts the pause in force (or its end) when it differs from what was last mirrored. The local pause is the
 * enforcement, so a console that cannot be reached is logged and tried again on the next change, never fatal.
 */
async function mirrorPause(
  deps: LoopDeps,
  pause: RunnerPause | null,
  mirrored: RunnerPause | null,
): Promise<RunnerPause | null> {
  if (pause?.reason === mirrored?.reason && pause?.until === mirrored?.until) {
    return mirrored;
  }
  try {
    if (pause === null) {
      await deps.client.resume();
    } else {
      await deps.client.pause(mirroredPauseOf(pause, deps.now()));
    }
    return pause;
  } catch (error: unknown) {
    redactedLogOf(deps)(
      `could not ${pause === null ? 'clear the pause on' : 'mirror the pause to'} the console: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
    return mirrored;
  }
}

/**
 * The scope at the loop's start: the console's answer when it gives one, else the enrol-time copy (logged, so an
 * unreachable `/runner/self` is visible). A failure here is not fatal: the first claim brings the scope too.
 */
async function startingScope(deps: LoopDeps, log: (line: string) => void): Promise<RunnerScope> {
  if (deps.client.self === undefined) {
    return scopeOfConfig(deps.config);
  }
  try {
    const self = await deps.client.self();
    const scope = scopeOfSelf(self);
    log(
      `scope from the console: ${scope.projectScope}${scope.projects.length === 0 ? ' (no project yet)' : ` (${scope.projects.join(', ')})`}`,
    );
    return scope;
  } catch (error: unknown) {
    log(
      `could not read the scope from the console, using config.json until the first claim: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
    return scopeOfConfig(deps.config);
  }
}

/**
 * Every way out of the loop ends the jobs that still run: a stop asks them to, an error does too, and both wait. With one
 * slot nothing runs beside the loop but the job it waits for.
 */
export async function runLoop(mode: 'once' | 'loop', deps: LoopDeps): Promise<LoopEnd> {
  const slots = new Slots(deps.slots, redactedLogOf(deps));
  const leaving = new AbortController();
  try {
    return await claimAndRun(mode, deps, slots, AbortSignal.any([deps.shutdown, leaving.signal]));
  } finally {
    leaving.abort();
    await slots.allEnd();
  }
}

async function claimAndRun(
  mode: 'once' | 'loop',
  deps: LoopDeps,
  slots: Slots,
  jobShutdown: AbortSignal,
): Promise<LoopEnd> {
  const sleep = deps.sleep ?? abortableSleep;
  // A job's end is news: its slot is free, and it may have queued the next job.
  const rest = async (ms: number): Promise<void> => {
    if (slots.hasReports) {
      return;
    }
    await sleep(ms, AbortSignal.any([deps.shutdown, slots.nextEnd]));
  };
  const log = redactedLogOf(deps);
  const registry = new JobRegistry();
  let state = await loadRunnerState(deps.home);
  await sweepPushLeftovers(deps.home);
  let scope = await startingScope(deps, log);
  // Nothing mirrored yet in this process: a pause still in force from `state.json` is posted again on start.
  let mirrored: RunnerPause | null = null;
  let mirroring = Promise.resolve();
  // One after the other: a job announces its limit while the loop may be posting too.
  const mirror = (pause: RunnerPause | null): Promise<void> => {
    mirroring = mirroring.then(async () => {
      mirrored = await mirrorPause(deps, pause, mirrored);
    });
    return mirroring;
  };
  // The one place that changes the state: two jobs that end together are counted one after the other.
  const takeReports = async (): Promise<void> => {
    for (const report of slots.takeReports()) {
      state = stateAfter({ ...state, pause: activePause(state, deps.now()) }, report);
      await saveRunnerState(deps.home, state);
    }
    const pause = activePause(state, deps.now());
    // A running job may have announced a limit its report has not brought yet; a pause that ran out ends by itself.
    if (pause !== null || slots.liveCount === 0) {
      await mirror(pause);
    }
  };

  while (!deps.shutdown.aborted) {
    await takeReports();
    const pause = activePause(state, deps.now());
    if (pause !== null) {
      log(`paused (${pause.reason}) until ${pause.until}; not claiming`);
      if (mode === 'once') {
        return 'paused';
      }
      await rest(Date.parse(pause.until) - deps.now().getTime());
      continue;
    }
    const slot = slots.free();
    if (slot === null) {
      await slots.oneEnds();
      continue;
    }
    const isIdle = slots.liveCount === 0;
    if (deps.beforeClaim !== undefined && (await deps.beforeClaim(isIdle))) {
      if (isIdle) {
        return 'updated';
      }
      log('an update is waiting: no new job until the running ones end');
      await slots.allEnd();
      continue;
    }
    // A job that ended meanwhile may have met the usage limit, so its report comes before another claim.
    if (!(await slots.isReady(slot)) || slots.hasReports) {
      continue;
    }
    const claimedAt = deps.now();
    let claim: ClaimOutcome;
    try {
      claim = await deps.client.claim({
        accessSources: accessSourcesOf(deps.config.credential),
        // A check runs with no job beside it (T14), so none is asked for while one runs.
        ...(isIdle ? { checks: DECLARED_CHECKS } : {}),
      });
    } catch (error: unknown) {
      if (mode === 'once') {
        throw error;
      }
      log(`claim failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      await rest(deps.config.pollSeconds * 1000);
      continue;
    }
    if (claim.kind === 'idle') {
      if (mode === 'once') {
        return 'idle';
      }
      await rest(claim.retryAfterSeconds * 1000);
      continue;
    }
    if (claim.kind === 'check') {
      if (!isIdle) {
        log(`check ${claim.check.id} was not asked for beside a running job; not run`);
        await rest(deps.config.pollSeconds * 1000);
        continue;
      }
      log(`claimed check ${claim.check.id} (${claim.check.kind})`);
      await runCheck(claim.check, {
        home: deps.home,
        config: deps.config,
        client: deps.client,
        backend: slot.backend,
        log: deps.log,
        shutdown: deps.shutdown,
        sourceEnv: deps.sourceEnv,
        ...deps.checkTiming,
      });
      if (mode === 'once') {
        return 'ran';
      }
      continue;
    }
    const { job, jobToken, leaseSeconds, repository, teamConfig } = claim;
    log(`claimed job ${job.id} (${job.kind})`);
    if (claim.scope !== undefined) {
      scope = scopeOfClaim(claim.scope);
    }
    await slots.supersede(job.id);
    const { limitStreak } = state;
    const jobScope = scope;
    slots.start(slot, job.id, (superseded) =>
      runJob(
        job,
        jobToken,
        {
          home: deps.home,
          config: deps.config,
          client: deps.client,
          backend: slot.backend,
          registry,
          sourceEnv: deps.sourceEnv,
          log: deps.log,
          now: deps.now,
          shutdown: jobShutdown,
          superseded,
          limitStreak,
          claimedAt,
          leaseMs: leaseSeconds * 1000,
          scope: jobScope,
          repository,
          ...(deps.reviewSigning === undefined ? {} : { reviewSigning: deps.reviewSigning }),
          ...(deps.pushing === undefined ? {} : { pushing: deps.pushing }),
          ...(deps.reading === undefined ? {} : { reading: deps.reading }),
          ...(deps.launchControls === undefined ? {} : { launchControls: deps.launchControls }),
          ...(deps.readRepositories === undefined ? {} : { readRepositories: deps.readRepositories }),
          ...(deps.repositoryLookup === undefined ? {} : { repositoryLookup: deps.repositoryLookup }),
          announcePause: mirror,
          ...deps.timing,
        },
        teamConfig,
      ),
    );
    if (mode === 'once') {
      await slots.allEnd();
      await takeReports();
      // Throws what kept the slot from running its job.
      slots.free();
      return 'ran';
    }
  }
  await slots.allEnd();
  await takeReports();
  return 'shutdown';
}
