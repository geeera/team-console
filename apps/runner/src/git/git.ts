import { spawn } from 'node:child_process';

/**
 * `git` as the runner runs it: no shell, an allow-listed env without any `GIT_*` of the runner's process (`GIT_CONFIG_*`
 * would inject config the allow-list never sees), no prompt. Its stderr is never copied into an error: a URL or
 * a credential helper's output could be in it.
 */

const GIT_OUTPUT_MAX_BYTES = 4 * 1024 * 1024;
/** For the runner's git and for the job user's. */
export const GIT_TIMEOUT_MS = 10 * 60 * 1000;

export class GitError extends Error {
  constructor(
    readonly subcommand: string,
    readonly exitCode: number | null,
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
  /** Ends git when aborted: the run then fails like any other. */
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
}

export async function runGit(
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  { stdin, signal, timeoutMs = GIT_TIMEOUT_MS }: GitRunOptions = {},
): Promise<string> {
  const subcommand = args.find((arg) => !arg.startsWith('-') && !arg.startsWith('/')) ?? 'git';
  if (signal?.aborted === true) {
    throw new GitError(subcommand, null);
  }
  const child = spawn('git', [...args], {
    env,
    stdio: [stdin ?? 'ignore', 'pipe', 'ignore'],
    timeout: timeoutMs,
  });
  const stop = (): void => {
    child.kill();
  };
  signal?.addEventListener('abort', stop, { once: true });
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
  }).finally(() => signal?.removeEventListener('abort', stop));
  if (exitCode !== 0 || size > GIT_OUTPUT_MAX_BYTES) {
    throw new GitError(subcommand, exitCode);
  }
  return Buffer.concat(chunks).toString('utf8');
}
