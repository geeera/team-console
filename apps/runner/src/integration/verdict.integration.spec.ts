import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OWNER_ACCOUNT_ID,
  isEnrolmentCodeDto,
  isJobDto,
  isJobEventListDto,
  type JobDto,
  type JobEventDto,
} from '@shared/contracts';
import { EXIT_OK, runCli } from '../cli/cli';
import { RunnerClient } from '../client/runner-client';
import { configPathOf, loadRunnerConfig, type RunnerConfig } from '../config/config';
import { writePrivateFile } from '../config/private-files';
import { generateRunnerKey, loadRunnerKey } from '../config/runner-key';
import { removeTree } from '../git/workspace';
import { makeFixtureRepo, runnerConfigFor } from '../testing/job-fixture';
import { startLocalStack, type LocalStack } from '../testing/local-stack';
import { specLaunchControls } from '../testing/launch-controls';

/**
 * #1104's integration (Phase 2-C S3) against the real api Worker on a fresh local D1: a `review` job under a
 * console run's `orchestrate` step, claimed by the runner CLI, whose fake Claude CLI reads its review target, asks
 * the socket to sign and submits the verdict through the proxy — 201, a verdict row. The role key is made and
 * registered at the first review of its role and reused after; a key rotated while a review is in flight makes that
 * review's submission 403 `verdict-key` and the job fails cleanly; `role-keys rotate` puts the runner back.
 */

const SLUG = 'team-console';
const REPO = 'geeera/team-console';
const PR = 17;
const HEAD = 'f'.repeat(40);
const PARENT_ID = '01M6YSNJ0000000000VP000001';
/** Per run: the fake CLI's hold files in the shared `/tmp` carry the job id, and two suites may run at once. */
const RUN_PART = randomBytes(6).toString('hex').toUpperCase();
const OWNER_HEADERS = { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' };

describe('integration: review job → sign-verdict → verdict row (#1104)', () => {
  let stack: LocalStack;
  let home: string;
  let repoDir: string;
  let reviews = 0;
  const out: string[] = [];
  const err: string[] = [];
  const holdFiles: string[] = [];

  const cli = (args: readonly string[]): Promise<number> =>
    runCli(args, {
      env: { TC_RUNNER_HOME: home, PATH: process.env['PATH'] },
      homeDir: home,
      launchControls: specLaunchControls(home),
      host: { os: process.platform, arch: process.arch, hostname: 'integration.local' },
      fetch: (url, init) => fetch(url, init),
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    });

  /** A review job as `POST …/prs/:n/reviews` writes it: the payload, the orchestrate parent, `job:<id>`. */
  async function queueReview(): Promise<string> {
    reviews += 1;
    const id = `01M6YSNJ${RUN_PART}${String(reviews).padStart(6, '0')}`;
    await stack.d1(
      `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, parent_job_id, payload, created_at) VALUES ('${id}', '${OWNER_ACCOUNT_ID}', '${SLUG}', 'review', 'reviewer', 'job:${PARENT_ID}', '${PARENT_ID}', '{"pr":${String(PR)},"head_sha":"${HEAD}","base_ref":"dev","role":"reviewer"}', '${new Date().toISOString()}')`,
    );
    return id;
  }

  async function readBack(jobId: string): Promise<{ job: JobDto; events: readonly JobEventDto[] }> {
    const job: unknown = await (await fetch(`${stack.origin}/api/v1/projects/${SLUG}/jobs/${jobId}`)).json();
    const events: unknown = await (
      await fetch(`${stack.origin}/api/v1/projects/${SLUG}/jobs/${jobId}/events?limit=100`)
    ).json();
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

  const noticesOf = (events: readonly JobEventDto[]): Record<string, unknown>[] =>
    events.filter((event) => event.kind === 'notice').map((event) => event.payload);

  beforeAll(async () => {
    stack = await startLocalStack(97);
    await stack.d1(
      `INSERT INTO projects (slug, repo, display_name, added_at, tracker, key_prefix, cutover_at) VALUES ('${SLUG}', '${REPO}', 'Team Console', '2026-11-01T00:00:00.000Z', 'console', 'TC', '2026-11-01T00:00:00.000Z')`,
    );
    await stack.d1(
      `INSERT INTO pull_requests (project_slug, external_id, number, title, head_ref, head_sha, base_ref, state, url, updated_at, synced_at) VALUES ('${SLUG}', '${String(PR)}', ${String(PR)}, 'PR', 'feature/1104-x', '${HEAD}', 'dev', 'open', 'https://github.com/${REPO}/pull/${String(PR)}', '2026-11-09T00:00:00.000Z', '2026-11-09T00:00:00.000Z')`,
    );
    // The console run's step the reviews hang under; its kind is what the lineage check judges (until 3b).
    await stack.d1(
      `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, payload, created_at, finished_at) VALUES ('${PARENT_ID}', '${OWNER_ACCOUNT_ID}', '${SLUG}', 'orchestrate', 'orchestrator', 'owner', 'finished', '{}', '2026-11-09T00:00:00.000Z', '2026-11-09T00:00:01.000Z')`,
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
    await Promise.all(holdFiles.map((path) => rm(path, { force: true })));
  }, 30_000);

  it('signs and records a verdict, reuses the key, fails a review whose key rotated mid-job', async () => {
    // 1. Enrol, then add what jobs need to config.json (the operator's step).
    const code = await fetch(`${stack.origin}/api/v1/accounts/${OWNER_ACCOUNT_ID}/runners/enrolment-code`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ name: 'Review runner', projectScope: 'selected', allowedProjects: [SLUG] }),
    });
    const enrolment: unknown = await code.json();
    if (!isEnrolmentCodeDto(enrolment)) {
      throw new Error('no enrolment code');
    }
    const enrolled = await runCli(['enrol', '--url', enrolment.apiUrl, '--backend', 'none'], {
      env: { TC_RUNNER_HOME: home, PATH: process.env['PATH'], TC_ENROL_CODE: enrolment.code },
      homeDir: home,
      launchControls: specLaunchControls(home),
      host: { os: process.platform, arch: process.arch, hostname: 'integration.local' },
      fetch: (url, init) => fetch(url, init),
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    });
    expect(enrolled).toBe(EXIT_OK);
    const config: RunnerConfig = {
      ...runnerConfigFor(join(repoDir, 'repo')),
      ...(await loadRunnerConfig(home)),
    };
    await rm(configPathOf(home));
    await writePrivateFile(configPathOf(home), JSON.stringify(config));

    // 2. The first review of the role: the key is made, registered, signs; the verdict is a row (201).
    const first = await queueReview();
    expect(await cli(['run-once']), err.join('\n')).toBe(EXIT_OK);
    const firstRun = await readBack(first);
    show('first review', firstRun.job, firstRun.events);
    expect(firstRun.job).toMatchObject({ kind: 'review', state: 'finished' });
    expect(firstRun.job.result?.['summary']).toBe('verdict 201 approved');
    const registered = noticesOf(firstRun.events).find((notice) => 'roleKey' in notice);
    expect(registered).toMatchObject({ roleKey: 'registered', role: 'reviewer', store: 'file' });
    expect(noticesOf(firstRun.events)).toContainEqual({
      keyAgent: 'signed',
      role: 'reviewer',
      roleKeyId: registered?.['roleKeyId'],
    });

    // 3. The second: the console lists the key live, so it is not registered again; the replayed nonce is fresh.
    const second = await queueReview();
    const secondHold = `/tmp/tcr-verdict-hold-${second}`;
    const secondGo = `/tmp/tcr-verdict-go-${second}`;
    holdFiles.push(secondHold, secondGo);
    await writeFile(secondHold, '');
    const running = cli(['run-once']);
    // The review signed and now waits: the key is rotated under it, as `role-keys rotate` elsewhere would.
    const deadline = Date.now() + 60_000;
    let held = await readBack(second);
    while (!noticesOf(held.events).some((notice) => notice['keyAgent'] === 'signed')) {
      if (Date.now() > deadline) {
        throw new Error(`the review never signed: ${held.job.state}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      held = await readBack(second);
    }
    expect(noticesOf(held.events).find((notice) => 'roleKey' in notice)).toMatchObject({
      roleKey: 'live',
      roleKeyId: registered?.['roleKeyId'],
    });
    const client = new RunnerClient({
      apiUrl: config.apiUrl,
      runnerId: config.runnerId,
      audience: config.audience,
      privateKey: await loadRunnerKey(home),
    });
    const foreign = await client.registerRoleKey({
      role: 'reviewer',
      publicKeyJwk: generateRunnerKey().publicJwk,
      rotate: true,
    });
    await writeFile(secondGo, '');
    expect(await running).toBe(EXIT_OK);
    const secondRun = await readBack(second);
    show('rotated mid-job', secondRun.job, secondRun.events);
    expect(secondRun.job.state).toBe('failed');
    expect(secondRun.job.result?.['summary']).toBe('verdict 403 verdict-key');

    // 4. The runner's stored key is no longer the live one: it refuses to take the role over by itself.
    const third = await queueReview();
    expect(await cli(['run-once']), err.join('\n')).toBe(EXIT_OK);
    const thirdRun = await readBack(third);
    show('mismatch', thirdRun.job, thirdRun.events);
    expect(noticesOf(thirdRun.events).find((notice) => 'roleKey' in notice)).toMatchObject({
      roleKey: 'unavailable',
      reason: 'role-key-mismatch',
    });
    expect(thirdRun.job.result?.['summary']).toBe('sign 503 role-key-unavailable');

    // 5. The operator's rotate (runbook › Role keys) replaces the foreign key; the next review signs again.
    expect(await cli(['role-keys', 'rotate', 'reviewer'])).toBe(EXIT_OK);
    const fourth = await queueReview();
    expect(await cli(['run-once']), err.join('\n')).toBe(EXIT_OK);
    const fourthRun = await readBack(fourth);
    show('after rotate', fourthRun.job, fourthRun.events);
    expect(fourthRun.job.result?.['summary']).toBe('verdict 201 approved');
    const after = noticesOf(fourthRun.events).find((notice) => 'roleKey' in notice);
    expect(after).toMatchObject({ roleKey: 'live' });
    expect(after?.['roleKeyId']).not.toBe(foreign.id);
    expect(after?.['roleKeyId']).not.toBe(registered?.['roleKeyId']);

    // The log sentinel over everything the runner and the api printed: no job token or key material.
    const printed = [...out, ...err].join('\n');
    expect(printed).not.toMatch(/tcj_[A-Za-z0-9_-]{43}/);
    expect(printed).not.toContain('PRIVATE KEY');
    expect(err).toEqual([]);
  }, 240_000);
});
