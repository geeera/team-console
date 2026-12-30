import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JobKind } from '@shared/contracts';
import { NoneBackend } from '../backends/none';
import { managedSettingsText } from '../backends/user';
import { listedLaunchOf } from '../claude/listed-launch';
import { JobRegistry } from '../proxy/job-registry';
import { jobFixture, sentinels } from '../testing/fake-console';
import { SCENARIO, makeRunnerHome, recordingConsole, runnerConfigFor } from '../testing/job-fixture';
import { specLaunchControls } from '../testing/launch-controls';
import { runnerLaunchControls, type LaunchControls } from './launch-controls';
import { runJob, type JobRunDeps } from './run-job';

/**
 * The launch controls of #1567 as a job meets them: a kind with no list, a CLI below the floor, managed settings that
 * are not the runner's, and a clone's plugin below a kind's minimum each end the job `failed` with their reason before
 * any session starts. The CLI is a script that answers `--version` and records any other start.
 */

describe('runJob under the launch controls (#1567)', () => {
  let fixture: Awaited<ReturnType<typeof makeRunnerHome>>;
  let marker: string;

  beforeEach(async () => {
    fixture = await makeRunnerHome();
    marker = join(fixture.root, 'session-started');
  });

  afterEach(async () => {
    await fixture.done();
  });

  /** A CLI that prints `version` for `--version` and leaves a marker if a session is ever started. */
  async function cliAnswering(version: string): Promise<string> {
    const cli = join(fixture.root, 'claude.sh');
    await writeFile(
      cli,
      `#!/bin/sh\nif [ "$1" = --version ]; then echo "${version} (Claude Code)"; exit 0; fi\ntouch ${marker}\n`,
    );
    await chmod(cli, 0o755);
    return cli;
  }

  async function run(
    kind: JobKind,
    controls: LaunchControls,
    claude: string,
  ): Promise<{ result: string; reason: string | null; detail: unknown }> {
    const client = recordingConsole();
    const deps: JobRunDeps = {
      home: fixture.home,
      config: runnerConfigFor(fixture.repo, { toolchain: { path: '/usr/bin:/bin', claude } }),
      client,
      backend: new NoneBackend(fixture.home),
      registry: new JobRegistry(),
      sourceEnv: { PATH: process.env['PATH'] },
      log: () => undefined,
      now: () => new Date(),
      shutdown: new AbortController().signal,
      limitStreak: 0,
      flushMs: 20,
      launchControls: controls,
    };
    const report = await runJob(
      jobFixture({ kind, role: kind === 'chat' ? 'pm' : 'orchestrator', items: [SCENARIO.ok] }),
      sentinels.jobToken,
      deps,
    );
    const refusal = client.sent.find((event) => event.kind === 'notice' && 'refused' in event.payload);
    return { result: report.result, reason: report.reason, detail: refusal?.payload['detail'] };
  }

  const sessionStarted = async (): Promise<boolean> =>
    (await readdir(fixture.root)).includes('session-started');

  it.each<[JobKind, string]>([
    ['task', 'the runner does not run task jobs: the kind is not enabled in this runner release'],
    [
      'orchestrate',
      'the runner does not run orchestrate jobs: the kind is not enabled in this runner release',
    ],
    ['review', 'the runner does not run review jobs: the kind is not enabled in this runner release'],
    ['slot-dev', 'the runner does not run slot-dev jobs: the kind is not supported'],
  ])('refuses a %s job before anything is cloned', async (kind, detail) => {
    const outcome = await run(
      kind,
      specLaunchControls(fixture.root, { launchOf: listedLaunchOf }),
      await cliAnswering('2.1.325'),
    );
    expect(outcome).toEqual({ result: 'failed', reason: 'kind-not-run', detail });
    const made = await readdir(fixture.home);
    expect(made).not.toContain('work');
    expect(made).not.toContain('jobs');
    expect(await sessionStarted()).toBe(false);
  });

  it('refuses a listed kind on a CLI below the floor, naming both versions', async () => {
    const outcome = await run('chat', specLaunchControls(fixture.root), await cliAnswering('2.1.99'));
    expect(outcome).toEqual({
      result: 'failed',
      reason: 'claude-version-refused',
      detail:
        'the Claude CLI is 2.1.99; this kind needs Claude CLI 2.1.325 or later, the version its command list was checked on',
    });
    expect(await sessionStarted()).toBe(false);
  });

  it('refuses a listed kind whose CLI version cannot be read', async () => {
    const outcome = await run('chat', specLaunchControls(fixture.root), join(fixture.root, 'missing-claude'));
    expect(outcome).toMatchObject({ result: 'failed', reason: 'claude-version-refused' });
    expect(String(outcome.detail)).toContain('claude cannot be executed');
  });

  it('starts a listed kind on the floor', async () => {
    const outcome = await run('chat', specLaunchControls(fixture.root), await cliAnswering('2.1.325'));
    expect(outcome.reason).not.toBe('claude-version-refused');
    expect(await sessionStarted()).toBe(true);
  });

  it('refuses a listed kind when the host’s managed settings add to the runner’s', async () => {
    const controls = specLaunchControls(fixture.root);
    const folder = controls.managedSettings?.folder ?? '';
    await mkdir(join(folder, 'managed-settings.d'), { recursive: true });
    await writeFile(join(folder, 'managed-settings.json'), managedSettingsText());
    await writeFile(
      join(folder, 'managed-settings.d', '50-allow.json'),
      '{"permissions":{"allow":["Bash"]}}',
    );
    const outcome = await run('chat', controls, await cliAnswering('2.1.325'));
    expect(outcome).toMatchObject({ result: 'failed', reason: 'managed-settings-refused' });
    expect(await readdir(fixture.home)).not.toContain('work');
    expect(await sessionStarted()).toBe(false);
  });

  it('refuses a kind whose plugin minimum the clone’s plugin does not meet', async () => {
    const controls = specLaunchControls(fixture.root, {
      launchOf: (kind) => ({ ...listedLaunchOf(kind), minPlugin: '99.0.0' }),
    });
    const outcome = await run('chat', controls, await cliAnswering('2.1.325'));
    // The fixture repository's plugin has no manifest: unreadable is a refusal too.
    expect(outcome).toMatchObject({ result: 'failed', reason: 'plugin-too-old' });
    expect(await sessionStarted()).toBe(false);
  });

  it('compiles in the runner’s own controls: chat alone, the pinned floor, the platform’s managed folder', () => {
    const controls = runnerLaunchControls('linux');
    expect(controls.cliFloor).toBe('2.1.325');
    expect(controls.managedSettings).toEqual({ folder: '/etc/claude-code', preferences: null });
    expect(controls.launchOf('chat').skill).toBe('pm-chat');
    expect(() => controls.launchOf('orchestrate')).toThrow('not enabled in this runner release');
  });
});
