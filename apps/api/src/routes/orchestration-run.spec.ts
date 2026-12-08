import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  RUN_STEP_CHILDREN_MAX,
  isOrchestrationRunDto,
  type ChildJobListDto,
  type OrchestrationRunDto,
} from '@shared/contracts';
import type { JobRecord } from '@worker/db';
import { claim, finish, runnerOf, runningStep } from '../testing/orchestration-kit';
import { cancelJobsInFlight, sendAsRunner } from '../testing/runner-kit';
import { seedMembership, seedSessionUser, sendAsSession } from '../testing/session-kit';
import { jobActor, seedTrackerProject, send, slugOf } from '../testing/tracker-kit';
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

async function linkPr(slug: string, jobId: string, item: number, pr: number): Promise<void> {
  const row = await env.DB.prepare(
    `INSERT INTO items (project_slug, number, kind, status, title, created_by_kind, created_by, created_at, updated_at)
     VALUES (?1, ?2, 'feature', 'proposed', 't', 'owner', 'owner', ?3, ?3) RETURNING id`,
  )
    .bind(slug, item, new Date().toISOString())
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
      },
      startedAt: null,
      updatedAt: null,
      steps: [],
      lastRun: null,
    });
  });

  it('reads the running run: its steps newest first, each with its children and their pull requests', async () => {
    const { slug } = await seedTrackerProject();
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
    const [step] = runStepsOf([record({ id: STEP })], [chat, ...children], new Map());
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
    );
    expect(steps.map((step) => [step.n, step.next])).toEqual([
      [1, null],
      [2, null],
    ]);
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
