import { mkdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureGit, makeRunnerHome } from '../testing/job-fixture';
import { runnerGitEnv } from './git';
import {
  CHAT_ACT_SINCE,
  CHAT_FILES_SINCE,
  MANIFEST_MAX_BYTES,
  assertPluginAtLeast,
  chatActDecisionOf,
  chatFilesDecisionOf,
  manifestVersionOf,
  versionDecisionOf,
  type PluginDecision,
} from './plugin-version';
import { cloneForJob, syncMirror, vendorPluginSource, type GitEnvs, type PluginSource } from './workspace';

/**
 * `chat act` only with a plugin that makes its own end marker (#1553, SECURITY on #1600), judged on what the turn runs:
 * the version of the copy's commit, and only when the job's clone holds that plugin tree and skill file unchanged.
 */

const SKILL = '.claude/skills/pm-chat/SKILL.md';

describe('the chat act version check', () => {
  let fixture: Awaited<ReturnType<typeof makeRunnerHome>>;
  let envs: GitEnvs;
  let clone: string;

  beforeEach(async () => {
    fixture = await makeRunnerHome();
    const jobHome = join(fixture.root, 'job-home');
    await mkdir(jobHome);
    const runner = runnerGitEnv({ PATH: process.env['PATH'], HOME: join(fixture.root, 'runner-home') });
    envs = { runner, job: { PATH: runner['PATH'] ?? '/usr/bin:/bin', HOME: jobHome, LC_ALL: 'C' } };
    clone = join(fixture.root, 'clone');
    await commitPlugin({
      manifest: JSON.stringify({ commit: 'x', version: '0.16.0', files: {} }),
      skill: 'v1\n',
    });
  });

  afterEach(async () => {
    await fixture.done();
  });

  async function commitPlugin(
    files: { manifest?: string; skill?: string },
    message = 'plugin',
  ): Promise<void> {
    await mkdir(join(fixture.repo, '.claude', 'skills', 'pm-chat'), { recursive: true });
    if (files.manifest !== undefined) {
      await writeFile(join(fixture.repo, '.claude', 'product-team', 'MANIFEST.json'), files.manifest);
    }
    if (files.skill !== undefined) {
      await writeFile(join(fixture.repo, SKILL), files.skill);
    }
    fixtureGit(['add', '-A', '.'], fixture.repo);
    fixtureGit(['commit', '-q', '-m', message], fixture.repo);
  }

  /** The runner's order: fetch, clone, then the read-only copy, as `runJob` does. */
  async function prepare(): Promise<{ mirror: string; source: PluginSource }> {
    const mirror = await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
    await cloneForJob(mirror, clone, fixture.repo, envs);
    return { mirror, source: await vendorPluginSource(fixture.home, mirror, envs.job) };
  }

  async function decide(prepared: { mirror: string; source: PluginSource }): Promise<PluginDecision> {
    return await chatActDecisionOf({
      ...prepared,
      clone,
      skillPath: SKILL,
      runnerEnv: envs.job,
      jobEnv: envs.job,
    });
  }

  it('allows chat act with 0.16.0 when the clone holds the copy’s plugin and skill', async () => {
    expect(await decide(await prepare())).toEqual({ allowed: true });
  });

  it.each([
    ['0.15.0', 'version-below'],
    ['0.16.0-rc.1', 'version-below'],
    ['v0.16.0', 'version-not-semver'],
    ['latest', 'version-not-semver'],
  ])('holds it back for version %s (%s)', async (version, reason) => {
    await commitPlugin({ manifest: JSON.stringify({ version }) });
    expect(await decide(await prepare())).toEqual({ allowed: false, reason });
  });

  it.each([
    ['0.18.0', { allowed: false, reason: 'version-below' }],
    ['0.19.0', { allowed: true }],
  ])('judges the attached files by their own release: %s', async (version, decision) => {
    await commitPlugin({ manifest: JSON.stringify({ version }) });
    const input = { ...(await prepare()), clone, skillPath: SKILL, runnerEnv: envs.job, jobEnv: envs.job };
    expect(await chatFilesDecisionOf(input)).toEqual(decision);
  });

  it('allows a later release, and build metadata', async () => {
    await commitPlugin({ manifest: JSON.stringify({ version: '0.17.2+abc' }) });
    expect(await decide(await prepare())).toEqual({ allowed: true });
  });

  it.each([
    ['not JSON', '{"version": '],
    ['no version', JSON.stringify({ commit: 'x' })],
    ['a numeric version', JSON.stringify({ version: 16 })],
    ['an array', '["0.16.0"]'],
  ])('holds it back for a manifest with %s', async (_what, manifest) => {
    await commitPlugin({ manifest });
    expect(await decide(await prepare())).toEqual({ allowed: false, reason: 'manifest-invalid' });
  });

  it('holds it back without a manifest', async () => {
    fixtureGit(['rm', '-q', '.claude/product-team/MANIFEST.json'], fixture.repo);
    fixtureGit(['commit', '-q', '-m', 'no manifest'], fixture.repo);
    expect(await decide(await prepare())).toEqual({ allowed: false, reason: 'manifest-missing' });
  });

  it('never reads a manifest that is larger than the bound', async () => {
    await commitPlugin({
      manifest: JSON.stringify({ version: '0.16.0', pad: 'x'.repeat(MANIFEST_MAX_BYTES) }),
    });
    expect(await decide(await prepare())).toEqual({ allowed: false, reason: 'manifest-too-large' });
  });

  it('never follows a manifest that is a symbolic link', async () => {
    const manifest = join(fixture.repo, '.claude', 'product-team', 'MANIFEST.json');
    await unlink(manifest);
    await symlink('../../README.md', manifest);
    await commitPlugin({});
    expect(await decide(await prepare())).toEqual({ allowed: false, reason: 'manifest-invalid' });
  });

  it.each([
    ['a file of the plugin', '.claude/product-team/scripts/pr'],
    ['the skill', SKILL],
  ])('holds it back when %s is not a regular file', async (_what, path) => {
    await unlink(join(fixture.repo, path));
    await symlink('README.md', join(fixture.repo, path));
    await commitPlugin({});
    expect(await decide(await prepare())).toEqual({ allowed: false, reason: 'not-regular-files' });
  });

  it('holds it back when the commit has no skill', async () => {
    fixtureGit(['rm', '-q', SKILL], fixture.repo);
    fixtureGit(['commit', '-q', '-m', 'no skill'], fixture.repo);
    expect(await decide(await prepare())).toEqual({ allowed: false, reason: 'not-regular-files' });
  });

  it('takes only the skill’s exact path for the skill, not a file of that name inside the plugin', async () => {
    const lookalike = join(fixture.repo, '.claude', 'product-team', '.claude', 'skills', 'pm-chat');
    await mkdir(lookalike, { recursive: true });
    await writeFile(join(lookalike, 'SKILL.md'), 'v1\n');
    fixtureGit(['rm', '-q', SKILL], fixture.repo);
    await commitPlugin({}, 'lookalike only');
    expect(await decide(await prepare())).toEqual({ allowed: false, reason: 'not-regular-files' });
  });

  it('never gets as far as the check for a commit without the plugin tree: the launch is refused first', async () => {
    fixtureGit(['rm', '-r', '-q', '.claude/product-team'], fixture.repo);
    fixtureGit(['commit', '-q', '-m', 'no plugin'], fixture.repo);
    await expect(prepare()).rejects.toMatchObject({ name: 'LaunchRefusal' });
  });

  describe("a kind's minimum (#1567)", () => {
    const assertAtLeast = async (
      prepared: { mirror: string; source: PluginSource },
      minimum: string,
    ): Promise<void> => {
      await assertPluginAtLeast(
        { ...prepared, clone, skillPath: SKILL, runnerEnv: envs.job, jobEnv: envs.job },
        minimum,
      );
    };

    it.each(['0.16.0', '0.15.9', '0.16.0-pre.1'])(
      'admits plugin 0.16.0 for a minimum of %s',
      async (minimum) => {
        await expect(assertAtLeast(await prepare(), minimum)).resolves.toBeUndefined();
      },
    );

    it.each(['0.16.1', '0.100.0', '1.0.0'])('refuses plugin 0.16.0 for a minimum of %s', async (minimum) => {
      await expect(assertAtLeast(await prepare(), minimum)).rejects.toMatchObject({
        name: 'LaunchRefusal',
        reason: 'plugin-too-old',
        message: `the project's plugin did not pass the version check (version-below); this kind needs the product-team plugin ${minimum} or later, the release its command list names`,
      });
    });

    it('refuses a manifest without a version, quoting nothing it holds', async () => {
      await commitPlugin({ manifest: JSON.stringify({ commit: 'planted text' }) });
      const refused = assertAtLeast(await prepare(), '0.16.0');
      await expect(refused).rejects.toMatchObject({ reason: 'plugin-too-old' });
      await expect(refused).rejects.toThrow('(manifest-invalid)');
      await expect(refused).rejects.not.toThrow('planted text');
    });

    it('refuses a clone that differs from the read-only copy', async () => {
      const prepared = await prepare();
      await writeFile(join(clone, SKILL), 'changed\n');
      await expect(assertAtLeast(prepared, '0.16.0')).rejects.toThrow('(clone-differs)');
    });

    // The same checks hold for every kind, not for `chat` alone: here the `task` kind's skill.
    describe('for a kind other than chat', () => {
      const TASK_SKILL = '.claude/skills/task/SKILL.md';
      const taskAtLeast = async (prepared: { mirror: string; source: PluginSource }): Promise<void> => {
        await assertPluginAtLeast(
          { ...prepared, clone, skillPath: TASK_SKILL, runnerEnv: envs.job, jobEnv: envs.job },
          '0.16.0',
        );
      };
      const addTaskSkill = async (): Promise<void> => {
        await mkdir(join(fixture.repo, '.claude', 'skills', 'task'), { recursive: true });
        await writeFile(join(fixture.repo, TASK_SKILL), 'task\n');
      };

      it('admits it when the commit holds its skill as a regular file', async () => {
        await addTaskSkill();
        await commitPlugin({}, 'task skill');
        await expect(taskAtLeast(await prepare())).resolves.toBeUndefined();
      });

      it('refuses it when the commit has no skill of that kind', async () => {
        await expect(taskAtLeast(await prepare())).rejects.toThrow('(not-regular-files)');
      });

      it('refuses it when its skill is not a regular file', async () => {
        await addTaskSkill();
        await unlink(join(fixture.repo, TASK_SKILL));
        await symlink('../../../README.md', join(fixture.repo, TASK_SKILL));
        await commitPlugin({}, 'task skill link');
        await expect(taskAtLeast(await prepare())).rejects.toThrow('(not-regular-files)');
      });

      it('refuses it when only a file of that name inside the plugin matches', async () => {
        const lookalike = join(fixture.repo, '.claude', 'product-team', '.claude', 'skills', 'task');
        await mkdir(lookalike, { recursive: true });
        await writeFile(join(lookalike, 'SKILL.md'), 'task\n');
        await commitPlugin({}, 'lookalike only');
        await expect(taskAtLeast(await prepare())).rejects.toThrow('(not-regular-files)');
      });
    });
  });

  describe('when the clone and the read-only copy differ', () => {
    it('holds it back when the clone’s skill is no regular file, even with the same object id', async () => {
      await commitPlugin({ skill: 'README.md' }, 'skill');
      const prepared = await prepare();
      await unlink(join(clone, SKILL));
      await symlink('README.md', join(clone, SKILL));
      fixtureGit(['-C', clone, 'add', '-A', '.']);
      fixtureGit(['-C', clone, 'commit', '-q', '-m', 'link']);
      expect(await decide(prepared)).toEqual({ allowed: false, reason: 'clone-differs' });
    });

    it('holds it back when the default branch moved between the clone and the copy', async () => {
      // Another fetch of the mirror (a second job on the same project) after this job's clone was made.
      const mirror = await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
      await cloneForJob(mirror, clone, fixture.repo, envs);
      await commitPlugin({ manifest: JSON.stringify({ version: '0.16.1' }) }, 'newer plugin');
      await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
      const source = await vendorPluginSource(fixture.home, mirror, envs.job);
      expect(await decide({ mirror, source })).toEqual({ allowed: false, reason: 'clone-differs' });
    });

    it('holds it back when only the skill moved in between', async () => {
      const mirror = await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
      await cloneForJob(mirror, clone, fixture.repo, envs);
      await commitPlugin({ skill: 'v2\n' }, 'newer skill');
      await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
      const source = await vendorPluginSource(fixture.home, mirror, envs.job);
      expect(await decide({ mirror, source })).toEqual({ allowed: false, reason: 'clone-differs' });
    });

    it('holds it back when the clone checked out another commit', async () => {
      await commitPlugin({ manifest: JSON.stringify({ version: '0.16.1' }) }, 'newer plugin');
      const prepared = await prepare();
      fixtureGit(['-C', clone, 'checkout', '-q', 'HEAD~1']);
      expect(await decide(prepared)).toEqual({ allowed: false, reason: 'clone-differs' });
    });

    it.each([
      ['a changed script', '.claude/product-team/scripts/pr'],
      ['a changed skill', SKILL],
      ['an added file in the plugin', '.claude/product-team/scripts/ptlib/chat.py'],
    ])('holds it back for %s on disk', async (_what, path) => {
      const prepared = await prepare();
      await mkdir(join(clone, path, '..'), { recursive: true });
      await writeFile(join(clone, path), 'changed\n');
      expect(await decide(prepared)).toEqual({ allowed: false, reason: 'clone-differs' });
    });

    it('holds it back for an ignored file in the plugin', async () => {
      await writeFile(join(fixture.repo, '.gitignore'), '*.pyc\n');
      await commitPlugin({}, 'ignore');
      const prepared = await prepare();
      await writeFile(join(clone, '.claude', 'product-team', 'scripts', 'x.pyc'), 'x');
      expect(await decide(prepared)).toEqual({ allowed: false, reason: 'clone-differs' });
    });

    it('holds it back when the clone is gone or unreadable, without throwing', async () => {
      const prepared = await prepare();
      const lines: string[] = [];
      expect(
        await chatActDecisionOf({
          ...prepared,
          log: (line) => lines.push(line),
          clone: join(fixture.root, 'none'),
          skillPath: SKILL,
          runnerEnv: envs.job,
          jobEnv: envs.job,
        }),
      ).toEqual({ allowed: false, reason: 'unreadable' });
      expect(lines).toEqual(['plugin version check failed: GitError']);
    });

    it('reads the same commit whatever the mirror does after the copy', async () => {
      const mirror = await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
      await cloneForJob(mirror, clone, fixture.repo, envs);
      const source = await vendorPluginSource(fixture.home, mirror, envs.job);
      await commitPlugin({ manifest: JSON.stringify({ version: '0.15.0' }) }, 'older again');
      await syncMirror(fixture.home, 'team-console', fixture.repo, envs);
      expect(await decide({ mirror, source })).toEqual({ allowed: true });
    });
  });
});

describe('versions and manifests', () => {
  it('starts at 0.16.0', () => {
    expect(CHAT_ACT_SINCE).toBe('0.16.0');
    // `runJob` skips the second check when `chat act` is withheld: the files' release must be the later one.
    expect(versionDecisionOf(CHAT_FILES_SINCE, CHAT_ACT_SINCE)).toEqual({ allowed: true });
    expect(versionDecisionOf('0.16.0', CHAT_ACT_SINCE)).toEqual({ allowed: true });
    expect(versionDecisionOf('1.0.0', CHAT_ACT_SINCE)).toEqual({ allowed: true });
    expect(versionDecisionOf('0.9.99', CHAT_ACT_SINCE)).toEqual({ allowed: false, reason: 'version-below' });
    expect(versionDecisionOf('', CHAT_ACT_SINCE)).toEqual({ allowed: false, reason: 'version-not-semver' });
  });

  it('takes the version member only', () => {
    expect(manifestVersionOf('{"version":"0.16.0"}')).toBe('0.16.0');
    expect(manifestVersionOf('null')).toBe('manifest-invalid');
  });
});
