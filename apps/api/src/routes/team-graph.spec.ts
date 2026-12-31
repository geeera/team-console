import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, isTeamGraphDto, type TeamGraphDto } from '@shared/contracts';
import type { GraphPullRequestRecord, VerdictInForceRecord } from '@worker/db';
import teamGraphFixture from '../../fixtures/team-graph.json';
import { claim, loseJob, runnerOf, runningStep } from '../testing/orchestration-kit';
import { cancelJobsInFlight, sendAsRunner } from '../testing/runner-kit';
import { seedMembership, seedSessionUser, sendAsSession } from '../testing/session-kit';
import {
  jobActor,
  seedGitHubProject,
  seedItem,
  seedPullRequest,
  seedTrackerProject,
  seedWorkItems,
  send,
  slugOf,
} from '../testing/tracker-kit';
import { seedReviewWorld, signedSubmission, submitVerdict } from '../testing/verdict-kit';
import { TEAM_GRAPH_QUERY_BUDGET, teamGraphOf, type TeamGraphInputs } from './team-graph';

// #1153 (#781 S1): the team graph's read model, `GET …/team/graph`, through the whole app on local D1.

const P = '/api/v1/projects';
const FIXED_AT = '2026-12-03T10:00:00.000Z';

async function graphOf(slug: string, query = ''): Promise<TeamGraphDto> {
  const response = await send('GET', `${P}/${slug}/team/graph${query}`);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const body: unknown = await response.json();
  expect(isTeamGraphDto(body)).toBe(true);
  return body as TeamGraphDto;
}

const utcMidnight = (now = new Date()): string => `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;

async function setPullRequest(slug: string, number: number, set: string, value: string): Promise<void> {
  await env.DB.prepare(`UPDATE pull_requests SET ${set} = ?3 WHERE project_slug = ?1 AND number = ?2`)
    .bind(slug, number, value)
    .run();
}

/** The fixture's world: a run with its step running, four dev tasks queued, an open question, an approved item. */
async function fixtureWorld(): Promise<{ slug: string; graph: TeamGraphDto }> {
  const project = await seedTrackerProject(500);
  await seedWorkItems(project.slug, [412, 418, 420, 421]);
  const step = await runningStep(project.slug);
  expect((await step.children({ role: 'dev', items: [412, 418, 420, 421] })).status).toBe(201);
  // As the step does once each child exists, so only the one item below stays approved.
  await env.DB.prepare(`UPDATE items SET status = 'in-progress' WHERE project_slug = ?1 AND number < 500`)
    .bind(project.slug)
    .run();
  await seedItem(project, { kind: 'question', title: 'Which plan?' });
  const approved = await seedItem(project, { kind: 'feature', title: 'Ready to build' });
  await env.DB.prepare(
    `UPDATE items SET status = 'approved', approved_at = ?3 WHERE project_slug = ?1 AND number = ?2`,
  )
    .bind(project.slug, Number(approved.key.split('-')[1]), new Date().toISOString())
    .run();
  await seedPullRequest(project.slug, 31);
  await setPullRequest(project.slug, 31, 'ci_state', 'failure');
  await seedPullRequest(project.slug, 32, { state: 'merged' });
  await setPullRequest(project.slug, 32, 'updated_at', new Date().toISOString());
  return { slug: project.slug, graph: await graphOf(project.slug) };
}

beforeEach(async () => {
  await cancelJobsInFlight();
});

describe('GET …/team/graph', () => {
  it('reads an empty project as idle today, every role and gate present', async () => {
    const { slug } = await seedTrackerProject();
    const graph = await graphOf(slug);
    expect(graph.window).toBe('today');
    expect(graph.windowStart).toBe(utcMidnight());
    expect(
      Object.values(graph.roles).every((role) => role.queued + role.running + role.failed + role.lost === 0),
    ).toBe(true);
    expect(graph.gates.security).toEqual({ queued: 0, running: 0, lastVerdict: null, lastAt: null });
    expect(graph.queue).toEqual({ approved: 0 });
    expect(graph.merge).toEqual({ open: 0, passed: 0, waitingVerdicts: 0, blockedCi: 0, merged: 0 });
    expect(graph.owner).toEqual({ openQuestions: 0 });
    expect(graph.runnerAvailability).toBe('none');
  });

  it('answers null for the queue and questions of a project still on GitHub Issues, whose items D1 lacks', async () => {
    const slug = await seedGitHubProject();
    const graph = await graphOf(slug);
    expect(graph.queue.approved).toBeNull();
    expect(graph.owner.openQuestions).toBeNull();
  });

  it('matches the contract fixture for a run in progress', async () => {
    const { graph } = await fixtureWorld();
    const actual = { ...graph, generatedAt: FIXED_AT, windowStart: FIXED_AT };
    if (JSON.stringify(actual) !== JSON.stringify(teamGraphFixture.response.body)) {
      console.log(`team-graph.json actual:\n${JSON.stringify(actual, null, 2)}`);
    }
    expect(teamGraphFixture.request).toEqual({
      method: 'GET',
      path: '/api/v1/projects/tc/team/graph?tz=UTC',
    });
    expect(isTeamGraphDto(teamGraphFixture.response.body)).toBe(true);
    expect(actual).toEqual(teamGraphFixture.response.body);
  });

  it('does not count a step the runner refused to run as a failure, and still counts a real one (#1734)', async () => {
    const { slug } = await seedTrackerProject();
    const step = await runningStep(slug);
    const fail = async (stepId: string, reason: string): Promise<void> => {
      const finished = await sendAsRunner(step.runner, 'POST', `/api/v1/runner/jobs/${stepId}/finish`, {
        result: 'failed',
        summary: 'ended',
        metrics: { reason },
      });
      expect(finished.status, await finished.text()).toBe(200);
    };
    await fail(step.stepId, 'exit');
    expect((await graphOf(slug)).roles.orchestrator).toMatchObject({ queued: 1, failed: 1 });
    const next = await claim(step.runner);
    await fail(next.job.id, 'kind-not-run');
    expect((await graphOf(slug)).roles.orchestrator).toMatchObject({ queued: 0, running: 0, failed: 1 });
  });

  it('counts a failure that names the refusal but did run, as the finish does (#1734)', async () => {
    const { slug } = await seedTrackerProject();
    const step = await runningStep(slug);
    const finished = await sendAsRunner(step.runner, 'POST', `/api/v1/runner/jobs/${step.stepId}/finish`, {
      result: 'failed',
      summary: 'ended',
      metrics: { reason: 'kind-not-run', num_turns: 3 },
    });
    expect(finished.status, await finished.text()).toBe(200);
    expect((await graphOf(slug)).roles.orchestrator).toMatchObject({ failed: 1 });
  });

  it('counts a run from its start: live jobs, running first, and a lost one', async () => {
    const { slug } = await seedTrackerProject();
    await seedWorkItems(slug, [7, 8, 9, 10]);
    const step = await runningStep(slug);
    expect((await step.children({ role: 'dev', items: [7, 8, 9, 10] })).status).toBe(201);
    const runStart = (await graphOf(slug)).windowStart;
    const task = await claim(await runnerOf(slug));
    expect(task.job.kind).toBe('task');

    const graph = await graphOf(slug);
    expect(graph.window).toBe('run');
    expect(graph.windowStart).toBe(runStart);
    expect(Date.parse(graph.windowStart)).toBeLessThanOrEqual(Date.parse(graph.generatedAt));
    expect(graph.roles.orchestrator).toMatchObject({ queued: 0, running: 1, failed: 0, lost: 0, items: [] });
    expect(graph.roles.dev.queued).toBe(3);
    expect(graph.roles.dev.running).toBe(1);
    expect(graph.roles.dev.items).toHaveLength(3);
    expect(graph.roles.dev.items[0]).toBe(task.job.items[0]);

    await loseJob(task.job.id);
    expect((await graphOf(slug)).roles.dev).toMatchObject({ running: 0, lost: 1 });
  });

  it('switches the window from the run to today once the run ends, keeping what ended today', async () => {
    const { slug } = await seedTrackerProject();
    const step = await runningStep(slug);
    expect((await graphOf(slug)).window).toBe('run');
    await loseJob(step.stepId);
    expect((await send('POST', `${P}/${slug}/orchestration/stop`, {})).status).toBe(200);
    const graph = await graphOf(slug, '?tz=Europe/Kyiv');
    expect(graph.window).toBe('today');
    expect(Date.parse(graph.windowStart)).toBeLessThanOrEqual(Date.parse(graph.generatedAt));
    expect(Date.parse(graph.generatedAt) - Date.parse(graph.windowStart)).toBeLessThan(86_400_000);
    expect(graph.roles.orchestrator).toMatchObject({ running: 0, lost: 1 });
  });

  it('reads the gate from verdict rows: the enum and its instant, never the text or the signer', async () => {
    const world = await seedReviewWorld({ role: 'reviewer' });
    const body = 'Reviewer notes that must never leave the PR page';
    const submitted = await submitVerdict(world, await signedSubmission(world, { body }));
    expect(submitted.status).toBe(201);
    const graph = await graphOf(world.project.slug);
    expect(graph.gates.reviewer).toMatchObject({ running: 1, lastVerdict: 'APPROVED' });
    expect(graph.gates.reviewer.lastAt).not.toBeNull();
    expect(graph.gates.qa.lastVerdict).toBeNull();
    // QA has not approved the head yet, so the pull request waits for verdicts.
    expect(graph.merge).toMatchObject({ open: 1, waitingVerdicts: 1, passed: 0 });
    const text = JSON.stringify(graph);
    expect(text).not.toContain(body);
    expect(text).not.toContain(world.reviewer.id);
  });

  it('refuses a tz that is not an IANA zone before reading anything', async () => {
    const { slug } = await seedTrackerProject();
    for (const tz of ['Mars/Olympus', '../etc', 'Europe/Kyiv;drop', 'x'.repeat(65)]) {
      const response = await send('GET', `${P}/${slug}/team/graph?tz=${encodeURIComponent(tz)}`);
      expect(response.status).toBe(400);
      expect(await slugOf(response)).toBe('query-invalid');
    }
    expect((await graphOf(slug, '?tz=America/New_York')).window).toBe('today');
  });

  it('is the account’s: a member reads the same body, a job of the project gets 403 owner-only', async () => {
    const { slug } = await seedTrackerProject();
    await runningStep(slug);
    const member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    const asMember = await sendAsSession(member, 'GET', `${P}/${slug}/team/graph`);
    expect(asMember.status).toBe(200);
    const memberBody = (await asMember.json()) as TeamGraphDto;
    const ownerBody = await graphOf(slug);
    expect({ ...memberBody, generatedAt: '' }).toEqual({ ...ownerBody, generatedAt: '' });
    for (const role of ['orchestrator', 'pm', 'dev', 'qa']) {
      const asJob = await send('GET', `${P}/${slug}/team/graph`, undefined, { job: jobActor(role) });
      expect(asJob.status).toBe(403);
      expect(await slugOf(asJob)).toBe('owner-only');
    }
  });

  it('answers another account’s project exactly as a missing one, and never lets a runner reach it', async () => {
    const { slug } = await seedTrackerProject();
    const stranger = await seedSessionUser('owner');
    const foreign = await sendAsSession(stranger, 'GET', `${P}/${slug}/team/graph`);
    const missing = await sendAsSession(stranger, 'GET', `${P}/no-such-project/team/graph`);
    expect(foreign.status).toBe(404);
    expect(await slugOf(foreign)).toBe('project-not-found');
    expect(missing.status).toBe(404);
    expect(await slugOf(missing)).toBe('project-not-found');
    const runner = await runnerOf(slug);
    expect([401, 403, 404]).toContain((await sendAsRunner(runner, 'GET', `${P}/${slug}/team/graph`)).status);
  });

  it(`stays within ${String(TEAM_GRAPH_QUERY_BUDGET)} D1 queries, none built from a value`, async () => {
    const { slug } = await fixtureWorld();
    const prepare = vi.spyOn(env.DB, 'prepare');
    try {
      await graphOf(slug, '?tz=Europe/Kyiv');
      const graphQueries = prepare.mock.calls
        .map(([sql]) => sql)
        .filter((sql) =>
          /orchestrate_run_id, orchestrate_steps|WITH scoped AS|FROM pull_requests p\b|AS level|LEFT JOIN asks|status = 'approved'/.test(
            sql,
          ),
        );
      expect(graphQueries).toHaveLength(TEAM_GRAPH_QUERY_BUDGET);
      expect(graphQueries.join('\n')).not.toContain(slug);
      expect(graphQueries.join('\n')).not.toContain('Europe/Kyiv');
    } finally {
      prepare.mockRestore();
    }
  });
});

const verdict = (overrides: Partial<VerdictInForceRecord>): VerdictInForceRecord => ({
  role: 'qa',
  verdict: 'approved',
  current: true,
  createdAt: '2026-12-03T09:00:00.000Z',
  ...overrides,
});

const pull = (overrides: Partial<GraphPullRequestRecord>): GraphPullRequestRecord => ({
  state: 'open',
  ciState: 'success',
  verdicts: [],
  ...overrides,
});

function inputs(overrides: Partial<TeamGraphInputs>): TeamGraphInputs {
  return {
    now: new Date(FIXED_AT),
    window: 'today',
    windowStart: '2026-12-03T00:00:00.000Z',
    tally: [],
    pulls: [],
    runnerAvailability: 'ready',
    approved: 0,
    openQuestions: 0,
    ...overrides,
  };
}

describe('teamGraphOf', () => {
  const approvedBoth = [verdict({ role: 'qa' }), verdict({ role: 'reviewer' })];

  it('sorts open pull requests into passed, waiting for verdicts, blocked by CI and waiting for CI', () => {
    const graph = teamGraphOf(
      inputs({
        pulls: [
          pull({ verdicts: approvedBoth }),
          pull({ verdicts: [...approvedBoth, verdict({ role: 'security' })] }),
          pull({ ciState: 'pending', verdicts: approvedBoth }),
          pull({ verdicts: [verdict({ role: 'qa' })] }),
          pull({ verdicts: [verdict({ role: 'qa' }), verdict({ role: 'reviewer', current: false })] }),
          pull({ verdicts: [...approvedBoth, verdict({ role: 'security', verdict: 'changes-requested' })] }),
          pull({ ciState: 'failure', verdicts: approvedBoth }),
          pull({ state: 'merged', verdicts: approvedBoth }),
          pull({ state: 'closed' }),
        ],
      }),
    );
    expect(graph.merge).toEqual({ open: 7, passed: 2, waitingVerdicts: 3, blockedCi: 1, merged: 1 });
    expect(isTeamGraphDto(graph)).toBe(true);
  });

  it('takes each gate’s newest verdict across pull requests, in the gate’s words', () => {
    const graph = teamGraphOf(
      inputs({
        pulls: [
          pull({ verdicts: [verdict({ role: 'qa', createdAt: '2026-12-03T08:00:00.000Z' })] }),
          pull({
            state: 'merged',
            verdicts: [
              verdict({ role: 'qa', verdict: 'changes-requested', createdAt: '2026-12-03T09:30:00.000Z' }),
            ],
          }),
        ],
      }),
    );
    expect(graph.gates.qa).toEqual({
      queued: 0,
      running: 0,
      lastVerdict: 'CHANGES REQUESTED',
      lastAt: '2026-12-03T09:30:00.000Z',
    });
    expect(graph.gates.reviewer.lastVerdict).toBeNull();
  });

  it('fills every role, drops a role the team does not know, caps the items and mirrors review counts on gates', () => {
    const graph = teamGraphOf(
      inputs({
        tally: [
          { role: 'dev', queued: 5, running: 1, failed: 1, lost: 0, items: [1, 2, 3, 4] },
          { role: 'security', queued: 1, running: 0, failed: 0, lost: 0, items: [] },
          { role: 'intruder', queued: 9, running: 9, failed: 0, lost: 0, items: [] },
        ],
      }),
    );
    expect(graph.roles.dev).toEqual({ queued: 5, running: 1, failed: 1, lost: 0, items: [1, 2, 3] });
    expect(graph.roles.architect).toEqual({ queued: 0, running: 0, failed: 0, lost: 0, items: [] });
    expect(graph.gates.security).toMatchObject({ queued: 1, running: 0 });
    expect(Object.keys(graph.roles)).not.toContain('intruder');
  });
});
