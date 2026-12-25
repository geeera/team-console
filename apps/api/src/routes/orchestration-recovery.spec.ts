import { env } from 'cloudflare:test';
import { ORCHESTRATE_MAX_STEPS, OWNER_ACCOUNT_ID, type NeedsYouDto } from '@shared/contracts';
import { createLogger } from '@worker/core';
import { OrchestrationRepo } from '@worker/db';
import { SWEEP_WAKE_MAX, sweepOrchestration } from '../actions/sweep';
import type { ApiEnv } from '../env';
import { localEnv } from '../testing/github-kit';
import {
  claim,
  claimStep,
  finish,
  finishedStep,
  loseJob,
  orchestrationOf,
  runnerOf,
  runningStep,
  startRun,
  stepsOf,
  wakeCausesOf,
} from '../testing/orchestration-kit';
import { cancelJobsInFlight, seedClaimedJob, sendAsJob } from '../testing/runner-kit';
import { seedMembership, seedSessionUser, sendAsSession } from '../testing/session-kit';
import { seedItem, seedTrackerProject, seedWorkItems, send, slugOf } from '../testing/tracker-kit';

// #1035 (#633 slice 2, ADR 0010 amendment): what wakes a console run besides a finish — an owner decision, resume,
// Continue, a cancel and the recovery sweep — and the waits a run holds for the owner, on local D1 through the whole app.
// The decision table itself is unit-tested in @worker/orchestration (orchestration-wake.spec.ts).

const P = '/api/v1/projects';
const continueRun = (slug: string, body: unknown = {}): Promise<Response> =>
  send('POST', `${P}/${slug}/orchestration/continue`, body);

function sweep(now = new Date()): Promise<number> {
  const logger = createLogger({ service: 'spec' }, () => undefined);
  return sweepOrchestration(localEnv() as ApiEnv, now, logger);
}

async function needsYouOf(slug: string) {
  const response = await send('GET', '/api/v1/needs-you');
  expect(response.status).toBe(200);
  const body = (await response.json()) as NeedsYouDto;
  return body.projects.find((project) => project.slug === slug);
}

async function auditCount(kind: string, target: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE kind = ?1 AND target = ?2`)
    .bind(kind, target)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

beforeEach(async () => {
  // D1 is shared by the file's cases and the account's entitled concurrency counts them all (#746).
  await cancelJobsInFlight();
  // Runs other cases left locked would be the sweep's candidates too.
  await env.DB.prepare(`UPDATE team_state SET orchestrate_run_id = NULL, orchestrate_steps = 0`).run();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a finished step without next', () => {
  it('waits for the owner (next-missing) and takes no step by itself, not even from the sweep', async () => {
    const { slug } = await seedTrackerProject();
    await finishedStep(slug);
    expect(await orchestrationOf(slug)).toMatchObject({ state: 'waiting-owner', waitReason: 'next-missing' });
    expect(await sweep()).toBe(0);
    expect(await stepsOf(slug)).toHaveLength(1);
  });
});

describe('a step that found an item it cannot work on (next: blocked, #1126)', () => {
  it('waits on item-not-workable, shown on Needs you, takes no step from the sweep, and an answer releases it', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { kind: 'question' });
    await finishedStep(project.slug, 'blocked');
    expect(await orchestrationOf(project.slug)).toMatchObject({
      state: 'waiting-owner',
      waitReason: 'item-not-workable',
    });
    expect((await needsYouOf(project.slug))?.orchestrationWait?.reason).toBe('item-not-workable');
    expect(await sweep()).toBe(0);
    expect(await stepsOf(project.slug)).toHaveLength(1);

    expect((await send('POST', `${path}/decisions`, { command: 'approve', via: 'web' })).status).toBe(201);
    expect(await stepsOf(project.slug)).toHaveLength(2);
    expect(await wakeCausesOf(project.slug)).toEqual(['answer']);
  });
});

describe('an owner decision', () => {
  it('releases a run waiting on owner with exactly one step, cause answer', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { kind: 'question' });
    await finishedStep(project.slug, 'owner');
    expect((await orchestrationOf(project.slug)).waitReason).toBe('owner');

    const decided = await send('POST', `${path}/decisions`, { command: 'approve', via: 'web' });
    expect(decided.status).toBe(201);
    expect(await stepsOf(project.slug)).toHaveLength(2);
    expect(await wakeCausesOf(project.slug)).toEqual(['answer']);
    expect(await orchestrationOf(project.slug)).toMatchObject({ state: 'running', steps: 2 });
  });

  it('does not release a step-lost or next-missing wait', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { kind: 'question' });
    await finishedStep(project.slug);
    expect((await send('POST', `${path}/decisions`, { command: 'approve', via: 'web' })).status).toBe(201);
    expect(await stepsOf(project.slug)).toHaveLength(1);
    expect((await orchestrationOf(project.slug)).waitReason).toBe('next-missing');
  });

  it('given while the step ran makes that step’s next: owner take one more step at its finish', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { kind: 'question' });
    const { runner, stepId } = await runningStep(project.slug);
    expect((await send('POST', `${path}/decisions`, { command: 'approve', via: 'web' })).status).toBe(201);
    expect(await stepsOf(project.slug), 'the step is live: the decision waits').toHaveLength(1);

    expect((await finish(runner, stepId, 'owner')).status).toBe(200);
    expect(await stepsOf(project.slug)).toHaveLength(2);
    expect(await wakeCausesOf(project.slug)).toEqual(['finish']);
  });

  it('keeps its 201 when the wake throws, logging the failure only', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { kind: 'question' });
    await finishedStep(project.slug, 'owner');
    vi.spyOn(OrchestrationRepo.prototype, 'wake').mockRejectedValue(new Error('D1 is down'));

    const decided = await send('POST', `${path}/decisions`, { command: 'approve', via: 'web' });
    expect(decided.status).toBe(201);
    expect(await stepsOf(project.slug)).toHaveLength(1);

    vi.restoreAllMocks();
    // The run is as it was, and the next tick of the sweep finds the answer the lost wake was about (#1559).
    expect((await orchestrationOf(project.slug)).waitReason).toBe('owner');
    expect(await sweep()).toBe(1);
    expect(await wakeCausesOf(project.slug)).toEqual(['sweep']);
  });
});

describe('resume', () => {
  it.each(['owner', undefined])(
    'ends no wait by itself (next: %s), and Continue still does',
    async (next) => {
      const { slug } = await seedTrackerProject();
      await finishedStep(slug, next);
      expect((await send('POST', `${P}/${slug}/team/pause`, { reason: 'lunch' })).status).toBe(201);
      expect((await send('POST', `${P}/${slug}/team/resume`, {})).status).toBe(201);
      expect(await stepsOf(slug)).toHaveLength(1);
      expect((await orchestrationOf(slug)).state).toBe('waiting-owner');
      expect((await continueRun(slug)).status).toBe(200);
      expect(await wakeCausesOf(slug)).toEqual(['continue']);
    },
  );

  it('takes one step of a waiting run the owner answered during the pause', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { kind: 'question' });
    await finishedStep(project.slug, 'owner');
    expect((await send('POST', `${P}/${project.slug}/team/pause`, {})).status).toBe(201);
    expect((await send('POST', `${path}/decisions`, { command: 'approve', via: 'web' })).status).toBe(201);
    expect(await stepsOf(project.slug), 'paused: no step').toHaveLength(1);
    expect((await send('POST', `${P}/${project.slug}/team/resume`, {})).status).toBe(201);
    expect(await stepsOf(project.slug)).toHaveLength(2);
    expect(await wakeCausesOf(project.slug)).toEqual(['resume']);
  });

  it('wakes a run the pause held while its step finished', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    expect((await send('POST', `${P}/${slug}/team/pause`, {})).status).toBe(201);
    expect((await finish(runner, stepId, 'children')).status).toBe(200);
    expect(await stepsOf(slug), 'paused: no step').toHaveLength(1);
    expect((await send('POST', `${P}/${slug}/team/resume`, {})).status).toBe(201);
    expect(await stepsOf(slug)).toHaveLength(2);
  });
});

describe('POST …/orchestration/continue', () => {
  it('ends a wait with one step, audited, and a second tap enqueues and audits nothing', async () => {
    const { slug } = await seedTrackerProject();
    await finishedStep(slug, 'owner');
    const first = await continueRun(slug);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ state: 'running', steps: 2, waitReason: null });
    const second = await continueRun(slug);
    expect(second.status).toBe(200);
    expect(await stepsOf(slug)).toHaveLength(2);
    expect(await wakeCausesOf(slug)).toEqual(['continue']);
    expect(await auditCount('orchestration.continued', slug)).toBe(1);
  });

  it('answers 409 orchestration-idle without a run and 409 run-paused while paused', async () => {
    const idle = (await seedTrackerProject()).slug;
    const refused = await continueRun(idle);
    expect(refused.status).toBe(409);
    expect(await slugOf(refused)).toBe('orchestration-idle');

    const { slug } = await seedTrackerProject();
    await finishedStep(slug, 'owner');
    expect((await send('POST', `${P}/${slug}/team/pause`, {})).status).toBe(201);
    const paused = await continueRun(slug);
    expect(paused.status).toBe(409);
    expect(await slugOf(paused)).toBe('run-paused');
    expect(await stepsOf(slug)).toHaveLength(1);
  });

  it('refuses a body with members (422) and takes no step at the cap', async () => {
    const { slug } = await seedTrackerProject();
    await finishedStep(slug, 'owner');
    expect((await continueRun(slug, { step: 3 })).status).toBe(422);
    await env.DB.prepare(`UPDATE team_state SET orchestrate_steps = ?2 WHERE project_slug = ?1`)
      .bind(slug, ORCHESTRATE_MAX_STEPS)
      .run();
    expect((await continueRun(slug)).status).toBe(200);
    expect(await stepsOf(slug)).toHaveLength(1);
    expect((await orchestrationOf(slug)).state).toBe('idle');
    // #1131: the owner's Continue that ended the run at the cap is audited with the end, not credited to the system.
    expect(await auditCount('orchestration.continued', slug)).toBe(1);
    expect(await auditCount('orchestration.stopped', slug)).toBe(1);
  });

  it('is the owner’s: a member gets 403 owner-only', async () => {
    const { slug } = await seedTrackerProject();
    await finishedStep(slug, 'owner');
    const member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    const refused = await sendAsSession(member, 'POST', `${P}/${slug}/orchestration/continue`, {});
    expect(refused.status).toBe(403);
    expect(await slugOf(refused)).toBe('owner-only');
    expect(await stepsOf(slug)).toHaveLength(1);
  });
});

describe('the owner’s cancel', () => {
  it('of the last live child wakes the next step at once (cause cancel)', async () => {
    const { slug } = await seedTrackerProject();
    await seedWorkItems(slug, [4]);
    const { runner, stepId, children } = await runningStep(slug);
    const created = (await (await children({ role: 'dev', items: [4] })).json()) as {
      jobs: { id: string }[];
    };
    expect((await finish(runner, stepId, 'children')).status).toBe(200);
    const child = created.jobs[0]?.id ?? '';
    expect((await send('POST', `${P}/${slug}/jobs/${child}/cancel`, {})).status).toBe(200);
    expect(await stepsOf(slug)).toHaveLength(2);
    expect(await wakeCausesOf(slug)).toEqual(['cancel']);
  });

  it('of the step makes the run wait (step-cancelled) until Continue', async () => {
    const { slug } = await seedTrackerProject();
    const { stepId } = await runningStep(slug);
    expect((await send('POST', `${P}/${slug}/jobs/${stepId}/cancel`, {})).status).toBe(200);
    expect(await orchestrationOf(slug)).toMatchObject({
      state: 'waiting-owner',
      waitReason: 'step-cancelled',
    });
    expect(await stepsOf(slug)).toHaveLength(1);
    expect((await continueRun(slug)).status).toBe(200);
    expect(await stepsOf(slug)).toHaveLength(2);
  });
});

describe('the recovery sweep', () => {
  it('retries a lost step once (cause sweep), then waits on step-lost with the run still locked', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    await loseJob(stepId);
    expect(await sweep()).toBe(1);
    expect(await wakeCausesOf(slug)).toEqual(['sweep']);

    const retried = await claimStep(slug, runner);
    await loseJob(retried.stepId);
    expect(await sweep()).toBe(0);
    const run = await orchestrationOf(slug);
    expect(run).toMatchObject({ state: 'waiting-owner', waitReason: 'step-lost', steps: 2 });
    expect(run.runId).not.toBeNull();
    expect(await stepsOf(slug)).toHaveLength(2);
  });

  it('steps once the last child was lost', async () => {
    const { slug } = await seedTrackerProject();
    await seedWorkItems(slug, [9]);
    const { runner, stepId, children } = await runningStep(slug);
    expect((await children({ role: 'dev', items: [9] })).status).toBe(201);
    expect((await finish(runner, stepId, 'children')).status).toBe(200);
    const child = await claim(await runnerOf(slug));
    await loseJob(child.job.id);
    expect(await stepsOf(slug), 'a lost job sends no finish').toHaveLength(1);
    expect(await sweep()).toBe(1);
    expect(await stepsOf(slug)).toHaveLength(2);
  });

  it('heals a stalled run whose wake never happened, and yields one step when racing a Continue', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    vi.spyOn(OrchestrationRepo.prototype, 'wake').mockRejectedValueOnce(new Error('D1 is down'));
    expect((await finish(runner, stepId, 'children')).status).toBe(200);
    expect(await stepsOf(slug), 'the finish’s wake failed').toHaveLength(1);
    vi.restoreAllMocks();

    const [swept, continued] = await Promise.all([sweep(), continueRun(slug)]);
    expect(continued.status).toBe(200);
    expect(swept).toBeLessThanOrEqual(1);
    expect(await stepsOf(slug)).toHaveLength(2);
  });

  it('wakes at most SWEEP_WAKE_MAX runs a tick and skips paused ones', async () => {
    const slugs: string[] = [];
    for (let index = 0; index < SWEEP_WAKE_MAX + 1; index += 1) {
      const { slug } = await seedTrackerProject();
      const { runner, stepId } = await runningStep(slug);
      vi.spyOn(OrchestrationRepo.prototype, 'wake').mockRejectedValueOnce(new Error('lost wake'));
      expect((await finish(runner, stepId, 'children')).status).toBe(200);
      vi.restoreAllMocks();
      await cancelJobsInFlight();
      slugs.push(slug);
    }
    const paused = slugs[0] ?? '';
    await env.DB.prepare(`UPDATE team_state SET paused_at = ?2, paused_by = 'owner' WHERE project_slug = ?1`)
      .bind(paused, new Date().toISOString())
      .run();
    expect(await sweep()).toBe(SWEEP_WAKE_MAX);
    expect(await stepsOf(paused)).toHaveLength(1);
    for (const slug of slugs.slice(1)) {
      expect(await stepsOf(slug)).toHaveLength(2);
    }
  });
});

describe('the Needs-you row', () => {
  it('carries the wait of an unpaused run for the owner, and nothing while running or paused', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    expect((await needsYouOf(slug))?.orchestrationWait).toBeUndefined();
    expect((await finish(runner, stepId, 'owner')).status).toBe(200);
    const run = await orchestrationOf(slug);
    expect((await needsYouOf(slug))?.orchestrationWait).toEqual({
      runId: run.runId,
      steps: 1,
      reason: 'owner',
      since: expect.any(String),
    });
    expect((await send('POST', `${P}/${slug}/team/pause`, {})).status).toBe(201);
    expect((await needsYouOf(slug))?.orchestrationWait).toBeUndefined();
  });

  // #1131: Continue is the owner's; a member who cannot manage the project is not shown a wait they cannot end.
  it('is absent for a viewer without canManage, while the owner sees it', async () => {
    const { slug } = await seedTrackerProject();
    await finishedStep(slug, 'owner');
    expect((await needsYouOf(slug))?.orchestrationWait?.reason).toBe('owner');
    const member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    const response = await sendAsSession(member, 'GET', '/api/v1/needs-you');
    expect(response.status).toBe(200);
    const row = ((await response.json()) as NeedsYouDto).projects.find((project) => project.slug === slug);
    expect(row).toMatchObject({ canManage: false });
    expect(row?.orchestrationWait).toBeUndefined();
  });
});

describe('POST …/jobs/:id/children from an orchestrator job of another kind', () => {
  it('refuses a slot job with 403 child-parent-kind, writing nothing', async () => {
    const { slug } = await seedTrackerProject();
    const slot = await seedClaimedJob(slug, 'slot-dev');
    const refused = await sendAsJob(
      slot.runner,
      slot.jobToken,
      'POST',
      `${P}/${slug}/jobs/${slot.jobId}/children`,
      {
        role: 'dev',
        items: [1],
      },
    );
    expect(refused.status).toBe(403);
    expect(await slugOf(refused)).toBe('child-parent-kind');
    const { results } = await env.DB.prepare(`SELECT id FROM jobs WHERE project_slug = ?1 AND kind = 'task'`)
      .bind(slug)
      .all();
    expect(results).toHaveLength(0);
  });

  it('still lets a run’s step mint children', async () => {
    const { slug } = await seedTrackerProject();
    await seedWorkItems(slug, [2]);
    await startRun(slug);
    const { children } = await claimStep(slug, await runnerOf(slug));
    expect((await children({ role: 'dev', items: [2] })).status).toBe(201);
  });
});

describe('the graceful stop (#1035)', () => {
  const stopGracefully = (slug: string): Promise<Response> =>
    send('POST', `${P}/${slug}/orchestration/stop`, { mode: 'graceful' });

  it('lets the running step finish, takes no further step, then ends the run', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    const stopping = await stopGracefully(slug);
    expect(stopping.status).toBe(200);
    expect(await stopping.json()).toMatchObject({ state: 'stopping', liveStepId: stepId, waitReason: null });
    expect(await auditCount('orchestration.stopping', slug)).toBe(1);

    expect((await finish(runner, stepId, 'children')).status).toBe(200);
    expect(await stepsOf(slug)).toHaveLength(1);
    expect((await orchestrationOf(slug)).state).toBe('idle');
    const ended = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE kind = 'orchestration.stopped' AND target = ?1 ORDER BY id DESC LIMIT 1`,
    )
      .bind(slug)
      .first<{ details: string }>();
    expect(JSON.parse(ended?.details ?? '{}')).toMatchObject({ reason: 'graceful' });
  });

  it('cancels queued children at once, keeps running ones, and refuses new children (409 orchestration-stopping)', async () => {
    const { slug } = await seedTrackerProject();
    await seedWorkItems(slug, [1, 2, 3]);
    const { stepId, children } = await runningStep(slug);
    const created = (await (await children({ role: 'dev', items: [1, 2] })).json()) as {
      jobs: { id: string }[];
    };
    expect((await stopGracefully(slug)).status).toBe(200);
    const states = await env.DB.prepare(`SELECT state FROM jobs WHERE id IN (?1, ?2)`)
      .bind(created.jobs[0]?.id ?? '', created.jobs[1]?.id ?? '')
      .all<{ state: string }>();
    expect(states.results.map((row) => row.state)).toEqual(['cancelled', 'cancelled']);
    expect(
      (await env.DB.prepare(`SELECT state FROM jobs WHERE id = ?1`).bind(stepId).first())?.['state'],
    ).toBe('claimed');
    const refused = await children({ role: 'dev', items: [3] });
    expect(refused.status).toBe(409);
    expect(await slugOf(refused)).toBe('orchestration-stopping');
  });

  it('ends a run with nothing live at once, and a second press changes nothing', async () => {
    const { slug } = await seedTrackerProject();
    await finishedStep(slug, 'owner');
    const stopped = await stopGracefully(slug);
    expect(stopped.status).toBe(200);
    expect((await stopped.json()) as unknown).toMatchObject({ state: 'idle' });
    const again = await stopGracefully(slug);
    expect(again.status).toBe(409);
    expect(await slugOf(again)).toBe('orchestration-idle');
  });

  it('is answered twice as one stop while the step still runs', async () => {
    const { slug } = await seedTrackerProject();
    await runningStep(slug);
    expect((await stopGracefully(slug)).status).toBe(200);
    expect((await stopGracefully(slug)).status).toBe(200);
    expect(await auditCount('orchestration.stopping', slug)).toBe(1);
  });

  it('gives way to a hard Stop, which cancels the running step and clears the stop', async () => {
    const { slug } = await seedTrackerProject();
    const { stepId } = await runningStep(slug);
    expect((await stopGracefully(slug)).status).toBe(200);
    expect((await send('POST', `${P}/${slug}/orchestration/stop`, {})).status).toBe(200);
    expect(
      (await env.DB.prepare(`SELECT state FROM jobs WHERE id = ?1`).bind(stepId).first())?.['state'],
    ).toBe('cancelled');
    const row = await env.DB.prepare(`SELECT orchestrate_stopping_at FROM team_state WHERE project_slug = ?1`)
      .bind(slug)
      .first<{ orchestrate_stopping_at: string | null }>();
    expect(row?.orchestrate_stopping_at).toBeNull();
  });

  // #1131: `null` is not "no mode", and a body that is not JSON is never read as the empty body of the hard cancel.
  it.each<[string, unknown]>([
    ['an unknown mode', { mode: 'later' }],
    ['a null mode', { mode: null }],
    ['a body that is not JSON', '{"mode": "graceful"'],
  ])('refuses %s with 422 and keeps the run', async (_, body) => {
    const { slug } = await seedTrackerProject();
    await runningStep(slug);
    const refused = await send('POST', `${P}/${slug}/orchestration/stop`, body);
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('orchestration-invalid');
    expect((await orchestrationOf(slug)).state).toBe('running');
  });

  it('is never shown as a Needs-you wait, and the sweep ends a stopping run whose wake was lost', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    expect((await stopGracefully(slug)).status).toBe(200);
    vi.spyOn(OrchestrationRepo.prototype, 'end').mockRejectedValueOnce(new Error('D1 is down'));
    expect((await finish(runner, stepId, 'owner')).status).toBe(200);
    vi.restoreAllMocks();
    expect((await needsYouOf(slug))?.orchestrationWait).toBeUndefined();
    await sweep();
    expect((await orchestrationOf(slug)).state).toBe('idle');
  });
});
