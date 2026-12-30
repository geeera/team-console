import { spawn as spawnChild } from 'node:child_process';
import type { Readable } from 'node:stream';

/**
 * Host commands the runner runs (`lsof`, `sudo`, `pgrep`, the container runtime, the installer's `dscl`): no shell,
 * a fixed env, stdin as data only. One seam, so every backend and the installer are driven by a fake in their specs
 * and the exact command sequence is what they assert.
 */

export interface ExecResult {
  readonly code: number | null;
  readonly stdout: string;
  /** Only with `captureStderr`. */
  readonly stderr?: string | undefined;
}

export interface ExecOptions {
  /** Written to the command's stdin, then closed; a launch spec travels here, never in argv. */
  readonly stdin?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  /** Past it the call fails with `ExecTimeoutError`; absent waits for the command to end. */
  readonly timeoutMs?: number | undefined;
  /** Without it stderr is discarded at spawn, so whatever the command leaves running cannot hold the call open. */
  readonly captureStderr?: boolean | undefined;
}

/** The command may still run: a child of another user (sudo) cannot be signalled, so the caller ends it its own way. */
export class ExecTimeoutError extends Error {
  constructor(command: string) {
    super(`${command} did not finish in time`);
    this.name = 'ExecTimeoutError';
  }
}

export type Exec = (command: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

export interface SpawnOptions extends Omit<ExecOptions, 'timeoutMs' | 'captureStderr'> {
  /** `ignore` discards stderr at spawn (a runner check, S6): never piped, so an unread pipe cannot block the child. */
  readonly stderr?: 'pipe' | 'ignore' | undefined;
}

export interface SpawnedProcess {
  readonly pid: number | undefined;
  readonly stdout: Readable;
  /** `null` when spawned with `stderr: 'ignore'`. */
  readonly stderr: Readable | null;
  readonly exited: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>;
}

/** A long-running command whose output streams (a job); stdin is written once and closed. */
export type Spawn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => Promise<SpawnedProcess>;

export const SYSTEM_PATH = '/usr/sbin:/usr/bin:/sbin:/bin';
const OUTPUT_MAX_BYTES = 4 * 1024 * 1024;

/** Reads a stream as text up to the limit; the answer is what has arrived so far. */
function textOf(stream: Readable): () => string {
  let text = '';
  stream.setEncoding('utf8').on('data', (chunk: string) => {
    if (text.length < OUTPUT_MAX_BYTES) {
      text += chunk;
    }
  });
  return () => text;
}

export const hostExec: Exec = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const env = { PATH: SYSTEM_PATH, ...options.env };
    const child =
      options.captureStderr === true
        ? spawnChild(command, [...args], { stdio: ['pipe', 'pipe', 'pipe'], env })
        : spawnChild(command, [...args], { stdio: ['pipe', 'pipe', 'ignore'], env });
    const stdout = textOf(child.stdout);
    const stderr = child.stderr === null ? null : textOf(child.stderr);
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            reject(new ExecTimeoutError(command));
            child.kill('SIGKILL');
            // Whatever the command started may hold the pipe open; nobody reads it any more.
            child.stdout.destroy();
            child.stderr?.destroy();
          }, options.timeoutMs);
    // `on`: a refused kill (EPERM) is an `error` event too, after the call has already failed.
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout(), ...(stderr === null ? {} : { stderr: stderr() }) });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.stdin ?? '');
  });

export const hostSpawn: Spawn = async (command, args, options) => {
  const spawnOptions = {
    env: { PATH: SYSTEM_PATH, ...options.env },
    // Its own process group, so the runner's Ctrl-C does not reach the job before the runner has finished it.
    detached: true,
  };
  // Two literal stdio forms keep the stream types exact: stdin and stdout are always piped.
  const child =
    options.stderr === 'ignore'
      ? spawnChild(command, [...args], { ...spawnOptions, stdio: ['pipe', 'pipe', 'ignore'] })
      : spawnChild(command, [...args], { ...spawnOptions, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (exitCode, signal) => resolve({ exitCode, signal }));
    child.once('error', () => resolve({ exitCode: null, signal: null }));
  });
  await new Promise<void>((resolve) => {
    child.once('spawn', resolve);
    child.once('error', () => resolve());
  });
  // A job that never reads stdin must not fail the write; the spec is small and written at once.
  child.stdin.on('error', () => undefined);
  child.stdin.end(options.stdin ?? '');
  return { pid: child.pid, stdout: child.stdout, stderr: child.stderr, exited };
};
