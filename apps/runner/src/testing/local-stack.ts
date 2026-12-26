import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, openSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { freePort, PortTakenError, startOnFreePort } from './free-port';

/**
 * The api Worker as the e2e local stack runs it, for the runner's integration specs (architect note on #468,
 * decision 13): `ENVIRONMENT=local`, `AUTH_MODE=local`, a fresh local D1 under a temp dir. Nothing here talks to a
 * remote service or a remote D1: every wrangler call is `--local` with this stack's `--persist-to`.
 */

const WORKSPACE_ROOT = resolve(import.meta.dirname, '../../../..');
const WRANGLER = join(WORKSPACE_ROOT, 'node_modules/.bin/wrangler');
const API_CONFIG = 'apps/api/wrangler.jsonc';
const START_TIMEOUT_MS = 90_000;

export interface LocalStack {
  readonly origin: string;
  readonly dir: string;
  /** The api Worker's own log (wrangler's stdout and stderr), for a spec's sentinel. */
  readonly logPath: string;
  /** Runs one fixed SQL statement on this stack's local D1. */
  d1(sql: string): Promise<void>;
  /** Runs one fixed read on this stack's local D1 and answers its rows (#1326: what no route reads yet). */
  d1Rows(sql: string): Promise<Record<string, unknown>[]>;
  stop(): Promise<void>;
}

/** `wrangler … --json`'s stdout, parsed; its stderr goes to the stack's log. */
function queryWrangler(args: readonly string[], logPath: string): Promise<unknown> {
  const log = openSync(logPath, 'a');
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    const child = spawn(WRANGLER, [...args, '--json'], {
      cwd: WORKSPACE_ROOT,
      stdio: ['ignore', 'pipe', log],
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
    });
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', fail);
    child.on('exit', (code) => {
      closeSync(log);
      const text = Buffer.concat(chunks).toString('utf8');
      if (code !== 0) {
        fail(new Error(`wrangler ${args.slice(0, 3).join(' ')} exited with ${String(code)}`));
        return;
      }
      try {
        done(JSON.parse(text) as unknown);
      } catch (error: unknown) {
        fail(error instanceof Error ? error : new Error('wrangler answered no JSON'));
      }
    });
  });
}

function rowsOf(answer: unknown): Record<string, unknown>[] {
  const first: unknown = Array.isArray(answer) ? answer[0] : undefined;
  const results =
    typeof first === 'object' && first !== null ? (first as { results?: unknown }).results : undefined;
  if (!Array.isArray(results)) {
    throw new Error('wrangler answered no results');
  }
  return results as Record<string, unknown>[];
}

/** The first port: `offset` beside the e2e stacks' (three per worker from the base) when a base is named. */
async function stackPort(offset: number, attempt: number): Promise<number> {
  const base = Number(process.env['E2E_PORT_BASE'] ?? '');
  // A taken port is not asked for again: the system names the next one.
  return attempt === 1 && Number.isInteger(base) && base > 1024 ? base + offset : freePort();
}

const originOf = (port: number): string => `http://127.0.0.1:${String(port)}`;

function runWrangler(args: readonly string[], logPath: string): Promise<void> {
  const log = openSync(logPath, 'a');
  return new Promise((done, fail) => {
    const child = spawn(WRANGLER, args, {
      cwd: WORKSPACE_ROOT,
      stdio: ['ignore', log, log],
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
    });
    child.on('error', fail);
    child.on('exit', (code) => {
      closeSync(log);
      if (code === 0) {
        done();
      } else {
        fail(
          new Error(
            `wrangler ${args.slice(0, 3).join(' ')} exited with ${String(code)}: ${readFileSync(logPath, 'utf8').slice(-2000)}`,
          ),
        );
      }
    });
  });
}

/** `ownLog` is what this start wrote: an earlier try's "already in use" must not read as this one's. */
async function waitForHealth(port: number, api: ChildProcess, ownLog: () => string): Promise<void> {
  const origin = originOf(port);
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (api.exitCode !== null) {
      const log = ownLog();
      const message = `the api exited during start: ${log.slice(-2000)}`;
      throw log.includes(`Address already in use (127.0.0.1:${String(port)})`)
        ? new PortTakenError(message)
        : new Error(message);
    }
    try {
      const response = await fetch(`${origin}/api/v1/healthz`, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) {
        return;
      }
    } catch (error: unknown) {
      if (!(error instanceof Error)) {
        throw error;
      }
      // Not listening yet; try again below.
    }
    await new Promise<void>((done) => setTimeout(done, 250));
  }
  throw new Error(`the api did not answer in ${String(START_TIMEOUT_MS)} ms: ${ownLog().slice(-2000)}`);
}

async function stopApi(api: ChildProcess): Promise<void> {
  if (api.pid !== undefined && api.exitCode === null && api.signalCode === null) {
    const exited = new Promise<void>((done) => api.once('exit', () => done()));
    process.kill(-api.pid, 'SIGTERM');
    await exited;
  }
}

export interface LocalStackOptions {
  /** More `--var NAME:value` bindings, e.g. the test JWKS of `ACTIONS_OIDC_JWKS` (honoured on ENVIRONMENT=local only). */
  readonly vars?: Readonly<Record<string, string>>;
}

/**
 * `portOffset` keeps two integration files that run in parallel off each other's port. When it throws, it has cleaned up
 * after itself: a spec whose stack never started has none to stop.
 */
export async function startLocalStack(
  portOffset: number,
  options: LocalStackOptions = {},
): Promise<LocalStack> {
  const dir = await mkdtemp(join(tmpdir(), 'tcr-int-'));
  const state = join(dir, 'state');
  const assets = join(dir, 'assets');
  await mkdir(assets);
  const logPath = join(dir, 'api.log');
  const local = [
    'team-console-dev',
    '--local',
    '--config',
    API_CONFIG,
    '--env',
    'dev',
    '--persist-to',
    state,
  ];
  const startApi = async (port: number): Promise<{ api: ChildProcess; origin: string }> => {
    const ownLogFrom = statSync(logPath).size;
    const log = openSync(logPath, 'a');
    const api = spawn(
      WRANGLER,
      [
        'dev',
        '--config',
        API_CONFIG,
        '--env',
        'dev',
        '--ip',
        '127.0.0.1',
        '--port',
        String(port),
        '--inspector-port',
        '0',
        '--persist-to',
        state,
        // The console's build is not this suite's input: an empty assets directory stands in for it.
        '--assets',
        assets,
        '--show-interactive-dev-session=false',
        '--var',
        'ENVIRONMENT:local',
        '--var',
        'AUTH_MODE:local',
        '--var',
        'RUNNER_RELEASE_VERSION:0.3.0',
        '--var',
        'RUNNER_MINIMUM_VERSION:0.1.0',
        ...Object.entries(options.vars ?? {}).flatMap(([name, value]) => ['--var', `${name}:${value}`]),
      ],
      {
        cwd: WORKSPACE_ROOT,
        detached: true,
        stdio: ['ignore', log, log],
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
      },
    );
    closeSync(log);
    try {
      await waitForHealth(port, api, () => readFileSync(logPath).subarray(ownLogFrom).toString('utf8'));
    } catch (error: unknown) {
      await stopApi(api);
      throw error;
    }
    return { api, origin: originOf(port) };
  };

  try {
    await runWrangler(['d1', 'migrations', 'apply', ...local], logPath);
    const { api, origin } = await startOnFreePort((attempt) => stackPort(portOffset, attempt), startApi);
    return {
      origin,
      dir,
      logPath,
      d1: (sql) => runWrangler(['d1', 'execute', ...local, '--command', sql], logPath),
      d1Rows: async (sql) =>
        rowsOf(await queryWrangler(['d1', 'execute', ...local, '--command', sql], logPath)),
      stop: async () => {
        await stopApi(api);
        await rm(dir, { recursive: true, force: true });
      },
    };
  } catch (error: unknown) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
