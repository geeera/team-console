import {
  attestationVerifyArgs,
  compareRunnerVersions,
  isNodeBundled,
  isReleaseVersion,
  LAUNCH_DAEMON_PATH,
  LAUNCH_LABEL,
  LINUX_RUNNER_UNIT,
  RELEASE_REPOSITORY,
  RELEASE_SUMS_FILE,
  RUNNER_INSTALL_PREFIX,
  RUNNER_INSTALLED_LAUNCHER,
  RUNNER_SMOKE_CHECK_SINCE,
  tarballNameOf,
  type MacReleasePlatform,
} from '@shared/contracts';
import { LINUX_LOG_COMMAND, LINUX_STATUS_COMMAND, RUNNER_LOG_PATH, SELF_CHECK_COMMAND } from './runner-host';

/**
 * The commands of the runner help dialog (#1552 UX §4, orchestrator note): built here from the contracts' constants,
 * never in a translation, and only from values checked first — a release version `isReleaseVersion` accepts and a
 * processor on the allow-list. A runner's name, version and arch are its own report: they decide which commands are
 * shown and never enter one as text. Each copy block is one `&&` chain, so a failed step stops what follows (a
 * pasted line after sudo's password prompt would otherwise be swallowed or run after a failure), and no block needs
 * a shell variable from another.
 */

/** The Mac processors a release is built for, as `host.arch` reports them (`process.arch`). */
export const MAC_ARCHES = ['arm64', 'x64'] as const;
export type MacArch = (typeof MAC_ARCHES)[number];

/** The runner's reported processor when it is one a release exists for; anything else asks the owner. */
export function macArchOf(arch: string): MacArch | null {
  return (MAC_ARCHES as readonly string[]).includes(arch) ? (arch as MacArch) : null;
}

export function macPlatformOf(arch: MacArch): MacReleasePlatform {
  return arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
}

/** Whether the runner's version has `self-check`: `RUNNER_SMOKE_CHECK_SINCE`, the same release as the smoke check. */
export function hasSelfCheck(version: string): boolean {
  const order = compareRunnerVersions(version, RUNNER_SMOKE_CHECK_SINCE);
  return order !== null && order >= 0;
}

/** What one copy block is for; the dialog words its note by it. */
export type HelpCommandId =
  | 'download'
  | 'unpack'
  | 'plan'
  | 'apply'
  | 'bootstrap'
  | 'kickstart'
  | 'selfCheck'
  | 'status'
  | 'log'
  | 'restart';

export interface HelpCommand {
  readonly id: HelpCommandId;
  readonly code: string;
}

/** A numbered step of the dialog: its copy blocks in the order they run. */
export type HelpStepId =
  'download' | 'unpack' | 'moveService' | 'restartService' | 'check' | 'status' | 'log';

export interface HelpStep {
  readonly id: HelpStepId;
  readonly commands: readonly HelpCommand[];
}

const SERVICE = `system/${LAUNCH_LABEL}`;
export const MAC_KICKSTART_COMMAND = `sudo launchctl kickstart -k ${SERVICE}`;
export const MAC_BOOTSTRAP_COMMAND = `sudo launchctl bootstrap system ${LAUNCH_DAEMON_PATH}`;
export const MAC_STATUS_COMMAND = `sudo launchctl print ${SERVICE} | grep -E 'state =|last exit'`;
export const MAC_LOG_COMMAND = `sudo tail -n 30 ${RUNNER_LOG_PATH}`;
export const LINUX_RESTART_COMMAND = `sudo systemctl restart ${LINUX_RUNNER_UNIT}`;

/**
 * The tarball's attestation, then its checksum against the release's sums: the head of every chain that reads the
 * file, so a block pasted after a failed check never reaches the file (the check is never left to an earlier block).
 */
export function macVerifyCommandsOf(version: string, arch: MacArch): readonly string[] {
  const tarball = tarballNameOf(version, macPlatformOf(arch));
  return [
    `gh ${attestationVerifyArgs(tarball, version).join(' ')}`,
    `grep ' ${tarball}$' ${RELEASE_SUMS_FILE} | shasum -a 256 -c`,
  ];
}

/** Step 1: a clean folder, the release's tarball and sums, its attestation, then its checksum — one chain. */
export function macDownloadCommandOf(version: string, arch: MacArch): string {
  const tarball = tarballNameOf(version, macPlatformOf(arch));
  return [
    'cd "$(mktemp -d)"',
    `gh release download v${version} --repo ${RELEASE_REPOSITORY} --pattern '${tarball}' --pattern ${RELEASE_SUMS_FILE}`,
    ...macVerifyCommandsOf(version, arch),
  ].join(' && ');
}

/**
 * Step 2, in the same Terminal window as step 1 (the files are in its folder): the same two checks again, then
 * unpack over the old files as root, then print the new version.
 */
export function macUnpackCommandOf(version: string, arch: MacArch): string {
  const tarball = tarballNameOf(version, macPlatformOf(arch));
  return [
    ...macVerifyCommandsOf(version, arch),
    `sudo tar -xzf ${tarball} --no-same-owner -C ${RUNNER_INSTALL_PREFIX}`,
    `sudo ${RUNNER_INSTALLED_LAUNCHER} version`,
  ].join(' && ');
}

export const MAC_PLAN_COMMAND = `sudo ${RUNNER_INSTALLED_LAUNCHER} install --backend user --dry-run`;
/**
 * Rewrites the plist for the release's own node, then reloads it: `kickstart` does not reread a changed plist. The
 * pause lets the old process go, since `bootout` can return before it has; a `Bootstrap failed: 5` is answered by
 * `MAC_BOOTSTRAP_COMMAND` on its own.
 */
export const MAC_APPLY_COMMAND =
  `sudo ${RUNNER_INSTALLED_LAUNCHER} install --backend user --yes && ` +
  `{ sudo launchctl bootout ${SERVICE}; sleep 5; ${MAC_BOOTSTRAP_COMMAND}; }`;

/**
 * The Mac update from the runner's version to the release (runbook «Update» › `user` backend and «Upgrade notes»):
 * download and verify, unpack, then either move the service off Homebrew's node (a release before node was bundled)
 * or restart it, then the check. `null` when the release is not a version a command may carry.
 */
export function macUpdateStepsOf(
  release: string | null,
  arch: MacArch,
  current: string,
): readonly HelpStep[] | null {
  if (!isReleaseVersion(release)) {
    return null;
  }
  const service: HelpStep = isNodeBundled(current)
    ? { id: 'restartService', commands: [{ id: 'kickstart', code: MAC_KICKSTART_COMMAND }] }
    : {
        id: 'moveService',
        commands: [
          { id: 'plan', code: MAC_PLAN_COMMAND },
          { id: 'apply', code: MAC_APPLY_COMMAND },
          { id: 'bootstrap', code: MAC_BOOTSTRAP_COMMAND },
        ],
      };
  return [
    { id: 'download', commands: [{ id: 'download', code: macDownloadCommandOf(release, arch) }] },
    { id: 'unpack', commands: [{ id: 'unpack', code: macUnpackCommandOf(release, arch) }] },
    service,
    { id: 'check', commands: [{ id: 'selfCheck', code: SELF_CHECK_COMMAND }] },
  ];
}

/**
 * An offline Mac runner (#1552 UX §4.3): the service's state, the end of its log, a restart (or a bootstrap when it
 * is not loaded), and `self-check` from the release that has it.
 */
export function macOfflineStepsOf(current: string): readonly HelpStep[] {
  return [
    { id: 'status', commands: [{ id: 'status', code: MAC_STATUS_COMMAND }] },
    { id: 'log', commands: [{ id: 'log', code: MAC_LOG_COMMAND }] },
    {
      id: 'restartService',
      commands: [
        { id: 'kickstart', code: MAC_KICKSTART_COMMAND },
        { id: 'bootstrap', code: MAC_BOOTSTRAP_COMMAND },
      ],
    },
    ...(hasSelfCheck(current)
      ? [{ id: 'check', commands: [{ id: 'selfCheck', code: SELF_CHECK_COMMAND }] } satisfies HelpStep]
      : []),
  ];
}

/** An offline Linux runner (the one command's units, #634 PR 7): status, log, restart; the status is the check. */
export const LINUX_OFFLINE_STEPS: readonly HelpStep[] = [
  { id: 'status', commands: [{ id: 'status', code: LINUX_STATUS_COMMAND }] },
  { id: 'log', commands: [{ id: 'log', code: LINUX_LOG_COMMAND }] },
  { id: 'restartService', commands: [{ id: 'restart', code: LINUX_RESTART_COMMAND }] },
];
