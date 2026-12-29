import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  RUN_HISTORY_MAX,
  RUN_STEP_CHILDREN_MAX,
  isOrchestrationPastRunDto,
  isOrchestrationRunDto,
  isOrchestrationRunHistoryDto,
  type ChildJobListDto,
  type OrchestrationPastRunDto,
  type OrchestrationRunDto,
  type OrchestrationRunHistoryDto,
} from '@shared/contracts';
import type { JobRecord } from '@worker/db';
import { claim, finish, runnerOf, runningStep } from '../testing/orchestration-kit';
import { cancelJobsInFlight, sendAsRunner } from '../testing/runner-kit';
import { seedMembership, seedSessionUser, sendAsSession } from '../testing/session-kit';
import { jobActor, seedTrackerProject, seedWorkItems, send, slugOf } from '../testing/tracker-kit';
import { prNumberOf, runStepsOf } from './orchestration-run';

// #1036 (#633 slice 3): the run view's read model, `GET …/orchestration/run`, through the whole app on local D1.

const P = '/api/v1/projects';

async function runOf(slug: string): Promise<OrchestrationRunDto> {
  const response = await send('GET', `${P}/${slug}/orchestration/run`);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const body: unknown = await response.json();
  expect(isOrchestrationRunDto(body)).toBe(true);
  return body as OrchestrationRunDto;
}

/** The task `jobId` links pull request `pr` to its item, which the spec seeded for the child. */
async function linkPr(slug: string, jobId: string, item: number, pr: number): Promise<void> {
  const row = await env.DB.prepare(`SELECT id FROM items WHERE project_slug = ?1 AND number = ?2`)
    .bind(slug, item)
    .first<{ id: number }>();
  await env.DB.prepare(
    `INSERT INTO item_events (item_id, at, actor_kind, actor, job_id, kind, after)
     VALUES (?1, ?2, 'job', 'dev', ?3, 'pr-linked', ?4)`,
  )
    .bind(
      row?.id,
      new Date().toISOString(),
      jobId,
      JSON.stringify({ number: pr, url: 'https://x', headRef: 'f' }),
    )
    .run();
}

beforeEach(async () => {
  await cancelJobsInFlight();
});

describe('GET …/orchestration/run', () => {
  it('reads an empty story for a project that never ran', async () => {
    const { slug } = await seedTrackerProject();
    expect(await runOf(slug)).toEqual({
      orchestration: {
        runId: null,
        steps: 0,
        state: 'idle',
        liveStepId: null,
        children: { queued: 0, running: 0, finished: 0, failed: 0 },
        waitReason: null,
        pausedAt: null,
        pausedBy: null,
      },
      startedAt: null,
      updatedAt: null,
      steps: [],
      lastRun: null,
    });
  });

  it('reads the running run: its steps newest first, each with its children and their pull requests', async () => {
    const { slug } = await seedTrackerProject();
    await seedWorkItems(slug, [412, 418]);
    const step = await runningStep(slug);
    const created = await step.children({ role: 'dev', items: [412, 418] });
    expect(created.status).toBe(201);
    const [first, second] = ((await created.json()) as ChildJobListDto).jobs;
    await linkPr(slug, first?.id ?? '', 412, 455);
    const worker = await runnerOf(slug);
    const held = await claim(worker);
    expect(held.job.kind).toBe('task');

    const live = await runOf(slug);
    expect(live.orchestration).toMatchObject({ state: 'running', steps: 1, liveStepId: step.stepId });
    expect(live.startedAt).toBe(live.steps[0]?.job.createdAt);
    expect(live.updatedAt).not.toBeNull();
    expect(live.steps).toHaveLength(1);
    expect(live.steps[0]).toMatchObject({ n: 1, next: null, moreChildren: false });
    expect(live.steps[0]?.children.map((child) => [child.job.id, child.job.items, child.prNumber])).toEqual([
      [first?.id, [412], 455],
      [second?.id, [418], null],
    ]);
    expect(live.lastRun).toBeNull();

    // The step finishes asking for children: the run waits on them and the step's `next` is read.
    expect((await finish(step.runner, step.stepId, 'children')).status).toBe(200);
    const waiting = await runOf(slug);
    expect(waiting.orchestration.liveStepId).toBeNull();
    expect(waiting.steps[0]).toMatchObject({ n: 1, next: 'children' });
    expect(waiting.steps[0]?.job.state).toBe('finished');
  });

  it('keeps the stopped run’s steps and cancelled children until the next Start, with the last run', async () => {
    const { slug } = await seedTrackerProject();
    await seedWorkItems(slug, [5]);
    const step = await runningStep(slug);
    expect((await step.children({ role: 'dev', items: [5] })).status).toBe(201);
    const runId = (await runOf(slug)).orchestration.runId;
    expect((await send('POST', `${P}/${slug}/orchestration/stop`, {})).status).toBe(200);

    const stopped = await runOf(slug);
    expect(stopped.orchestration.state).toBe('idle');
    expect(stopped.lastRun).toMatchObject({
      runId,
      reason: 'stopped',
      steps: 1,
      children: { finished: 0, failed: 0, cancelled: 1 },
    });
    expect(stopped.steps.map((s) => s.job.state)).toEqual(['cancelled']);
    expect(stopped.steps[0]?.children.map((child) => child.job.state)).toEqual(['cancelled']);

    // A new run shows its own story; the last run stays for the view to judge.
    expect((await send('POST', `${P}/${slug}/orchestration/start`, {})).status).toBe(201);
    const next = await runOf(slug);
    expect(next.orchestration.runId).not.toBe(runId);
    expect(next.steps.map((s) => s.job.state)).toEqual(['queued']);
    expect(next.lastRun?.runId).toBe(runId);
  });

  it('records a run that ended done, at the cap and by a graceful stop', async () => {
    const done = (await seedTrackerProject()).slug;
    const first = await runningStep(done);
    expect((await finish(first.runner, first.stepId, 'done')).status).toBe(200);
    expect((await runOf(done)).lastRun).toMatchObject({ reason: 'done', steps: 1 });

    const capped = (await seedTrackerProject()).slug;
    const second = await runningStep(capped);
    await env.DB.prepare(`UPDATE team_state SET orchestrate_steps = 20 WHERE project_slug = ?1`)
      .bind(capped)
      .run();
    expect((await finish(second.runner, second.stepId, 'children')).status).toBe(200);
    expect((await runOf(capped)).lastRun).toMatchObject({ reason: 'cap', steps: 20 });

    const graceful = (await seedTrackerProject()).slug;
    const third = await runningStep(graceful);
    const stopping = await send('POST', `${P}/${graceful}/orchestration/stop`, { mode: 'graceful' });
    expect(stopping.status).toBe(200);
    expect((await runOf(graceful)).orchestration.state).toBe('stopping');
    expect((await finish(third.runner, third.stepId, 'children')).status).toBe(200);
    expect((await runOf(graceful)).lastRun).toMatchObject({ reason: 'stopped', steps: 1 });
  });

  it('is the account’s: a member reads it, a job of the project gets 403 owner-only', async () => {
    const { slug } = await seedTrackerProject();
    await runningStep(slug);
    const member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    const asMember = await sendAsSession(member, 'GET', `${P}/${slug}/orchestration/run`);
    expect(asMember.status).toBe(200);
    expect(isOrchestrationRunDto(await asMember.json())).toBe(true);
    const asJob = await send('GET', `${P}/${slug}/orchestration/run`, undefined, {
      job: jobActor('orchestrator'),
    });
    expect(asJob.status).toBe(403);
    expect(await slugOf(asJob)).toBe('owner-only');
  });

  it('answers 404 project-not-found for a user of another account', async () => {
    const { slug } = await seedTrackerProject();
    const stranger = await seedSessionUser('owner');
    const response = await sendAsSession(stranger, 'GET', `${P}/${slug}/orchestration/run`);
    expect(response.status).toBe(404);
    expect(await slugOf(response)).toBe('project-not-found');
  });

  it('never lets a runner reach it', async () => {
    const { slug } = await seedTrackerProject();
    const runner = await runnerOf(slug);
    const response = await sendAsRunner(runner, 'GET', `${P}/${slug}/orchestration/run`);
    expect([401, 403, 404]).toContain(response.status);
  });
});

async function historyOf(slug: string): Promise<OrchestrationRunHistoryDto> {
  const response = await send('GET', `${P}/${slug}/orchestration/runs`);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const body: unknown = await response.json();
  expect(isOrchestrationRunHistoryDto(body)).toBe(true);
  return body as OrchestrationRunHistoryDto;
}

async function pastRunOf(slug: string, runId: string): Promise<OrchestrationPastRunDto> {
  const response = await send('GET', `${P}/${slug}/orchestration/runs/${runId}`);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const body: unknown = await response.json();
  expect(isOrchestrationPastRunDto(body)).toBe(true);
  return body as OrchestrationPastRunDto;
}

/** Starts a run and stops it at once: a run of one cancelled step, ended `stopped`. */
async function stoppedRun(slug: string): Promise<string> {
  const started = await send('POST', `${P}/${slug}/orchestration/start`, {});
  expect(started.status).toBe(201);
  const { runId } = (await started.json()) as { runId: string };
  expect((await send('POST', `${P}/${slug}/orchestration/stop`, {})).status).toBe(200);
  return runId;
}

// #1242: the run history and an older run's story, so an analytics row opens the run that built it.
describe('GET …/orchestration/runs', () => {
  it('is empty for a project that never ran', async () => {
    const { slug } = await seedTrackerProject();
    expect(await historyOf(slug)).toEqual({ runs: [] });
  });

  it('lists the runs newest first, the latest marked, at most RUN_HISTORY_MAX', async () => {
    const { slug } = await seedTrackerProject();
    const first = await stoppedRun(slug);
    const second = await stoppedRun(slug);
    const history = await historyOf(slug);
    expect(history.runs.map((run) => [run.runId, run.steps, run.isLatest])).toEqual([
      [second, 1, true],
      [first, 1, false],
    ]);
    expect(history.runs.every((run) => run.startedAt.endsWith('Z'))).toBe(true);

    for (let i = 0; i < RUN_HISTORY_MAX; i++) {
      await stoppedRun(slug);
    }
    const full = await historyOf(slug);
    expect(full.runs).toHaveLength(RUN_HISTORY_MAX);
    expect(full.runs.map((run) => run.runId)).not.toContain(first);
  });

  it('is the account’s: a member reads it, a job of the project gets 403 owner-only', async () => {
    const { slug } = await seedTrackerProject();
    await stoppedRun(slug);
    const member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    const asMember = await sendAsSession(member, 'GET', `${P}/${slug}/orchestration/runs`);
    expect(asMember.status).toBe(200);
    const asJob = await send('GET', `${P}/${slug}/orchestration/runs`, undefined, {
      job: jobActor('orchestrator'),
    });
    expect(asJob.status).toBe(403);
    expect(await slugOf(asJob)).toBe('owner-only');
  });

  it('answers 404 project-not-found for a user of another account', async () => {
    const { slug } = await seedTrackerProject();
    const stranger = await seedSessionUser('owner');
    const response = await sendAsSession(stranger, 'GET', `${P}/${slug}/orchestration/runs`);
    expect(response.status).toBe(404);
    expect(await slugOf(response)).toBe('project-not-found');
  });
});

describe('GET …/orchestration/runs/:run', () => {
  it('reads an older run’s steps, children and tally, without an ending once a newer run ended', async () => {
    const { slug } = await seedTrackerProject();
    await seedWorkItems(slug, [7]);
    const step = await runningStep(slug);
    expect((await step.children({ role: 'dev', items: [7] })).status).toBe(201);
    const older = (await runOf(slug)).orchestration.runId ?? '';
    expect((await send('POST', `${P}/${slug}/orchestration/stop`, {})).status).toBe(200);

    // While it is the last run, its ending is known.
    expect((await pastRunOf(slug, older)).ending).toMatchObject({ reason: 'stopped' });

    const newer = await stoppedRun(slug);
    const story = await pastRunOf(slug, older);
    expect(story).toMatchObject({
      runId: older,
      isLatest: false,
      children: { finished: 0, failed: 0, cancelled: 1 },
      ending: null,
    });
    expect(story.startedAt).toBe(story.steps.at(-1)?.job.createdAt);
    expect(story.updatedAt).not.toBeNull();
    expect(story.steps.map((s) => [s.n, s.job.state])).toEqual([[1, 'cancelled']]);
    expect(story.steps[0]?.children.map((child) => child.job.items)).toEqual([[7]]);
    expect((await pastRunOf(slug, newer)).isLatest).toBe(true);
  });

  it('reads the run on now as latest with no ending', async () => {
    const { slug } = await seedTrackerProject();
    await runningStep(slug);
    const runId = (await runOf(slug)).orchestration.runId ?? '';
    expect(await pastRunOf(slug, runId)).toMatchObject({ runId, isLatest: true, ending: null });
  });

  it('answers 404 run-not-found for an unknown id, a malformed one and another project’s run', async () => {
    const { slug } = await seedTrackerProject();
    const other = (await seedTrackerProject()).slug;
    const elsewhere = await stoppedRun(other);
    for (const runId of ['01M6YSNJ0000000000000000RR', 'not-a-run', elsewhere]) {
      const response = await send('GET', `${P}/${slug}/orchestration/runs/${runId}`);
      expect(response.status).toBe(404);
      expect(await slugOf(response)).toBe('run-not-found');
    }
  });

  it('is the account’s: a member reads it, a job gets 403 owner-only, another account 404', async () => {
    const { slug } = await seedTrackerProject();
    const runId = await stoppedRun(slug);
    const path = `${P}/${slug}/orchestration/runs/${runId}`;
    const member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    expect((await sendAsSession(member, 'GET', path)).status).toBe(200);
    const asJob = await send('GET', path, undefined, { job: jobActor('orchestrator') });
    expect(asJob.status).toBe(403);
    expect(await slugOf(asJob)).toBe('owner-only');
    const stranger = await seedSessionUser('owner');
    const asStranger = await sendAsSession(stranger, 'GET', path);
    expect(asStranger.status).toBe(404);
    expect(await slugOf(asStranger)).toBe('project-not-found');
  });
});

const AT = '2026-12-02T10:00:00.000Z';
function record(overrides: Partial<JobRecord>): JobRecord {
  return {
    id: '01M6YSNJ000000000000000001',
    accountId: OWNER_ACCOUNT_ID,
    projectSlug: 'tc',
    kind: 'orchestrate',
    role: 'orchestrator',
    payload: { items: [], run: '01M6YSNJ0000000000000000RR', step: 1 },
    priority: 1,
    state: 'finished',
    requestedBy: 'system:orchestration',
    dedupeKey: null,
    needsLocal: false,
    parentJobId: null,
    dispatch: 'pull',
    runnerId: null,
    attempt: 1,
    maxMinutes: 30,
    createdAt: AT,
    claimedAt: AT,
    leaseUntil: null,
    startedAt: AT,
    finishedAt: AT,
    result: { summary: 'ok', metrics: { next: 'review' } },
    teamConfigRevision: null,
    watch: null,
    ...overrides,
  };
}

describe('runStepsOf', () => {
  const STEP = '01M6YSNJ0000000000000STEP1';
  const childId = (n: number): string => `01M6YSNJ00000000000C${String(n).padStart(6, '0')}`;

  it('caps a step’s children and says it has more; keeps tasks and reviews only', () => {
    const children = Array.from({ length: RUN_STEP_CHILDREN_MAX + 1 }, (_, n) =>
      record({ id: childId(n), kind: 'task', role: 'dev', parentJobId: STEP, payload: { items: [n + 1] } }),
    );
    const chat = record({ id: childId(999), kind: 'chat', role: 'pm', parentJobId: STEP });
    const [step] = runStepsOf([record({ id: STEP })], [chat, ...children], new Map(), true);
    expect(step?.children).toHaveLength(RUN_STEP_CHILDREN_MAX);
    expect(step?.children.every((child) => child.job.kind === 'task')).toBe(true);
    expect(step).toMatchObject({ n: 1, next: 'review', moreChildren: true });
  });

  it('reads next only of a finished step, and leaves out a step without a valid number', () => {
    const steps = runStepsOf(
      [
        record({ id: STEP, state: 'failed' }),
        record({ id: childId(1), payload: { step: 'x' } }),
        record({ id: childId(2), payload: { step: 2 }, result: { metrics: { next: 'loop' } } }),
      ],
      [],
      new Map(),
      true,
    );
    expect(steps.map((step) => [step.n, step.next])).toEqual([
      [1, null],
      [2, null],
    ]);
  });

  it('answers steps and children without what they cost unless the reader may see it (#1407)', () => {
    const metrics = { next: 'review', total_cost_usd: 0.07, costUsd: 0.07, turns: 3 };
    const step = record({ id: STEP, result: { metrics } });
    const child = record({
      id: childId(1),
      kind: 'task',
      role: 'dev',
      parentJobId: STEP,
      result: { metrics },
    });
    const [hidden] = runStepsOf([step], [child], new Map(), false);
    expect(hidden?.job.result).toEqual({ metrics: { next: 'review', turns: 3 } });
    expect(hidden?.children[0]?.job.result).toEqual({ metrics: { next: 'review', turns: 3 } });
    expect(hidden?.next).toBe('review');
    const [shown] = runStepsOf([step], [child], new Map(), true);
    expect(shown?.job.result).toEqual({ metrics });
    expect(shown?.children[0]?.job.result).toEqual({ metrics });
  });
});

describe('prNumberOf', () => {
  it('reads a review’s or a rework task’s pr, else a task’s own link, else null', () => {
    const links = new Map([['01M6YSNJ0000000000000TASK2', 455]]);
    expect(prNumberOf(record({ kind: 'review', payload: { pr: 12 } }), links)).toBe(12);
    expect(prNumberOf(record({ kind: 'task', payload: { pr: 7 } }), links)).toBe(7);
    expect(
      prNumberOf(record({ id: '01M6YSNJ0000000000000TASK2', kind: 'task', payload: { pr: null } }), links),
    ).toBe(455);
    expect(prNumberOf(record({ kind: 'review', payload: { pr: 0 } }), links)).toBeNull();
    expect(prNumberOf(record({ kind: 'task', payload: {} }), new Map())).toBeNull();
  });
});
