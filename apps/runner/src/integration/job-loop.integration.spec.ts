import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OWNER_ACCOUNT_ID,
  isAuditEventListDto,
  isEnrolmentCodeDto,
  isJobDto,
  isJobEventListDto,
  isRunnerListDto,
  type JobDto,
  type JobEventDto,
} from '@shared/contracts';
import { EXIT_OK, runCli } from '../cli/cli';
import { configPathOf, loadRunnerConfig } from '../config/config';
import { writePrivateFile } from '../config/private-files';
import { removeTree } from '../git/workspace';
import { sentinels } from '../testing/fake-console';
import { SCENARIO, makeFixtureRepo, runnerConfigFor } from '../testing/job-fixture';
import { startLocalStack, type LocalStack } from '../testing/local-stack';
import { specLaunchControls } from '../testing/launch-controls';

/**
 * 2-B-2's integration (architect note on #468, decision 13; #569): the api Worker on a fresh local D1, a project on
 * the console tracker, the owner's Run now, and the real runner CLI — `enrol --backend none`, then `run-once` — running
 * the fake Claude CLI. What the console holds is read back through `GET …/jobs/:id` and `…/events`, as the board does.
 */

const SLUG = 'team-console';
/** `claude-fake.mjs`'s `LIMITS.report` (#1326). */
const LIMITS_REPORT_SCENARIO = 20;
const OWNER_HEADERS = { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' };

describe('integration: Run now → runner → fake CLI → events and finish', () => {
  let stack: LocalStack;
  let home: string;
  let repoDir: string;
  const out: string[] = [];
  const err: string[] = [];

  const cli = (args: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<number> =>
    runCli(args, {
      env: { TC_RUNNER_HOME: home, PATH: process.env['PATH'], ...env },
      homeDir: home,
      launchControls: specLaunchControls(home),
      host: { os: process.platform, arch: process.arch, hostname: 'integration.local' },
      fetch: (url, init) => fetch(url, init),
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    });

  async function runNow(scenario: number): Promise<string> {
    const response = await fetch(`${stack.origin}/api/v1/projects/${SLUG}/jobs`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ kind: 'slot-dev', items: [scenario], maxMinutes: 5 }),
    });
    expect(response.status, await response.clone().text()).toBe(201);
    const job: unknown = await response.json();
    if (!isJobDto(job)) {
      throw new Error('Run now did not answer a JobDto');
    }
    return job.id;
  }

  async function readBack(
    jobId: string,
  ): Promise<{ job: JobDto; events: readonly JobEventDto[]; raw: string }> {
    const jobResponse = await fetch(`${stack.origin}/api/v1/projects/${SLUG}/jobs/${jobId}`);
    const eventsResponse = await fetch(
      `${stack.origin}/api/v1/projects/${SLUG}/jobs/${jobId}/events?limit=100`,
    );
    const jobText = await jobResponse.text();
    const eventsText = await eventsResponse.text();
    const job: unknown = JSON.parse(jobText);
    const events: unknown = JSON.parse(eventsText);
    if (!isJobDto(job) || !isJobEventListDto(events)) {
      throw new Error(`unexpected read-back: ${jobText.slice(0, 200)} ${eventsText.slice(0, 200)}`);
    }
    return { job, events: events.events, raw: `${jobText}\n${eventsText}` };
  }

  function show(label: string, job: JobDto, events: readonly JobEventDto[]): void {
    // The integration run's evidence (pasted into the PR): what the console holds for the job.
    console.info(
      `[${label}] job ${job.id} ${job.state} result=${JSON.stringify(job.result)}\n` +
        events
          .map(
            (event) =>
              `  #${String(event.seq)} ${event.level} ${event.kind} ${JSON.stringify(event.payload)}`,
          )
          .join('\n'),
    );
  }

  beforeAll(async () => {
    stack = await startLocalStack(91);
    // Straight into the local D1 like the e2e tracker seed: nothing in the API creates a console-tracker project yet.
    await stack.d1(
      `INSERT INTO projects (slug, repo, display_name, added_at, tracker, key_prefix, cutover_at) VALUES ('${SLUG}', 'geeera/team-console', 'Team Console', '2026-11-01T00:00:00.000Z', 'console', 'TC', '2026-11-01T00:00:00.000Z')`,
    );
    // Short: `jobs/<id>/sock/tc.sock` under it must fit `sun_path`.
    home = await mkdtemp(join(tmpdir(), 'r-'));
    repoDir = await mkdtemp(join(tmpdir(), 'tcr-repo-'));
    makeFixtureRepo(join(repoDir, 'repo'));
  }, 180_000);

  afterAll(async () => {
    if (stack === undefined) {
      return;
    }
    await stack.stop();
    await removeTree(home);
    await rm(repoDir, { recursive: true, force: true });
  }, 30_000);

  it('enrols, runs jobs from Run now, and the console shows their events and finish', async () => {
    // 1. Enrol with the owner's one-time code, then add what jobs need to config.json (the operator's step).
    const code = await fetch(`${stack.origin}/api/v1/accounts/${OWNER_ACCOUNT_ID}/runners/enrolment-code`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ name: 'Integration runner', projectScope: 'selected', allowedProjects: [SLUG] }),
    });
    const enrolment: unknown = await code.json();
    if (!isEnrolmentCodeDto(enrolment)) {
      throw new Error('no enrolment code');
    }
    expect(
      // The documented path (#582): the code in the environment, never in argv.
      await cli(['enrol', '--url', enrolment.apiUrl, '--backend', 'none'], { TC_ENROL_CODE: enrolment.code }),
    ).toBe(EXIT_OK);
    const enrolled = await loadRunnerConfig(home);
    const { toolchain, repositories } = runnerConfigFor(join(repoDir, 'repo'));
    await rm(configPathOf(home));
    await writePrivateFile(configPathOf(home), JSON.stringify({ ...enrolled, toolchain, repositories }));

    // 2. Nothing queued: run-once claims nothing.
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    expect(out.at(-1)).toBe('No job is queued for this runner.');

    // 3. Run now → claim → started → the fake CLI's stream → finish, read back through the console's API.
    const okId = await runNow(SCENARIO.ok);
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    const ok = await readBack(okId);
    show('ok', ok.job, ok.events);
    expect(ok.job).toMatchObject({
      state: 'finished',
      result: {
        summary: 'Done: nothing to do',
        metrics: {
          exitCode: 0,
          costUsd: 0.0123,
          turns: 3,
          modelUsage: [
            {
              model: 'claude-opus-5-5',
              usd: 0.0123,
              tokens: { input: 12, output: 340, cacheRead: 5600, cacheWrite: 78 },
            },
          ],
        },
        acted: false,
      },
    });
    const kinds = ok.events.map((event) => event.kind);
    expect(kinds[0]).toBe('notice');
    expect(kinds).toContain('started');
    expect(kinds.at(-1)).toBe('finished');
    expect(ok.events.some((event) => event.payload['tool'] === 'Bash')).toBe(true);

    // 4. Sentinel: the job token, an enrolment code, an sk-ant- key and a ghs_ token printed by the CLI.
    const sentinelId = await runNow(SCENARIO.sentinel);
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    const leaked = await readBack(sentinelId);
    show('sentinel', leaked.job, leaked.events);
    expect(leaked.raw).toContain('[redacted:');
    for (const secret of [
      sentinels.enrolmentCode,
      sentinels.anthropicKey,
      sentinels.githubToken,
      enrolment.code,
    ]) {
      expect(leaked.raw).not.toContain(secret);
      expect([...out, ...err].join('\n')).not.toContain(secret);
    }
    expect(leaked.raw).not.toMatch(/tcj_[A-Za-z0-9_-]{43}/);
    expect([...out, ...err].join('\n')).not.toMatch(/tcj_[A-Za-z0-9_-]{43}/);

    // 5. Plant, then verify on `none`: hook, git config, .npmrc and a detached process do not reach the next job.
    const plantId = await runNow(SCENARIO.plant);
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    const plant = await readBack(plantId);
    show('plant', plant.job, plant.events);
    const summary = String(plant.job.result?.['summary']);
    expect(summary).toMatch(/^planted pid=\d+ settings-writable=false plugin-writable=false$/);
    const pid = Number(/pid=(\d+)/.exec(summary)?.[1]);
    expect(() => process.kill(pid, 0)).toThrow();
    const verifyId = await runNow(SCENARIO.verify);
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    const verify = await readBack(verifyId);
    show('verify', verify.job, verify.events);
    expect(verify.job).toMatchObject({ state: 'finished', result: { summary: 'clean' } });

    // 5b. #1320: the context watcher, end to end. A session past a 50k threshold is killed at its tool boundary,
    // resumed for its handoff, and replaced by a fresh session; the console holds the watch report and the notices.
    await rm(configPathOf(home));
    await writePrivateFile(
      configPathOf(home),
      JSON.stringify({
        ...enrolled,
        toolchain,
        repositories,
        watch: { contextTokens: 50_000, maxRestarts: 3 },
      }),
    );
    const restartId = await runNow(SCENARIO.contextRestart);
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    const restarted = await readBack(restartId);
    show('context-restart', restarted.job, restarted.events);
    expect(restarted.job).toMatchObject({
      state: 'finished',
      result: { metrics: { exitCode: 0, total_cost_usd: 0.07, sessions: 2, restarts: 1, compactions: 1 } },
      watch: { v: 1, state: 'ok', contextLimit: 50_000, sessions: 2, restarts: 1, compactions: 1 },
    });
    expect(JSON.parse(String(restarted.job.result?.['summary']))).toMatchObject({
      hasSecret: false,
      redacted: true,
      complete: true,
    });
    expect(
      restarted.events.filter((event) => 'watch' in event.payload).map((event) => event.payload['watch']),
    ).toEqual(['compaction', 'context', 'handoff', 'restart']);
    expect(restarted.raw).not.toContain(sentinels.anthropicKey);
    expect(restarted.raw).not.toContain('## Scope and status');

    // 5c. #1320 S2: the stall watcher, end to end. The owner starts a console run; its step ends without a `next:` line
    // (the fake CLI's plain scenario: the step names no item). With `maxNudges: 0` the runner escalates at once (the
    // 2- and 5-minute backoffs are real time in a CLI run; the nudges are proven in run-job.spec.ts on a fake clock),
    // and the owner's Needs you shows the run's wait with `stall`.
    await rm(configPathOf(home));
    await writePrivateFile(
      configPathOf(home),
      JSON.stringify({ ...enrolled, toolchain, repositories, watch: { maxNudges: 0 } }),
    );
    const started = await fetch(`${stack.origin}/api/v1/projects/${SLUG}/orchestration/start`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: '{}',
    });
    expect(started.status, await started.clone().text()).toBe(201);
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    const run = (await (await fetch(`${stack.origin}/api/v1/projects/${SLUG}/orchestration/run`)).json()) as {
      orchestration: { state: string; waitReason: string | null };
      steps: { job: JobDto }[];
    };
    const step = run.steps[0]?.job;
    if (step === undefined) {
      throw new Error('the run shows no step');
    }
    const stalled = await readBack(step.id);
    show('stall-escalated', stalled.job, stalled.events);
    expect(run.orchestration).toMatchObject({ state: 'waiting-owner', waitReason: 'next-missing' });
    expect(stalled.job).toMatchObject({
      kind: 'orchestrate',
      state: 'finished',
      result: { summary: 'Done: nothing to do', metrics: { exitCode: 0, stall: 'escalated', nudges: 0 } },
    });
    expect(stalled.events.filter((event) => 'watch' in event.payload).map((event) => event.payload)).toEqual([
      { watch: 'escalated', reason: 'no-marker', nudges: 0 },
    ]);
    const needsYou = (await (await fetch(`${stack.origin}/api/v1/needs-you`)).json()) as {
      projects: { slug: string; orchestrationWait?: unknown; stalledJob?: unknown }[];
    };
    const row = needsYou.projects.find((project) => project.slug === SLUG);
    console.info(`[needs-you] ${JSON.stringify(row?.orchestrationWait)}`);
    expect(row?.orchestrationWait).toMatchObject({ reason: 'next-missing', steps: 1, stall: { nudges: 0 } });
    expect(row?.stalledJob).toBeUndefined();
    // The owner stops the run, so the Run now below is not held by its lock.
    const stopped = await fetch(`${stack.origin}/api/v1/projects/${SLUG}/orchestration/stop`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: '{}',
    });
    expect(stopped.status, await stopped.clone().text()).toBeLessThan(300);
    await rm(configPathOf(home));
    await writePrivateFile(configPathOf(home), JSON.stringify({ ...enrolled, toolchain, repositories }));

    // 5d. #1326 S1: plan-limit readings, end to end. The fake CLI prints `rate_limit_event` lines (one repeated, one
    // just before its result); the runner reports each change on the heartbeat and the console stores numbers and
    // enums under this runner and its account, one row per change.
    const limitsId = await runNow(LIMITS_REPORT_SCENARIO);
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    const reported = await readBack(limitsId);
    show('limits', reported.job, reported.events);
    expect(reported.job).toMatchObject({ state: 'finished' });
    expect(
      reported.events.filter((event) => 'limits' in event.payload).map((event) => event.payload),
    ).toEqual([{ limits: 'first-reading', windows: 2, hasUtilization: 1 }]);
    const readings = await stack.d1Rows(
      `SELECT runner_id, account_id, limit_window, status, utilization, limiting, resets_at IS NOT NULL AS has_reset
       FROM runner_limit_readings ORDER BY id`,
    );
    console.info(`[limits] ${JSON.stringify(readings)}`);
    expect(readings).toEqual(
      (
        [
          ['five_hour', 'allowed', 0.42, 1],
          ['seven_day', 'allowed', 0.3, 0],
          ['five_hour', 'allowed_warning', 0.81, 1],
          ['five_hour', 'allowed_warning', 0.85, 1],
        ] as const
      ).map(([window, status, utilization, limiting]) => ({
        runner_id: enrolled.runnerId,
        account_id: OWNER_ACCOUNT_ID,
        limit_window: window,
        status,
        utilization,
        limiting,
        has_reset: 1,
      })),
    );
    const shapeLines = out.filter((line) => line.includes('first rate_limit_event shape'));
    console.info(`[limits-shape] ${shapeLines.join(' | ')}`);
    expect(shapeLines).toHaveLength(1);
    expect(shapeLines[0]).not.toMatch(/0\.42|allowed_warning|"/);

    // 6. Usage limit: failed with reason/retryAt, a paused event, and the runner claims nothing until retryAt.
    const limitId = await runNow(SCENARIO.usageLimit);
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    const limited = await readBack(limitId);
    show('usage-limit', limited.job, limited.events);
    expect(limited.job).toMatchObject({
      state: 'failed',
      result: { metrics: { reason: 'usage-limit', costUsd: 0.5, turns: 7 } },
    });
    const retryAt = (limited.job.result?.['metrics'] as Record<string, unknown> | undefined)?.['retryAt'];
    expect(limited.events.filter((event) => event.kind === 'paused').map((event) => event.payload)).toEqual([
      { reason: 'usage-limit', retryAt },
    ]);
    const waiting = await runNow(SCENARIO.ok);
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    expect(out.at(-2)).toBe(`paused (usage-limit) until ${String(retryAt)}; not claiming`);
    expect((await readBack(waiting)).job.state).toBe('queued');

    // 7. #571: the pause is mirrored to the console — Settings › Runners reads it with the reason and the reset time.
    const listed = await fetch(`${stack.origin}/api/v1/accounts/${OWNER_ACCOUNT_ID}/runners`);
    const list: unknown = await listed.json();
    if (!isRunnerListDto(list)) {
      throw new Error('the runner list did not answer a RunnerListDto');
    }
    const mirrored = list.runners.find((runner) => runner.id === enrolled.runnerId);
    console.info(`[pause] runner ${enrolled.runnerId} pause=${JSON.stringify(mirrored?.pause)}`);
    expect(mirrored?.pause).toEqual({ reason: 'usage-limit', until: retryAt });

    // 8. #596: the pause reached the console before the finish, so the streak left the limit failure out — audited.
    const audited = await fetch(`${stack.origin}/api/v1/accounts/${OWNER_ACCOUNT_ID}/audit?limit=100`);
    const audit: unknown = await audited.json();
    if (!isAuditEventListDto(audit)) {
      throw new Error('the audit log did not answer an AuditEventListDto');
    }
    const excluded = audit.events.filter((event) => event.kind === 'job.streak-excluded');
    console.info(`[streak] ${JSON.stringify(excluded)}`);
    expect(excluded).toEqual([
      expect.objectContaining({
        actorKind: 'runner',
        actor: enrolled.runnerId,
        target: limitId,
        details: { reason: 'usage-limit', slug: SLUG },
      }),
    ]);
    expect(err).toEqual([]);
  }, 120_000);
});
