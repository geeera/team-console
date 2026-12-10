import { isAbsolute, join } from 'node:path';
import {
  isRunnerId,
  isRunnerProjectScope,
  isUlid,
  isValidSlug,
  type ReviewJobRole,
  type RunnerIsolation,
  type RunnerProjectScope,
} from '@shared/contracts';
import {
  RunnerFileError,
  assertPrivateDir,
  readPrivateFile,
  replacePrivateFile,
  writePrivateFile,
} from './private-files';
import { isCredentialAllowed, parseCredentialConfig, type CredentialConfig } from '../env/credential';

/**
 * The runner's own state (ADR 0008 decision 2): `TC_RUNNER_HOME` (default `~/.team-console-runner`) holding
 * `config.json` 0600 and `keys/runner.key` 0600, nothing of it inside a git worktree. `config.json` carries no
 * secret: the runner id, its account, the console's origin and audience, the backend chosen at `enrol`.
 */

export const RUNNER_HOME_ENV = 'TC_RUNNER_HOME';
export const DEFAULT_RUNNER_HOME_DIR = '.team-console-runner';
export const CONFIG_FILE = 'config.json';
export const KEYS_DIR = 'keys';
export const RUNNER_KEY_FILE = 'runner.key';
export const CONFIG_SCHEMA_VERSION = 1;

/**
 * The backends `enrol --backend` accepts. `actions-ephemeral` is implied by the OIDC exchange of a GitHub Actions
 * run (2-B-6), never chosen on a host.
 */
export const ENROL_BACKENDS = ['container', 'user', 'none'] as const satisfies readonly RunnerIsolation[];
export type EnrolBackend = (typeof ENROL_BACKENDS)[number];
export const isEnrolBackend = (value: unknown): value is EnrolBackend =>
  (ENROL_BACKENDS as readonly unknown[]).includes(value);

export interface RunnerConfig {
  readonly schema: typeof CONFIG_SCHEMA_VERSION;
  /** The console's origin, `https://…` (plain `http` only on a loopback host, for local stacks). */
  readonly apiUrl: string;
  readonly runnerId: string;
  readonly accountId: string;
  readonly name: string;
  /** The `aud` every runner JWT carries (`team-console:<env>`), as the console answered at enrolment. */
  readonly audience: string;
  /**
   * The scope as the console answered it at enrolment (#775): informational since then. The runner holds itself to
   * the scope the console sends with `GET /runner/self` and every claim, so a change on Settings › Runners applies
   * without a restart or a re-enrol. Absent in a `config.json` written before scopes existed (read as `selected`).
   */
  readonly projectScope?: RunnerProjectScope;
  readonly allowedProjects: readonly string[];
  readonly pollSeconds: number;
  readonly backend: EnrolBackend;
  /** What jobs need, set by the operator after `enrol` (ADR 0008 decisions 4, 5, 7, 8); all optional. */
  readonly credential?: CredentialConfig;
  readonly toolchain?: RunnerToolchain;
  readonly env?: { readonly passthrough: readonly string[] };
  /** The clone URL per project slug the mirror fetches from (https, or an absolute path for a local repository). */
  readonly repositories?: Readonly<Record<string, string>>;
  /** The `container` backend (ADR 0008 decision 12); `image` is required there and must be pinned by digest. */
  readonly container?: ContainerSettings;
  /** Self-update (ADR 0008 decision 10); `policy` defaults to `notify`. */
  readonly update?: UpdateSettings;
  /** The context watcher (#1320); every member defaults to `WATCH_DEFAULTS`. */
  readonly watch?: WatchSettings;
}

/**
 * The watchers' thresholds (#1320, owner decision D5: here, never in the console). Context (S1): `contextTokens` is the
 * threshold in tokens (the model's known window caps it at 75 %), `maxRestarts` the restarts one job may make. Stall
 * (S2): a session silent for `silentMinutes` is reported, one silent for `stallMinutes` is killed and nudged, and
 * `maxNudges` bounds the nudges of one job before it escalates to the owner. Hard bounds keep a typo from turning a
 * watcher into a cost runaway (every restart and nudge is another turn), and `stallMinutes` never goes under the CLI's
 * own 10-minute cap on a foreground command, so a legitimate long command is never taken for a stall.
 */
export interface WatchSettings {
  readonly contextTokens?: number;
  readonly maxRestarts?: number;
  readonly silentMinutes?: number;
  readonly stallMinutes?: number;
  readonly maxNudges?: number;
}

export const WATCH_DEFAULTS: Required<WatchSettings> = {
  contextTokens: 300_000,
  maxRestarts: 3,
  silentMinutes: 10,
  stallMinutes: 20,
  maxNudges: 2,
};
export const WATCH_BOUNDS = {
  contextTokens: { min: 50_000, max: 2_000_000 },
  maxRestarts: { min: 0, max: 5 },
  silentMinutes: { min: 5, max: 60 },
  stallMinutes: { min: 15, max: 120 },
  maxNudges: { min: 0, max: 4 },
} as const satisfies Record<keyof WatchSettings, { readonly min: number; readonly max: number }>;

export const watchSettingsOf = (config: {
  readonly watch?: WatchSettings | undefined;
}): Required<WatchSettings> => ({
  ...WATCH_DEFAULTS,
  ...config.watch,
});

/**
 * `off`: `update` refuses and the runner never looks; `notify`: the runner logs an available release and the operator
 * runs `update`; `auto`: the runner applies a verified release itself when it can write its install directory.
 */
export const UPDATE_POLICIES = ['off', 'notify', 'auto'] as const;
export type UpdatePolicy = (typeof UPDATE_POLICIES)[number];
export const DEFAULT_UPDATE_POLICY: UpdatePolicy = 'notify';

export interface UpdateSettings {
  readonly policy: UpdatePolicy;
}

export const updatePolicyOf = (config: Pick<RunnerConfig, 'update'>): UpdatePolicy =>
  config.update?.policy ?? DEFAULT_UPDATE_POLICY;

export const CONTAINER_RUNTIMES = ['docker', 'podman', 'container'] as const;
export type ContainerRuntime = (typeof CONTAINER_RUNTIMES)[number];

export interface ContainerSettings {
  readonly image: string;
  readonly runtime?: ContainerRuntime;
  /** `--network`; default `bridge` (egress allow-listing is H-2's). */
  readonly network?: string;
  readonly pidsLimit?: number;
  readonly memoryMb?: number;
}

/** `<name>[:tag]@sha256:<64 hex>`: a tag alone can be moved, a digest cannot. */
export const PINNED_IMAGE = /^[a-z0-9][a-z0-9._/-]{0,199}(?::[A-Za-z0-9._-]{1,128})?@sha256:[0-9a-f]{64}$/;
const NETWORK = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export interface RunnerToolchain {
  /** The job's `PATH`, never the runner's own. */
  readonly path: string;
  /** The Claude Code CLI; an absolute path or a name looked up on `path`. Default `claude`. */
  readonly claude?: string;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const AUDIENCE = /^team-console:[a-z][a-z0-9-]{0,31}$/;

/**
 * The console origin a runner may talk to, or `null`: `https`, or `http` on a loopback host only, so a runner JWT
 * never crosses a network in clear. An origin only: no credentials, path, query or fragment.
 */
export function apiOriginOf(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    // An unparsable URL is an answer here (`null`), not a failure to report.
    return null;
  }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
  if (!secure || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return null;
  }
  if (url.pathname !== '/' || !/^https?:\/\/[^/]+\/?$/.test(value)) {
    return null;
  }
  return url.origin;
}

/** `TC_RUNNER_HOME` when set (an absolute path), else `<home>/.team-console-runner`. */
export function runnerHomeOf(env: Readonly<Record<string, string | undefined>>, homeDir: string): string {
  const configured = env[RUNNER_HOME_ENV];
  if (configured !== undefined && configured !== '') {
    if (!isAbsolute(configured)) {
      throw new RunnerFileError('home-relative', `${RUNNER_HOME_ENV} must be an absolute path`);
    }
    return configured;
  }
  return join(homeDir, DEFAULT_RUNNER_HOME_DIR);
}

export const configPathOf = (home: string): string => join(home, CONFIG_FILE);
export const keysDirOf = (home: string): string => join(home, KEYS_DIR);
export const runnerKeyPathOf = (home: string): string => join(keysDirOf(home), RUNNER_KEY_FILE);
/** A role key's 0600 file (#1104) where the runner's user has no keychain: `keys/role-<role>.key`. */
export const roleKeyPathOf = (home: string, role: ReviewJobRole): string =>
  join(keysDirOf(home), `role-${role}.key`);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(detail: string): RunnerFileError {
  return new RunnerFileError('config-invalid', `config.json: ${detail}`);
}

const CONFIG_KEYS = [
  'schema',
  'apiUrl',
  'runnerId',
  'accountId',
  'name',
  'audience',
  'projectScope',
  'allowedProjects',
  'pollSeconds',
  'backend',
  'credential',
  'toolchain',
  'env',
  'repositories',
  'container',
  'update',
  'watch',
] as const;

/** The per-runner model override ADR 0009 removed: a host must not quietly change a project's model. */
const REMOVED_ROLES_KEY = 'roles';

const TOOLCHAIN_PATH = /^\/[^:\0]*(?::\/[^:\0]*)*$/;
const COMMAND = /^(?:\/[^\0]+|[A-Za-z0-9][A-Za-z0-9._-]*)$/;

/** An https URL without credentials, query or fragment, or an absolute local path. */
export function isRepositoryUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512) {
    return false;
  }
  if (value.startsWith('/')) {
    return !value.split('/').includes('..');
  }
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === ''
    );
  } catch {
    // Not a URL: refused like any other malformed value.
    return false;
  }
}

function parseJobSettings(value: Record<string, unknown>): Partial<RunnerConfig> {
  const settings: {
    credential?: CredentialConfig;
    toolchain?: RunnerToolchain;
    env?: { passthrough: string[] };
    repositories?: Record<string, string>;
    container?: ContainerSettings;
    update?: UpdateSettings;
    watch?: WatchSettings;
  } = {};
  if (value['credential'] !== undefined) {
    const credential = parseCredentialConfig(value['credential']);
    if (credential === null) {
      throw invalid(
        'credential must be {kind: api-key|setup-token, file: credentials/<name>} or {kind: claude-config-dir, path}',
      );
    }
    settings.credential = credential;
  }
  const toolchain = value['toolchain'];
  if (toolchain !== undefined) {
    if (
      !isRecord(toolchain) ||
      Object.keys(toolchain).some((key) => key !== 'path' && key !== 'claude') ||
      typeof toolchain['path'] !== 'string' ||
      !TOOLCHAIN_PATH.test(toolchain['path']) ||
      (toolchain['claude'] !== undefined &&
        (typeof toolchain['claude'] !== 'string' || !COMMAND.test(toolchain['claude'])))
    ) {
      throw invalid('toolchain must be {path: absolute directories joined by ":", claude?: command}');
    }
    settings.toolchain =
      typeof toolchain['claude'] === 'string'
        ? { path: toolchain['path'], claude: toolchain['claude'] }
        : { path: toolchain['path'] };
  }
  const env = value['env'];
  if (env !== undefined) {
    const passthrough = isRecord(env) ? env['passthrough'] : undefined;
    if (
      !isRecord(env) ||
      Object.keys(env).some((key) => key !== 'passthrough') ||
      !Array.isArray(passthrough) ||
      !passthrough.every((name) => typeof name === 'string')
    ) {
      throw invalid('env must be {passthrough: [variable names]}');
    }
    // The names are judged at every launch (env-builder.ts), so a refused one fails a job with its reason.
    settings.env = { passthrough: [...(passthrough as string[])] };
  }
  const repositories = value['repositories'];
  if (repositories !== undefined) {
    if (
      !isRecord(repositories) ||
      !Object.entries(repositories).every(([slug, url]) => isValidSlug(slug) && isRepositoryUrl(url))
    ) {
      throw invalid('repositories must map a project slug to an https URL or an absolute path');
    }
    settings.repositories = repositories as Record<string, string>;
  }
  if (value['container'] !== undefined) {
    settings.container = parseContainerSettings(value['container']);
  }
  const update = value['update'];
  if (update !== undefined) {
    if (
      !isRecord(update) ||
      Object.keys(update).join() !== 'policy' ||
      !(UPDATE_POLICIES as readonly unknown[]).includes(update['policy'])
    ) {
      throw invalid(`update must be {policy: ${UPDATE_POLICIES.join('|')}}`);
    }
    settings.update = { policy: update['policy'] as UpdatePolicy };
  }
  if (value['watch'] !== undefined) {
    settings.watch = parseWatchSettings(value['watch']);
  }
  return settings;
}

function parseWatchSettings(value: unknown): WatchSettings {
  const names = Object.keys(WATCH_BOUNDS) as (keyof WatchSettings)[];
  const fail = (): never => {
    const ranges = names.map((name) => {
      const { min, max } = WATCH_BOUNDS[name];
      return `${name}?: ${String(min)}-${String(max)}`;
    });
    throw invalid(`watch must be {${ranges.join(', ')}} with silentMinutes under stallMinutes`);
  };
  if (!isRecord(value) || Object.keys(value).some((key) => !Object.hasOwn(WATCH_BOUNDS, key))) {
    return fail();
  }
  const settings: { -readonly [name in keyof WatchSettings]: number } = {};
  for (const name of names) {
    const member = value[name];
    if (member === undefined) {
      continue;
    }
    if (!isIntIn(member, WATCH_BOUNDS[name].min, WATCH_BOUNDS[name].max)) {
      return fail();
    }
    settings[name] = member;
  }
  // Judged with the defaults filled in: `{silentMinutes: 30}` alone would never report before the default stall kill.
  const merged = watchSettingsOf({ watch: settings });
  if (merged.silentMinutes >= merged.stallMinutes) {
    return fail();
  }
  return settings;
}

const isIntIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

function parseContainerSettings(value: unknown): ContainerSettings {
  const fail = (): never => {
    throw invalid(
      'container must be {image: <name>@sha256:<digest>, runtime?: docker|podman|container, network?, pidsLimit?: 16-65536, memoryMb?: 256-262144}',
    );
  };
  if (!isRecord(value)) {
    return fail();
  }
  const allowed = ['image', 'runtime', 'network', 'pidsLimit', 'memoryMb'];
  const { image, runtime, network, pidsLimit, memoryMb } = value;
  if (
    Object.keys(value).some((key) => !allowed.includes(key)) ||
    typeof image !== 'string' ||
    !PINNED_IMAGE.test(image) ||
    (runtime !== undefined && !(CONTAINER_RUNTIMES as readonly unknown[]).includes(runtime)) ||
    (network !== undefined &&
      (typeof network !== 'string' || !NETWORK.test(network) || network === 'host')) ||
    (pidsLimit !== undefined && !isIntIn(pidsLimit, 16, 65_536)) ||
    (memoryMb !== undefined && !isIntIn(memoryMb, 256, 262_144))
  ) {
    return fail();
  }
  return value as unknown as ContainerSettings;
}

/** Narrows `config.json`; an unknown key or a wrong value is refused rather than ignored. */
export function parseRunnerConfig(value: unknown): RunnerConfig {
  if (!isRecord(value)) {
    throw invalid('must be a JSON object');
  }
  if (Object.hasOwn(value, REMOVED_ROLES_KEY)) {
    throw invalid(
      "roles is no longer read: each role's model comes from the project's team configuration in the console " +
        '(Settings › Team, ADR 0009); remove the key',
    );
  }
  const unknownKey = Object.keys(value).find((key) => !(CONFIG_KEYS as readonly string[]).includes(key));
  if (unknownKey !== undefined) {
    throw invalid(`unknown key "${unknownKey}"`);
  }
  const {
    schema,
    apiUrl,
    runnerId,
    accountId,
    name,
    audience,
    projectScope,
    allowedProjects,
    pollSeconds,
    backend,
  } = value;
  if (schema !== CONFIG_SCHEMA_VERSION) {
    throw invalid(`schema must be ${String(CONFIG_SCHEMA_VERSION)}`);
  }
  if (typeof apiUrl !== 'string' || apiOriginOf(apiUrl) !== apiUrl) {
    throw invalid('apiUrl must be an https origin (http only on a loopback host)');
  }
  if (!isRunnerId(runnerId)) {
    throw invalid('runnerId must be a runner id');
  }
  if (!isUlid(accountId)) {
    throw invalid('accountId must be an account id');
  }
  if (typeof name !== 'string' || name.length === 0 || name.length > 64) {
    throw invalid('name must be 1 to 64 characters');
  }
  if (typeof audience !== 'string' || !AUDIENCE.test(audience)) {
    throw invalid('audience must be team-console:<environment>');
  }
  if (projectScope !== undefined && !isRunnerProjectScope(projectScope)) {
    throw invalid('projectScope must be all or selected');
  }
  if (
    !Array.isArray(allowedProjects) ||
    !allowedProjects.every((slug) => typeof slug === 'string' && isValidSlug(slug))
  ) {
    throw invalid('allowedProjects must be a list of project slugs');
  }
  if (
    typeof pollSeconds !== 'number' ||
    !Number.isInteger(pollSeconds) ||
    pollSeconds < 5 ||
    pollSeconds > 3600
  ) {
    throw invalid('pollSeconds must be an integer from 5 to 3600');
  }
  if (!isEnrolBackend(backend)) {
    throw invalid(`backend must be one of ${ENROL_BACKENDS.join(', ')}`);
  }
  const settings = parseJobSettings(value);
  // RR11 (ADR 0008 decision 5): a pairing the backend may not use is refused here too, not only at launch.
  // An env credential is `actions-ephemeral`'s alone (#669), and config.json never names that backend.
  if (settings.credential !== undefined && !isCredentialAllowed(settings.credential, backend)) {
    throw invalid(`the ${settings.credential.kind} credential is not allowed on the ${backend} backend`);
  }
  return {
    schema: CONFIG_SCHEMA_VERSION,
    apiUrl,
    runnerId,
    accountId,
    name,
    audience,
    ...(projectScope === undefined ? {} : { projectScope }),
    allowedProjects: allowedProjects as string[],
    pollSeconds,
    backend,
    ...settings,
  };
}

/** Reads `config.json` after checking the home (not group/world-writable) and the file (0600, the runner's own). */
export async function loadRunnerConfig(home: string): Promise<RunnerConfig> {
  await assertPrivateDir(home);
  const text = await readPrivateFile(configPathOf(home));
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid('is not valid JSON');
  }
  return parseRunnerConfig(parsed);
}

/** Writes a new `config.json` 0600; an existing one is never overwritten (`file-exists`). */
export async function saveRunnerConfig(home: string, config: RunnerConfig): Promise<void> {
  await assertPrivateDir(home);
  await writePrivateFile(configPathOf(home), `${JSON.stringify(parseRunnerConfig(config), null, 2)}\n`);
}

/**
 * The one way to change an existing `config.json` (#634 PR 2: `setup` records the toolchain and the credential it
 * set up). Read and judged as `loadRunnerConfig` does, changed, judged again by `parseRunnerConfig`, and put in place
 * whole (`replacePrivateFile`: 0600, never through a link). `saveRunnerConfig` keeps refusing to overwrite, so
 * `enrol` can never replace an enrolled home by accident.
 */
export async function updateRunnerConfig(
  home: string,
  change: (config: RunnerConfig) => RunnerConfig,
): Promise<RunnerConfig> {
  const next = parseRunnerConfig(change(await loadRunnerConfig(home)));
  await replacePrivateFile(configPathOf(home), `${JSON.stringify(next, null, 2)}\n`, { replace: true });
  return next;
}
