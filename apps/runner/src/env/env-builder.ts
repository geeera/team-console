import type { AccessSource, JobDispatch } from '@shared/contracts';
import { LaunchRefusal } from '../jobs/refusal';
import {
  CREDENTIAL_VARIABLES,
  OAUTH_CREDENTIAL_KINDS,
  assertCredentialMatchesSource,
  type JobCredential,
} from './credential';

/**
 * The job's environment, built from nothing (ADR 0008 decision 4, threat model C3 cross-job row (a)): no variable of
 * the runner's own process reaches the job except the allow-listed passthrough names, and those never carry a
 * credential. The `none` backend spawns with exactly this object.
 */

/** `TC_API_URL` is HTTP over the job's socket; the host part is a placeholder the socket ignores. */
export const JOB_API_URL = 'http://tc/api/v1';
export const DEFAULT_TOOLCHAIN_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
const JOB_LANG = 'en_US.UTF-8';
const JOB_TZ = 'UTC';

/**
 * Passthrough names that could smuggle a credential in, hand the job the runner's ssh agent, inject code into the
 * CLI's own process, or move where a job's tools trust, connect or report; each a refusal with `metrics.reason`.
 */
export const REFUSED_PASSTHROUGH: readonly {
  readonly label: string;
  readonly test: (name: string) => boolean;
}[] = [
  { label: '*_API_KEY', test: (name) => name.endsWith('_API_KEY') },
  { label: '*_KEY', test: (name) => name.endsWith('_KEY') },
  { label: '*_TOKEN', test: (name) => name.endsWith('_TOKEN') },
  { label: '*_PAT', test: (name) => name.endsWith('_PAT') },
  { label: '*_PASSWORD', test: (name) => name.endsWith('_PASSWORD') },
  { label: '*SECRET*', test: (name) => name.includes('SECRET') },
  { label: '*CREDENTIAL*', test: (name) => name.includes('CREDENTIAL') },
  { label: 'SSH_AUTH_SOCK', test: (name) => name === 'SSH_AUTH_SOCK' },
  { label: 'NODE_OPTIONS', test: (name) => name === 'NODE_OPTIONS' },
  { label: 'DYLD_*', test: (name) => name.startsWith('DYLD_') },
  // The Linux form of DYLD_*, for the container backend.
  { label: 'LD_*', test: (name) => name.startsWith('LD_') },
  { label: 'ANTHROPIC_*', test: (name) => name.startsWith('ANTHROPIC_') },
  { label: 'CLAUDE_*', test: (name) => name.startsWith('CLAUDE_') },
  { label: 'TC_*', test: (name) => name.startsWith('TC_') },
  // Each of these redirects where a job's tools load code, trust certificates or send requests (#1567).
  { label: 'PYTHON*', test: (name) => name.startsWith('PYTHON') },
  { label: '*_PROXY', test: (name) => name.endsWith('_PROXY') },
  { label: 'SSL_CERT_*', test: (name) => name.startsWith('SSL_CERT_') },
  { label: 'REQUESTS_CA_BUNDLE', test: (name) => name === 'REQUESTS_CA_BUNDLE' },
  { label: 'CURL_CA_BUNDLE', test: (name) => name === 'CURL_CA_BUNDLE' },
  { label: 'NODE_EXTRA_CA_CERTS', test: (name) => name === 'NODE_EXTRA_CA_CERTS' },
  // The job's git and gh settings are the runner's to choose, never a passthrough's.
  { label: 'GIT_*', test: (name) => name.startsWith('GIT_') },
  { label: 'GH_*', test: (name) => name.startsWith('GH_') },
  // Where the plugin's scripts send their requests and notifications: fixed by the job, not the runner's environment.
  { label: 'PT_GITHUB_API', test: (name) => name === 'PT_GITHUB_API' },
  { label: 'PT_REPO', test: (name) => name === 'PT_REPO' },
  { label: 'PT_NTFY_SERVER', test: (name) => name === 'PT_NTFY_SERVER' },
  { label: 'PT_NTFY_TOPIC', test: (name) => name === 'PT_NTFY_TOPIC' },
];

/**
 * What a job of each access source never gets (ADR 0009 T7), whatever put it there: an `api_key` job no Claude login,
 * a `subscription` job no API key, auth token or endpoint override that would move its billing to an API account.
 */
export const STRIPPED_BY_SOURCE: Readonly<Record<AccessSource, readonly string[]>> = {
  api_key: ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR'],
  subscription: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'],
};

const PASSTHROUGH_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

export interface JobEnvInput {
  /** The job's id, `TC_JOB_ID`: what a console run's step or child reads its own row by (ADR 0010 decision 6). */
  readonly jobId: string;
  readonly jobToken: string;
  readonly projectSlug: string;
  readonly consoleUrl: string;
  readonly socketPath: string;
  /**
   * `TC_HANDOFF_FILE` (#1320): where a restarted session finds its predecessor's handoff. Set on every launch so the
   * env is stable; the file exists only after a restart. A path, never content.
   */
  readonly handoffFile: string;
  readonly home: string;
  readonly tmp: string;
  readonly toolchainPath: string;
  readonly dispatch: JobDispatch;
  readonly credential: JobCredential | null;
  /** The claim's `access.source`; `null` for a claim without a team configuration (an older console). */
  readonly accessSource: AccessSource | null;
  readonly passthrough: readonly string[];
  /** `false` gives the job none of the passthrough variables (#1567); a refused name still refuses the job. */
  readonly givesPassthrough: boolean;
  /** The runner's own environment; read for the passthrough names only. */
  readonly source: Readonly<Record<string, string | undefined>>;
}

export interface JobEnv {
  readonly env: Readonly<Record<string, string>>;
  /** Passthrough names that were set; every job using one gets a `notice` (retired in 3b). */
  readonly passedThrough: readonly string[];
}

export function buildJobEnv(input: JobEnvInput): JobEnv {
  const env: Record<string, string> = {
    TC_API_URL: JOB_API_URL,
    TC_RUNNER_SOCKET: input.socketPath,
    TC_JOB_TOKEN: input.jobToken,
    // An identifier, not a credential: the job token is still what the console judges every call by.
    TC_JOB_ID: input.jobId,
    TC_PROJECT: input.projectSlug,
    TC_CONSOLE_URL: input.consoleUrl,
    TC_HANDOFF_FILE: input.handoffFile,
    HOME: input.home,
    TMPDIR: input.tmp,
    // The CLI's own temporary files, else in the /tmp all jobs share (#1554).
    CLAUDE_CODE_TMPDIR: input.tmp,
    PATH: input.toolchainPath,
    LANG: JOB_LANG,
    TZ: JOB_TZ,
    DISABLE_AUTOUPDATER: '1',
  };

  const passedThrough: string[] = [];
  for (const name of input.passthrough) {
    const refused = REFUSED_PASSTHROUGH.find((rule) => rule.test(name));
    if (refused !== undefined || !PASSTHROUGH_NAME.test(name) || name in env) {
      throw new LaunchRefusal(
        'env-passthrough-refused',
        `passthrough ${name} is refused${refused === undefined ? '' : ` (${refused.label})`}`,
      );
    }
    const value = input.source[name];
    if (value !== undefined && input.givesPassthrough) {
      env[name] = value;
      passedThrough.push(name);
    }
  }

  const { credential, accessSource } = input;
  if (accessSource !== null) {
    assertCredentialMatchesSource(credential?.kind ?? null, accessSource);
  }
  if (credential !== null) {
    if (credential.name !== CREDENTIAL_VARIABLES[credential.kind]) {
      throw new LaunchRefusal(
        'credential-not-allowed',
        `${credential.name} is not the ${credential.kind} variable`,
      );
    }
    if (OAUTH_CREDENTIAL_KINDS.includes(credential.kind) && input.dispatch !== 'pull') {
      throw new LaunchRefusal(
        'oauth-on-hosted',
        `a Claude subscription credential never runs a ${input.dispatch} job`,
      );
    }
    env[credential.name] = credential.value;
  }
  if (accessSource !== null) {
    for (const name of STRIPPED_BY_SOURCE[accessSource]) {
      delete env[name];
    }
  }
  return { env, passedThrough };
}

/** The runner check's environment (#1059, S6). */
export interface CheckEnv {
  readonly PATH: string;
  readonly HOME: string;
  readonly TMPDIR: string;
  readonly DISABLE_AUTOUPDATER: '1';
  readonly CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1';
}

/**
 * A runner check's environment (#1059, S6/T7), built from nothing and with no passthrough: the toolchain's PATH, the
 * sandbox HOME and TMPDIR, and the two switches that stop Claude Code updating itself or calling home during the
 * probe. No `TC_*`, no console URL, no credential variable.
 */
export function buildCheckEnv(input: {
  readonly path: string;
  readonly home: string;
  readonly tmp: string;
}): CheckEnv {
  return {
    PATH: input.path,
    HOME: input.home,
    TMPDIR: input.tmp,
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}
