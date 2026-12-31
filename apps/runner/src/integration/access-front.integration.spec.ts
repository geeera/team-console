import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OWNER_ACCOUNT_ID,
  isChatPageDto,
  isChatSendDto,
  isEnrolmentCodeDto,
  isJobDto,
  isRunnerCheckDto,
  type ChatPageDto,
  type JobDto,
  type RunnerCheckDto,
} from '@shared/contracts';
import { EXIT_OK, runCli } from '../cli/cli';
import { configPathOf, loadRunnerConfig } from '../config/config';
import { writePrivateFile } from '../config/private-files';
import { removeTree } from '../git/workspace';
import { startAccessFront, type AccessFront } from '../testing/access-front';
import { sentinels } from '../testing/fake-console';
import { makeFixtureRepo, runnerConfigFor } from '../testing/job-fixture';
import { startLocalStack, type LocalStack } from '../testing/local-stack';

/**
 * #1616 end to end: the api Worker on a fresh local D1 behind a stand-in for Cloudflare Access that lets only
 * `/api/v1/runner/*` through, and the real runner CLI with the fake Claude CLI. The owner writes in the chat (straight to
 * the Worker, as a signed-in browser does); the `chat` job reads and answers through the stand-in.
 */

const SLUG = 'team-console';
const OWNER_HEADERS = { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' };
/** A console whose perimeter lets the runner's own calls through but not a job's: what runner 0.3.0 met. */
const ALL_BUT_JOB_CALLS = /^\/api\/v1\/runner\/(?!jobs\/[^/]+\/project\/)/;

describe('integration: the PM’s chat behind a perimeter', () => {
  let stack: LocalStack;
  let front: AccessFront;
  let shut: AccessFront;
  let home: string;
  let repoDir: string;
  const out: string[] = [];

  const cli = (args: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<number> =>
    runCli(args, {
      env: { TC_RUNNER_HOME: home, PATH: process.env['PATH'], ...env },
      homeDir: home,
      host: { os: process.platform, arch: process.arch, hostname: 'integration.local' },
      fetch: (url, init) => fetch(url, init),
      stdout: (line) => out.push(line),
      stderr: (line) => out.push(line),
    });

  async function owner(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(`${stack.origin}/api/v1${path}`, {
      method,
      ...(body === undefined ? {} : { headers: OWNER_HEADERS, body: JSON.stringify(body) }),
    });
    const text = await response.text();
    expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
    return JSON.parse(text) as unknown;
  }

  /** The owner's message; answers the id of the `chat` job it woke. */
  async function write(body: string, clientKey: string): Promise<string> {
    const sent = await owner('POST', `/projects/${SLUG}/chat`, { body, clientKey });
    if (!isChatSendDto(sent) || sent.status.job === null) {
      throw new Error('the message woke no job');
    }
    return sent.status.job.id;
  }

  async function chat(): Promise<ChatPageDto> {
    const page = await owner('GET', `/projects/${SLUG}/chat`);
    if (!isChatPageDto(page)) {
      throw new Error('no chat page');
    }
    return page;
  }

  async function jobOf(id: string): Promise<JobDto> {
    const job = await owner('GET', `/projects/${SLUG}/jobs/${id}`);
    if (!isJobDto(job)) {
      throw new Error('no job');
    }
    return job;
  }

  async function check(runnerId: string): Promise<RunnerCheckDto> {
    const checks = `/accounts/${OWNER_ACCOUNT_ID}/runners/${runnerId}/checks`;
    const started = await owner('POST', checks, { kind: 'smoke' });
    if (!isRunnerCheckDto(started)) {
      throw new Error('no check');
    }
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    const read = await owner('GET', `${checks}/${started.id}`);
    if (!isRunnerCheckDto(read)) {
      throw new Error('no check');
    }
    return read;
  }

  beforeAll(async () => {
    stack = await startLocalStack(98);
    await stack.d1(
      `INSERT INTO projects (slug, repo, display_name, added_at, tracker, key_prefix, cutover_at, access_source) VALUES ('${SLUG}', 'geeera/team-console', 'Team Console', '2026-11-01T00:00:00.000Z', 'console', 'TC', '2026-11-01T00:00:00.000Z', 'api_key')`,
    );
    front = await startAccessFront(stack.origin);
    shut = await startAccessFront(stack.origin, ALL_BUT_JOB_CALLS);
    // Short: `jobs/<id>/sock/tc.sock` under it must fit `sun_path`.
    home = await mkdtemp(join(tmpdir(), 'r-'));
    repoDir = await mkdtemp(join(tmpdir(), 'tcr-repo-'));
    makeFixtureRepo(join(repoDir, 'repo'));
  }, 180_000);

  afterAll(async () => {
    if (stack === undefined) {
      return;
    }
    await front.close();
    await shut.close();
    await stack.stop();
    await removeTree(home);
    await rm(repoDir, { recursive: true, force: true });
  }, 30_000);

  it('answers through the runner path alone, and says so when that path is shut too', async () => {
    const enrolment = await owner('POST', `/accounts/${OWNER_ACCOUNT_ID}/runners/enrolment-code`, {
      name: 'Front runner',
      projectScope: 'selected',
      allowedProjects: [SLUG],
    });
    if (!isEnrolmentCodeDto(enrolment)) {
      throw new Error('no enrolment code');
    }
    expect(
      await cli(['enrol', '--url', front.origin, '--backend', 'none'], { TC_ENROL_CODE: enrolment.code }),
    ).toBe(EXIT_OK);
    const enrolled = await loadRunnerConfig(home);
    const { toolchain, repositories } = runnerConfigFor(join(repoDir, 'repo'));
    await mkdir(join(home, 'credentials'), { mode: 0o700 });
    await writeFile(join(home, 'credentials', 'anthropic.key'), `${sentinels.anthropicKey}\n`, {
      mode: 0o600,
    });
    const configure = async (apiUrl: string): Promise<void> => {
      await rm(configPathOf(home));
      await writePrivateFile(
        configPathOf(home),
        JSON.stringify({
          ...enrolled,
          apiUrl,
          toolchain,
          repositories,
          credential: { kind: 'api-key', file: 'credentials/anthropic.key' },
        }),
      );
    };
    await configure(front.origin);
    expect(await cli(['run-once'])).toBe(EXIT_OK);

    // 1. The perimeter lets the runner path through: the PM reads and answers, and nothing asked for a sign-in.
    const answeredId = await write('When does it ship?', 'owner-0001');
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    // The reply is in the chat below, never in the job's summary (#1555).
    expect(await jobOf(answeredId)).toMatchObject({ state: 'finished', result: { summary: '' } });
    expect((await chat()).messages[0]).toMatchObject({
      authorKind: 'pm',
      jobId: answeredId,
      body: 'You asked: When does it ship?',
    });
    const door = `/api/v1/runner/jobs/${answeredId}/project/chat`;
    expect(front.passed).toContain(`GET ${door}/unanswered`);
    expect(front.passed).toContain(`POST ${door}/replies`);
    expect(await check(enrolled.runnerId)).toMatchObject({ state: 'passed' });
    expect(front.redirected).toEqual([]);

    // 2. A perimeter that turns a job's calls away: a named failure for the job and for the check, no sign-in link.
    await configure(shut.origin);
    const blockedId = await write('Still there?', 'owner-0002');
    expect(await cli(['run-once'])).toBe(EXIT_OK);
    const blocked = await jobOf(blockedId);
    expect(blocked).toMatchObject({
      state: 'failed',
      result: { metrics: { reason: 'console-blocked', exitCode: 0 } },
    });
    expect((await chat()).messages[0]).toMatchObject({ authorKind: 'owner', body: 'Still there?' });
    expect(shut.redirected).toEqual([`GET /api/v1/runner/jobs/${blockedId}/project/chat/unanswered`]);
    expect(await check(enrolled.runnerId)).toMatchObject({ state: 'failed', reason: 'host-not-ready' });
    expect(out.some((line) => line.includes('a redirect (302)'))).toBe(true);
    expect(`${JSON.stringify(blocked)}${out.join('\n')}`).not.toMatch(/sign-in\.example|perimeter-hint|tcj_/);
  }, 180_000);
});
