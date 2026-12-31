import { spawn } from 'node:child_process';
import { groupAlive, signalGroup } from '../host/process-group';

/**
 * `git` as the runner runs it: no shell, an allow-listed env without any `GIT_*` of the runner's process (`GIT_CONFIG_*`
 * would inject config the allow-list never sees), no prompt. Its stderr is never copied into an error: a URL or
 * a credential helper's output could be in it.
 */

const GIT_OUTPUT_MAX_BYTES = 4 * 1024 * 1024;
/** For the runner's git and for the job user's. */
export const GIT_TIMEOUT_MS = 10 * 60 * 1000;
/** For git to remove its own half-made files once it is told to end. */
const GIT_KILL_GRACE_MS = 5_000;

export class GitError extends Error {
  constructor(
    readonly subcommand: string,
    readonly exitCode: number | null,
    /** The upstream did not let this computer read (only judged with `judgesAccess`). */
    readonly isAccessRefused = false,
  ) {
    super(`git ${subcommand} failed (exit ${String(exitCode)})`);
    this.name = 'GitError';
  }
}

/**
 * What the mirror fetch may need from the runner's process: HOME and PATH, an ssh agent for an ssh upstream, and
 * the proxy and TLS variables curl reads. Anything else (an inference key, a token in the runner's env) stays out of
 * git and of whatever git spawns.
 */
export const RUNNER_GIT_ENV_ALLOWED: readonly string[] = [
  'HOME',
  'PATH',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'SSH_AUTH_SOCK',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'CURL_CA_BUNDLE',
  // Operator setups for private upstreams (#648). Each only locates a file or a credential cache; none runs a command
  // by itself. `SSH_ASKPASS`, `GIT_ASKPASS` and every other `GIT_*` stay out: they name a program git or ssh would run.
  'XDG_CONFIG_HOME',
  'KRB5CCNAME',
  'GNUPGHOME',
];

/** The runner's env for git: an allow-list of its own variables (the mirror fetch uses its read access), no `GIT_*`. */
export function runnerGitEnv(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of RUNNER_GIT_ENV_ALLOWED) {
    const value = source[name];
    if (value !== undefined) {
      env[name] = value;
    }
  }
  return { ...env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
}

/** The env a job's git would see: the runner's PATH and the job's fresh HOME, nothing else of the runner's. */
export function jobGitEnvOf(
  runnerEnv: Readonly<Record<string, string>>,
  home: string,
): Record<string, string> {
  return { PATH: runnerEnv['PATH'] ?? '/usr/bin:/bin', HOME: home, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
}

/**
 * The runner's git env with a read token for `upstream` (#669: an Actions run's `github.token`, the
 * `config.vcs.readToken` seam): an `http.<origin>/.extraheader` passed through git's own env config
 * (`GIT_CONFIG_COUNT`), so it is never in argv (`ps`), never in the URL and never written to the mirror's config, and
 * git sends it to that origin only. A path upstream takes no token; the env is returned as it was.
 */
export function withReadToken(
  env: Readonly<Record<string, string>>,
  upstream: string,
  token: string,
): Record<string, string> {
  if (!/^https?:\/\//.test(upstream)) {
    return { ...env };
  }
  return withGitConfig(env, [tokenHeaderFor(upstream, token)]);
}

export type GitConfigPair = readonly [key: string, value: string];

/** Git config passed through the env, so a value is never in argv (`ps`) and never written to a file. */
export function withGitConfig(
  env: Readonly<Record<string, string>>,
  pairs: readonly GitConfigPair[],
): Record<string, string> {
  const config: Record<string, string> = { GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([key, value], index) => {
    config[`GIT_CONFIG_KEY_${String(index)}`] = key;
    config[`GIT_CONFIG_VALUE_${String(index)}`] = value;
  });
  return { ...env, ...config };
}

/** The header git sends `token` in, to the origin of `url` only. */
export function tokenHeaderFor(url: string, token: string): GitConfigPair {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return [`http.${new URL(url).origin}/.extraheader`, `AUTHORIZATION: basic ${basic}`];
}

export type GitRunner = (args: readonly string[], env: Readonly<Record<string, string>>) => Promise<string>;

export interface GitRunOptions {
  /** An open file git reads as its stdin; absent is no stdin. */
  readonly stdin?: number | undefined;
  /**
   * Ends git when aborted: the run then fails like any other. Such a git leads a process group of its own, because its
   * network helper outlives it and keeps its output open.
   */
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  /** Judge from git's stderr whether the upstream refused the read; the text itself goes nowhere. */
  readonly judgesAccess?: boolean | undefined;
}

/** How git (`LC_ALL=C`) and GitHub word a read they refuse; no network or a server error is none of these. */
const ACCESS_REFUSED =
  /could not read Username|Authentication failed|repository (?:'[^']*' )?not found|returned error: 40[134]\b|Permission denied \(/i;
const GIT_STDERR_MAX_BYTES = 16 * 1024;

export async function runGit(
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  { stdin, signal, timeoutMs = GIT_TIMEOUT_MS, judgesAccess = false }: GitRunOptions = {},
): Promise<string> {
  const subcommand = args.find((arg) => !arg.startsWith('-') && !arg.startsWith('/')) ?? 'git';
  if (signal?.aborted === true) {
    throw new GitError(subcommand, null);
  }
  const child = spawn('git', [...args], {
    env,
    stdio: [stdin ?? 'ignore', 'pipe', judgesAccess ? 'pipe' : 'ignore'],
    detached: signal !== undefined,
    ...(signal === undefined ? { timeout: timeoutMs } : {}),
  });
  const { pid } = child;
  const timers: NodeJS.Timeout[] = [];
  let isStopped = false;
  const stop = (): void => {
    if (pid !== undefined) {
      isStopped = true;
      signalGroup(pid, 'SIGTERM');
      timers.push(setTimeout(() => signalGroup(pid, 'SIGKILL'), GIT_KILL_GRACE_MS));
    }
  };
  if (signal !== undefined) {
    signal.addEventListener('abort', stop, { once: true });
    timers.push(setTimeout(stop, timeoutMs));
  }
  let complaint = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    if (complaint.length < GIT_STDERR_MAX_BYTES) {
      complaint += chunk.toString('utf8');
    }
  });
  const chunks: Buffer[] = [];
  let size = 0;
  child.stdout?.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size <= GIT_OUTPUT_MAX_BYTES) {
      chunks.push(chunk);
    }
  });
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code));
  }).finally(() => {
    signal?.removeEventListener('abort', stop);
    timers.forEach(clearTimeout);
    // A helper that holds none of git's output may still run, with git's env.
    if (isStopped && pid !== undefined && groupAlive(pid)) {
      signalGroup(pid, 'SIGKILL');
    }
  });
  if (exitCode !== 0 || size > GIT_OUTPUT_MAX_BYTES) {
    throw new GitError(subcommand, exitCode, ACCESS_REFUSED.test(complaint));
  }
  return Buffer.concat(chunks).toString('utf8');
}
