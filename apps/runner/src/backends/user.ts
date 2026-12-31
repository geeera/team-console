import { chmod, chown, lstat, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MANAGED_SETTINGS } from '../claude/managed-settings';
import { assertPrivateDir, lstatOrNull, pathExists } from '../config/private-files';
import { GIT_TIMEOUT_MS, GitError, type GitRunner } from '../git/git';
import { removeTree } from '../git/workspace';
import {
  ExecTimeoutError,
  SYSTEM_PATH,
  hostExec,
  hostSpawn,
  type Exec,
  type ExecResult,
  type Spawn,
} from '../host/exec';
import {
  BackendError,
  type CheckLaunchSpec,
  type IsolationBackend,
  type JobContext,
  type LaunchSpec,
  type RunningJob,
  type RunningProcess,
  type Sandbox,
} from './backend';
import { jobExecSpecOf } from './job-exec';
import { createSandboxRoot, leftoverRootsOf } from './sandbox';
import { judgeProcesses } from './system-helpers';

/**
 * The `user` backend (ADR 0008 decisions 3 and 11, threat model L3 and C3 cross-job rows (c)–(e)): the runner is
 * `_tcrunner`, every job runs as `_tcjob` through the one sudoers rule (`sudo -u _tcjob <prefix>/bin/job-exec`).
 * Before and after every job `job-exec reap` runs, and no job launches while a `_tcjob` process remains or while
 * `_tcjob` may schedule work with `crontab` or `at`, which a kill does not reach (#1567); the
 * job's stray files in the shared temp directories are swept with a `notice`. The job owns its HOME, TMPDIR and clone
 * (made as `_tcjob` in a sticky `jobs/<id>`); it reaches the runner only through `sock/` (`_tcrunner:_tcjob 0750`,
 * the socket 0660), reads the mirror and plugin through group 0750 directories, and can write nothing of the runner's.
 * Hooks stay off through the root-owned managed settings the installer puts at the CLI's managed path.
 */

export const JOB_USER = '_tcjob';
export const RUNNER_USER = '_tcrunner';
/**
 * `_tcrunner:_tcjob 0710` (#599): the job group may only traverse the home to `jobs/`, never
 * list it or read what a tool left there with a default mode.
 */
export const RUNNER_HOME_MODE = 0o710;
/** Sticky and group-writable: the job user makes its HOME, TMPDIR and clone in its root but cannot touch `sock/`. */
const SANDBOX_ROOT_MODE = 0o1770;
const SUDO = '/usr/bin/sudo';
const FIND = '/usr/bin/find';
const PGREP = '/usr/bin/pgrep';
/** A wipe of a clone with its packages takes a minute at most; past this it hangs. */
const CLEANING_TIMEOUT_MS = 10 * 60_000;
const ID = '/usr/bin/id';
/** How often the job user's processes are ended before one that is left counts, and the pause between. */
const REAP_ROUNDS = 3;
const REAP_PAUSE_MS = 500;
/** Looks at a list whose processes come and go; one that never settles counts whole. */
const LOOKS = 5;
const SWEEP_NOTICE_PATHS = 10;
const LEFTOVER_LINES = 10;
const LEFTOVER_LENGTH = 200;

/**
 * What could not be removed, for the runner's own log. A job chose the names, so only printable ASCII goes as it is,
 * without `\` and `|`: a name cannot imitate an escape or the separator.
 */
function leftoversOf(output: string | undefined): string {
  const lines = (output ?? '').split('\n').filter((line) => line !== '');
  if (lines.length === 0) {
    return '';
  }
  const shown = lines
    .slice(0, LEFTOVER_LINES)
    .map((line) =>
      line
        .slice(0, LEFTOVER_LENGTH)
        .replace(/[^\x20-\x7e]|[\\|]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`),
    );
  const more = lines.length - shown.length;
  return `: ${shown.join(' | ')}${more > 0 ? ` | and ${String(more)} more` : ''}`;
}

/** Where Claude Code reads managed settings it lets nothing override (decision 8). */
export const SYSTEM_MANAGED_SETTINGS_PATH = {
  darwin: '/Library/Application Support/ClaudeCode/managed-settings.json',
  linux: '/etc/claude-code/managed-settings.json',
} as const;

export const managedSettingsText = (): string => `${JSON.stringify(MANAGED_SETTINGS, null, 2)}\n`;

export interface UserBackendOptions {
  readonly home: string;
  /** `<prefix>/bin/job-exec`, the path the sudoers rule names. */
  readonly jobExec: string;
  /** The directory of the `node` that `job-exec run` starts (sudo keeps `PATH` without `secure_path`). */
  readonly nodeDir: string;
  readonly managedSettingsPath: string;
  readonly exec?: Exec;
  readonly spawn?: Spawn;
  /** The owner the managed settings must have; 0 outside specs. */
  readonly rootUid?: number;
  /** The host's; macOS alone runs helpers of its own as the job user. */
  readonly platform?: NodeJS.Platform;
  readonly reapPauseMs?: number;
}

export class UserBackend implements IsolationBackend {
  readonly kind = 'user' as const;
  readonly sharedDirMode = 0o750;
  readonly hasOwnJobUser = true;
  private readonly exec: Exec;
  private readonly spawn: Spawn;
  private gid: number | null = null;

  constructor(private readonly options: UserBackendOptions) {
    this.exec = options.exec ?? hostExec;
    this.spawn = options.spawn ?? hostSpawn;
  }

  private get sudoEnv(): Record<string, string> {
    return { PATH: `${this.options.nodeDir}:${SYSTEM_PATH}` };
  }

  private sudoArgs(mode: 'run' | 'reap' | 'helper' | 'scheduled' | 'sweep' | 'wipe'): string[] {
    return ['-n', '-u', JOB_USER, '--', this.options.jobExec, mode];
  }

  private async asJob(
    mode: 'reap' | 'helper' | 'scheduled' | 'sweep' | 'wipe',
    ...args: string[]
  ): Promise<ExecResult> {
    const isCleaning = mode === 'sweep' || mode === 'wipe';
    try {
      return await this.exec(SUDO, [...this.sudoArgs(mode), ...args], {
        env: this.sudoEnv,
        captureStderr: isCleaning,
        timeoutMs: isCleaning ? CLEANING_TIMEOUT_MS : undefined,
      });
    } catch (error: unknown) {
      if (error instanceof ExecTimeoutError) {
        // As for git below: only the job user can end what sudo started.
        await this.reap();
        throw new BackendError(
          `job-exec ${mode} did not end in ${String(CLEANING_TIMEOUT_MS / 60_000)} minutes`,
        );
      }
      throw error;
    }
  }

  /** Runs one command as the job user with exactly `env`. */
  private async runAsJob(
    command: string,
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
    cwd: string,
    timeoutMs?: number,
  ): Promise<ExecResult> {
    return await this.exec(SUDO, this.sudoArgs('run'), {
      env: this.sudoEnv,
      stdin: jobExecSpecOf({ command, argv, env, cwd }),
      timeoutMs,
    });
  }

  readonly jobGit: GitRunner = async (args, env) => {
    const subcommand = args.find((arg) => !arg.startsWith('-') && !arg.includes('=')) ?? 'git';
    let result: ExecResult;
    try {
      result = await this.runAsJob('git', args, env, '/', GIT_TIMEOUT_MS);
    } catch (error: unknown) {
      if (error instanceof ExecTimeoutError) {
        // sudo runs as root, out of the runner's reach: killing the job user's git is what ends it.
        await this.reap();
        throw new GitError(subcommand, null);
      }
      throw error;
    }
    if (result.code !== 0) {
      throw new GitError(subcommand, result.code);
    }
    return result.stdout;
  };

  private async jobGid(): Promise<number> {
    if (this.gid === null) {
      const { code, stdout } = await this.exec(ID, ['-g', JOB_USER]);
      const gid = Number(stdout.trim());
      if (code !== 0 || !Number.isInteger(gid) || gid <= 0) {
        throw new BackendError(
          `there is no ${JOB_USER} user; run "team-console-runner install --backend user"`,
        );
      }
      this.gid = gid;
    }
    return this.gid;
  }

  private async reap(): Promise<void> {
    const { code } = await this.asJob('reap');
    // pkill: 0 killed some, 1 found none.
    if (code !== 0 && code !== 1) {
      throw new BackendError(
        `sudo -u ${JOB_USER} job-exec reap exited ${String(code)}; check the sudoers rule`,
      );
    }
  }

  private async pidsOfJobUser(): Promise<number[]> {
    const pids = new Set<number>();
    // Both user ids: a set-user-id program the job started runs as its owner and keeps only the real one.
    for (const flag of ['-u', '-U']) {
      const { code, stdout } = await this.exec(PGREP, [flag, JOB_USER]);
      if (code !== 0 && code !== 1) {
        throw new BackendError(`pgrep exited ${String(code)}`);
      }
      for (const line of stdout.split('\n')) {
        if (/^\d+$/.test(line.trim())) {
          pids.add(Number(line));
        }
      }
    }
    return [...pids];
  }

  /** What still runs as the job user, macOS's own helper left out. */
  private async remaining(): Promise<readonly number[]> {
    let pids: number[] = [];
    for (let look = 0; look < LOOKS; look += 1) {
      pids = await this.pidsOfJobUser();
      if (pids.length === 0 || (this.options.platform ?? process.platform) !== 'darwin') {
        return pids;
      }
      const { left, hasGone } = await judgeProcesses(this.exec, pids, process.pid, async () => {
        const { code, stdout } = await this.asJob('helper');
        return code === 0 ? stdout : null;
      });
      if (left.length > 0 || !hasGone) {
        return left;
      }
    }
    return pids;
  }

  /** After a reap: `step`, then nothing may run. What does is ended and `step` done again, a few times. */
  private async untilNoneLeft(
    complaint: (pids: string) => string,
    step: () => Promise<unknown> = async () => undefined,
  ): Promise<void> {
    for (let round = 1; ; round += 1) {
      await step();
      const left = await this.remaining();
      if (left.length === 0) {
        return;
      }
      if (round === REAP_ROUNDS) {
        throw new BackendError(complaint(left.join(', ')));
      }
      await delay(this.options.reapPauseMs ?? REAP_PAUSE_MS);
      await this.reap();
    }
  }

  /** The installer bars both tools for the job user; asked as that user, so the answer is the system's own. */
  private async assertNoScheduling(): Promise<void> {
    const { code, stdout } = await this.asJob('scheduled');
    if (code !== 0) {
      throw new BackendError(`sudo -u ${JOB_USER} job-exec scheduled exited ${String(code)}`);
    }
    const found = stdout.split('\n').filter((line) => line !== '');
    if (found.length > 0) {
      throw new BackendError(
        `${JOB_USER} may schedule work or left some (${found.join(', ')}); no job starts (run "team-console-runner install --backend user --yes")`,
      );
    }
  }

  private async sweep(): Promise<string[]> {
    const { code, stdout, stderr } = await this.asJob('sweep');
    if (code !== 0) {
      throw new BackendError(
        `sudo -u ${JOB_USER} job-exec sweep exited ${String(code)}${leftoversOf(stderr)}`,
      );
    }
    return stdout.split('\n').filter((line) => line !== '');
  }

  /**
   * ADR 0014 section 1, in this order: the job user removes its own entries while it can still reach them; the runner
   * closes the root, so nothing can be put there again; the runner checks that nothing of the job user's is left;
   * only then does it delete the rest. A failed check or a crash leaves the root closed, so each try opens it again
   * first (#1694); every caller kills the job user's processes before.
   */
  private async wipe(root: string): Promise<void> {
    // chmod follows links, so what is opened must be the directory itself.
    if (!(await lstat(root)).isDirectory()) {
      throw new BackendError(`${root} is not a directory; nothing was deleted`);
    }
    await chmod(root, SANDBOX_ROOT_MODE);
    const { code, stderr } = await this.asJob('wipe', root);
    if (code !== 0) {
      throw new BackendError(
        `could not remove the job's files in ${root} (exit ${String(code)})${leftoversOf(stderr)}`,
      );
    }
    await chmod(root, 0o700);
    const left = await this.exec(FIND, [root, '-user', JOB_USER]);
    if (left.code !== 0 || left.stdout !== '') {
      throw new BackendError(
        `files of ${JOB_USER} are left in ${root} (find exited ${String(left.code)})${leftoversOf(left.stdout)}`,
      );
    }
    await removeTree(root);
  }

  /** Decision 8 and the SECURITY note on #589: root-owned, writable by root only, exactly the runner's settings. */
  private async assertManagedSettings(): Promise<void> {
    const path = this.options.managedSettingsPath;
    const stats = await lstatOrNull(path);
    const refuse = (why: string): never => {
      throw new BackendError(`${path} ${why}; run "team-console-runner install --backend user"`);
    };
    if (stats === null || !stats.isFile()) {
      return refuse('is missing');
    }
    if (stats.uid !== (this.options.rootUid ?? 0) || (stats.mode & 0o022) !== 0) {
      return refuse('must be root-owned and writable by root only');
    }
    if ((await readFile(path, 'utf8')) !== managedSettingsText()) {
      refuse('is not the runner’s managed settings');
    }
  }

  /** Releases before #1554 left these in the home, open to the job user. */
  private async closeEarlierLayout(): Promise<void> {
    const { home } = this.options;
    const work = join(home, 'work');
    if (await pathExists(work)) {
      await chmod(work, 0o700);
    }
    await removeTree(join(home, 'plugin'));
    await rm(join(home, 'managed-settings.json'), { force: true });
  }

  async preflight(keep?: ReadonlySet<string>): Promise<void> {
    await this.assertManagedSettings();
    const { home } = this.options;
    await assertPrivateDir(home);
    const stats = await lstat(home);
    if (stats.gid !== (await this.jobGid()) || (stats.mode & 0o7777) !== RUNNER_HOME_MODE) {
      throw new BackendError(
        `${home} must be ${RUNNER_USER}:${JOB_USER} 0${RUNNER_HOME_MODE.toString(8)} (re-run "team-console-runner install --backend user --yes", which sets it)`,
      );
    }
    await this.closeEarlierLayout();
    await this.reap();
    const complaint = (pids: string): string =>
      `a ${JOB_USER} process is still running (pid ${pids}); no job starts`;
    await this.untilNoneLeft(complaint);
    await this.assertNoScheduling();
    // A sandbox left by a crash: its job is gone, so it is wiped before any new job starts.
    for (const root of await leftoverRootsOf(home, keep)) {
      await this.wipe(root);
    }
    await this.untilNoneLeft(complaint, () => this.sweep());
  }

  async prepare(job: JobContext): Promise<Sandbox> {
    const gid = await this.jobGid();
    const sandbox = await createSandboxRoot(this.options.home, job, 0o700, 0o750);
    const uid = process.getuid?.() ?? -1;
    // The group while it is still closed: what the runner makes in it takes the folder's group (macOS).
    await chown(sandbox.root, uid, gid);
    await mkdir(sandbox.socketDir, { mode: 0o750 });
    await chown(sandbox.socketDir, uid, gid);
    return { ...sandbox, socketMode: 0o660 };
  }

  async open(sandbox: Sandbox): Promise<void> {
    await chmod(sandbox.root, SANDBOX_ROOT_MODE);
    const made = await this.runAsJob(
      '/bin/mkdir',
      ['-m', '700', sandbox.home, sandbox.tmp],
      { PATH: SYSTEM_PATH },
      sandbox.root,
    );
    if (made.code !== 0) {
      throw new BackendError(`could not create the job's HOME and TMPDIR as ${JOB_USER}`);
    }
  }

  async launch(_sandbox: Sandbox, spec: LaunchSpec): Promise<RunningJob> {
    const child = await this.spawn(SUDO, this.sudoArgs('run'), {
      env: this.sudoEnv,
      stdin: jobExecSpecOf(spec),
    });
    if (child.pid === undefined || child.stderr === null) {
      throw new BackendError(`could not start sudo -u ${JOB_USER}`);
    }
    return { pid: child.pid, stdout: child.stdout, stderr: child.stderr, exited: child.exited };
  }

  /**
   * A runner check (#1059, S6/T7) through the same one sudoers rule and `job-exec run`, its spec on stdin; stderr is
   * discarded at spawn. A missing `claude` shows as job-exec's exit 127, not as a spawn error.
   */
  async launchCheck(_sandbox: Sandbox, spec: CheckLaunchSpec): Promise<RunningProcess> {
    const child = await this.spawn(SUDO, this.sudoArgs('run'), {
      env: this.sudoEnv,
      stdin: jobExecSpecOf(spec),
      stderr: 'ignore',
    });
    if (child.pid === undefined) {
      throw new BackendError(`could not start sudo -u ${JOB_USER}`);
    }
    return { pid: child.pid, stdout: child.stdout, exited: child.exited };
  }

  async kill(running: RunningProcess): Promise<void> {
    await this.reap();
    await running.exited;
  }

  async settle(): Promise<readonly Record<string, unknown>[]> {
    await this.reap();
    const swept = await this.sweep();
    return swept.length === 0
      ? []
      : [{ sweep: 'removed', count: swept.length, paths: swept.slice(0, SWEEP_NOTICE_PATHS) }];
  }

  async cleanup(sandbox: Sandbox): Promise<void> {
    await this.reap();
    await this.wipe(sandbox.root);
    await this.untilNoneLeft(
      (pids) => `a ${JOB_USER} process survived the job (pid ${pids})`,
      () => this.sweep(),
    );
  }
}
