import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, type ClaimResponse, type RunnerListDto } from '@shared/contracts';
import {
  cancelJobsInFlight,
  enqueueJob,
  enrolRunner,
  sendAsRunner,
  type TestRunner,
} from '../testing/runner-kit';
import { seedAccountProject, seedSessionUser, sendAsSession, type SessionUser } from '../testing/session-kit';
import { seedTrackerProject, send, slugOf } from '../testing/tracker-kit';
import { RUNNER_EXCLUSION_BUDGET } from '@worker/db';
import type { RunnerPauseResponse } from './runner-pause';

// #571, ADR 0008 decision 9: the runner mirrors its usage-budget pause; the claim skips a paused runner and caps one
// at `capabilities.maxConcurrency` (threat model C4 "rogue runner"), and a paused runner of account A changes nothing
// for account B (C9).

const PAUSE = '/api/v1/runner/pause';
const RESUME = '/api/v1/runner/resume';
const CLAIM = '/api/v1/runner/jobs/claim';

/** Slot jobs are one per kind per project (the overlap guard), so specs that queue several use one of each. */
// One orchestrator kind at most: the slots share `<slug>:orchestrator` since #1039 (ADR 0010 decision 3).
const DISTINCT_KINDS = ['slot-dev', 'chat', 'digest'] as const;

const inMinutes = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();

async function claim(runner: TestRunner): Promise<ClaimResponse | null> {
  const response = await sendAsRunner(runner, 'POST', CLAIM, {});
  if (response.status === 204) {
    return null;
  }
  expect(response.status).toBe(200);
  return (await response.json()) as ClaimResponse;
}

async function pause(runner: TestRunner, body: unknown): Promise<Response> {
  return sendAsRunner(runner, 'POST', PAUSE, body);
}

async function listed(
  accountId: string,
  runnerId: string,
  as?: SessionUser,
): Promise<RunnerListDto['runners'][number] | undefined> {
  const path = `/api/v1/accounts/${accountId}/runners`;
  const response = as === undefined ? await send('GET', path) : await sendAsSession(as, 'GET', path);
  expect(response.status).toBe(200);
  return ((await response.json()) as RunnerListDto).runners.find((runner) => runner.id === runnerId);
}

// The exclusion budgets are sized from the entitled concurrency (#701, #705): these cases read the owner's own plan
// (team, 3), not the test setup's raised override, and start each with no job in flight (#746).
beforeAll(async () => {
  await env.DB.prepare(`UPDATE accounts SET entitlements = '{}' WHERE id = ?1`).bind(OWNER_ACCOUNT_ID).run();
});
beforeEach(cancelJobsInFlight);

describe('POST /api/v1/runner/pause and /resume', () => {
  it('pauses the runner: the claim skips it, Settings › Runners shows reason and until, resume lifts it', async () => {
    const project = await seedTrackerProject();
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
    await enqueueJob(project.slug);
    const until = inMinutes(90);

    const paused = await pause(runner, { reason: 'usage-limit', until });
    expect(paused.status).toBe(200);
    expect(((await paused.json()) as RunnerPauseResponse).pause).toEqual({ reason: 'usage-limit', until });
    expect(await claim(runner)).toBeNull();
    expect((await listed(OWNER_ACCOUNT_ID, runner.id))?.pause).toEqual({ reason: 'usage-limit', until });
    const audit = await env.DB.prepare(
      `SELECT actor_kind, actor, details FROM audit_events WHERE kind = 'runner.paused' AND target = ?1`,
    )
      .bind(runner.id)
      .first<{ actor_kind: string; actor: string; details: string }>();
    expect(audit).toMatchObject({ actor_kind: 'runner', actor: runner.id });
    // Ids and enums only in an audit row (CLAUDE.md).
    expect(JSON.parse(audit?.details ?? '{}')).toEqual({ reason: 'usage-limit' });

    // A repeated post (a restart mirroring state.json) answers the same and audits nothing more.
    expect((await pause(runner, { reason: 'usage-limit', until })).status).toBe(200);
    const audits = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM audit_events WHERE kind = 'runner.paused' AND target = ?1`,
    )
      .bind(runner.id)
      .first<{ n: number }>();
    expect(audits?.n).toBe(1);

    const resumed = await sendAsRunner(runner, 'POST', RESUME, {});
    expect(resumed.status).toBe(200);
    expect(((await resumed.json()) as RunnerPauseResponse).pause).toBeNull();
    expect((await listed(OWNER_ACCOUNT_ID, runner.id))?.pause).toBeNull();
    expect((await claim(runner))?.job.projectSlug).toBe(project.slug);
    // Resuming a runner that is not paused is a no-op, not an error.
    expect((await sendAsRunner(runner, 'POST', RESUME, {})).status).toBe(200);
  });

  it('shows no pause once until has passed, and the claim takes the runner again', async () => {
    const project = await seedTrackerProject();
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
    await enqueueJob(project.slug);
    expect((await pause(runner, { reason: 'rate-limit', until: inMinutes(5) })).status).toBe(200);
    expect(await claim(runner)).toBeNull();
    // Time passes: the row keeps the old pause, which no longer counts.
    await env.DB.prepare(`UPDATE runners SET paused_until = '2026-01-01T00:00:00.000Z' WHERE id = ?1`)
      .bind(runner.id)
      .run();
    expect((await listed(OWNER_ACCOUNT_ID, runner.id))?.pause).toBeNull();
    expect((await claim(runner))?.job.projectSlug).toBe(project.slug);
  });

  it.each([
    ['an unknown reason', { reason: 'tired', until: inMinutes(30) }, 'reason'],
    ['no reason', { until: inMinutes(30) }, 'reason'],
    ['until more than 24 hours ahead', { reason: 'usage-limit', until: inMinutes(24 * 60 + 5) }, 'until'],
    ['until in the past', { reason: 'usage-limit', until: inMinutes(-5) }, 'until'],
    ['until that is not a UTC timestamp', { reason: 'usage-limit', until: 'tomorrow' }, 'until'],
    [
      'a runner id in the body',
      { reason: 'manual', until: inMinutes(30), runnerId: '01M6YSNJ0000000000000NOPE1' },
      'body',
    ],
  ])('refuses %s with 422 and writes nothing', async (_, body, field) => {
    const runner = await enrolRunner(OWNER_ACCOUNT_ID);
    const response = await pause(runner, body);
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('runner-pause-invalid');
    expect(((await response.json()) as { field: string }).field).toBe(field);
    expect((await listed(OWNER_ACCOUNT_ID, runner.id))?.pause).toBeNull();
  });

  it('refuses a revoked runner at the door', async () => {
    const runner = await enrolRunner(OWNER_ACCOUNT_ID);
    expect(
      (await send('POST', `/api/v1/accounts/${OWNER_ACCOUNT_ID}/runners/${runner.id}/revoke`, {})).status,
    ).toBe(200);
    const response = await pause(runner, { reason: 'manual', until: inMinutes(30) });
    expect(response.status).toBe(401);
    expect((await sendAsRunner(runner, 'POST', RESUME, {})).status).toBe(401);
  });

  it('a paused runner of account A changes nothing for account B (two-account)', async () => {
    const other = await seedSessionUser('owner');
    const theirs = await seedAccountProject(other.account, { tracker: 'console' });
    const theirRunner = await enrolRunner(other.account.id, { as: other, allowedProjects: [theirs.slug] });
    await enqueueJob(theirs.slug, {}, other);

    const mine = await seedTrackerProject();
    const myRunner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [mine.slug] });
    await enqueueJob(mine.slug);
    expect((await pause(myRunner, { reason: 'usage-limit', until: inMinutes(60) })).status).toBe(200);

    expect(await claim(myRunner)).toBeNull();
    expect((await claim(theirRunner))?.job.projectSlug).toBe(theirs.slug);
    expect((await listed(other.account.id, theirRunner.id, other))?.pause).toBeNull();
    // A's runner is never in B's list, paused or not.
    expect(await listed(other.account.id, myRunner.id, other)).toBeUndefined();
    const theirAudits = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM audit_events WHERE kind = 'runner.paused' AND account_id = ?1`,
    )
      .bind(other.account.id)
      .first<{ n: number }>();
    expect(theirAudits?.n).toBe(0);
  });
});

describe('the claim and maxConcurrency (threat model C4 "rogue runner")', () => {
  it('a runner at maxConcurrency 1 claims no second job until it finishes the first', async () => {
    const project = await seedTrackerProject();
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
    const first = await enqueueJob(project.slug, { kind: 'slot-dev' });
    const second = await enqueueJob(project.slug, { kind: 'chat' });
    expect((await claim(runner))?.job.id).toBe(first);
    expect(await claim(runner)).toBeNull();
    const row = await env.DB.prepare(`SELECT state, runner_id FROM jobs WHERE id = ?1`)
      .bind(second)
      .first<{ state: string; runner_id: string | null }>();
    expect(row).toEqual({ state: 'queued', runner_id: null });

    const finish = await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${first}/finish`, {
      result: 'finished',
      summary: 'ok',
    });
    expect(finish.status).toBe(200);
    expect((await claim(runner))?.job.id).toBe(second);
  });

  it('a runner enrolled with maxConcurrency 2 holds two jobs and no third', async () => {
    const project = await seedTrackerProject();
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, {
      allowedProjects: [project.slug],
      enrol: { capabilities: { local: true, maxConcurrency: 2 } },
    });
    for (const kind of DISTINCT_KINDS) {
      await enqueueJob(project.slug, { kind });
    }
    expect(await claim(runner)).not.toBeNull();
    expect(await claim(runner)).not.toBeNull();
    expect(await claim(runner)).toBeNull();
  });

  it('two runners at maxConcurrency 1 polling at once take two jobs, one each', async () => {
    const project = await seedTrackerProject();
    const mac = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
    const vps = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
    await enqueueJob(project.slug, { kind: 'slot-dev' });
    await enqueueJob(project.slug, { kind: 'chat' });
    const claims = await Promise.all([claim(mac), claim(vps), claim(mac), claim(vps)]);
    const taken = claims.filter((outcome): outcome is ClaimResponse => outcome !== null);
    expect(taken.map((outcome) => outcome.job.runnerId).sort()).toEqual([mac.id, vps.id].sort());
  });
});

// #596: `metrics.reason` is the runner's own word, so only a pause row backs it.
describe('the failure streak and limit failures', () => {
  const streakOf = async (
    slug: string,
  ): Promise<{ paused_by: string | null; failed_streak: number } | null> =>
    env.DB.prepare(`SELECT paused_by, failed_streak FROM team_state WHERE project_slug = ?1`)
      .bind(slug)
      .first<{ paused_by: string | null; failed_streak: number }>();
  const excludedRows = async (runnerId: string): Promise<{ target: string; details: string }[]> =>
    (
      await env.DB.prepare(
        `SELECT target, details FROM audit_events WHERE kind = 'job.streak-excluded' AND actor = ?1 ORDER BY id`,
      )
        .bind(runnerId)
        .all<{ target: string; details: string }>()
    ).results;

  /** Claims one job and finishes it failed; `pauseFirst` posts the runner's pause, as the runner does on a limit. */
  async function failOne(
    runner: TestRunner,
    slug: string,
    metrics: Record<string, unknown>,
    pauseFirst: boolean,
  ): Promise<string> {
    await enqueueJob(slug);
    const claimed = await claim(runner);
    expect(claimed).not.toBeNull();
    const jobId = claimed?.job.id ?? '';
    if (pauseFirst) {
      expect((await pause(runner, { reason: metrics['reason'], until: inMinutes(30) })).status).toBe(200);
    }
    const response = await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${jobId}/finish`, {
      result: 'failed',
      summary: 'stopped',
      metrics,
    });
    expect(response.status).toBe(200);
    if (pauseFirst) {
      expect((await sendAsRunner(runner, 'POST', RESUME, {})).status).toBe(200);
    }
    return jobId;
  }

  it('leaves out a limit failure backed by the runner’s pause, with an audit row; a plain failure counts', async () => {
    const project = await seedTrackerProject();
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
    await failOne(runner, project.slug, { reason: 'exit', exitCode: 1 }, false);
    await failOne(runner, project.slug, { reason: 'exit', exitCode: 1 }, false);
    const usage = await failOne(
      runner,
      project.slug,
      { reason: 'usage-limit', retryAt: inMinutes(60) },
      true,
    );
    const rate = await failOne(runner, project.slug, { reason: 'rate-limit', retryAt: inMinutes(10) }, true);
    expect(await streakOf(project.slug)).toEqual({ paused_by: null, failed_streak: 2 });
    const rows = await excludedRows(runner.id);
    expect(rows.map((row) => row.target)).toEqual([usage, rate]);
    expect(rows.map((row) => JSON.parse(row.details) as unknown)).toEqual([
      { reason: 'usage-limit', slug: project.slug },
      { reason: 'rate-limit', slug: project.slug },
    ]);
  });

  // #1612: three retries of a chat message on a computer that was not set up stopped the whole team.
  it('leaves out a refusal over the runner’s own setup, within the budget, with its reason in the audit log', async () => {
    const project = await seedTrackerProject();
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
    const reasons = [
      'repository-not-configured',
      'project-not-allowed',
      'repository-changed',
      'repository-owner-changed',
      'repository-not-configured',
    ];
    expect(reasons).toHaveLength(RUNNER_EXCLUSION_BUDGET);
    let last = '';
    for (const reason of reasons) {
      last = await failOne(runner, project.slug, { reason }, false);
    }
    expect(await streakOf(project.slug)).toBeNull();
    expect((await excludedRows(runner.id)).map((row) => JSON.parse(row.details) as unknown)).toEqual(
      reasons.map((reason) => ({ reason, slug: project.slug })),
    );
    const finished = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE kind = 'job.finished' AND target = ?1`,
    )
      .bind(last)
      .first<{ details: string }>();
    expect(JSON.parse(finished?.details ?? '{}')).toMatchObject({ refused: 'repository-not-configured' });
    // The reason is the runner's own word, so past the budget it counts like any failure.
    for (let i = 0; i < 3; i += 1) {
      await failOne(runner, project.slug, { reason: 'repository-not-configured' }, false);
    }
    expect(await streakOf(project.slug)).toEqual({ paused_by: 'system:failure-streak', failed_streak: 3 });
  });

  it('tells the owners once a day that a runner refused the project’s repository, and of no other refusal', async () => {
    const project = await seedTrackerProject();
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
    const noticed = async () =>
      (
        await env.DB.prepare(
          `SELECT payload FROM account_notices WHERE kind = 'runner.repository_refused' AND payload LIKE ?1 ORDER BY id`,
        )
          .bind(`%"${project.slug}"%`)
          .all<{ payload: string }>()
      ).results.map((row) => JSON.parse(row.payload) as unknown);
    await failOne(runner, project.slug, { reason: 'repository-not-configured' }, false);
    await failOne(runner, project.slug, { reason: 'repository-changed', total_cost_usd: 1 }, false);
    expect(await noticed()).toEqual([]);
    await failOne(runner, project.slug, { reason: 'repository-changed' }, false);
    await failOne(runner, project.slug, { reason: 'repository-changed' }, false);
    await failOne(runner, project.slug, { reason: 'repository-owner-changed' }, false);
    expect(await noticed()).toEqual([
      { projectSlug: project.slug, trigger: 'repository-changed' },
      { projectSlug: project.slug, trigger: 'repository-owner-changed' },
    ]);
  });

  it('counts a refusal over a tampered mirror, and a setup reason on a job that ran', async () => {
    const project = await seedTrackerProject();
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
    await failOne(runner, project.slug, { reason: 'git-config-refused' }, false);
    await failOne(runner, project.slug, { reason: 'repository-changed', total_cost_usd: 1 }, false);
    expect(await streakOf(project.slug)).toEqual({ paused_by: null, failed_streak: 2 });
    expect(await excludedRows(runner.id)).toEqual([]);
  });

  // #701: the project's budget is shared, so enrolling more runners buys no more exclusions on one project.
  it('stops a project once its runners together have used the project’s exclusion budget', async () => {
    const project = await seedTrackerProject();
    const runners = [
      await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] }),
      await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] }),
      await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] }),
    ];
    // Two each from three runners: five are left out (the budget), the sixth counts.
    for (const runner of [...runners, ...runners]) {
      await failOne(runner, project.slug, { reason: 'usage-limit', retryAt: inMinutes(60) }, true);
    }
    const excluded = (
      await Promise.all(runners.map(async (runner) => (await excludedRows(runner.id)).length))
    ).reduce((a, b) => a + b, 0);
    expect(excluded).toBe(RUNNER_EXCLUSION_BUDGET);
    expect(await streakOf(project.slug)).toEqual({ paused_by: null, failed_streak: 1 });
    for (const runner of runners.slice(0, 2)) {
      await failOne(runner, project.slug, { reason: 'rate-limit', retryAt: inMinutes(10) }, true);
    }
    expect(await streakOf(project.slug)).toEqual({ paused_by: 'system:failure-streak', failed_streak: 3 });
  });

  it('counts limit failures from a runner that holds no pause, and the third stops the project', async () => {
    const project = await seedTrackerProject();
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
    for (const reason of ['usage-limit', 'rate-limit', 'usage-limit']) {
      await failOne(runner, project.slug, { reason, retryAt: inMinutes(60) }, false);
    }
    expect(await streakOf(project.slug)).toEqual({ paused_by: 'system:failure-streak', failed_streak: 3 });
    await enqueueJob(project.slug);
    expect(await claim(runner)).toBeNull();
    expect(await excludedRows(runner.id)).toEqual([]);
  });
});
