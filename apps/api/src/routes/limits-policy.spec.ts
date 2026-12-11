import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, type ClaimResponse, type JobListDto } from '@shared/contracts';
import { localEnv } from '../testing/github-kit';
import {
  cancelJobsInFlight,
  enqueueJob,
  enrolRunner,
  sendAsRunner,
  type TestRunner,
} from '../testing/runner-kit';
import { seedMembership, seedSession, seedUser, sendAsSession } from '../testing/session-kit';
import { seedTrackerProject, send, slugOf } from '../testing/tracker-kit';
import { heldPollSecondsOf } from './runner-jobs';

// #1326 slice 3: the account's limits policy at claim time (§4.2), the hold reason (§4.3) and `limited` (§4.4), through
// the routes. Threat model C4/C9: the cap is the server's, from the JWT runner's own readings; a member never hears a
// runner or a policy number.

const CLAIM = '/api/v1/runner/jobs/claim';
const inMinutes = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();

interface Reading {
  readonly window?: string;
  readonly status?: string;
  readonly utilization?: number | null;
  readonly resetsAt?: string | null;
  readonly limiting?: boolean;
}

/** A reading stored as the heartbeat stores one, observed now. */
async function seedReading(runner: TestRunner, reading: Reading = {}): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO runner_limit_readings
       (runner_id, account_id, limit_window, status, utilization, resets_at, limiting, observed_at, received_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)`,
  )
    .bind(
      runner.id,
      runner.accountId,
      reading.window ?? 'five_hour',
      reading.status ?? 'allowed',
      reading.utilization === undefined ? null : reading.utilization,
      reading.resetsAt === undefined ? inMinutes(60) : reading.resetsAt,
      reading.limiting === true ? 1 : 0,
      now,
    )
    .run();
}

async function runnerFor(slug: string, maxConcurrency = 1): Promise<TestRunner> {
  return enrolRunner(OWNER_ACCOUNT_ID, {
    allowedProjects: [slug],
    enrol: { capabilities: { local: true, maxConcurrency } },
  });
}

async function poll(runner: TestRunner): Promise<Response> {
  return sendAsRunner(runner, 'POST', CLAIM, {});
}

async function jobRow(
  id: string,
): Promise<{ state: string; attempt: number; runner_id: string | null } | null> {
  return env.DB.prepare(`SELECT state, attempt, runner_id FROM jobs WHERE id = ?1`)
    .bind(id)
    .first<{ state: string; attempt: number; runner_id: string | null }>();
}

async function asMember(path: string): Promise<Response> {
  const memberId = await seedUser(`member-1326-${crypto.randomUUID().slice(0, 6)}`);
  await seedMembership(OWNER_ACCOUNT_ID, memberId, 'member');
  return sendAsSession(
    { cookie: await seedSession(memberId) },
    'GET',
    path,
    undefined,
    {},
    localEnv({ AUTH_MODE: undefined }),
  );
}

beforeEach(cancelJobsInFlight);

describe('the limits policy at claim time (#1326 §4.2)', () => {
  it('a runner held at zero claims nothing — the job stays untouched — and another runner of the account takes it', async () => {
    const project = await seedTrackerProject();
    const held = await runnerFor(project.slug);
    await seedReading(held, { status: 'rejected', utilization: 1, limiting: true, resetsAt: inMinutes(90) });
    const jobId = await enqueueJob(project.slug);

    const idle = await poll(held);
    expect(idle.status).toBe(204);
    // A fresh runner's idle interval (10 s) is sooner than the reset, so it polls at that interval, not later.
    expect(idle.headers.get('Retry-After')).toBe('10');
    expect(await jobRow(jobId)).toEqual({ state: 'queued', attempt: 0, runner_id: null });

    const free = await runnerFor(project.slug);
    const claimed = await poll(free);
    expect(claimed.status).toBe(200);
    expect(((await claimed.json()) as ClaimResponse).job.id).toBe(jobId);
  });

  it('caps a runner at the policy’s tier: at 60 % (2 sessions) a runner of 4 with 2 live jobs takes no third', async () => {
    const projects = [await seedTrackerProject(), await seedTrackerProject(), await seedTrackerProject()];
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, {
      allowedProjects: projects.map((project) => project.slug),
      enrol: { capabilities: { local: true, maxConcurrency: 4 } },
    });
    await seedReading(runner, { utilization: 0.6 });
    // One job per project, so the role's `max_parallel` on a project never binds.
    const ids = [];
    for (const project of projects) {
      ids.push(await enqueueJob(project.slug));
    }
    expect((await poll(runner)).status).toBe(200);
    expect((await poll(runner)).status).toBe(200);
    expect((await poll(runner)).status).toBe(204);
    const states = await Promise.all(ids.map(async (id) => (await jobRow(id))?.state));
    expect(states.filter((state) => state === 'claimed')).toHaveLength(2);
  });

  it('never raises the runner’s own cap: at 10 % (4 sessions) a runner of 1 still takes one', async () => {
    const projects = [await seedTrackerProject(), await seedTrackerProject()];
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, {
      allowedProjects: projects.map((project) => project.slug),
    });
    await seedReading(runner, { utilization: 0.1 });
    for (const project of projects) {
      await enqueueJob(project.slug);
    }
    expect((await poll(runner)).status).toBe(200);
    expect((await poll(runner)).status).toBe(204);
  });

  it('a stale reading caps nothing: a rejected window whose reset passed admits the claim', async () => {
    const project = await seedTrackerProject();
    const runner = await runnerFor(project.slug);
    await seedReading(runner, { status: 'rejected', resetsAt: inMinutes(-5) });
    await enqueueJob(project.slug);
    expect((await poll(runner)).status).toBe(200);
  });

  it('leaves a running job alone: after a rejected reading its heartbeat and finish still succeed', async () => {
    const project = await seedTrackerProject();
    const runner = await runnerFor(project.slug);
    await enqueueJob(project.slug);
    const claimed = (await (await poll(runner)).json()) as ClaimResponse;
    await seedReading(runner, { status: 'rejected', utilization: 1, limiting: true });
    const base = `/api/v1/runner/jobs/${claimed.job.id}`;
    expect((await sendAsRunner(runner, 'POST', `${base}/heartbeat`, {})).status).toBe(200);
    const finished = await sendAsRunner(runner, 'POST', `${base}/finish`, {
      result: 'finished',
      summary: 'done',
    });
    expect(finished.status).toBe(200);
    expect((await jobRow(claimed.job.id))?.state).toBe('finished');
  });

  it('refuses a cap the runner sends: the claim body has no such member (422)', async () => {
    const project = await seedTrackerProject();
    const runner = await runnerFor(project.slug);
    const refused = await sendAsRunner(runner, 'POST', CLAIM, { cap: 99 });
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('claim-invalid');
  });

  it.each([
    ['the reset sooner than the idle interval', inMinutes(0.5), 60, 30],
    ['the reset later than the idle interval', inMinutes(30), 60, 60],
    ['no known reset', null, 60, 60],
    ['a reset just passed', inMinutes(-1), 60, 1],
  ])('polls again at %s', (_label, until, idle, expected) => {
    const seconds = heldPollSecondsOf(until, new Date(), idle);
    // The clock moves between `inMinutes` and here; a second of slack.
    expect(Math.abs(seconds - expected)).toBeLessThanOrEqual(1);
  });
});

describe('the hold reason and limited availability on the jobs list (#1326 §4.3, §4.4)', () => {
  it('the owner and a member both read «waiting for the reset» with its time; the tile says limited until then', async () => {
    const project = await seedTrackerProject();
    const runner = await runnerFor(project.slug);
    const reset = inMinutes(120);
    await seedReading(runner, { status: 'rejected', utilization: 1, limiting: true, resetsAt: reset });
    // The poll is refused, and records the runner online.
    expect((await poll(runner)).status).toBe(204);
    const jobId = await enqueueJob(project.slug);
    const path = `/api/v1/projects/${project.slug}/jobs`;

    const ownerText = await (await send('GET', path)).text();
    const owner = JSON.parse(ownerText) as JobListDto;
    expect(owner.runnerAvailability).toBe('limited');
    expect(owner.runnerLimitedUntil).toBe(reset);
    expect(owner.jobs.find((job) => job.id === jobId)?.held).toEqual({
      reason: 'limit-reset',
      until: reset,
      cap: 0,
      runnerId: null,
    });

    const member = await asMember(path);
    expect(member.status).toBe(200);
    const memberText = await member.text();
    const body = JSON.parse(memberText) as JobListDto;
    expect(body.runnerAvailability).toBe('limited');
    expect(body.runnerLimitedUntil).toBe(reset);
    expect(body.jobs.find((job) => job.id === jobId)?.held).toEqual({
      reason: 'limit-reset',
      until: reset,
      cap: 0,
      runnerId: null,
    });
    // Nothing of the readings themselves crosses: no window, percentage or status.
    for (const text of [ownerText, memberText]) {
      expect(text).not.toMatch(/utilization|five_hour|rejected|limiting/);
    }
  });

  it('a full policy cap names the runner and the number to the owner only; a member reads a bare full runner', async () => {
    const project = await seedTrackerProject();
    const other = await seedTrackerProject();
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, {
      allowedProjects: [project.slug, other.slug],
      enrol: { capabilities: { local: true, maxConcurrency: 4 } },
    });
    // 80 %: the default policy allows 1 session; the job on `other` takes it.
    await seedReading(runner, { utilization: 0.8, resetsAt: inMinutes(200) });
    await enqueueJob(other.slug);
    expect((await poll(runner)).status).toBe(200);
    const jobId = await enqueueJob(project.slug);
    const path = `/api/v1/projects/${project.slug}/jobs`;

    const owner = (await (await send('GET', path)).json()) as JobListDto;
    // A nonzero cap is never `limited` (TD-2).
    expect(owner.runnerAvailability).toBe('ready');
    expect(owner.jobs.find((job) => job.id === jobId)?.held).toEqual({
      reason: 'policy-cap',
      until: expect.any(String) as unknown,
      cap: 1,
      runnerId: runner.id,
    });
    const member = (await (await asMember(path)).json()) as JobListDto;
    expect(member.jobs.find((job) => job.id === jobId)?.held).toEqual({
      reason: 'runner-cap',
      until: null,
      cap: null,
      runnerId: null,
    });
  });

  it('a claimable job reads held null; a claimed one carries no held key', async () => {
    const project = await seedTrackerProject();
    const runner = await runnerFor(project.slug);
    expect((await poll(runner)).status).toBe(204);
    const jobId = await enqueueJob(project.slug);
    const path = `/api/v1/projects/${project.slug}/jobs`;
    const queued = (await (await send('GET', path)).json()) as JobListDto;
    expect(queued.runnerAvailability).toBe('ready');
    expect(queued.jobs.find((job) => job.id === jobId)?.held).toBeNull();
    expect((await poll(runner)).status).toBe(200);
    const claimed = (await (await send('GET', path)).json()) as JobListDto;
    expect(claimed.jobs.find((job) => job.id === jobId)).not.toHaveProperty('held');
  });
});
