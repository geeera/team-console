import {
  CommandNotExecutableError,
  type IsolationBackend,
  type RunningProcess,
  type Sandbox,
} from '../backends/backend';
import { CLAUDE_CLI_FLOOR, meetsCliFloor } from '../claude/cli-floor';
import { buildCheckEnv } from '../env/env-builder';
import { LaunchRefusal } from './refusal';
import { claudeVersionOf, readCapped } from './run-check';

/**
 * The CLI floor of a kind with a command list (#1567): before every launch, fresh, resumed or restarted, the runner
 * runs `<claude> --version` the way the launch will find the CLI (the same command and PATH, the job's user and
 * sandbox, through the backend's check launch) and starts the session only on the floor or later. An update between
 * two sessions of one job is caught at the next launch. A version that cannot be read is a refusal, never a pass.
 */

export const CLI_VERSION_TIMEOUT_MS = 30_000;
const STREAM_DRAIN_MS = 2_000;

export interface CliVersionProbe {
  readonly backend: IsolationBackend;
  readonly sandbox: Sandbox;
  /** The launch's command (`toolchain.claude`) and PATH, exactly as the launch passes them. */
  readonly command: string;
  readonly path: string;
  readonly timeoutMs?: number;
  /** Arms the time limit; real timers by default. */
  readonly armTimeout?: (fire: () => void, ms: number) => () => void;
  /** Where a failed kill of a probe that did not answer is reported. */
  readonly reportError: (error: unknown) => void;
}

const armRealTimer = (fire: () => void, ms: number): (() => void) => {
  const id = setTimeout(fire, ms);
  return () => clearTimeout(id);
};

const refuse = (detail: string, floor: string): LaunchRefusal =>
  new LaunchRefusal(
    'claude-version-refused',
    `${detail}; this kind needs Claude CLI ${floor} or later, the version its command list was checked on`,
  );

async function versionOutput(
  probe: CliVersionProbe,
  running: RunningProcess,
  floor: string,
): Promise<string> {
  const output = readCapped(running.stdout);
  let timedOut = false;
  let markStuck: () => void = () => undefined;
  const stuck = new Promise<null>((resolve) => {
    markStuck = () => resolve(null);
  });
  const disarm = (probe.armTimeout ?? armRealTimer)(() => {
    timedOut = true;
    probe.backend.kill(running).catch((error: unknown) => {
      probe.reportError(error);
      markStuck();
    });
  }, probe.timeoutMs ?? CLI_VERSION_TIMEOUT_MS);
  try {
    const status = await Promise.race([running.exited, stuck]);
    if (status === null) {
      throw refuse('claude --version did not answer in time and could not be stopped', floor);
    }
    // A child that left the pipe open must not hold the launch: the drain is bounded.
    await Promise.race([
      output.done,
      new Promise<void>((resolve) => setTimeout(resolve, STREAM_DRAIN_MS).unref()),
    ]);
    running.stdout.destroy();
    if (timedOut) {
      throw refuse('claude --version did not answer in time', floor);
    }
    if (status.exitCode !== 0) {
      throw refuse(`claude --version exited ${String(status.exitCode)}`, floor);
    }
    return output.text();
  } finally {
    disarm();
  }
}

/** The CLI's version as the launch will find it; refuses when it is unreadable or below `floor`. */
export async function assertCliFloor(
  probe: CliVersionProbe,
  floor: string = CLAUDE_CLI_FLOOR,
): Promise<string> {
  const { backend, sandbox } = probe;
  if (backend.launchCheck === undefined) {
    throw refuse(`the ${backend.kind} backend cannot read the CLI's version`, floor);
  }
  const env = buildCheckEnv({ path: probe.path, home: sandbox.home, tmp: sandbox.tmp });
  let running: RunningProcess;
  try {
    running = await backend.launchCheck(sandbox, {
      command: probe.command,
      argv: ['--version'],
      env: { ...env },
      cwd: sandbox.home,
    });
  } catch (error: unknown) {
    throw refuse(
      error instanceof CommandNotExecutableError
        ? 'claude cannot be executed'
        : `claude --version could not be started (${error instanceof Error ? error.message : 'unknown error'})`,
      floor,
    );
  }
  const found = claudeVersionOf(await versionOutput(probe, running, floor));
  if (found === null) {
    throw refuse('claude --version printed no version', floor);
  }
  if (!meetsCliFloor(found, floor)) {
    throw refuse(`the Claude CLI is ${found}`, floor);
  }
  return found;
}
