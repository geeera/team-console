import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, type NeedsYouDto, type NeedsYouProjectDto } from '@shared/contracts';
import { orchestrationOf, runningStep } from '../testing/orchestration-kit';
import { cancelJobsInFlight, enqueueJob, seedClaimedJob, sendAsRunner } from '../testing/runner-kit';
import { seedMembership, seedSessionUser, sendAsSession, type SessionUser } from '../testing/session-kit';
import { seedTrackerProject, send } from '../testing/tracker-kit';

// #1320 S2 (architect note §3.2, owner decisions D3 and D4): what Needs you shows when the runner's stall watcher gave
// up on a job, on local D1 through the whole app. A console run's step that escalated waits `next-missing` with `stall`;
// a Run-now orchestrator job that escalated is its own `stalledJob` row for 24 hours, until a newer job on the project's
// orchestrator key replaces it. Neither is shown to a member.

const ESCALATED = { exitCode: 0, total_cost_usd: 0.01, stall: 'escalated', nudges: 2 };

async function needsYouOf(slug: string, as?: SessionUser): Promise<NeedsYouProjectDto | undefined> {
  const response =
    as === undefined
      ? await send('GET', '/api/v1/needs-you')
      : await sendAsSession(as, 'GET', '/api/v1/needs-you');
  expect(response.status).toBe(200);
  return ((await response.json()) as NeedsYouDto).projects.find((project) => project.slug === slug);
}

async function finishWith(
  runner: Parameters<typeof sendAsRunner>[0],
  jobId: string,
  metrics: Record<string, unknown>,
): Promise<void> {
  const response = await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${jobId}/finish`, {
    result: 'finished',
    summary: 'Waiting for CI on the open pull request.',
    metrics,
  });
  expect(response.status).toBe(200);
}

async function member(): Promise<SessionUser> {
  const user = await seedSessionUser('member');
  await seedMembership(OWNER_ACCOUNT_ID, user.userId, 'member');
  return user;
}

beforeEach(async () => {
  // D1 is shared by the file's cases and the account's entitled concurrency counts them all (#746).
  await cancelJobsInFlight();
  await env.DB.prepare(`UPDATE team_state SET orchestrate_run_id = NULL, orchestrate_steps = 0`).run();
});

describe('a console run’s step the stall watcher escalated', () => {
  it('waits next-missing with stall {nudges} for the owner, and a member sees no wait', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    await finishWith(runner, stepId, ESCALATED);

    expect(await orchestrationOf(slug)).toMatchObject({ state: 'waiting-owner', waitReason: 'next-missing' });
    const run = await orchestrationOf(slug);
    expect((await needsYouOf(slug))?.orchestrationWait).toEqual({
      runId: run.runId,
      steps: 1,
      reason: 'next-missing',
      since: expect.any(String),
      stall: { nudges: 2 },
    });
    // The step is a console run's: it is never also a stalled Run-now job.
    expect((await needsYouOf(slug))?.stalledJob).toBeUndefined();

    const row = await needsYouOf(slug, await member());
    expect(row).toMatchObject({ canManage: false });
    expect(row?.orchestrationWait).toBeUndefined();
  });

  it('carries no stall on a plain next-missing: the runner never nudged it', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    await finishWith(runner, stepId, { exitCode: 0 });

    const wait = (await needsYouOf(slug))?.orchestrationWait;
    expect(wait?.reason).toBe('next-missing');
    expect(wait).not.toHaveProperty('stall');
  });
});

describe('a Run-now orchestrator job the stall watcher escalated', () => {
  it('is the owner’s stalledJob row, never a member’s', async () => {
    const { slug } = await seedTrackerProject();
    const { jobId, runner } = await seedClaimedJob(slug, 'slot-dev');
    await finishWith(runner, jobId, ESCALATED);

    expect((await needsYouOf(slug))?.stalledJob).toEqual({
      jobId,
      kind: 'slot-dev',
      nudges: 2,
      since: expect.any(String),
    });
    const row = await needsYouOf(slug, await member());
    expect(row).toMatchObject({ canManage: false });
    expect(row?.stalledJob).toBeUndefined();
  });

  it('is gone once a newer job takes the orchestrator key (Run now again)', async () => {
    const { slug } = await seedTrackerProject();
    const { jobId, runner } = await seedClaimedJob(slug, 'burn');
    await finishWith(runner, jobId, ESCALATED);
    expect((await needsYouOf(slug))?.stalledJob?.jobId).toBe(jobId);

    await enqueueJob(slug, { kind: 'slot-qa' });
    expect((await needsYouOf(slug))?.stalledJob).toBeUndefined();
  });

  it('is gone 24 hours after the job ended', async () => {
    const { slug } = await seedTrackerProject();
    const { jobId, runner } = await seedClaimedJob(slug, 'kickoff');
    await finishWith(runner, jobId, ESCALATED);
    expect((await needsYouOf(slug))?.stalledJob?.kind).toBe('kickoff');

    await env.DB.prepare(`UPDATE jobs SET finished_at = ?2 WHERE id = ?1`)
      .bind(jobId, new Date(Date.now() - 24 * 60 * 60_000 - 60_000).toISOString())
      .run();
    expect((await needsYouOf(slug))?.stalledJob).toBeUndefined();
  });

  it('is no row for a job the watcher only nudged, or never acted on', async () => {
    const { slug } = await seedTrackerProject();
    const nudged = await seedClaimedJob(slug, 'slot-dev');
    await finishWith(nudged.runner, nudged.jobId, { exitCode: 0, stall: 'nudged', nudges: 1 });
    expect((await needsYouOf(slug))?.stalledJob).toBeUndefined();

    const plain = await seedClaimedJob(slug, 'slot-pm');
    await finishWith(plain.runner, plain.jobId, { exitCode: 0 });
    expect((await needsYouOf(slug))?.stalledJob).toBeUndefined();
  });
});
