import { env } from 'cloudflare:test';
import { isJobListDto, isScheduleDto, type JobKind } from '@shared/contracts';
import { createLogger } from '@worker/core';
import { RUNNER_EXCLUSION_BUDGET } from '@worker/db';
import { wakeAfter } from '@worker/orchestration';
import { claim, finish, orchestrationOf, runnerOf, startRun, stepsOf } from '../testing/orchestration-kit';
import { cancelJobsInFlight, revokeRunner, sendAsRunner, type TestRunner } from '../testing/runner-kit';
import { seedTrackerProject, send } from '../testing/tracker-kit';

// #1734: a runner release may run some kinds only (#1567) and ends any other as `kind-not-run`. It says so nowhere
// else, so the console learns it from that refusal: no failure of the project, and no start of the kind again.

const P = '/api/v1/projects';

/** The finish of a runner that does not run the job's kind: the reason alone, since nothing was started. */
async function refuse(
  runner: TestRunner,
  jobId: string,
  metrics: Record<string, unknown> = { reason: 'kind-not-run' },
): Promise<void> {
  const response = await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${jobId}/finish`, {
    result: 'failed',
    summary: 'orchestrate jobs are not enabled in this runner release',
    metrics,
  });
  expect(response.status).toBe(200);
}

async function claimOrNull(runner: TestRunner) {
  const response = await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {});
  return response.status === 204 ? null : ((await response.json()) as Awaited<ReturnType<typeof claim>>);
}

const streakOf = (slug: string) =>
  env.DB.prepare(`SELECT paused_by, failed_streak FROM team_state WHERE project_slug = ?1`)
    .bind(slug)
    .first<{ paused_by: string | null; failed_streak: number }>();

async function refusedKindsOf(slug: string): Promise<readonly JobKind[]> {
  const body: unknown = await (await send('GET', `${P}/${slug}/jobs`)).json();
  if (!isJobListDto(body)) {
    throw new Error('not a JobListDto');
  }
  return body.refusedKinds ?? [];
}

const runNow = (slug: string, kind: JobKind): Promise<Response> =>
  send('POST', `${P}/${slug}/jobs`, { kind });

/** What the runner asks as its loop starts, an updated release included. */
const restart = (runner: TestRunner): Promise<Response> => sendAsRunner(runner, 'GET', '/api/v1/runner/self');

const sweepRun = (slug: string) =>
  wakeAfter(
    env.DB,
    createLogger({ service: 'spec' }, () => undefined),
    slug,
    'sweep',
    new Date(),
  );

/** A run whose first step this project's only runner refused. */
async function refusedRun() {
  const { slug } = await seedTrackerProject();
  const runner = await runnerOf(slug);
  expect((await startRun(slug)).status).toBe(201);
  await refuse(runner, (await claim(runner)).job.id);
  return { slug, runner };
}

async function expectRefusal(response: Response, kind: JobKind): Promise<void> {
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ type: expect.stringContaining('kind-not-run'), kind });
}

beforeEach(cancelJobsInFlight);

describe('a run on a computer that runs the chat only', () => {
  it('neither pauses the team nor repeats the refused step, and the chat still gets its turn', async () => {
    const { slug } = await seedTrackerProject();
    const runner = await runnerOf(slug);
    expect((await startRun(slug)).status).toBe(201);
    // The trap: each refused step was followed by another, and the third paused the team.
    for (let turn = 0; turn < 3; turn += 1) {
      const step = await claimOrNull(runner);
      if (step !== null) {
        await refuse(runner, step.job.id);
      }
    }
    expect(await streakOf(slug)).toMatchObject({ paused_by: null, failed_streak: 0 });
    expect(await stepsOf(slug)).toHaveLength(1);
    expect(await orchestrationOf(slug)).toMatchObject({ state: 'waiting-owner', waitReason: 'kind-not-run' });

    expect((await send('POST', `${P}/${slug}/jobs`, { kind: 'chat' })).status).toBe(201);
    expect((await claim(runner)).job.kind).toBe('chat');
  });

  it('holds back Start, Continue and Run now of that kind, says so on the reads, and leaves other kinds alone', async () => {
    const { slug } = await refusedRun();
    expect(await refusedKindsOf(slug)).toEqual(['orchestrate']);
    await expectRefusal(await send('POST', `${P}/${slug}/orchestration/continue`, {}), 'orchestrate');
    expect((await send('POST', `${P}/${slug}/orchestration/stop`, {})).status).toBe(200);
    await expectRefusal(await startRun(slug), 'orchestrate');
    expect(await orchestrationOf(slug)).toMatchObject({ state: 'idle' });
    expect(await stepsOf(slug)).toHaveLength(1);

    const schedule: unknown = await (await send('GET', `${P}/${slug}/schedule`)).json();
    expect(isScheduleDto(schedule) && schedule.startRefused).toBe(true);
    expect((await runNow(slug, 'slot-dev')).status).toBe(201);
  });

  it('holds back Run now of a slot the runner refused, and never the chat', async () => {
    const { slug } = await seedTrackerProject();
    const runner = await runnerOf(slug);
    expect((await runNow(slug, 'slot-dev')).status).toBe(201);
    await refuse(runner, (await claim(runner)).job.id);
    expect(await refusedKindsOf(slug)).toEqual(['slot-dev']);
    await expectRefusal(await runNow(slug, 'slot-dev'), 'slot-dev');
    expect((await runNow(slug, 'chat')).status).toBe(201);
  });

  it('tries again by itself once the runner started again', async () => {
    const { slug, runner } = await refusedRun();
    await sweepRun(slug);
    expect(await stepsOf(slug)).toHaveLength(1);

    expect((await restart(runner)).status).toBe(200);
    expect(await refusedKindsOf(slug)).toEqual([]);
    expect(await orchestrationOf(slug)).toMatchObject({ state: 'running', waitReason: null });
    await sweepRun(slug);
    expect(await stepsOf(slug)).toHaveLength(2);
    expect((await claim(runner)).job.kind).toBe('orchestrate');
  });

  it('never pauses the team, however often the runner restarts within the hour', async () => {
    const { slug } = await seedTrackerProject();
    const runner = await runnerOf(slug);
    for (let turn = 0; turn < RUNNER_EXCLUSION_BUDGET + 3; turn += 1) {
      expect((await runNow(slug, 'slot-dev')).status).toBe(201);
      await refuse(runner, (await claim(runner)).job.id);
      await restart(runner);
    }
    // No outcome was ever recorded, so the project has no state row at all.
    expect(await streakOf(slug)).toBeNull();
  });

  it('goes to another connected runner, and is held back again when that one is gone', async () => {
    const { slug, runner } = await refusedRun();
    const other = await runnerOf(slug);
    await sendAsRunner(other, 'POST', '/api/v1/runner/jobs/claim', {});
    await sweepRun(slug);
    // The one that refused it leaves the step for the one that may run it.
    expect(await claimOrNull(runner)).toBeNull();
    const step = await claim(other);
    expect(step.job.kind).toBe('orchestrate');
    expect((await finish(other, step.job.id, 'owner')).status).toBe(200);
    await send('POST', `${P}/${slug}/orchestration/stop`, {});
    await revokeRunner(other.id)();
    await expectRefusal(await startRun(slug), 'orchestrate');
  });

  it('forgets a revoked runner’s refusals', async () => {
    const { runner } = await refusedRun();
    await revokeRunner(runner.id)();
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM runner_refused_kinds WHERE runner_id = ?1`)
      .bind(runner.id)
      .first<{ n: number }>();
    expect(row?.n).toBe(0);
  });
});

describe('what still counts as a failure', () => {
  it.each<[string, Record<string, unknown>]>([
    ['another refusal at the start', { reason: 'claude-version-refused' }],
    ['a job that failed at work', { reason: 'exit', exitCode: 1 }],
    ['the same reason from a job that ran', { reason: 'kind-not-run', exitCode: 1 }],
  ])('%s: three in a row pause the team, and nothing is held back', async (_, metrics) => {
    const { slug } = await seedTrackerProject();
    const runner = await runnerOf(slug);
    for (let turn = 0; turn < 3; turn += 1) {
      expect((await runNow(slug, 'slot-dev')).status).toBe(201);
      await refuse(runner, (await claim(runner)).job.id, metrics);
      expect(await refusedKindsOf(slug)).toEqual([]);
    }
    expect(await streakOf(slug)).toEqual({ paused_by: 'system:failure-streak', failed_streak: 3 });
  });

  it('a refusal between two failures neither counts nor starts the count again', async () => {
    const { slug } = await seedTrackerProject();
    const runner = await runnerOf(slug);
    const fail = async (kind: JobKind, metrics: Record<string, unknown>): Promise<void> => {
      expect((await runNow(slug, kind)).status).toBe(201);
      await refuse(runner, (await claim(runner)).job.id, metrics);
    };
    await fail('slot-dev', { reason: 'exit', exitCode: 1 });
    await fail('slot-qa', { reason: 'kind-not-run' });
    expect(await streakOf(slug)).toEqual({ paused_by: null, failed_streak: 1 });
    await fail('slot-dev', { reason: 'exit', exitCode: 1 });
    expect(await streakOf(slug)).toEqual({ paused_by: null, failed_streak: 2 });
  });
});
