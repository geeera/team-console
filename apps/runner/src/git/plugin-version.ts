import { compareRunnerVersions } from '@shared/contracts';
import { LaunchRefusal } from '../jobs/refusal';
import { runGit, type GitRunner } from './git';
import { PLUGIN_PATH_IN_REPO, type PluginSource } from './workspace';

/**
 * Whether a `chat` job may run `chat act` (#1553, SECURITY's condition on #1600): only with a plugin whose chat script
 * makes the here-document's end marker itself, 0.16.0 or later. An older plugin's turn still answers (`chat reply`),
 * it only loses the one command that changes items; the job is never refused for it.
 *
 * The version is read from git objects, never from a file on disk: `MANIFEST.json` of the commit the read-only copy
 * was taken from (`PluginSource.commit`), and only when the job's clone holds that same plugin tree and skill file,
 * unchanged on disk. The turn runs the clone's scripts and reads the clone's skill, so a clone that differs from the
 * copy counts as too old. Both hold regular files only, as every release of the plugin does.
 *
 * A kind's `minPlugin` (#1567) is judged the same way, but refuses the job: its command list names the plugin's scripts
 * as one release spells them.
 *
 * A version number proves nothing about who wrote the plugin: a repository can claim any version. This holds an old
 * plugin back; it is no defence against a hostile repository.
 */

/** The first plugin release whose chat script makes the end marker and masks marker-shaped text it prints. */
export const CHAT_ACT_SINCE = '0.16.0';

/** The first plugin release with `chat files` (#1555). */
export const CHAT_FILES_SINCE = '0.19.0';

/** `MANIFEST.json` is a few kB (one digest per vendored file); anything far larger is not one. */
export const MANIFEST_MAX_BYTES = 256 * 1024;

const MANIFEST_PATH = `${PLUGIN_PATH_IN_REPO}/MANIFEST.json`;
const OBJECT_ID = /^[0-9a-f]{40,64}$/;
/** An entry of `git ls-tree`: a regular file, never a link or a submodule. */
const REGULAR_FILE = /^(?:100644|100755) blob /;
// `<mode> <type> <id> <size>\t<path>` of `git ls-tree --long`, for a regular file.
const LS_TREE_LONG = /^(?:100644|100755) blob ([0-9a-f]{40,64}) +(\d+)\t/;

/** Why the plugin does not pass: enums only, for the job's notice and its refusal. */
export type PluginProblem =
  | 'manifest-missing'
  | 'manifest-too-large'
  | 'manifest-invalid'
  | 'version-not-semver'
  | 'version-below'
  | 'not-regular-files'
  | 'clone-differs'
  | 'unreadable';

export type PluginDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly reason: PluginProblem };

export interface PluginCheckInput {
  /** The project's bare mirror, read with the runner's git. */
  readonly mirror: string;
  /** What `vendorPluginSource` extracted: the commit and the plugin tree of the read-only copy. */
  readonly source: PluginSource;
  /** The job's clone, read with the job's git (`jobGit` on the `user` backend). */
  readonly clone: string;
  /** The skill file the prompt names, relative to the clone (`.claude/skills/pm-chat/SKILL.md`). */
  readonly skillPath: string;
  /** The runner's git env, for the mirror. */
  readonly runnerEnv: Readonly<Record<string, string>>;
  /** The job's git env, for the clone. */
  readonly jobEnv: Readonly<Record<string, string>>;
  readonly jobGit?: GitRunner | undefined;
  /** Told the error's name, never its message, when the answer is `unreadable`. */
  readonly log?: ((line: string) => void) | undefined;
}

/** The version of a `MANIFEST.json` text, or why there is none. */
export function manifestVersionOf(text: string): string | 'manifest-invalid' {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return 'manifest-invalid';
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return 'manifest-invalid';
  }
  const version: unknown = (parsed as Record<string, unknown>)['version'];
  return typeof version === 'string' ? version : 'manifest-invalid';
}

/** Whether a plugin version is enough: SemVer at or after `minimum`; a pre-release of it is not. */
export function versionDecisionOf(version: string, minimum: string): PluginDecision {
  const order = compareRunnerVersions(version, minimum);
  if (order === null) {
    return { allowed: false, reason: 'version-not-semver' };
  }
  return order < 0 ? { allowed: false, reason: 'version-below' } : { allowed: true };
}

async function objectIdOf(
  git: GitRunner,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
): Promise<string | null> {
  const id = (await git(args, env)).trim();
  return OBJECT_ID.test(id) ? id : null;
}

/** The entries of `paths` at `rev`, each `<mode> <type> <id>\t<path>`. */
async function treeEntriesOf(
  git: GitRunner,
  gitDir: readonly string[],
  rev: string,
  paths: readonly string[],
  env: Readonly<Record<string, string>>,
): Promise<string[]> {
  const listing = await git([...gitDir, 'ls-tree', '-r', '-z', rev, '--', ...paths], env);
  return listing.split('\0').filter((entry) => entry !== '');
}

/** Whether a `ls-tree` entry is exactly the skill: its whole path, everything after the first tab. */
const isSkillEntry = (entry: string, skillPath: string): boolean => {
  const tab = entry.indexOf('\t');
  return tab !== -1 && entry.slice(tab + 1) === skillPath;
};

/** Whether the copy's commit holds both the plugin tree and the skill, as regular files only. */
async function holdsRegularFilesOnly({
  mirror,
  source,
  skillPath,
  runnerEnv,
}: PluginCheckInput): Promise<boolean> {
  const entries = await treeEntriesOf(
    runGit,
    ['--git-dir', mirror],
    source.commit,
    [PLUGIN_PATH_IN_REPO, skillPath],
    runnerEnv,
  );
  return (
    entries.some((entry) => !isSkillEntry(entry, skillPath)) &&
    entries.some((entry) => isSkillEntry(entry, skillPath)) &&
    entries.every((entry) => REGULAR_FILE.test(entry))
  );
}

/** Whether the clone holds, committed and unchanged on disk, the plugin tree and the skill file of the copy. */
async function cloneMatches(input: PluginCheckInput): Promise<boolean> {
  const git = input.jobGit ?? runGit;
  const { mirror, clone, source, skillPath, runnerEnv, jobEnv } = input;
  const revParse = ['rev-parse', '--verify', '--end-of-options'];
  const cloneTree = await objectIdOf(git, ['-C', clone, ...revParse, `HEAD:${PLUGIN_PATH_IN_REPO}`], jobEnv);
  const cloneSkill = await objectIdOf(git, ['-C', clone, ...revParse, `HEAD:${skillPath}`], jobEnv);
  const copySkill = await objectIdOf(
    runGit,
    ['--git-dir', mirror, ...revParse, `${source.commit}:${skillPath}`],
    runnerEnv,
  );
  if (cloneTree === null || cloneTree !== source.tree || cloneSkill === null || cloneSkill !== copySkill) {
    return false;
  }
  // The same object id says nothing of the mode: the clone's skill must be a regular file too.
  const cloneSkillEntries = await treeEntriesOf(git, ['-C', clone], 'HEAD', [skillPath], jobEnv);
  if (cloneSkillEntries.length !== 1 || !cloneSkillEntries.every((entry) => REGULAR_FILE.test(entry))) {
    return false;
  }
  // The working tree is what runs: nothing modified, added, untracked or ignored under either path.
  const status = await git(
    [
      '-C',
      clone,
      'status',
      '--porcelain=v1',
      '--untracked-files=all',
      '--ignored=matching',
      '--',
      PLUGIN_PATH_IN_REPO,
      skillPath,
    ],
    jobEnv,
  );
  return status.trim() === '';
}

/** The `MANIFEST.json` version of the copy's commit, read as a bounded git object, or why there is none. */
async function copyVersionOf(input: PluginCheckInput): Promise<string> {
  const listing = await runGit(
    ['--git-dir', input.mirror, 'ls-tree', '--long', input.source.commit, '--', MANIFEST_PATH],
    input.runnerEnv,
  );
  if (listing.trim() === '') {
    return 'manifest-missing';
  }
  const entry = LS_TREE_LONG.exec(listing);
  if (entry === null) {
    return 'manifest-invalid';
  }
  if (Number(entry[2]) > MANIFEST_MAX_BYTES) {
    return 'manifest-too-large';
  }
  const text = await runGit(['--git-dir', input.mirror, 'cat-file', 'blob', entry[1] ?? ''], input.runnerEnv);
  return manifestVersionOf(text);
}

const READ_PROBLEMS: ReadonlySet<string> = new Set([
  'manifest-missing',
  'manifest-invalid',
  'manifest-too-large',
]);

/** Whether the plugin the job runs is `minimum` or later. Every failure to read or to match says no; none throws. */
async function pluginDecisionOf(input: PluginCheckInput, minimum: string): Promise<PluginDecision> {
  try {
    const version = await copyVersionOf(input);
    if (READ_PROBLEMS.has(version)) {
      return { allowed: false, reason: version as PluginProblem };
    }
    const decision = versionDecisionOf(version, minimum);
    if (!decision.allowed) {
      return decision;
    }
    if (!(await holdsRegularFilesOnly(input))) {
      return { allowed: false, reason: 'not-regular-files' };
    }
    return (await cloneMatches(input)) ? decision : { allowed: false, reason: 'clone-differs' };
  } catch (error) {
    input.log?.(`plugin version check failed: ${error instanceof Error ? error.name : 'unknown error'}`);
    return { allowed: false, reason: 'unreadable' };
  }
}

/** Whether this `chat` job may run `chat act`. */
export async function chatActDecisionOf(input: PluginCheckInput): Promise<PluginDecision> {
  return await pluginDecisionOf(input, CHAT_ACT_SINCE);
}

/** Whether this `chat` job may open the files the owner attached (#1555). */
export async function chatFilesDecisionOf(input: PluginCheckInput): Promise<PluginDecision> {
  return await pluginDecisionOf(input, CHAT_FILES_SINCE);
}

/** Refuses a job whose kind needs a later plugin than the one it would run (`KindLaunch.minPlugin`). */
export async function assertPluginAtLeast(input: PluginCheckInput, minimum: string): Promise<void> {
  const decision = await pluginDecisionOf(input, minimum);
  if (!decision.allowed) {
    throw new LaunchRefusal(
      'plugin-too-old',
      `the project's plugin did not pass the version check (${decision.reason}); this kind needs the product-team plugin ${minimum} or later, the release its command list names`,
    );
  }
}
