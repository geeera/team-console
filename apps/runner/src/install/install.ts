import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import {
  JOB_USER,
  RUNNER_HOME_MODE,
  RUNNER_USER,
  SYSTEM_MANAGED_SETTINGS_PATH,
  managedSettingsText,
} from '../backends/user';
import { PINNED_IMAGE, type ContainerRuntime } from '../config/config';
import type { Exec } from '../host/exec';
import { CURRENT_LINK, RELEASES_DIR } from '../update/install-layout';
import {
  LAUNCH_DAEMON_PATH,
  LAUNCH_LABEL,
  SAFE_PATH,
  SUDOERS_PATH,
  SYSTEMD_UNIT_NAME,
  bundleOf,
  jobExecOf,
  nodeOf,
  launchAgentPlist,
  launchDaemonPlist,
  sudoersRule,
  systemdUnit,
  DOCUMENTED_DEFAULTS,
} from './templates';

/**
 * `team-console-runner install` (ADR 0008 decision 11, threat model C11 "the installer escalates"): computes every
 * privileged step first, refuses one that would write outside `TC_RUNNER_HOME`, the LaunchDaemon plist, the sudoers
 * file, the managed-settings path and the two deny lists of `cron` and `at` (`container`: the home and its own service unit), lists them all with
 * `--dry-run` and runs them only with `--yes`. Idempotent: a step whose result is already in place is left out. It
 * never handles a credential or an enrolment code; it prints the steps the operator does by hand.
 */

export type InstallStep =
  | {
      readonly kind: 'run';
      readonly command: string;
      readonly args: readonly string[];
      readonly stdin?: string;
    }
  | { readonly kind: 'mkdir'; readonly path: string; readonly mode: number; readonly owner?: string }
  | {
      readonly kind: 'write';
      readonly path: string;
      readonly mode: number;
      readonly owner?: string;
      readonly content: string;
    };

export interface PathFacts {
  readonly uid: number;
  readonly mode: number;
  /** From `lstat`: a symlink is reported as one, never as what it points to. */
  readonly kind: 'directory' | 'file' | 'symlink' | 'other';
  /** Bytes, for a file: `self-check` reports a credential's length without opening it. */
  readonly size?: number;
}

/** The host as the installer sees it; the spec drives a fake and asserts the steps. */
export interface InstallHost {
  readonly platform: string;
  readonly uid: number;
  readonly homeDir: string;
  /** Read-only queries (`dscl -list`, `docker version`); every change is a step. */
  readonly exec: Exec;
  stat(path: string): Promise<PathFacts | null>;
  /** Every symlink resolved; `null` when the path does not exist. */
  realpath(path: string): Promise<string | null>;
  read(path: string): Promise<string | null>;
  apply(step: InstallStep): Promise<void>;
}

export interface InstallOptions {
  readonly backend: 'user' | 'container';
  readonly apply: boolean;
  /** Where the release was extracted: `team-console-runner.mjs` and `bin/job-exec`. */
  readonly prefix: string;
  /** The node install was started with, as given (`process.argv0`), not its realpath: the `container` service runs it. */
  readonly node: string;
  readonly home?: string | undefined;
  readonly image?: string | undefined;
  readonly runtime?: ContainerRuntime | undefined;
}

export interface InstallPlan {
  readonly steps: readonly InstallStep[];
  /** What the operator does by hand afterwards. */
  readonly next: readonly string[];
}

export class InstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InstallError';
  }
}

const DSCL = '/usr/bin/dscl';
const DSEDITGROUP = '/usr/sbin/dseditgroup';
const ID_RANGE = { from: 400, to: 499 } as const;
const ROOT_OWNER = 'root:wheel';
/** `at` and `cron` read these lists on macOS; a user named in one may not use that tool. */
const CRON_DIR = '/usr/lib/cron';
const DENY_LISTS = [`${CRON_DIR}/cron.deny`, `${CRON_DIR}/at.deny`] as const;
const managedSettingsDirOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));

function assertSafePath(label: string, path: string): void {
  if (!SAFE_PATH.test(path) || path.split('/').includes('..')) {
    throw new InstallError(
      `${label} must be an absolute path of letters, digits, ".", "_", "-" and "/" (${path})`,
    );
  }
}

/** `name id` lines of `dscl . -list /Users UniqueID`. */
function parseIdList(output: string): Map<string, number> {
  const ids = new Map<string, number>();
  for (const line of output.split('\n')) {
    const match = /^(\S+)\s+(-?\d+)$/.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) {
      ids.set(match[1], Number(match[2]));
    }
  }
  return ids;
}

async function listIds(host: InstallHost, kind: 'Users' | 'Groups'): Promise<Map<string, number>> {
  const { code, stdout } = await host.exec(DSCL, [
    '.',
    '-list',
    `/${kind}`,
    kind === 'Users' ? 'UniqueID' : 'PrimaryGroupID',
  ]);
  if (code !== 0) {
    throw new InstallError(`dscl could not list ${kind.toLowerCase()}`);
  }
  return parseIdList(stdout);
}

async function needsWrite(
  host: InstallHost,
  path: string,
  content: string,
  mode: number,
  uid: number,
): Promise<boolean> {
  const facts = await host.stat(path);
  return facts === null || facts.uid !== uid || facts.mode !== mode || (await host.read(path)) !== content;
}

async function needsDir(
  host: InstallHost,
  path: string,
  mode: number,
  uid: number | undefined,
): Promise<boolean> {
  const facts = await host.stat(path);
  if (facts !== null && facts.kind !== 'directory') {
    // #598: `_tcrunner` owns its home and can plant a link where a directory belongs; never chmod through it.
    throw new InstallError(
      `${path} is a ${facts.kind}, not a directory: check who put it there, remove it, run install again`,
    );
  }
  return facts === null || facts.mode !== mode || uid === undefined || facts.uid !== uid;
}

/** A Homebrew keg: `<brew prefix>/Cellar/<formula>/<version>/bin/node`. */
const CELLAR_NODE = /^(\/.+)\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/;

/**
 * #772: the node path the services run. A path into Homebrew's Cellar names one version, which the next `brew upgrade`
 * deletes, and launchd then restarts a missing binary every 30 s. So the given path is kept, never its realpath,
 * unless it or its target is a keg: then the versionless `<brew prefix>/opt/<formula>/bin/node` link that survives
 * upgrades, or a refusal when that link does not exist.
 */
export async function stableNodeOf(given: string, host: Pick<InstallHost, 'realpath'>): Promise<string> {
  const target = await host.realpath(given);
  const keg = CELLAR_NODE.exec(given) ?? (target === null ? null : CELLAR_NODE.exec(target));
  if (keg === null) {
    if (given.includes('/Cellar/') || target?.includes('/Cellar/') === true) {
      throw new InstallError(
        `node ${given} is inside Homebrew's Cellar, which brew upgrade replaces; run install with a node outside it (docs/runbooks/runner.md › user backend)`,
      );
    }
    return given;
  }
  const [, brewPrefix = '', formula = 'node'] = keg;
  const link = `${brewPrefix}/opt/${formula}/bin/node`;
  if ((await host.realpath(link)) === null) {
    throw new InstallError(
      `node ${given} is inside Homebrew's Cellar, which brew upgrade replaces, and ${link} does not exist: run brew link ${formula} (or brew reinstall ${formula}), then install again`,
    );
  }
  return link;
}

const isRootOnly = (facts: PathFacts | null): boolean =>
  facts !== null && facts.uid === 0 && (facts.mode & 0o022) === 0;
const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';

const LS = '/bin/ls';
/**
 * An ACE that lets its holder write, append, add or delete entries, or take the file over; the mode says nothing of it.
 * The same policy as `acl_root_only` in `apps/runner/bin/team-console-runner` (shell globs there): change both.
 * `testing/acl-policy-cases.ts` is the one table both specs run.
 */
const FOREIGN_WRITE_ACE = / allow \S*(?:write|append|add_|delete|chown)/;
/** Root's own entry is skipped whatever it grants: root can write the path anyway. */
const ROOT_ACE = /^\s*\d+: user:root /;

/**
 * True when `ls -lde` (macOS; never following a link) lists an ACE that lets anyone but root write `path`, or cannot
 * list it at all. Node's `lstat` cannot see ACLs, and `chmod +a` adds them without changing the mode (#894).
 */
export async function hasForeignWriteAcl(exec: Exec, path: string): Promise<boolean> {
  const { code, stdout } = await exec(LS, ['-lde', path]);
  if (code !== 0) {
    return true;
  }
  // The first line is the entry itself, each further one an ACE: " 0: user:alice allow write,append".
  return stdout
    .split('\n')
    .slice(1)
    .some((ace) => !ROOT_ACE.test(ace) && FOREIGN_WRITE_ACE.test(ace));
}

/**
 * The bundle, `job-exec` and `node` the sudoers rule and the daemon name must be root's alone, or the rule hands them
 * out (S2 of the #634 security note: the daemon runs `<prefix>/node` as `_tcrunner`). An entry `update` turned into a
 * link through `current` is judged by what it resolves to as well, since a link's own mode says nothing; so are
 * `releases/` and the release `current` names (#884). That release must sit directly in `releases/`, and on macOS no
 * ACL entry on any of these may let anyone but root write (#894).
 *
 * Every directory above the prefix and above each link target, up to `/`, is held to the same rule (#900): whoever can
 * write one of them can swap what sits below it. The launcher's `root_only` (`apps/runner/bin/team-console-runner`)
 * walks the same way at every root start, so install refusing here means the service never fails at first start.
 */
export async function assertRootOwnedPrefix(host: InstallHost, prefix: string): Promise<void> {
  const refuse = (path: string): never => {
    throw new InstallError(
      `${path} must exist, be root-owned and writable by root only (on macOS, no ACL entry that lets anyone else write): extract the release with sudo (docs/runbooks/runner.md)`,
    );
  };
  const rootOnly = async (path: string, facts: PathFacts | null): Promise<boolean> =>
    isRootOnly(facts) && (host.platform !== 'darwin' || !(await hasForeignWriteAcl(host.exec, path)));
  // A directory already walked has had everything above it walked too.
  const walked = new Set<string>();
  const assertAncestors = async (path: string): Promise<void> => {
    for (let dir = parentOf(path); !walked.has(dir); dir = parentOf(dir)) {
      walked.add(dir);
      const facts = await host.stat(dir);
      if (!(await rootOnly(dir, facts))) {
        refuse(dir);
      }
      if (facts?.kind === 'symlink') {
        // /tmp and /var on macOS: the link is root's, and so must be the directory it names and all above that.
        const target = await host.realpath(dir);
        if (target === null) {
          return refuse(dir);
        }
        const targetFacts = await host.stat(target);
        if (targetFacts?.kind !== 'directory' || !(await rootOnly(target, targetFacts))) {
          refuse(target);
        }
        await assertAncestors(target);
      } else if (facts?.kind !== 'directory') {
        refuse(dir);
      }
      if (dir === '/') {
        return;
      }
    }
  };
  for (const path of [prefix, `${prefix}/bin`, bundleOf(prefix), jobExecOf(prefix), nodeOf(prefix)]) {
    const facts = await host.stat(path);
    if (!(await rootOnly(path, facts))) {
      refuse(path);
    }
    await assertAncestors(path);
    if (facts?.kind === 'symlink') {
      const target = await host.realpath(path);
      if (target === null) {
        return refuse(path);
      }
      const targetFacts = await host.stat(target);
      if (targetFacts?.kind !== 'file' || !(await rootOnly(target, targetFacts))) {
        refuse(target);
      }
      await assertAncestors(target);
    }
  }
  // #884: in the layout `update` leaves, whoever can write `releases/` or repoint `current` changes what every link
  // above resolves to. A tarball extracted by hand is flat and has neither.
  const releases = `${prefix}/${RELEASES_DIR}`;
  const releasesFacts = await host.stat(releases);
  if (
    releasesFacts !== null &&
    (releasesFacts.kind !== 'directory' || !(await rootOnly(releases, releasesFacts)))
  ) {
    refuse(releases);
  }
  const current = `${prefix}/${CURRENT_LINK}`;
  const currentFacts = await host.stat(current);
  if (currentFacts === null) {
    return;
  }
  // #900: one reason per refusal, so the operator knows which of them to fix.
  const refuseCurrent = (reason: string): never => {
    throw new InstallError(
      `${current} ${reason}; it must be a root-owned link to a release directly in ${releases}: extract the release with sudo (docs/runbooks/runner.md)`,
    );
  };
  if (currentFacts.kind !== 'symlink') {
    return refuseCurrent(`is a ${currentFacts.kind}, not a link`);
  }
  // A link's own mode says nothing; its owner and the directory it sits in (the prefix, checked above) do.
  if (currentFacts.uid !== 0) {
    return refuseCurrent(`is a link owned by uid ${String(currentFacts.uid)}, not by root`);
  }
  if (releasesFacts === null) {
    return refuseCurrent(`is a link, but ${releases} does not exist`);
  }
  const release = await host.realpath(current);
  if (release === null) {
    return refuseCurrent('is a link that leads nowhere');
  }
  // Physical paths on both sides: the prefix itself may sit under a link (/tmp, /var on macOS).
  if (parentOf(release) !== (await host.realpath(releases))) {
    refuseCurrent(`points to ${release}, which is not directly in ${releases}`);
  }
  const releaseFacts = await host.stat(release);
  if (releaseFacts?.kind !== 'directory' || !(await rootOnly(release, releaseFacts))) {
    refuse(release);
  }
  await assertAncestors(release);
}

/**
 * The deny lists do not stop work that was scheduled before the job user was named in them (#1567), so what is there is
 * looked for and never removed here. The crontab's file is read directly: `crontab -u` may refuse a barred user's.
 * Then the tools themselves are asked as the job user, since an allow list or a missing deny list changes what counts.
 */
async function assertNothingScheduled(host: InstallHost, prefix: string): Promise<void> {
  const tab = `${CRON_DIR}/tabs/${JOB_USER}`;
  if ((await host.stat(tab)) !== null) {
    throw new InstallError(`${JOB_USER} has a crontab (${tab}): look at it, remove it, run install again`);
  }
  const jobs = await host.exec('/usr/bin/find', [`${CRON_DIR}/jobs/`, '-user', JOB_USER]);
  if (jobs.code !== 0) {
    throw new InstallError(`could not look for at jobs of ${JOB_USER} in ${CRON_DIR}/jobs`);
  }
  if (jobs.stdout.trim() !== '') {
    throw new InstallError(
      `${JOB_USER} has at jobs in ${CRON_DIR}/jobs: look at them, remove them, run install again`,
    );
  }
  const barred = await host.exec('/usr/bin/sudo', [
    '-n',
    '-u',
    JOB_USER,
    '--',
    jobExecOf(prefix),
    'scheduled',
  ]);
  if (barred.code !== 0 || barred.stdout.trim() !== '') {
    throw new InstallError(
      `${JOB_USER} may still schedule work (${barred.stdout.trim().replaceAll('\n', ', ') || 'no answer'}), so no job would start: ` +
        `check cron.allow, cron.deny, at.allow and at.deny in ${CRON_DIR}`,
    );
  }
}

/** The deny lists with the job user added. One that is absent is left so: creating it would change who else may. */
async function denyListSteps(host: InstallHost): Promise<InstallStep[]> {
  const steps: InstallStep[] = [];
  for (const path of DENY_LISTS) {
    const listed = await host.read(path);
    if (listed === null) {
      continue;
    }
    // `at` reads a name only when a line break follows it, the last one included.
    const lines = listed === '' || listed.endsWith('\n') ? listed : `${listed}\n`;
    const content = lines.split('\n').includes(JOB_USER) ? lines : `${lines}${JOB_USER}\n`;
    if (content !== listed) {
      steps.push({ kind: 'write', path, mode: 0o644, owner: ROOT_OWNER, content });
    }
  }
  return steps;
}

const createUser = (name: string, uid: number, gid: number, home: string, realName: string): InstallStep[] =>
  [
    [],
    ['UniqueID', String(uid)],
    ['PrimaryGroupID', String(gid)],
    ['UserShell', '/usr/bin/false'],
    ['NFSHomeDirectory', home],
    ['RealName', realName],
    ['IsHidden', '1'],
    ['Password', '*'],
  ].map((attribute) => ({
    kind: 'run',
    command: DSCL,
    args: ['.', '-create', `/Users/${name}`, ...attribute],
  }));

async function planUser(options: InstallOptions, host: InstallHost): Promise<InstallPlan> {
  if (host.platform !== 'darwin') {
    throw new InstallError(
      '--backend user installs on macOS (dscl, LaunchDaemon); on Linux use --backend container',
    );
  }
  const home = options.home ?? DOCUMENTED_DEFAULTS.home;
  assertSafePath('--home', home);
  assertSafePath('the release directory', options.prefix);
  await assertRootOwnedPrefix(host, options.prefix);
  // The release's own node, never the one install was started with: root-owned, so the login user cannot become
  // _tcrunner by replacing it (S2 of the #634 security note, R-ROOT-2).
  const node = nodeOf(options.prefix);

  const users = await listIds(host, 'Users');
  const groups = await listIds(host, 'Groups');
  const taken = new Set([...users.values(), ...groups.values()]);
  const freeId = (): number => {
    for (let id = ID_RANGE.from; id <= ID_RANGE.to; id += 1) {
      if (!taken.has(id)) {
        taken.add(id);
        return id;
      }
    }
    throw new InstallError(
      `no free id from ${String(ID_RANGE.from)} to ${String(ID_RANGE.to)} for the runner users`,
    );
  };

  const steps: InstallStep[] = [];
  const jobGid = groups.get(JOB_USER) ?? freeId();
  if (!groups.has(JOB_USER)) {
    steps.push({
      kind: 'run',
      command: DSEDITGROUP,
      args: ['-o', 'create', '-i', String(jobGid), '-r', 'team-console job', JOB_USER],
    });
  }
  for (const [name, userHome, realName] of [
    [JOB_USER, '/var/empty', 'team-console job'],
    [RUNNER_USER, home, 'team-console runner'],
  ] as const) {
    if (users.has(name)) {
      // An existing account is kept, but never one with admin rights.
      const admin = await host.exec(DSEDITGROUP, ['-o', 'checkmember', '-m', name, 'admin']);
      if (admin.code === 0) {
        throw new InstallError(`${name} exists and is an admin; remove it from the admin group first`);
      }
    } else {
      steps.push(...createUser(name, freeId(), jobGid, userHome, realName));
    }
  }

  const runnerUid = users.get(RUNNER_USER);
  const runnerOwner = `${RUNNER_USER}:${JOB_USER}`;
  for (const [path, mode] of [
    // #599: a job only traverses the home to reach jobs/, work/ and plugin/; it must not list it.
    [home, RUNNER_HOME_MODE],
    [`${home}/credentials`, 0o700],
    [`${home}/logs`, 0o700],
  ] as const) {
    if (await needsDir(host, path, mode, runnerUid)) {
      steps.push({ kind: 'mkdir', path, mode, owner: runnerOwner });
    }
  }

  steps.push(...(await denyListSteps(host)));

  const settingsPath = SYSTEM_MANAGED_SETTINGS_PATH.darwin;
  const settingsDir = managedSettingsDirOf(settingsPath);
  if (await needsDir(host, settingsDir, 0o755, 0)) {
    steps.push({ kind: 'mkdir', path: settingsDir, mode: 0o755, owner: ROOT_OWNER });
  }
  const sudoers = sudoersRule(options.prefix);
  const files = { node, prefix: options.prefix, home };
  for (const [path, mode, content] of [
    [settingsPath, 0o644, managedSettingsText()],
    [SUDOERS_PATH, 0o440, sudoers],
    [LAUNCH_DAEMON_PATH, 0o644, launchDaemonPlist(files)],
  ] as const) {
    if (await needsWrite(host, path, content, mode, 0)) {
      if (path === SUDOERS_PATH) {
        // A sudoers file that does not parse can lock every admin out of sudo: checked before it is written.
        steps.push({ kind: 'run', command: '/usr/sbin/visudo', args: ['-c', '-f', '-'], stdin: content });
      }
      steps.push({ kind: 'write', path, mode, owner: ROOT_OWNER, content });
    }
  }

  const runner = `sudo -u ${RUNNER_USER} env HOME=${home} TC_RUNNER_HOME=${home}`;
  return {
    steps,
    next: [
      `1. Enrol: ${runner} ${node} ${bundleOf(options.prefix)} enrol --url <console origin> --backend user --credential setup-token --code - (paste the tce_… code from Settings › Runners at the prompt, or the whole command shown there: the code is taken from it; never as an argument, #582)`,
      `2. Claude credential: sudo -u ${RUNNER_USER} sh -c 'umask 077; HOME=${home} exec claude setup-token', then store the token it prints: sudo -u ${RUNNER_USER} sh -c 'umask 077; cat > ${home}/credentials/claude-setup-token' (paste, then Ctrl-D)`,
      `3. Start: sudo launchctl bootstrap system ${LAUNCH_DAEMON_PATH}`,
    ],
  };
}

async function planContainer(options: InstallOptions, host: InstallHost): Promise<InstallPlan> {
  if (host.uid === 0) {
    throw new InstallError('install --backend container as the user the runner runs as, without sudo');
  }
  const runtime = options.runtime ?? 'docker';
  if (options.image === undefined || !PINNED_IMAGE.test(options.image)) {
    throw new InstallError('--image must be the runner image pinned by digest: <name>@sha256:<64 hex>');
  }
  const home = options.home ?? join(host.homeDir, '.team-console-runner');
  for (const [label, path] of [
    ['--home', home],
    ['the release directory', options.prefix],
    ['node', options.node],
  ] as const) {
    assertSafePath(label, path);
  }
  const node = await stableNodeOf(options.node, host);
  assertSafePath('node', node);
  if ((await host.exec(runtime, ['version'])).code !== 0) {
    throw new InstallError(`${runtime} is not installed or its daemon is not running`);
  }
  const files = { node, prefix: options.prefix, home };
  const unit =
    host.platform === 'darwin'
      ? {
          dir: join(host.homeDir, 'Library/LaunchAgents'),
          name: `${LAUNCH_LABEL}.plist`,
          content: launchAgentPlist(files),
        }
      : {
          dir: join(host.homeDir, '.config/systemd/user'),
          name: SYSTEMD_UNIT_NAME,
          content: systemdUnit(files),
        };
  const unitPath = join(unit.dir, unit.name);
  const steps: InstallStep[] = [{ kind: 'run', command: runtime, args: ['pull', options.image] }];
  if (await needsDir(host, home, 0o700, host.uid)) {
    steps.push({ kind: 'mkdir', path: home, mode: 0o700 });
  }
  if ((await host.stat(unit.dir)) === null) {
    steps.push({ kind: 'mkdir', path: unit.dir, mode: 0o755 });
  }
  if (await needsWrite(host, unitPath, unit.content, 0o644, host.uid)) {
    steps.push({ kind: 'write', path: unitPath, mode: 0o644, content: unit.content });
  }
  const start =
    host.platform === 'darwin'
      ? `launchctl bootstrap gui/${String(host.uid)} ${unitPath}`
      : 'systemctl --user daemon-reload && systemctl --user enable --now team-console-runner';
  return {
    steps,
    next: [
      `1. Enrol: TC_ENROL_CODE=<tce_… from Settings › Runners> TC_RUNNER_HOME=${home} ${node} ${bundleOf(options.prefix)} enrol --url <console origin> --backend container --image ${options.image} --credential api-key (or --credential claude-config-dir --claude-config-dir <path>)`,
      '2. Credential: put the Anthropic API key in <home>/credentials/anthropic.key (0600), or skip for claude-config-dir',
      `3. Start: ${start}`,
    ],
  };
}

/** Every path a step writes, against decision 11's list; a plan that strays is a bug, refused before anything runs. */
export function assertAllowedPaths(options: InstallOptions, host: InstallHost, plan: InstallPlan): void {
  const home =
    options.home ??
    (options.backend === 'user' ? DOCUMENTED_DEFAULTS.home : join(host.homeDir, '.team-console-runner'));
  const settingsPath = SYSTEM_MANAGED_SETTINGS_PATH.darwin;
  const exact =
    options.backend === 'user'
      ? [LAUNCH_DAEMON_PATH, SUDOERS_PATH, settingsPath, managedSettingsDirOf(settingsPath), ...DENY_LISTS]
      : [
          join(host.homeDir, 'Library/LaunchAgents'),
          join(host.homeDir, 'Library/LaunchAgents', `${LAUNCH_LABEL}.plist`),
          join(host.homeDir, '.config/systemd/user'),
          join(host.homeDir, '.config/systemd/user', SYSTEMD_UNIT_NAME),
        ];
  for (const step of plan.steps) {
    if (
      step.kind !== 'run' &&
      !exact.includes(step.path) &&
      step.path !== home &&
      !step.path.startsWith(`${home}/`)
    ) {
      throw new InstallError(`refusing to write ${step.path}: outside what the installer may touch`);
    }
  }
}

const quote = (arg: string): string =>
  /^[A-Za-z0-9._/:=@+,-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;
const octal = (mode: number): string => `0${mode.toString(8)}`;

export function describeStep(step: InstallStep): string {
  switch (step.kind) {
    case 'run':
      return (
        [step.command, ...step.args].map(quote).join(' ') +
        (step.stdin === undefined ? '' : ' < (the file below)')
      );
    case 'mkdir':
      return `mkdir -m ${octal(step.mode)} ${quote(step.path)}${step.owner === undefined ? '' : ` && chown ${step.owner} ${quote(step.path)}`}`;
    case 'write':
      return `write ${quote(step.path)} (${octal(step.mode)}${step.owner === undefined ? '' : ` ${step.owner}`}, ${String(Buffer.byteLength(step.content))} bytes)`;
  }
}

export async function planInstall(options: InstallOptions, host: InstallHost): Promise<InstallPlan> {
  const plan =
    options.backend === 'user' ? await planUser(options, host) : await planContainer(options, host);
  assertAllowedPaths(options, host, plan);
  return plan;
}

/** Plans, then lists (`--dry-run`) or applies (`--yes`) every step in order; stops at the first that fails. */
export async function runInstall(
  options: InstallOptions,
  host: InstallHost,
  out: (line: string) => void,
  /** `setup` does the by-hand steps itself, so it leaves them out. */
  display: { readonly showNext: boolean } = { showNext: true },
): Promise<InstallPlan> {
  if (options.apply && options.backend === 'user' && host.uid !== 0) {
    throw new InstallError('install --backend user --yes changes system files: run it with sudo');
  }
  const plan = await planInstall(options, host);
  const who = options.backend === 'user' ? 'as root' : 'as you';
  if (plan.steps.length === 0) {
    out('Already installed: nothing to change.');
  } else {
    out(
      options.apply
        ? `Applying ${String(plan.steps.length)} steps ${who}:`
        : `Dry run, nothing changed. With --yes these ${String(plan.steps.length)} steps run ${who}:`,
    );
  }
  for (const [index, step] of plan.steps.entries()) {
    out(`  ${String(index + 1)}. ${describeStep(step)}`);
    if (options.apply) {
      try {
        await host.apply(step);
      } catch (error: unknown) {
        throw new InstallError(
          `step ${String(index + 1)} failed (${error instanceof Error ? error.message : 'unknown error'}); later steps did not run`,
        );
      }
    }
  }
  if (options.apply && options.backend === 'user') {
    // After the lists are in place, so nothing can be added behind the look.
    await assertNothingScheduled(host, options.prefix);
  }
  if (display.showNext) {
    out('Then, by hand:');
    plan.next.forEach((line) => out(`  ${line}`));
  }
  return plan;
}

const kindOf = (stats: Stats): PathFacts['kind'] =>
  stats.isSymbolicLink() ? 'symlink' : stats.isDirectory() ? 'directory' : stats.isFile() ? 'file' : 'other';

interface Ownership {
  readonly uid: number;
  readonly gid: number;
}

const isErrno = (error: unknown, ...codes: string[]): boolean =>
  error instanceof Error && 'code' in error && typeof error.code === 'string' && codes.includes(error.code);

/**
 * #598: mode and owner are set on an `O_DIRECTORY | O_NOFOLLOW` handle (`fchmod`, `fchown`), never by path, so a
 * symlink, a file or a hard link `_tcrunner` swaps in under its home is refused (ELOOP / ENOTDIR) or never touched.
 */
async function settleDirectory(path: string, mode: number, owner: Ownership | undefined): Promise<void> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch (error: unknown) {
    if (isErrno(error, 'ELOOP', 'ENOTDIR')) {
      throw new Error(`${path} is not a directory (a symlink is refused too)`, { cause: error });
    }
    throw error;
  }
  try {
    if (!(await handle.stat()).isDirectory()) {
      throw new Error(`${path} is not a directory`);
    }
    if (owner !== undefined) {
      await handle.chown(owner.uid, owner.gid);
    }
    await handle.chmod(mode);
  } finally {
    await handle.close();
  }
}

/** The real host. `apply` opens with `O_NOFOLLOW` and sets mode and owner on that handle only. */
export function systemInstallHost(base: {
  platform: string;
  uid: number;
  homeDir: string;
  exec: Exec;
}): InstallHost {
  const idOf = async (
    command: string,
    args: readonly string[],
    parse: RegExp,
    label: string,
  ): Promise<number> => {
    const { code, stdout } = await base.exec(command, args);
    const match = code === 0 ? parse.exec(stdout.trim()) : null;
    if (match?.[1] === undefined) {
      throw new Error(`could not resolve ${label}`);
    }
    return Number(match[1]);
  };
  // Resolved at apply time: the users and the group may be created by earlier steps of the same run.
  const ownershipOf = async (owner: string | undefined): Promise<Ownership | undefined> => {
    if (owner === undefined) {
      return undefined;
    }
    const parts = owner.split(':');
    const [user, group] = parts;
    if (parts.length !== 2 || user === undefined || group === undefined || user === '' || group === '') {
      throw new Error(`owner must be user:group (${owner})`);
    }
    return {
      uid: await idOf('/usr/bin/id', ['-u', user], /^(\d+)$/, `user ${user}`),
      gid: await idOf(
        DSCL,
        ['.', '-read', `/Groups/${group}`, 'PrimaryGroupID'],
        /PrimaryGroupID:\s*(\d+)/,
        `group ${group}`,
      ),
    };
  };
  return {
    ...base,
    stat: async (path) => {
      try {
        const stats = await lstat(path);
        return { uid: stats.uid, mode: stats.mode & 0o7777, kind: kindOf(stats), size: stats.size };
      } catch (error: unknown) {
        if (isErrno(error, 'ENOENT')) {
          return null;
        }
        throw error;
      }
    },
    realpath: async (path) => {
      try {
        return await realpath(path);
      } catch (error: unknown) {
        if (isErrno(error, 'ENOENT', 'ENOTDIR')) {
          return null;
        }
        throw error;
      }
    },
    read: async (path) => {
      try {
        return await readFile(path, 'utf8');
      } catch (error: unknown) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return null;
        }
        throw error;
      }
    },
    apply: async (step) => {
      switch (step.kind) {
        case 'run': {
          const { code } = await base.exec(step.command, step.args, { stdin: step.stdin });
          if (code !== 0) {
            throw new Error(`${step.command} exited ${String(code)}`);
          }
          return;
        }
        case 'mkdir': {
          const owner = await ownershipOf(step.owner);
          await mkdir(step.path, { recursive: true, mode: step.mode });
          await settleDirectory(step.path, step.mode, owner);
          return;
        }
        case 'write': {
          const owner = await ownershipOf(step.owner);
          // No O_TRUNC: a hard link to someone else's file must be refused before a byte of it changes.
          // O_NONBLOCK: a FIFO planted at the path fails the open (ENXIO) or reaches the isFile check, never blocks it.
          const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
          const handle = await open(step.path, flags, step.mode);
          try {
            const stats = await handle.stat();
            if (!stats.isFile() || stats.nlink > 1) {
              throw new Error(`${step.path} is not a regular file with a single link`);
            }
            await handle.truncate(0);
            if (owner !== undefined) {
              await handle.chown(owner.uid, owner.gid);
            }
            await handle.chmod(step.mode);
            await handle.writeFile(step.content, 'utf8');
          } finally {
            await handle.close();
          }
        }
      }
    },
  };
}
