import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OWNER_ACCOUNT_ID,
  isEnrolmentCodeDto,
  isJobDto,
  isJobEventListDto,
  isOrchestrationDto,
  type JobDto,
  type JobEventDto,
  type OrchestrationDto,
} from '@shared/contracts';
import { NoneBackend } from '../backends/none';
import { EXIT_OK, runCli } from '../cli/cli';
import { RunnerClient } from '../client/runner-client';
import { configPathOf, loadRunnerConfig, type RunnerConfig } from '../config/config';
import { writePrivateFile } from '../config/private-files';
import { loadRunnerKey } from '../config/runner-key';
import { removeTree } from '../git/workspace';
import { runLoop } from '../jobs/loop';
import { SCENARIO, makeFixtureRepo, runnerConfigFor } from '../testing/job-fixture';
import { startLocalStack, type LocalStack } from '../testing/local-stack';
import { specLaunchControls } from '../testing/launch-controls';

/**
 * A console run against the real api Worker (ADR 0010; #1039 runner PR): the owner's Start queues an `orchestrate`
 * step, the runner CLI claims and launches it with the subagent tool off and `TC_JOB_ID` set, and the owner's cancel
 * of a running job reaches the runner as a refused heartbeat that stops the process. The fake Claude CLI stands in
 * for the model; what the console holds is read back through its own API.
 */

const SLUG = 'team-console';
const OWNER_HEADERS = { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' };

describe('integration: Start → orchestrate step → cancel stops a running job', () => {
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

  const ownerPost = (path: string, body: unknown = {}): Promise<Response> =>
    fetch(`${stack.origin}/api/v1/projects/${SLUG}${path}`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify(body),
    });

  async function orchestrationOf(response: Response): Promise<OrchestrationDto> {
    const text = await response.text();
    const body: unknown = JSON.parse(text);
    if (!isOrchestrationDto(body)) {
      throw new Error(`not an OrchestrationDto: ${String(response.status)} ${text.slice(0, 200)}`);
    }
    return body;
  }

  async function readBack(jobId: string): Promise<{ job: JobDto; events: readonly JobEventDto[] }> {
    const jobResponse = await fetch(`${stack.origin}/api/v1/projects/${SLUG}/jobs/${jobId}`);
    const eventsResponse = await fetch(
      `${stack.origin}/api/v1/projects/${SLUG}/jobs/${jobId}/events?limit=100`,
    );
    const job: unknown = await jobResponse.json();
    const events: unknown = await eventsResponse.json();
    if (!isJobDto(job) || !isJobEventListDto(events)) {
      throw new Error('unexpected read-back');
    }
    return { job, events: events.events };
  }

  function show(label: string, job: JobDto, events: readonly JobEventDto[]): void {
    // The integration run's evidence (pasted into the PR): what the console holds for the job.
    console.info(
      `[${label}] job ${job.id} kind=${job.kind} role=${job.role} ${job.state} result=${JSON.stringify(job.result)}\n` +
        events
          .map(
            (event) =>
              `  #${String(event.seq)} ${event.level} ${event.kind} ${JSON.stringify(event.payload)}`,
          )
          .join('\n'),
    );
  }

  const linesOf = (events: readonly JobEventDto[]): string[] =>
    events.map((event) => event.payload['line']).filter((line): line is string => typeof line === 'string');

  beforeAll(async () => {
    stack = await startLocalStack(96);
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

  it('runs the step the owner started without subagents, and stops a running job the owner cancels', async () => {
    // 1. Enrol, then add what jobs need to config.json (the operator's step).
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
      await cli(['enrol', '--url', enrolment.apiUrl, '--backend', 'none'], { TC_ENROL_CODE: enrolment.code }),
    ).toBe(EXIT_OK);
    const enrolled = await loadRunnerConfig(home);
    // The fixture's toolchain (the fake CLI) and repository; everything `enrol` wrote wins.
    // The fake step ends without a `next:` line; `maxNudges: 0` keeps the stall watcher's real 2- and 5-minute backoffs
    // (#1320 S2, proven on a fake clock in run-job.spec.ts) out of this spec, so the step finishes at once as before.
    const config: RunnerConfig = {
      ...runnerConfigFor(join(repoDir, 'repo')),
      ...enrolled,
      watch: { maxNudges: 0 },
    };
    await rm(configPathOf(home));
    await writePrivateFile(configPathOf(home), JSON.stringify(config));

    // 2. Start → the step is queued; `run-once` claims it, launches the fake CLI and finishes it.
    const started = await ownerPost('/orchestration/start');
    expect(started.status).toBe(201);
    const run = await orchestrationOf(started);
    const stepId = run.liveStepId;
    if (stepId === null) {
      throw new Error('Start queued no step');
    }
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    const step = await readBack(stepId);
    show('step', step.job, step.events);
    expect(step.job).toMatchObject({ kind: 'orchestrate', role: 'orchestrator', state: 'finished' });
    expect(step.events.find((event) => event.kind === 'started')?.payload).toMatchObject({
      kind: 'orchestrate',
    });
    const stepLines = linesOf(step.events);
    // The process got its own id beside its token, and no subagent tool.
    expect(stepLines.find((line) => line.startsWith('env: '))?.split(/[ ,]/)).toContain('TC_JOB_ID');
    expect(stepLines).toContain('disallowed: Agent,Task,WebFetch,WebSearch');

    // 3. The run goes on by itself (the finish woke the next step); Stop ends it so the queue is free.
    const stopped = await ownerPost('/orchestration/stop');
    expect(stopped.status).toBe(200);

    // 4. A developer job that never ends on its own, run by the loop with a short heartbeat.
    const queued = await ownerPost('/jobs', {
      kind: 'task',
      role: 'dev',
      items: [SCENARIO.hang],
      maxMinutes: 5,
    });
    expect(queued.status, await queued.clone().text()).toBe(201);
    const task: unknown = await queued.json();
    if (!isJobDto(task)) {
      throw new Error('Run now did not answer a JobDto');
    }
    const loopLog: string[] = [];
    const loop = runLoop('once', {
      home,
      config,
      client: new RunnerClient({
        apiUrl: config.apiUrl,
        runnerId: config.runnerId,
        audience: config.audience,
        privateKey: await loadRunnerKey(home),
      }),
      backend: new NoneBackend(home),
      sourceEnv: { PATH: process.env['PATH'] },
      log: (line) => loopLog.push(line),
      now: () => new Date(),
      shutdown: new AbortController().signal,
      timing: { heartbeatMs: 300, flushMs: 50 },
      launchControls: specLaunchControls(home),
    });

    // 5. Once the CLI is running (its first line reached the console), the owner cancels the job.
    const deadline = Date.now() + 60_000;
    let running = await readBack(task.id);
    while (!linesOf(running.events).includes('working for a long time')) {
      if (Date.now() > deadline) {
        throw new Error(`the job never ran: ${running.job.state}\n${loopLog.join('\n')}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      running = await readBack(task.id);
    }
    expect(linesOf(running.events)).not.toContain('disallowed: Agent,Task');
    const cancelled = await ownerPost(`/jobs/${task.id}/cancel`);
    expect(cancelled.status, await cancelled.clone().text()).toBe(200);
    const cancelledAt = Date.now();

    // 6. The next heartbeat is refused, the runner kills the process and the loop comes back: nothing else ends it.
    await expect(loop).resolves.toBe('ran');
    console.info(
      `[cancel] job ${task.id}: the loop ended ${String(Date.now() - cancelledAt)} ms after the cancel\n` +
        loopLog.map((line) => `  ${line}`).join('\n'),
    );
    expect(loopLog.join('\n')).toContain('stopping: lease-lost');
    expect(loopLog.join('\n')).toContain('failed (lease-lost)');
    // The console's cancel stands: the runner's late finish is refused, not turned into a failure.
    expect((await readBack(task.id)).job.state).toBe('cancelled');
    expect(err).toEqual([]);
  }, 180_000);
});
