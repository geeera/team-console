import { LAUNCH_DAEMON_PATH, LAUNCH_LABEL, NODE_FILE, RUNNER_INSTALL_PREFIX } from '@shared/contracts';
import { JOB_USER, RUNNER_USER } from '../backends/user';
import { RUNNER_HOME_ENV } from '../config/config';

/**
 * The files `install` writes (ADR 0008 decision 11). `apps/runner/launchd/*.plist` and `apps/runner/sudoers/*` are
 * these templates rendered with the documented defaults; `templates.spec.ts` keeps them identical.
 */

// The console's help dialog builds its commands from the same label (#1552); re-exported so runner imports stay put.
export { LAUNCH_DAEMON_PATH, LAUNCH_LABEL };
export const SUDOERS_PATH = '/etc/sudoers.d/team-console-runner';
export const SYSTEMD_UNIT_NAME = 'team-console-runner.service';

/** A path every template may hold unquoted: absolute, no space, no character sudoers or XML would read. */
export const SAFE_PATH = /^\/[A-Za-z0-9._/-]{1,200}$/;

export interface ServiceFiles {
  /**
   * The `node` the service runs. The `user` backend's LaunchDaemon runs the release's own root-owned `<prefix>/node`
   * (#634 PR 5, S2); the `container` backend's service runs the path install was started with, never its realpath (#772).
   */
  readonly node: string;
  /** The directory holding `team-console-runner.mjs` and `bin/job-exec`. */
  readonly prefix: string;
  readonly home: string;
}

export const DOCUMENTED_DEFAULTS: ServiceFiles = {
  node: `${RUNNER_INSTALL_PREFIX}/${NODE_FILE}`,
  prefix: RUNNER_INSTALL_PREFIX,
  home: '/Users/_tcrunner',
};

/** The Node.js binary the release ships in the prefix (a link through `current` once `update` converted it). */
export const nodeOf = (prefix: string): string => `${prefix}/${NODE_FILE}`;
export const jobExecOf = (prefix: string): string => `${prefix}/bin/job-exec`;
export const bundleOf = (prefix: string): string => `${prefix}/team-console-runner.mjs`;
const dirOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';

/** Homebrew's prefixes: Apple silicon, Intel and Linux. */
const HOMEBREW_PREFIXES = ['/opt/homebrew', '/usr/local', '/home/linuxbrew/.linuxbrew'] as const;

/**
 * `<prefix>/bin` when `node` is one of Homebrew's (its `bin`, a versionless `opt/<formula>` link or a Cellar keg),
 * else `null`. #772: the runner process should find Homebrew's `git` and `claude` the way the operator's shell does.
 */
export function homebrewBinOf(node: string): string | null {
  for (const prefix of HOMEBREW_PREFIXES) {
    const rest = node.startsWith(`${prefix}/`) ? node.slice(prefix.length) : null;
    if (rest !== null && /^\/(?:bin|opt\/[^/]+\/bin|Cellar\/[^/]+\/[^/]+\/bin)\/node$/.test(rest)) {
      return `${prefix}/bin`;
    }
  }
  return null;
}

/** The runner process's PATH: the node's own directory first, then Homebrew's `bin` when node is Homebrew's. */
export function servicePathOf(node: string): string {
  const brew = homebrewBinOf(node);
  const dirs = [dirOf(node), ...(brew === null || brew === dirOf(node) ? [] : [brew])];
  return [...dirs, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
}

/** The one rule (threat model L3): `_tcrunner` may run `job-exec` as `_tcjob`, nothing else, with no password. */
export function sudoersRule(prefix: string): string {
  return [
    '# team-console-runner (ADR 0008 decision 11): the runner may start the job-exec wrapper as the job user; nothing',
    '# else. No pty, so the launch spec on stdin reaches job-exec and its output streams back to the runner.',
    `Defaults:${RUNNER_USER} !use_pty, !lecture`,
    `${RUNNER_USER} ALL=(${JOB_USER}) NOPASSWD: ${jobExecOf(prefix)}`,
    '',
  ].join('\n');
}

function plist(entries: readonly string[]): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    ...entries.map((line) => `  ${line}`),
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function serviceEntries(files: ServiceFiles, umask: number): string[] {
  const path = servicePathOf(files.node);
  return [
    `<key>Label</key><string>${LAUNCH_LABEL}</string>`,
    '<key>ProgramArguments</key>',
    '<array>',
    `  <string>${files.node}</string>`,
    `  <string>${bundleOf(files.prefix)}</string>`,
    '  <string>run</string>',
    '  <string>--loop</string>',
    '</array>',
    '<key>EnvironmentVariables</key>',
    '<dict>',
    `  <key>${RUNNER_HOME_ENV}</key><string>${files.home}</string>`,
    `  <key>HOME</key><string>${files.home}</string>`,
    `  <key>PATH</key><string>${path}</string>`,
    '</dict>',
    `<key>WorkingDirectory</key><string>${files.home}</string>`,
    `<key>Umask</key><integer>${String(umask)}</integer>`,
    '<key>RunAtLoad</key><true/>',
    '<key>KeepAlive</key><true/>',
    '<key>ThrottleInterval</key><integer>30</integer>',
    `<key>StandardOutPath</key><string>${files.home}/logs/runner.log</string>`,
    `<key>StandardErrorPath</key><string>${files.home}/logs/runner.log</string>`,
  ];
}

const STOP_TIMEOUT_SECONDS = 180;

/**
 * The `user` backend's LaunchDaemon: the runner as `_tcrunner`, umask 027 so the mirror it fetches is readable by
 * the job group and by no one else.
 */
export function launchDaemonPlist(files: ServiceFiles): string {
  return plist([
    ...serviceEntries(files, 0o027),
    // Between SIGTERM and SIGKILL: a stopped runner still ends its job, and revoking a push token alone may take 75 s.
    `<key>ExitTimeOut</key><integer>${String(STOP_TIMEOUT_SECONDS)}</integer>`,
    `<key>UserName</key><string>${RUNNER_USER}</string>`,
    `<key>GroupName</key><string>${JOB_USER}</string>`,
  ]);
}

/** The `container` backend's LaunchAgent (macOS): the runner as the logged-in user. */
export function launchAgentPlist(files: ServiceFiles): string {
  return plist(serviceEntries(files, 0o077));
}

/** The `container` backend's systemd user unit (Linux). */
export function systemdUnit(files: ServiceFiles): string {
  return [
    '[Unit]',
    'Description=team-console runner (container backend)',
    'After=network-online.target',
    '',
    '[Service]',
    `Environment=${RUNNER_HOME_ENV}=${files.home}`,
    `ExecStart=${files.node} ${bundleOf(files.prefix)} run --loop`,
    'UMask=0077',
    'Restart=always',
    'RestartSec=30',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}
