import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { chmod, cp, lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Sandbox } from '../backends/backend';
import { ensurePrivateDir, pathExists } from '../config/private-files';
import { KeyedLock } from '../host/keyed-lock';
import { LaunchRefusal } from '../jobs/refusal';
import { assertCleanGitConfig, MIRROR_REFSPEC } from './git-config';
import { GitError, runGit, withGitConfig, type GitRunner } from './git';

/**
 * The job's code (ADR 0008 decisions 2 and 7, threat model C3 row (b), C4 "vendored plugin swapped"): a bare mirror
 * per project under `work/<slug>/mirror`, fetched by the runner before each job; a fresh clone per job copied from it
 * (no hardlinks, no templates, so no hook comes along); and the product-team plugin taken from the default branch,
 * read-only and outside the clone. Whatever a job reads is in its own `jobs/<id>/`, never shared with another job.
 */

export const PLUGIN_PATH_IN_REPO = '.claude/product-team';
const TREE_ID = /^[0-9a-f]{40,64}$/;

/** What a clone or a fetch of the project's repository runs with (#1695). */
export interface UpstreamAccess {
  readonly env: Readonly<Record<string, string>>;
  /** Ends git when the job is stopped; git's failure is then the signal's reason. */
  readonly signal?: AbortSignal | undefined;
  /** What `repository-no-access` says; absent is that this computer's own access did not do. */
  readonly noAccess?: string | undefined;
}

export interface GitEnvs {
  /** The runner's git env: the mirror fetch may use the runner's own read access. */
  readonly runner: Readonly<Record<string, string>>;
  /** How the calls that reach the upstream run, and only those; absent is the runner's git env. */
  readonly upstream?: UpstreamAccess | undefined;
  /** The env a job's git would see (fresh HOME): config is judged and the clone made with it. */
  readonly job: Readonly<Record<string, string>>;
  /** Runs the clone's git as the job's user (the `user` backend); absent → the runner's own git. */
  readonly jobGit?: GitRunner | undefined;
  /** 0750 when a job user must read the runner's folders (the `user` backend); else 0700. */
  readonly dirMode?: 0o700 | 0o750 | undefined;
}

export const mirrorPathOf = (home: string, slug: string): string => join(home, 'work', slug, 'mirror');

/** Jobs of one project take turns with its mirror: a fetch or a removal would change it under another's copy. */
const mirrorLock = new KeyedLock();

/** Removes the project's mirror, so that the next job clones it again. */
export async function removeMirror(home: string, slug: string): Promise<void> {
  const mirror = mirrorPathOf(home, slug);
  await mirrorLock.run(mirror, () => removeTree(mirror));
}

/** Hooks a git command would run; the mirror and the clone are made without templates, so any file here is planted. */
async function assertNoHooks(hooksDir: string): Promise<void> {
  if (!(await pathExists(hooksDir))) {
    return;
  }
  const planted = (await readdir(hooksDir)).filter((name) => !name.endsWith('.sample'));
  if (planted.length > 0) {
    throw new LaunchRefusal('git-config-refused', `hooks present in ${hooksDir}: ${planted.join(', ')}`);
  }
}

async function localOriginUrls(mirror: string, env: Readonly<Record<string, string>>): Promise<string[]> {
  try {
    const output = await runGit(
      ['--git-dir', mirror, 'config', '--local', '--null', '--get-all', 'remote.origin.url'],
      env,
    );
    return output.split('\0').filter((value) => value !== '');
  } catch (error: unknown) {
    // `git config --get-all` exits 1 when the key is absent: a mirror without an origin is refused below.
    if (error instanceof GitError && error.exitCode === 1) {
      return [];
    }
    throw error;
  }
}

/**
 * Refuses a mirror whose origin is no longer the configured upstream (#591): a tampered mirror would fetch, and the
 * plugin be vendored, from elsewhere. A `url.*.insteadOf` in the mirror's or the job's config is refused by the
 * config table; the runner's own global file is the operator's, out of a job's reach on the `user` backend. URLs
 * never reach the message: one may carry a credential.
 */
async function assertMirrorOrigin(
  mirror: string,
  url: string,
  env: Readonly<Record<string, string>>,
): Promise<void> {
  const origins = await localOriginUrls(mirror, env);
  if (origins.length !== 1 || origins[0] !== url) {
    throw new LaunchRefusal(
      'git-config-refused',
      `remote.origin.url of ${mirror} does not match the configured repository; remove the mirror to re-clone it`,
    );
  }
}

const UPSTREAM_HEAD = /^ref: (refs\/heads\/[^\s]+)\tHEAD$/m;

/**
 * Points the mirror's `HEAD` (a file, not config, so a job could rewrite it) at the branch the upstream names as its
 * default (#721): `vendorPlugin` reads `HEAD`, and the job's clone checks it out. Refused when the upstream names none.
 */
async function pinMirrorHead(
  mirror: string,
  upstream: UpstreamAccess,
  env: Readonly<Record<string, string>>,
): Promise<void> {
  const advertised = await runUpstreamGit(
    ['--git-dir', mirror, 'ls-remote', '--symref', 'origin', 'HEAD'],
    upstream,
  );
  const branch = UPSTREAM_HEAD.exec(advertised)?.[1];
  if (branch === undefined) {
    throw new LaunchRefusal('git-config-refused', 'the upstream advertises no default branch (HEAD)');
  }
  await runGit(['check-ref-format', branch], env);
  await runGit(['--git-dir', mirror, 'symbolic-ref', 'HEAD', branch], env);
}

/** A git call to the upstream: a read it refuses is the owner's to fix (a private repository), not to retry (#1612). */
async function runUpstreamGit(
  args: readonly string[],
  { env, signal, noAccess }: UpstreamAccess,
): Promise<string> {
  try {
    return await runGit(args, env, { judgesAccess: true, signal });
  } catch (error: unknown) {
    // A stop revokes the token under git, which then complains about access: the stop is what happened.
    signal?.throwIfAborted();
    if (error instanceof GitError && error.isAccessRefused) {
      throw Object.assign(
        new LaunchRefusal(
          'repository-no-access',
          noAccess ??
            "this computer may not read the project's repository: it is private, renamed or gone; give the runner's user read access",
        ),
        { cause: error },
      );
    }
    throw error;
  }
}

/** Creates or fetches the project's bare mirror; refuses it when its config, hooks or origin were tampered with. */
export async function syncMirror(home: string, slug: string, url: string, envs: GitEnvs): Promise<string> {
  const mirror = mirrorPathOf(home, slug);
  const expected = { kind: 'mirror', originUrl: url, allowedHelper: null } as const;
  const upstream = envs.upstream ?? { env: envs.runner };
  const work = join(home, 'work');
  await ensurePrivateDir(work);
  // Earlier releases left it open to the job user, who could read every project's source there (#1554).
  await chmod(work, 0o700);
  await ensurePrivateDir(join(work, slug));
  if (await pathExists(mirror)) {
    // Judged before the fetch too: a planted hook or fsmonitor would run inside it.
    await assertNoHooks(join(mirror, 'hooks'));
    await assertCleanGitConfig(mirror, envs.job, expected);
    await assertMirrorOrigin(mirror, url, envs.runner);
    // The refspec on the command line, so the config's is never what maps upstream refs (#721).
    await runUpstreamGit(
      ['--git-dir', mirror, 'fetch', '--prune', '--quiet', 'origin', MIRROR_REFSPEC],
      upstream,
    );
    await pinMirrorHead(mirror, upstream, envs.runner);
  } else {
    await runUpstreamGit(['clone', '--mirror', '--quiet', '--template=', '--', url, mirror], upstream);
  }
  await assertNoHooks(join(mirror, 'hooks'));
  await assertCleanGitConfig(mirror, envs.job, expected);
  return mirror;
}

/** Packs the mirror when git finds it due: a fetch with a token starts no maintenance of its own. */
export async function packMirror(
  home: string,
  slug: string,
  env: Readonly<Record<string, string>>,
): Promise<void> {
  // In the foreground: the next step copies the mirror.
  await runGit(
    ['--git-dir', mirrorPathOf(home, slug), 'gc', '--auto', '--quiet'],
    withGitConfig(env, [['gc.autoDetach', 'false']]),
  );
}

/**
 * The clone's argv after `git`: a local copy of the mirror with its whole history, for every job. A review reads its
 * pull request from it, from the commit the branch left its base at (#1567).
 */
export function cloneArgsOf(mirror: string, clone: string): string[] {
  return [
    '-c',
    `safe.directory=${mirror}`,
    'clone',
    '--no-hardlinks',
    '--quiet',
    '--template=',
    '--',
    mirror,
    clone,
  ];
}

/** A fresh clone for one job, its `origin` the upstream URL (the job never learns the mirror's path). */
export async function cloneForJob(
  mirror: string,
  clone: string,
  upstream: string,
  envs: GitEnvs,
): Promise<void> {
  const git = envs.jobGit ?? runGit;
  // A mirror owned by another uid (the runner, on `user`) is cloned only when named safe on the command line.
  await git(cloneArgsOf(mirror, clone), envs.job);
  await git(['-C', clone, 'remote', 'set-url', 'origin', upstream], envs.job);
  await assertNoHooks(join(clone, '.git', 'hooks'));
  await assertCleanGitConfig(
    join(clone, '.git'),
    envs.job,
    { kind: 'clone', originUrl: upstream, allowedHelper: null },
    git,
  );
}

/** Makes a tree the runner itself wrote read-only; never one a job could write to (see `openDirectories`). */
async function makeReadOnly(path: string): Promise<void> {
  const stats = await lstat(path);
  if (stats.isSymbolicLink()) {
    return;
  }
  if (stats.isDirectory()) {
    for (const entry of await readdir(path)) {
      await makeReadOnly(join(path, entry));
    }
    await chmod(path, 0o555);
    return;
  }
  await chmod(path, (stats.mode & 0o111) !== 0 ? 0o555 : 0o444);
}

/** Directories only: a file may be a job's hard link to one of the runner's, whose mode must stay (C14). */
async function openDirectories(path: string, device?: number): Promise<void> {
  const stats = await lstat(path);
  if (!stats.isDirectory()) {
    return;
  }
  // A job may have mounted a file system it controls there.
  if (device !== undefined && stats.dev !== device) {
    throw new Error(`${path} is on another file system; unmount it, nothing was deleted`);
  }
  await chmod(path, 0o700);
  for (const entry of await readdir(path)) {
    await openDirectories(join(path, entry), stats.dev);
  }
}

/** Removes a tree, read-only directories included. A file needs no mode of its own to be unlinked. */
export async function removeTree(path: string): Promise<void> {
  if (!(await pathExists(path))) {
    return;
  }
  await openDirectories(path);
  await rm(path, { recursive: true, force: true });
}

function untar(archive: string, into: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xf', archive, '-C', into], {
      stdio: 'ignore',
      env: { PATH: '/usr/bin:/bin' },
    });
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exited ${String(code)}`))));
  });
}

/** What `vendorPluginSource` extracted: the read-only copy, the default branch's commit and its plugin tree. */
export interface PluginSource {
  readonly root: string;
  readonly commit: string;
  readonly tree: string;
}

const COMMIT_ID = /^[0-9a-f]{40,64}$/;

/**
 * Extracts `.claude/product-team` of the default branch into the job's own `plugin/<tree>/` and makes it read-only. The commit is resolved once, so the tree and anything read
 * later for the same job (`chatActDecisionOf`) come from one commit even if the mirror moves in between.
 */
export async function vendorPluginSource(
  jobRoot: string,
  mirror: string,
  env: Readonly<Record<string, string>>,
  dirMode: 0o700 | 0o750 | undefined = 0o700,
): Promise<PluginSource> {
  const commit = (await runGit(['--git-dir', mirror, 'rev-parse', '--verify', 'HEAD^{commit}'], env)).trim();
  if (!COMMIT_ID.test(commit)) {
    throw new LaunchRefusal('plugin-missing', 'the default branch names no commit');
  }
  // `<mode> tree <id>\t<path>` for a directory; nothing when the default branch has no such tree.
  const listing = await runGit(
    ['--git-dir', mirror, 'ls-tree', '-d', commit, '--', PLUGIN_PATH_IN_REPO],
    env,
  );
  const tree = /^040000 tree ([0-9a-f]+)\t/.exec(listing)?.[1] ?? '';
  if (!TREE_ID.test(tree)) {
    throw new LaunchRefusal('plugin-missing', `the default branch has no ${PLUGIN_PATH_IN_REPO}`);
  }
  const pluginRoot = join(jobRoot, 'plugin');
  await ensurePrivateDir(pluginRoot, dirMode);
  const target = join(pluginRoot, tree);
  const archive = join(pluginRoot, `${tree}.tar`);
  await mkdir(target, { mode: 0o755 });
  try {
    await runGit(['--git-dir', mirror, 'archive', '--format=tar', `--output=${archive}`, tree], env);
    await untar(archive, target);
  } finally {
    await rm(archive, { force: true });
  }
  await makeReadOnly(target);
  return { root: target, commit, tree };
}

/** `vendorPluginSource`'s read-only copy alone. */
export async function vendorPlugin(
  jobRoot: string,
  mirror: string,
  env: Readonly<Record<string, string>>,
  dirMode: 0o700 | 0o750 | undefined = 0o700,
): Promise<string> {
  return (await vendorPluginSource(jobRoot, mirror, env, dirMode)).root;
}

/** The mirror as the job's user reads it: its own copy, so the project's mirror is free for the next job at once. */
async function copyMirror(mirror: string, copy: string): Promise<void> {
  await cp(mirror, copy, {
    recursive: true,
    // A file clone where the file system has them (APFS): no time and no space, whatever the size.
    mode: constants.COPYFILE_FICLONE,
    force: false,
    errorOnExist: true,
  });
}

export interface JobCodeInput {
  readonly home: string;
  readonly slug: string;
  readonly upstream: string;
  readonly sandbox: Pick<Sandbox, 'root' | 'clone'>;
  readonly envs: GitEnvs;
  /** The mirror is up to date and the upstream is not reached again; nothing was copied for the job yet. */
  readonly fetched?: (() => Promise<void>) | undefined;
  /** Hands the job's folder over to the job: from here on the job's user can write in it. */
  readonly open: () => Promise<void>;
}

export interface JobCode {
  /** The project's mirror, the runner's own: the object store of a push. */
  readonly mirror: string;
  readonly plugin: PluginSource;
}

/**
 * Everything of the project a job reads, in its folder: the plugin, written while the folder is still closed, and the
 * clone. Both come from one state of the mirror. Where the job is another user, that user makes the clone, from a copy
 * of the mirror, after the folder is open; the copy is gone before the job starts.
 */
export async function prepareJobCode(input: JobCodeInput): Promise<JobCode> {
  const { home, slug, upstream, sandbox, envs } = input;
  const jobMirror = envs.jobGit === undefined ? null : join(sandbox.root, 'mirror');
  const code = await mirrorLock.run(mirrorPathOf(home, slug), async (): Promise<JobCode> => {
    const mirror = await syncMirror(home, slug, upstream, envs);
    await input.fetched?.();
    const plugin = await vendorPluginSource(sandbox.root, mirror, envs.job, envs.dirMode);
    if (jobMirror === null) {
      await cloneForJob(mirror, sandbox.clone, upstream, envs);
    } else {
      await copyMirror(mirror, jobMirror);
    }
    return { mirror, plugin };
  });
  await input.open();
  if (jobMirror !== null) {
    await cloneForJob(jobMirror, sandbox.clone, upstream, envs);
    // Before anything of the job runs: macOS lets it hard-link a file it can read, and a sweep never finds that link,
    // since its owner is the runner.
    await removeTree(jobMirror);
  }
  return code;
}
