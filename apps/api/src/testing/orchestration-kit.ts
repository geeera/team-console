import { env } from 'cloudflare:test';
import {
  JOB_MAX_ATTEMPTS,
  OWNER_ACCOUNT_ID,
  isOrchestrationDto,
  type ClaimResponse,
  type OrchestrationDto,
} from '@shared/contracts';
import { JobsRepo } from '@worker/db';
import { enrolRunner, sendAsJob, sendAsRunner, type TestRunner } from './runner-kit';
import { send } from './tracker-kit';

// Driving a console run (#1039, #1035) through the whole app on local D1: Start, a runner's claim and finish, and the
// lease lapse that makes a job `lost`. Shared by the orchestration specs and the answer and resume specs.

const P = '/api/v1/projects';

/** A runner of the owner's account serving `slug` alone, holding up to four jobs at once. */
export const runnerOf = (slug: string): Promise<TestRunner> =>
  enrolRunner(OWNER_ACCOUNT_ID, {
    allowedProjects: [slug],
    enrol: { capabilities: { local: true, maxConcurrency: 4 } },
  });

export async function claim(runner: TestRunner): Promise<ClaimResponse> {
  const response = await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {});
  if (response.status !== 200) {
    throw new Error(`claiming answered ${String(response.status)}`);
  }
  return (await response.json()) as ClaimResponse;
}

/** A finish as the runner sends it; `next` becomes `metrics.next`, none when absent. */
export async function finish(runner: TestRunner, jobId: string, next?: string): Promise<Response> {
  return sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${jobId}/finish`, {
    result: 'finished',
    summary: 'done',
    metrics: next === undefined ? {} : { next },
  });
}

export const startRun = (slug: string): Promise<Response> =>
  send('POST', `${P}/${slug}/orchestration/start`, {});

export async function orchestrationOf(slug: string): Promise<OrchestrationDto> {
  const response = await send('GET', `${P}/${slug}/orchestration`);
  const body: unknown = await response.json();
  if (response.status !== 200 || !isOrchestrationDto(body)) {
    throw new Error(`reading the run answered ${String(response.status)}`);
  }
  return body;
}

/** Claims the run's queued step with `runner`; the step's token as the runner hands it to the job. */
export async function claimStep(slug: string, runner: TestRunner) {
  const claimed = await claim(runner);
  if (claimed.job.kind !== 'orchestrate') {
    throw new Error(`claimed a ${claimed.job.kind} job, not the step`);
  }
  const children = (body: unknown) =>
    sendAsJob(runner, claimed.jobToken, 'POST', `${P}/${slug}/jobs/${claimed.job.id}/children`, body);
  return { stepId: claimed.job.id, children };
}

/** A started run whose first step a runner claimed. */
export async function runningStep(slug: string) {
  const started = await startRun(slug);
  if (started.status !== 201) {
    throw new Error(`starting a run answered ${String(started.status)}`);
  }
  const runner = await runnerOf(slug);
  return { runner, ...(await claimStep(slug, runner)) };
}

/** A run whose first step finished with `next` (none when absent) and that took no step since. */
export async function finishedStep(slug: string, next?: string) {
  const step = await runningStep(slug);
  const finished = await finish(step.runner, step.stepId, next);
  if (finished.status !== 200) {
    throw new Error(`finishing the step answered ${String(finished.status)}`);
  }
  return step;
}

/** The claimed job `jobId` is lost for good: its last attempt's lease lapsed and the sweep judged it (#467). */
export async function loseJob(jobId: string, now = new Date()): Promise<void> {
  await env.DB.prepare(`UPDATE jobs SET attempt = ?2, lease_until = ?3 WHERE id = ?1`)
    .bind(jobId, JOB_MAX_ATTEMPTS, new Date(now.getTime() - 60_000).toISOString())
    .run();
  await new JobsRepo(env.DB).requeueLapsed(now.toISOString());
}

/** The project's `orchestrate` steps, oldest first. */
export async function stepsOf(slug: string): Promise<{ id: string; state: string; payload: string }[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, state, payload FROM jobs WHERE project_slug = ?1 AND kind = 'orchestrate' ORDER BY id`,
  )
    .bind(slug)
    .all<{ id: string; state: string; payload: string }>();
  return results;
}

/** The `cause` each wake recorded on the steps it enqueued (`job.dispatched` audit rows by the system). */
export async function wakeCausesOf(slug: string): Promise<string[]> {
  const steps = await stepsOf(slug);
  const causes: string[] = [];
  for (const step of steps) {
    const row = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE kind = 'job.dispatched' AND target = ?1 AND actor_kind = 'system'`,
    )
      .bind(step.id)
      .first<{ details: string }>();
    if (row !== null) {
      causes.push(String((JSON.parse(row.details) as { cause?: unknown }).cause));
    }
  }
  return causes;
}
