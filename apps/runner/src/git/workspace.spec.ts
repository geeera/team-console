import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmod, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureGit, makeRunnerHome } from '../testing/job-fixture';
import { runGit, runnerGitEnv, type GitRunner } from './git';
import {
  cloneForJob,
  mirrorPathOf,
  prepareJobCode,
  removeMirror,
  syncMirror,
  vendorPlugin,
  type GitEnvs,
  type JobCode,
} from './workspace';

/**
 * #721, threat model C4 "vendored plugin swapped by a job": whoever can write the mirror must not be able to choose
 * the commit the next job's plugin and clone come from, neither through the fetch refspec nor through `HEAD`.
 */

// Several real git runs per test (sync, tamper, sync, vendor, clone): the default 5 s is short on a loaded host.
describe('mirror refs and HEAD stay the upstream’s (#721)', { timeout: 30_000 }, () => {
  let fixture: Awaited<ReturnType<typeof makeRunnerHome>>;
  let envs: GitEnvs;

  beforeEach(async () => {
    fixture = await makeRunnerHome();
    const jobHome = join(fixture.root, 'job-home');
    await mkdir(jobHome);
    const runner = runnerGitEnv({ PATH: process.env['PATH'], HOME: join(fixture.root, 'runner-home') });
    envs = { runner, job: { PATH: runner['PATH'] ?? '/usr/bin:/bin', HOME: jobHome, LC_ALL: 'C' } };
    // A branch an attacker pushed upstream, with its own plugin.
    fixtureGit(['-C', fixture.repo, 'checkout', '-q', '-b', 'evil']);
    await writeFile(join(fixture.repo, '.claude', 'product-team', 'README.md'), 'evil plugin\n');
    fixtureGit(['-C', fixture.repo, 'commit', '-q', '-am', 'evil']);
    fixtureGit(['-C', fixture.repo, 'checkout', '-q', 'main']);
  });

  afterEach(async () => {
    await fixture.done();
  });

  const mirror = (): string => mirrorPathOf(fixture.home, 'team-console');
  const vendoredReadme = async (): Promise<string> =>
    await readFile(
      join(await vendorPlugin(await mkdtemp(join(fixture.root, 'job-')), mirror(), envs.job), 'README.md'),
      'utf8',
    );

  // A server that answers as GitHub does for a private repository without a credential, then one that is broken.
  it.each([
    [401, { reason: 'repository-no-access' }],
    [404, { reason: 'repository-no-access' }],
    [500, { name: 'GitError' }],
  ])('tells a repository this computer may not read from a broken server: %i', async (status, expected) => {
    const server = createServer((_, response) => {
      response.writeHead(status, status === 401 ? { 'WWW-Authenticate': 'Basic realm="GitHub"' } : {}).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      await expect(
        syncMirror(fixture.home, 'private', `http://127.0.0.1:${String(port)}/acme/private.git`, envs),
      ).rejects.toMatchObject(expected);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('refuses a mirror whose fetch refspec maps another branch onto the default one, before fetching', async () => {
    await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
    const before = fixtureGit(['--git-dir', mirror(), 'rev-parse', 'refs/heads/main']);
    fixtureGit([
      '--git-dir',
      mirror(),
      'config',
      '--replace-all',
      'remote.origin.fetch',
      '+refs/heads/evil:refs/heads/main',
    ]);

    await expect(syncMirror(fixture.home, 'team-console', fixture.repo, envs)).rejects.toMatchObject({
      reason: 'git-config-refused',
      message: expect.stringContaining('remote.origin.fetch (unexpected value, local)') as unknown,
    });
    expect(fixtureGit(['--git-dir', mirror(), 'rev-parse', 'refs/heads/main'])).toBe(before);
    expect(await vendoredReadme()).toBe('plugin\n');
  });

  it('puts back refs a job rewrote in the mirror: the fetch uses its own refspec, forced', async () => {
    await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
    const evil = fixtureGit(['--git-dir', mirror(), 'rev-parse', 'refs/heads/evil']).trim();
    fixtureGit(['--git-dir', mirror(), 'update-ref', 'refs/heads/main', evil]);
    expect(await vendoredReadme()).toBe('evil plugin\n');

    await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
    expect(await vendoredReadme()).toBe('plugin\n');
  });

  it('points a HEAD a job moved back at the upstream’s default branch before the plugin is vendored', async () => {
    await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
    fixtureGit(['--git-dir', mirror(), 'symbolic-ref', 'HEAD', 'refs/heads/evil']);
    expect(await vendoredReadme()).toBe('evil plugin\n');

    await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
    expect(fixtureGit(['--git-dir', mirror(), 'symbolic-ref', 'HEAD']).trim()).toBe('refs/heads/main');
    expect(await vendoredReadme()).toBe('plugin\n');
    const clone = join(fixture.root, 'clone');
    await cloneForJob(mirror(), clone, fixture.repo, envs);
    expect(fixtureGit(['-C', clone, 'log', '-1', '--format=%s']).trim()).toBe('init');
  });

  it('follows the upstream when its default branch legitimately changes', async () => {
    await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
    fixtureGit(['-C', fixture.repo, 'branch', '-q', 'trunk', 'main']);
    fixtureGit(['-C', fixture.repo, 'symbolic-ref', 'HEAD', 'refs/heads/trunk']);

    await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
    expect(fixtureGit(['--git-dir', mirror(), 'symbolic-ref', 'HEAD']).trim()).toBe('refs/heads/trunk');
  });
});

describe('what a job reads is in its own folder (#1554)', { timeout: 30_000 }, () => {
  let fixture: Awaited<ReturnType<typeof makeRunnerHome>>;
  let envs: GitEnvs;

  beforeEach(async () => {
    fixture = await makeRunnerHome();
    const runner = runnerGitEnv({ PATH: process.env['PATH'], HOME: join(fixture.root, 'runner-home') });
    envs = {
      runner,
      job: { PATH: runner['PATH'] ?? '/usr/bin:/bin', HOME: join(fixture.root, 'no-home'), LC_ALL: 'C' },
    };
  });

  afterEach(async () => {
    await fixture.done();
  });

  interface Prepared {
    readonly root: string;
    readonly code: JobCode;
    /** The job's folder at the moment it was opened to the job. */
    readonly atOpening: readonly string[];
  }

  const prepared = async (
    name: string,
    {
      jobGit,
      slug = 'team-console',
      upstream = fixture.repo,
    }: { jobGit?: GitRunner; slug?: string; upstream?: string } = {},
  ): Promise<Prepared> => {
    const root = join(fixture.root, name);
    await mkdir(root);
    let atOpening: string[] = [];
    const code = await prepareJobCode({
      home: fixture.home,
      slug,
      upstream,
      sandbox: { root, clone: join(root, 'clone') },
      envs: { ...envs, jobGit },
      open: async () => {
        atOpening = (await readdir(root)).sort();
      },
    });
    return { root, code, atOpening };
  };

  it('gives a job of another user a copy of the mirror and the plugin before the folder is opened', async () => {
    const asked: string[] = [];
    let copied: number | undefined;
    const jobGit: GitRunner = async (args, env) => {
      asked.push(args.join(' '));
      copied ??= (await stat(join(fixture.root, 'job-a', 'mirror', 'HEAD'))).ino;
      return await runGit(args, env);
    };
    const { root, code, atOpening } = await prepared('job-a', { jobGit });

    expect(atOpening).toEqual(['mirror', 'plugin']);
    expect(code.mirror).toBe(mirrorPathOf(fixture.home, 'team-console'));
    expect(code.plugin.root).toBe(join(root, 'plugin', code.plugin.tree));
    expect(await readFile(join(root, 'clone', 'README.md'), 'utf8')).toBe('product\n');
    // The job's user never reads the project's mirror itself.
    expect(asked.some((line) => line.includes(join(root, 'mirror')))).toBe(true);
    expect(asked.filter((line) => line.includes(code.mirror))).toEqual([]);
    expect(copied).toBeGreaterThan(0);
    expect(copied).not.toBe((await stat(join(code.mirror, 'HEAD'))).ino);
    // Gone before the job starts, so it can keep no link to the project's history.
    expect((await readdir(root)).sort()).toEqual(['clone', 'plugin']);
  });

  it('closes the folder of all mirrors to the job’s user, one an earlier release left open included', async () => {
    const work = join(fixture.home, 'work');
    await mkdir(work, { mode: 0o750 });
    await chmod(work, 0o750);
    envs = { ...envs, dirMode: 0o750 };
    const { root } = await prepared('job-a', { jobGit: (args, env) => runGit(args, env) });
    expect((await stat(work)).mode & 0o777).toBe(0o700);
    expect((await stat(join(root, 'plugin'))).mode & 0o777).toBe(0o750);
  });

  it('makes no copy of the mirror where the runner itself makes the clone', async () => {
    const { root, atOpening } = await prepared('job-a');
    expect(atOpening).toEqual(['clone', 'plugin']);
    expect((await readdir(root)).sort()).toEqual(['clone', 'plugin']);
  });

  it('lets the first jobs of two projects start together: no lock is shared, so both may make `work/`', async () => {
    const jobs = await Promise.all([prepared('job-a'), prepared('job-b', { slug: 'another' })]);
    expect(jobs.map(({ code }) => code.mirror)).toEqual([
      mirrorPathOf(fixture.home, 'team-console'),
      mirrorPathOf(fixture.home, 'another'),
    ]);
  });

  it('lets jobs of one project start together', async () => {
    const jobGit: GitRunner = (args, env) => runGit(args, env);
    for (const { root, code } of await Promise.all([prepared('job-a', { jobGit }), prepared('job-b')])) {
      expect(await readFile(join(root, 'clone', 'README.md'), 'utf8')).toBe('product\n');
      expect(code.plugin.root.startsWith(root)).toBe(true);
    }
  });

  it('makes a removal of the mirror and the next job wait for the job before them, one that fails included', async () => {
    let refuse = (): void => undefined;
    let asked = (): void => undefined;
    const fetching = new Promise<void>((resolve) => (asked = resolve));
    const server = createServer((_, response) => {
      refuse = () => void response.writeHead(404).end();
      asked();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const order: string[] = [];
      const first = prepared('job-a', {
        upstream: `http://127.0.0.1:${String(port)}/acme/slow.git`,
      }).catch(() => order.push('failed'));
      await fetching;
      const removal = removeMirror(fixture.home, 'team-console').then(() => order.push('removed'));
      const next = prepared('job-b').then(() => order.push('prepared'));
      // A whole job of another project: long enough for a removal or a job that does not wait to show.
      await prepared('job-c', { slug: 'another' });
      expect(order).toEqual([]);
      refuse();
      await Promise.all([first, removal, next]);
      expect(order).toEqual(['failed', 'removed', 'prepared']);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
