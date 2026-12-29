import { env } from 'cloudflare:test';
import {
  ACCOUNT_NOTICE_RETENTION_DAYS,
  OWNER_ACCOUNT_ID,
  TEAM_CONFIG_SCHEMA,
  jobProjectDoorPathOf,
  type AccountResumeDto,
  type AccountStopDetailsDto,
  type AccountStopDto,
  type AccountStopStatusDto,
  type TeamConfigDto,
  type ClaimResponse,
} from '@shared/contracts';
import { newUlid } from '@worker/core';
import { AccountStopsRepo, AttachmentsRepo, JobsRepo } from '@worker/db';
import { resumeAccounts, stopAccount } from '../testing/account-stop-kit';
import { accessEnv, uniqueTeamDomain } from '../testing/access-kit';
import {
  actionsToken,
  createTestIssuer,
  dispatchedRunOf,
  exchangeBodyOf,
  postExchange,
  runClaimsOf,
  seedActionsJob,
  seedActionsProject,
} from '../testing/actions-oidc-kit';
import { pngOf, resetFileCounters, uploadFile } from '../testing/attachment-kit';
import { createBody, seedChatTurn, sendOwnerMessage } from '../testing/chat-action-kit';
import { seedDesignRevision } from '../testing/design-revision-kit';
import {
  claim,
  finish,
  finishedStep,
  runnerOf,
  runningStep,
  startRun,
  stepsOf,
  wakeCausesOf,
} from '../testing/orchestration-kit';
import {
  cancelJobsInFlight,
  commitDuringAuthentication,
  enqueueJob,
  enrolRunner,
  inOneRateWindow,
  narrowRunner,
  revokeRunner,
  seedClaimedJob,
  sendAsJob,
  sendAsRunner,
  withRateBucketAt,
  type TestRunner,
} from '../testing/runner-kit';
import {
  seedAccountProject,
  seedMembership,
  seedSession,
  seedSessionUser,
  seedUser,
  sendAsSession,
  type SessionUser,
} from '../testing/session-kit';
import {
  countRows,
  seedItem,
  seedPullRequest,
  seedTrackerProject,
  seedWorkItems,
  send,
  sendAsService,
  slugOf,
  type SeededProject,
} from '../testing/tracker-kit';
import { seedReviewWorld, signedSubmission, submitVerdict } from '../testing/verdict-kit';
import { ACCOUNT_STOPS_PER_WINDOW } from './account-stop';

// #1559, docs/security/1559-stop-everything.md: who may stop an account, and that a stopped job writes nothing more.

const P = '/api/v1/projects';
const pathOf = (accountId: string): string => `/api/v1/accounts/${accountId}/stop`;

const press = (user: SessionUser, accountId = user.account.id): Promise<Response> =>
  sendAsSession(user, 'POST', pathOf(accountId), {});

const resumePathOf = (accountId: string): string => `/api/v1/accounts/${accountId}/resume`;
const lift = (user: SessionUser, stopId: unknown, accountId = user.account.id): Promise<Response> =>
  sendAsSession(user, 'POST', resumePathOf(accountId), { stopId });

/** The stop of the owner's own account, through the route; its id. */
async function stopOwnAccount(): Promise<string> {
  const response = await send('POST', pathOf(OWNER_ACCOUNT_ID), {});
  expect(response.status).toBe(201);
  return ((await response.json()) as AccountStopDto).id;
}

async function resumeOwnAccount(stopId: string): Promise<void> {
  expect((await send('POST', resumePathOf(OWNER_ACCOUNT_ID), { stopId })).status).toBe(200);
}

const openStops = async (accountId: string): Promise<number> =>
  (await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM account_stops WHERE account_id = ?1 AND resumed_at IS NULL`,
  )
    .bind(accountId)
    .first<number>('n')) ?? 0;

beforeEach(async () => {
  await cancelJobsInFlight();
  // The cases share the owner's account and so its presses per minute; the limits have their own cases.
  await env.DB.prepare(`DELETE FROM rate_limits WHERE key LIKE 'account-%'`).run();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await resumeAccounts();
});

describe('the owners’ notice of a stop and a resume', () => {
  const noticesOf = async (accountId: string) =>
    (
      await env.DB.prepare(
        `SELECT kind, dedupe_key, payload, created_at FROM account_notices WHERE account_id = ?1 ORDER BY rowid`,
      )
        .bind(accountId)
        .all<{ kind: string; dedupe_key: string; payload: string; created_at: string }>()
    ).results;

  it('is written once for each, however often either is pressed', async () => {
    const owner = await seedSessionUser('owner');
    const stop = (await (await press(owner)).json()) as AccountStopDto;
    expect((await press(owner)).status).toBe(200);
    const resumed = (await (await lift(owner, stop.id)).json()) as AccountResumeDto;
    expect((await lift(owner, stop.id)).status).toBe(409);
    expect(await noticesOf(owner.account.id)).toEqual([
      {
        kind: 'account.stop',
        dedupe_key: `stopped:${stop.id.toLowerCase()}`,
        payload: '{"trigger":"stopped"}',
        created_at: stop.stoppedAt,
      },
      {
        kind: 'account.stop',
        dedupe_key: `resumed:${stop.id.toLowerCase()}`,
        payload: '{"trigger":"resumed"}',
        created_at: resumed.resumedAt,
      },
    ]);
    const list = await sendAsSession(owner, 'GET', '/api/v1/notices');
    expect(await list.json()).toMatchObject({ unreadCount: 2 });
  });

  it('reaches the other owners of the account and no member of it', async () => {
    const owner = await seedSessionUser('owner');
    const joined = async (role: 'owner' | 'member'): Promise<SessionUser> => {
      const userId = await seedUser(role);
      await seedMembership(owner.account.id, userId, role);
      return { userId, cookie: await seedSession(userId), account: owner.account };
    };
    const second = await joined('owner');
    const member = await joined('member');
    await press(owner);
    expect(await (await sendAsSession(second, 'GET', '/api/v1/notices')).json()).toMatchObject({
      unreadCount: 1,
      notices: [{ kind: 'account.stop', payload: { trigger: 'stopped' } }],
    });
    expect((await sendAsSession(member, 'GET', '/api/v1/notices')).status).toBe(403);
  });

  it('never undoes the stop when it cannot be written, and a repeat writes it', async () => {
    const owner = await seedSessionUser('owner');
    await env.DB.prepare(
      `CREATE TRIGGER spec_no_notice BEFORE INSERT ON account_notices BEGIN SELECT RAISE(ABORT, 'spec'); END`,
    ).run();
    try {
      expect((await press(owner)).status).toBe(201);
    } finally {
      await env.DB.prepare('DROP TRIGGER spec_no_notice').run();
    }
    expect(await openStops(owner.account.id)).toBe(1);
    expect(await noticesOf(owner.account.id)).toEqual([]);
    expect((await press(owner)).status).toBe(200);
    expect(await noticesOf(owner.account.id)).toHaveLength(1);
  });

  it('of a resume is written by a repeated resume when the first could not, with the time of the resume', async () => {
    const owner = await seedSessionUser('owner');
    const stop = (await (await press(owner)).json()) as AccountStopDto;
    await env.DB.prepare(
      `CREATE TRIGGER spec_no_notice BEFORE INSERT ON account_notices BEGIN SELECT RAISE(ABORT, 'spec'); END`,
    ).run();
    let resumed: AccountResumeDto;
    try {
      resumed = (await (await lift(owner, stop.id)).json()) as AccountResumeDto;
    } finally {
      await env.DB.prepare('DROP TRIGGER spec_no_notice').run();
    }
    expect(await noticesOf(owner.account.id)).toHaveLength(1);
    expect((await lift(owner, stop.id)).status).toBe(409);
    expect((await noticesOf(owner.account.id))[1]).toMatchObject({
      dedupe_key: `resumed:${stop.id.toLowerCase()}`,
      created_at: resumed.resumedAt,
    });
  });

  it('of a resume older than the kept notices is not written again by a stale tab', async () => {
    const owner = await seedSessionUser('owner');
    const stop = (await (await press(owner)).json()) as AccountStopDto;
    const old = new Date(Date.now() - (ACCOUNT_NOTICE_RETENTION_DAYS + 1) * 86_400_000).toISOString();
    await env.DB.batch([
      env.DB.prepare(`UPDATE account_stops SET resumed_at = ?2, resumed_by = 'spec' WHERE id = ?1`).bind(
        stop.id,
        old,
      ),
      env.DB.prepare('DELETE FROM account_notices WHERE account_id = ?1').bind(owner.account.id),
    ]);
    expect((await lift(owner, stop.id)).status).toBe(409);
    expect(await noticesOf(owner.account.id)).toEqual([]);
  });
});

describe('POST /accounts/:id/stop', () => {
  it('stops the account for its owner, names the person in the audit, and answers a repeat with the same stop', async () => {
    const owner = await seedSessionUser('owner');
    const { slug } = await seedAccountProject(owner.account, { tracker: 'console' });
    const runner = await enrolRunner(owner.account.id, { allowedProjects: [slug], as: owner });
    const jobId = await enqueueJob(slug, {}, owner);
    expect((await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})).status).toBe(200);

    // Queued before the stop: held by it, not cancelled.
    await enqueueJob(slug, { kind: 'digest' }, owner);

    const response = await press(owner);
    expect(response.status).toBe(201);
    const body = (await response.json()) as AccountStopDto;
    expect(body).toEqual({ id: expect.any(String), stoppedAt: expect.any(String), cancelledJobs: 1 });
    const audit = await env.DB.prepare(
      `SELECT actor_kind, actor, details FROM audit_events WHERE account_id = ?1 AND kind = 'account.stopped'`,
    )
      .bind(owner.account.id)
      .all();
    expect(audit.results).toEqual([
      { actor_kind: 'user', actor: owner.userId, details: JSON.stringify({ stopId: body.id }) },
    ]);
    // The runner hears it on its next beat, and is handed nothing more.
    const beat = await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${jobId}/heartbeat`, {});
    expect({ status: beat.status, slug: await slugOf(beat) }).toEqual({ status: 409, slug: 'job-finished' });
    expect((await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})).status).toBe(204);

    const again = await press(owner);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ...body, cancelledJobs: 0 });
  });

  it('names the sign-in door when no person is linked to it', async () => {
    const response = await send('POST', pathOf(OWNER_ACCOUNT_ID), {});
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as AccountStopDto;
    expect(
      await env.DB.prepare(`SELECT stopped_by FROM account_stops WHERE id = ?1`).bind(id).first('stopped_by'),
    ).toBe('local-owner');
  });

  it('refuses a member of the account', async () => {
    const owner = await seedSessionUser('owner');
    const userId = await seedUser('member');
    await seedMembership(owner.account.id, userId, 'member');
    const response = await press({ userId, cookie: await seedSession(userId), account: owner.account });
    expect(response.status).toBe(403);
    expect(await slugOf(response)).toBe('account-owner-only');
    expect(await openStops(owner.account.id)).toBe(0);
  });

  it('hides another account from an owner, and is closed to the service, a job and a runner', async () => {
    const [owner, stranger] = [await seedSessionUser('owner'), await seedSessionUser('owner')];
    expect((await press(stranger, owner.account.id)).status).toBe(404);
    expect((await sendAsService('POST', pathOf(OWNER_ACCOUNT_ID), {})).status).toBe(404);
    const { slug } = await seedTrackerProject();
    const { runner, jobToken } = await seedClaimedJob(slug);
    const asJob = await sendAsJob(runner, jobToken, 'POST', pathOf(OWNER_ACCOUNT_ID), {});
    const asRunner = await sendAsRunner(runner, 'POST', pathOf(OWNER_ACCOUNT_ID), {});
    expect([401, 403, 404]).toContain(asJob.status);
    expect([401, 403, 404]).toContain(asRunner.status);
    expect(await openStops(owner.account.id)).toBe(0);
    expect(await openStops(OWNER_ACCOUNT_ID)).toBe(0);
  });

  it('refuses a cross-site request and a form', async () => {
    const owner = await seedSessionUser('owner');
    const send = (headers: Record<string, string>): Promise<Response> =>
      sendAsSession(owner, 'POST', pathOf(owner.account.id), {}, { headers });
    const crossSite = await send({ 'Sec-Fetch-Site': 'cross-site' });
    expect({ status: crossSite.status, slug: await slugOf(crossSite) }).toEqual({
      status: 403,
      slug: 'csrf',
    });
    expect((await send({ 'Content-Type': 'application/x-www-form-urlencoded' })).status).toBe(415);
    expect(await openStops(owner.account.id)).toBe(0);
  });

  it('limits the presses of an account', async () => {
    const owner = await seedSessionUser('owner');
    await inOneRateWindow(() =>
      withRateBucketAt(`account-stop:${owner.account.id}`, ACCOUNT_STOPS_PER_WINDOW, async () => {
        const response = await press(owner);
        expect(response.status).toBe(429);
        expect(response.headers.get('Retry-After')).not.toBeNull();
      }),
    );
  });

  it('answers an error, never a stop, when the database refuses', async () => {
    const owner = await seedSessionUser('owner');
    await env.DB.prepare(
      `CREATE TRIGGER spec_no_stop BEFORE INSERT ON account_stops BEGIN SELECT RAISE(ABORT, 'spec'); END`,
    ).run();
    try {
      expect((await press(owner)).status).toBe(500);
    } finally {
      await env.DB.prepare('DROP TRIGGER spec_no_stop').run();
    }
    expect(await openStops(owner.account.id)).toBe(0);
  });
});

describe('POST /accounts/:id/resume', () => {
  const stopOf = async (owner: SessionUser): Promise<string> =>
    ((await (await press(owner)).json()) as AccountStopDto).id;
  const answerOf = async (response: Response) => ({ status: response.status, slug: await slugOf(response) });

  it('lifts the stop its owner saw, once, and names the person in the audit', async () => {
    const owner = await seedSessionUser('owner');
    const stopId = await stopOf(owner);
    const response = await lift(owner, stopId);
    expect(response.status).toBe(200);
    expect((await response.json()) as AccountResumeDto).toEqual({
      id: stopId,
      stoppedAt: expect.any(String),
      resumedAt: expect.any(String),
    });
    expect(await openStops(owner.account.id)).toBe(0);
    expect(await answerOf(await lift(owner, stopId))).toEqual({ status: 409, slug: 'already-resumed' });
    const audit = await env.DB.prepare(
      `SELECT actor_kind, actor, details FROM audit_events WHERE account_id = ?1 AND kind = 'account.resumed'`,
    )
      .bind(owner.account.id)
      .all();
    expect(audit.results).toEqual([
      { actor_kind: 'user', actor: owner.userId, details: JSON.stringify({ stopId }) },
    ]);
  });

  it('never lifts a newer stop than the one the page showed', async () => {
    const owner = await seedSessionUser('owner');
    const old = await stopOf(owner);
    expect((await lift(owner, old)).status).toBe(200);
    await stopOf(owner);
    expect(await answerOf(await lift(owner, old))).toEqual({ status: 409, slug: 'stop-superseded' });
    expect(await openStops(owner.account.id)).toBe(1);
  });

  it('refuses a body without the stop, and a stop of another account', async () => {
    const [owner, stranger] = [await seedSessionUser('owner'), await seedSessionUser('owner')];
    const theirs = await stopOf(stranger);
    await stopOf(owner);
    expect(await answerOf(await lift(owner, undefined))).toEqual({
      status: 422,
      slug: 'account-resume-invalid',
    });
    expect(await answerOf(await lift(owner, theirs))).toEqual({ status: 404, slug: 'stop-not-found' });
    expect([await openStops(owner.account.id), await openStops(stranger.account.id)]).toEqual([1, 1]);
  });

  it('is the owner’s alone: closed to a member, another account, the service, a job and a runner', async () => {
    const [owner, stranger] = [await seedSessionUser('owner'), await seedSessionUser('owner')];
    const stopId = await stopOf(owner);
    const userId = await seedUser('member');
    await seedMembership(owner.account.id, userId, 'member');
    const member = { userId, cookie: await seedSession(userId), account: owner.account };
    expect(await answerOf(await lift(member, stopId))).toEqual({ status: 403, slug: 'account-owner-only' });
    expect(await answerOf(await lift(stranger, stopId, owner.account.id))).toEqual({
      status: 404,
      slug: 'account-not-found',
    });
    const crossSite = await sendAsSession(
      owner,
      'POST',
      resumePathOf(owner.account.id),
      { stopId },
      {
        headers: { 'Sec-Fetch-Site': 'cross-site' },
      },
    );
    expect(await answerOf(crossSite)).toEqual({ status: 403, slug: 'csrf' });
    expect(await openStops(owner.account.id)).toBe(1);

    const { slug } = await seedTrackerProject();
    const { runner, jobToken } = await seedClaimedJob(slug);
    const own = await stopOwnAccount();
    const body = { stopId: own };
    const path = resumePathOf(OWNER_ACCOUNT_ID);
    expect((await sendAsService('POST', path, body)).status).toBe(404);
    expect([401, 403, 404]).toContain((await sendAsJob(runner, jobToken, 'POST', path, body)).status);
    expect([401, 403, 404]).toContain((await sendAsRunner(runner, 'POST', path, body)).status);
    expect(await openStops(OWNER_ACCOUNT_ID)).toBe(1);
  });

  it('limits the presses of an account, apart from the stop’s', async () => {
    const owner = await seedSessionUser('owner');
    const stopId = await stopOf(owner);
    await inOneRateWindow(() =>
      withRateBucketAt(`account-resume:${owner.account.id}`, ACCOUNT_STOPS_PER_WINDOW, async () => {
        expect((await lift(owner, stopId)).status).toBe(429);
        expect((await press(owner)).status).toBe(200);
      }),
    );
  });
});

describe('a resume wakes each held run by what the stop did to it', () => {
  const approve = (path: string): Promise<Response> =>
    send('POST', `${path}/decisions`, { command: 'approve', via: 'web' });

  it('takes one next step of a run whose step the stop cancelled, and requeues nothing', async () => {
    const { slug } = await seedTrackerProject();
    await runningStep(slug);
    const stopId = await stopOwnAccount();
    expect((await stepsOf(slug)).map((step) => step.state)).toEqual(['cancelled']);
    await resumeOwnAccount(stopId);
    expect((await stepsOf(slug)).map((step) => step.state)).toEqual(['cancelled', 'queued']);
    expect(await wakeCausesOf(slug)).toEqual(['account-resume']);
  });

  it('plans again when the stop cancelled the children of a finished step', async () => {
    const { slug } = await seedTrackerProject();
    await seedWorkItems(slug, [4]);
    const { runner, stepId, children } = await runningStep(slug);
    const asked = await children({ role: 'dev', items: [4] });
    expect(asked.status).toBe(201);
    expect((await finish(runner, stepId, 'children')).status).toBe(200);
    expect((await claim(runner)).job.kind).toBe('task');
    await resumeOwnAccount(await stopOwnAccount());
    expect((await stepsOf(slug)).map((step) => step.state)).toEqual(['finished', 'queued']);
    expect(await wakeCausesOf(slug)).toEqual(['account-resume']);
  });

  it('leaves a run that waits for the owner waiting', async () => {
    const { slug } = await seedTrackerProject();
    await finishedStep(slug, 'owner');
    await resumeOwnAccount(await stopOwnAccount());
    expect(await stepsOf(slug)).toHaveLength(1);
  });

  it('takes one step of a waiting run the owner answered while work was stopped', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { kind: 'question' });
    await finishedStep(project.slug, 'owner');
    const stopId = await stopOwnAccount();
    expect((await approve(path)).status).toBe(201);
    expect(await stepsOf(project.slug), 'stopped: no step').toHaveLength(1);
    await resumeOwnAccount(stopId);
    expect(await stepsOf(project.slug)).toHaveLength(2);
    expect(await wakeCausesOf(project.slug)).toEqual(['account-resume']);
  });

  it('keeps a paused team paused; its own resume then takes the step', async () => {
    const { slug } = await seedTrackerProject();
    await runningStep(slug);
    const stopId = await stopOwnAccount();
    expect((await send('POST', `${P}/${slug}/team/pause`, {})).status).toBe(201);
    await resumeOwnAccount(stopId);
    expect(await stepsOf(slug)).toHaveLength(1);
    expect((await send('POST', `${P}/${slug}/team/resume`, {})).status).toBe(201);
    expect(await stepsOf(slug)).toHaveLength(2);
  });

  it('is not undone by a team’s resume: no claim and no step until the account’s', async () => {
    const { slug } = await seedTrackerProject();
    const { runner } = await runningStep(slug);
    expect((await send('POST', `${P}/${slug}/team/pause`, {})).status).toBe(201);
    const stopId = await stopOwnAccount();
    expect((await send('POST', `${P}/${slug}/team/resume`, {})).status).toBe(201);
    expect(await stepsOf(slug)).toHaveLength(1);
    expect((await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})).status).toBe(204);
    await resumeOwnAccount(stopId);
    expect((await claim(runner)).job.kind).toBe('orchestrate');
  });

  it('goes on when a queued job the stop held ends', async () => {
    const { slug } = await seedTrackerProject();
    expect((await startRun(slug)).status).toBe(201);
    const stopId = await stopOwnAccount();
    expect(
      (await stepsOf(slug)).map((step) => step.state),
      'held, not cancelled',
    ).toEqual(['queued']);
    await resumeOwnAccount(stopId);
    expect(await stepsOf(slug)).toHaveLength(1);
    const runner = await runnerOf(slug);
    const { job } = await claim(runner);
    expect((await finish(runner, job.id, 'children')).status).toBe(200);
    expect(await stepsOf(slug)).toHaveLength(2);
  });
});

describe('the end of a job the stop cancelled', () => {
  const report = (runner: TestRunner, jobId: string, metrics: Record<string, unknown> = {}) =>
    sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${jobId}/finish`, {
      result: 'failed',
      summary: 'the words of a stopped job',
      metrics,
    });
  const rowOf = (id: string) =>
    env.DB.prepare(`SELECT state, stop_confirmed_at, result FROM jobs WHERE id = ?1`)
      .bind(id)
      .first<{ state: string; stop_confirmed_at: string | null; result: string }>();
  const spendOf = (slug: string) =>
    env.DB.prepare(`SELECT spent_usd, jobs FROM project_spend WHERE project_slug = ?1`)
      .bind(slug)
      .first<{ spent_usd: number; jobs: number }>();
  const reportsOf = async (id: string) =>
    (
      await env.DB.prepare(
        `SELECT actor_kind, actor, details FROM audit_events WHERE kind = 'job.stop-reported' AND target = ?1`,
      )
        .bind(id)
        .all<{ actor_kind: string; actor: string; details: string }>()
    ).results;

  it('is its own runner’s report: refused, recorded once with its cost, and nothing else of it kept', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    const stopId = await stopOwnAccount();
    expect((await rowOf(stepId))?.stop_confirmed_at).toBeNull();

    for (let press = 0; press < 2; press += 1) {
      const answer = await report(runner, stepId, { total_cost_usd: 1.5, next: 'done' });
      expect({ status: answer.status, slug: await slugOf(answer) }).toEqual({
        status: 409,
        slug: 'job-finished',
      });
    }
    const row = await rowOf(stepId);
    expect(row).toMatchObject({ state: 'cancelled', stop_confirmed_at: expect.any(String) });
    expect(JSON.parse(row?.result ?? '')).toEqual({
      reason: 'account-stopped',
      metrics: { total_cost_usd: 1.5 },
    });
    expect(await spendOf(slug)).toEqual({ spent_usd: 1.5, jobs: 1 });
    expect(await reportsOf(stepId)).toEqual([
      {
        actor_kind: 'runner',
        actor: runner.id,
        details: JSON.stringify({ stopId, kind: 'orchestrate', slug, costKnown: true }),
      },
    ]);
  });

  it('keeps an unknown cost unknown, and still counts a report that comes after the resume', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    await resumeOwnAccount(await stopOwnAccount());
    expect((await report(runner, stepId)).status).toBe(409);
    const row = await rowOf(stepId);
    expect(row?.stop_confirmed_at).not.toBeNull();
    expect(JSON.parse(row?.result ?? '')).toEqual({ reason: 'account-stopped' });
    expect(await spendOf(slug)).toBeNull();
  });

  it('is never taken from a heartbeat, another runner, or a job no stop cancelled', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    await stopOwnAccount();
    const beat = await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${stepId}/heartbeat`, {});
    expect(beat.status).toBe(409);
    const other = await runnerOf(slug);
    expect((await report(other, stepId, { total_cost_usd: 9 })).status).toBe(404);
    expect((await rowOf(stepId))?.stop_confirmed_at).toBeNull();
    expect(await spendOf(slug)).toBeNull();

    await resumeAccounts();
    const { slug: second } = await seedTrackerProject();
    const cancelled = await runningStep(second);
    await cancelJobsInFlight();
    expect((await report(cancelled.runner, cancelled.stepId, { total_cost_usd: 9 })).status).toBe(409);
    expect((await rowOf(cancelled.stepId))?.stop_confirmed_at).toBeNull();
    expect(await spendOf(second)).toBeNull();
  });

  it.each([
    ['no longer serves the project', (id: string) => narrowRunner(id, [])],
    ['is disconnected while it reports', revokeRunner],
  ])('is not taken from a runner that %s', async (_why, change) => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    await stopOwnAccount();
    commitDuringAuthentication(change(runner.id));
    const answer = await report(runner, stepId, { total_cost_usd: 9 });
    expect([401, 404]).toContain(answer.status);
    expect((await rowOf(stepId))?.stop_confirmed_at).toBeNull();
    expect(await spendOf(slug)).toBeNull();
    expect(await reportsOf(stepId)).toEqual([]);
  });

  it('is recorded when the stop lands between the finish’s check and its write', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    const original = JobsRepo.prototype.finish;
    vi.spyOn(JobsRepo.prototype, 'finish').mockImplementationOnce(async function (this: JobsRepo, ...args) {
      await stopAccount(OWNER_ACCOUNT_ID)();
      return original.apply(this, args);
    });
    expect((await report(runner, stepId, { total_cost_usd: 2 })).status).toBe(409);
    expect(await rowOf(stepId)).toMatchObject({ state: 'cancelled', stop_confirmed_at: expect.any(String) });
    expect(await spendOf(slug)).toEqual({ spent_usd: 2, jobs: 1 });
    expect(await reportsOf(stepId)).toHaveLength(1);
  });

  it('is recorded once when two reports pass the check together', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    await stopOwnAccount();
    const pending = await new JobsRepo(env.DB).findStoppedUnreported(stepId, runner.id);
    vi.spyOn(JobsRepo.prototype, 'findStoppedUnreported').mockResolvedValue(pending);
    for (let sent = 0; sent < 2; sent += 1) {
      expect((await report(runner, stepId, { total_cost_usd: 2 })).status).toBe(409);
    }
    expect(await spendOf(slug)).toEqual({ spent_usd: 2, jobs: 1 });
    expect(await reportsOf(stepId)).toHaveLength(1);
  });

  it('that cannot be recorded leaves the refusal as it is', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    await stopOwnAccount();
    vi.spyOn(JobsRepo.prototype, 'reportStopped').mockRejectedValue(new Error('D1 is down'));
    const answer = await report(runner, stepId);
    expect({ status: answer.status, slug: await slugOf(answer) }).toEqual({
      status: 409,
      slug: 'job-finished',
    });
  });

  it('stops the team on its budget when the reported cost reaches it, as any finish does', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    const config = (await (await send('GET', `${P}/${slug}/team-config`)).json()) as TeamConfigDto;
    const saved = await send(
      'PUT',
      `${P}/${slug}/team-config`,
      { config: { schema: TEAM_CONFIG_SCHEMA, budget: { monthly_usd: 1 } } },
      { ifMatch: `"${String(config.revision)}"` },
    );
    expect(saved.status).toBe(200);
    const stopId = await stopOwnAccount();
    await report(runner, stepId, { total_cost_usd: 1.5 });
    const pausedBy = () =>
      env.DB.prepare(`SELECT paused_by FROM team_state WHERE project_slug = ?1`)
        .bind(slug)
        .first<string>('paused_by');
    expect(await pausedBy()).toBe('system:budget');
    await resumeOwnAccount(stopId);
    expect(await pausedBy(), 'the account’s resume lifts no budget stop').toBe('system:budget');
    expect(await stepsOf(slug)).toHaveLength(1);
  });
});

describe('ACCOUNT_STOP_OFFERED, the switch of the stop', () => {
  const off = (value: string | undefined) => accessEnv(uniqueTeamDomain(), { ACCOUNT_STOP_OFFERED: value });

  it.each(['false', 'TRUE', '', undefined])(
    'set to %s refuses a new stop and touches no work',
    async (value) => {
      const owner = await seedSessionUser('owner');
      const { slug } = await seedAccountProject(owner.account, { tracker: 'console' });
      const runner = await enrolRunner(owner.account.id, { allowedProjects: [slug], as: owner });
      const jobId = await enqueueJob(slug, {}, owner);
      expect((await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})).status).toBe(200);
      const response = await sendAsSession(owner, 'POST', pathOf(owner.account.id), {}, {}, off(value));
      expect({ status: response.status, slug: await slugOf(response) }).toEqual({
        status: 409,
        slug: 'account-stop-off',
      });
      expect(await openStops(owner.account.id)).toBe(0);
      expect(
        await env.DB.prepare('SELECT state FROM jobs WHERE id = ?1').bind(jobId).first<string>('state'),
      ).toBe('claimed');
    },
  );

  it('tells nobody but an owner that it is off', async () => {
    const owner = await seedSessionUser('owner');
    const stranger = await seedSessionUser('owner');
    const userId = await seedUser('member');
    await seedMembership(owner.account.id, userId, 'member');
    const member = { userId, cookie: await seedSession(userId), account: owner.account };
    const statusFor = async (user: SessionUser) =>
      (await sendAsSession(user, 'POST', pathOf(owner.account.id), {}, {}, off('false'))).status;
    expect(await statusFor(stranger)).toBe(404);
    expect(await statusFor(member)).toBe(403);
  });

  it('switched off after a stop still lets the owner read it and resume', async () => {
    const owner = await seedSessionUser('owner');
    const { id } = (await (await press(owner)).json()) as AccountStopDto;
    expect(
      (await sendAsSession(owner, 'GET', pathOf(owner.account.id), undefined, {}, off('false'))).status,
    ).toBe(200);
    const resumed = await sendAsSession(
      owner,
      'POST',
      resumePathOf(owner.account.id),
      { stopId: id },
      {},
      off('false'),
    );
    expect(resumed.status).toBe(200);
    expect(await openStops(owner.account.id)).toBe(0);
  });
});

describe('GET /accounts/:id/stop', () => {
  const read = async (response: Response): Promise<AccountStopStatusDto> => {
    expect(response.status).toBe(200);
    return (await response.json()) as AccountStopStatusDto;
  };
  const statusOf = (user: SessionUser, accountId = user.account.id): Promise<Response> =>
    sendAsSession(user, 'GET', pathOf(accountId));
  const own = async (): Promise<AccountStopDetailsDto> => {
    const { details } = await read(await send('GET', pathOf(OWNER_ACCOUNT_ID)));
    if (details === null) {
      throw new Error('the owner’s account has no stop to read');
    }
    return details;
  };

  beforeEach(async () => {
    // The preview names every active project of the owner's account: only the case's own stay.
    await env.DB.prepare(`UPDATE projects SET archived_at = ?1 WHERE archived_at IS NULL`)
      .bind(new Date().toISOString())
      .run();
  });

  it('says nothing of an account never stopped', async () => {
    const owner = await seedSessionUser('owner');
    expect(await read(await statusOf(owner))).toEqual({ stoppedAt: null, details: null });
  });

  it('tells a member only since when, and another account, a job, a runner and the service nothing', async () => {
    const [owner, stranger] = [await seedSessionUser('owner'), await seedSessionUser('owner')];
    expect((await press(owner)).status).toBe(201);
    const userId = await seedUser('member');
    await seedMembership(owner.account.id, userId, 'member');
    const member = { userId, cookie: await seedSession(userId), account: owner.account };
    expect(await read(await statusOf(member))).toEqual({ stoppedAt: expect.any(String), details: null });
    expect((await statusOf(stranger, owner.account.id)).status).toBe(404);

    const { slug } = await seedTrackerProject();
    const { runner, jobToken } = await seedClaimedJob(slug);
    const path = pathOf(OWNER_ACCOUNT_ID);
    expect((await sendAsService('GET', path)).status).toBe(404);
    expect([401, 403, 404]).toContain((await sendAsJob(runner, jobToken, 'GET', path)).status);
    expect([401, 403, 404]).toContain((await sendAsRunner(runner, 'GET', path)).status);
  });

  it('names the person who pressed by their name only, to them and to a co-owner', async () => {
    const [owner, second] = [await seedSessionUser('owner'), await seedSessionUser('owner')];
    await seedMembership(owner.account.id, second.userId, 'owner');
    await env.DB.prepare(`UPDATE users SET display_name = 'Sam' WHERE id = ?1`).bind(owner.userId).run();
    await press(owner);
    const mine = await (await statusOf(owner)).text();
    expect((JSON.parse(mine) as AccountStopStatusDto).details?.stoppedBy).toEqual({ you: true, name: 'Sam' });
    expect(mine).not.toContain(owner.userId);
    const theirs = await read(await statusOf(second, owner.account.id));
    expect(theirs.details?.stoppedBy).toEqual({ you: false, name: 'Sam' });
  });

  it('shows each cancelled job as far as the console knows: waiting, then ended by its runner’s report', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, stepId } = await runningStep(slug);
    const stopId = await stopOwnAccount();
    const waiting = await own();
    expect(waiting).toMatchObject({ id: stopId, jobCount: 1, resumedAt: null, resumedBy: null });
    expect(waiting.jobs).toEqual([
      {
        id: stepId,
        projectSlug: slug,
        kind: 'orchestrate',
        role: 'orchestrator',
        items: [],
        state: 'waiting',
        runner: { id: runner.id, name: expect.any(String), lastSeenAt: expect.any(String) },
        deadlineAt: expect.any(String),
        endedAt: null,
        costUsd: null,
        actionsRunUrl: null,
      },
    ]);
    expect(Date.parse(waiting.jobs[0]?.deadlineAt ?? '')).toBeGreaterThan(Date.now());
    await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${stepId}/finish`, {
      result: 'failed',
      summary: 'stopped',
      metrics: { total_cost_usd: 0.4 },
    });
    expect((await own()).jobs[0]).toMatchObject({
      state: 'ended',
      endedAt: expect.any(String),
      costUsd: 0.4,
    });
  });

  it('counts a job no computer had taken apart, and links a GitHub run the console cannot see', async () => {
    const issuer = await createTestIssuer();
    const [running, requested] = [await seedActionsProject(), await seedActionsProject()];
    const startedId = await seedActionsJob(running);
    const requestedId = await seedActionsJob(requested);
    const token = await actionsToken(issuer, runClaimsOf(running, dispatchedRunOf(startedId)));
    const exchanged = await postExchange((await exchangeBodyOf(token, startedId)).body, issuer.bindings);
    expect(exchanged.status).toBe(200);
    await stopOwnAccount();
    const { jobs } = await own();
    expect(jobs).toHaveLength(2);
    expect(jobs.find((job) => job.id === startedId)).toMatchObject({
      state: 'actions',
      actionsRunUrl: `https://github.com/${running.repo}/actions/runs/${String(dispatchedRunOf(startedId))}`,
    });
    expect(jobs.find((job) => job.id === requestedId)).toMatchObject({
      state: 'not-started',
      runner: null,
      deadlineAt: null,
    });
  });

  it('previews exactly what a resume starts and leaves, and drops the preview once resumed', async () => {
    const stoppedRun = await seedTrackerProject();
    await runningStep(stoppedRun.slug);
    const waiting = await seedTrackerProject();
    await finishedStep(waiting.slug, 'owner');
    const queued = await seedTrackerProject();
    await enqueueJob(queued.slug, { kind: 'digest' });
    const paused = await seedTrackerProject();
    await enqueueJob(paused.slug, { kind: 'digest' });
    expect((await send('POST', `${P}/${paused.slug}/team/pause`, {})).status).toBe(201);
    const stopId = await stopOwnAccount();
    expect((await own()).preview).toEqual({
      queuedJobs: 1,
      runs: [stoppedRun.slug],
      pmMessages: 0,
      pausedProjects: [paused.slug],
      budgetStoppedProjects: [],
      switchedOffSchedules: [],
    });
    await resumeOwnAccount(stopId);
    expect(await stepsOf(stoppedRun.slug)).toHaveLength(2);
    expect(await stepsOf(waiting.slug)).toHaveLength(1);
    const status = await read(await send('GET', pathOf(OWNER_ACCOUNT_ID)));
    expect(status.stoppedAt).toBeNull();
    expect(status.details).toMatchObject({
      id: stopId,
      resumedAt: expect.any(String),
      resumedBy: { you: true, name: null },
      preview: null,
      jobCount: 1,
    });
  });

  it('names a run whose step asked for jobs that still wait in the queue: it goes on once they end', async () => {
    const project = await seedTrackerProject();
    await seedApprovedItem(project);
    const { runner, stepId, children } = await runningStep(project.slug);
    expect((await children({ role: 'dev', items: [1] })).status).toBe(201);
    expect((await finish(runner, stepId, 'children')).status).toBe(200);
    const stopId = await stopOwnAccount();
    expect((await own()).preview).toMatchObject({ queuedJobs: 1, runs: [project.slug] });
    await resumeOwnAccount(stopId);
    expect(await stepsOf(project.slug), 'its job comes first').toHaveLength(1);
  });

  describe('the messages to the PM', () => {
    const chatJobsOf = async (slug: string) =>
      (
        await env.DB.prepare(
          `SELECT id, state, requested_by FROM jobs WHERE project_slug = ?1 AND kind = 'chat' ORDER BY id`,
        )
          .bind(slug)
          .all<{ id: string; state: string; requested_by: string }>()
      ).results;
    const promised = async (): Promise<number | undefined> => (await own()).preview?.pmMessages;

    it('counts those of a PM turn the stop cut off, and the resume starts that turn anew', async () => {
      const project = await seedTrackerProject();
      const { slug } = project;
      const turn = await seedChatTurn(project, 'What is left?');
      const stopId = await stopOwnAccount();
      expect(await promised()).toBe(1);
      await resumeOwnAccount(stopId);
      const [cut, next, ...more] = await chatJobsOf(slug);
      expect(cut).toMatchObject({ id: turn.jobId, state: 'cancelled' });
      expect(next).toMatchObject({ state: 'queued', requested_by: 'system:chat' });
      expect(more).toEqual([]);
      const details = await env.DB.prepare(
        `SELECT details FROM audit_events WHERE kind = 'chat.woken' AND target = ?1`,
      )
        .bind(next?.id ?? '')
        .first<string>('details');
      expect(JSON.parse(details ?? '{}')).toEqual({
        slug,
        job: next?.id,
        after: turn.jobId,
        cause: 'account-resume',
      });
    });

    it('counts one sent while work was stopped, whose turn waits in the queue, and adds no second turn', async () => {
      const project = await seedTrackerProject();
      await seedChatTurn(project, 'What is left?');
      const stopId = await stopOwnAccount();
      expect((await sendOwnerMessage(project, 'And the release?')).status).toBe(201);
      expect(await promised()).toBe(2);
      await resumeOwnAccount(stopId);
      expect((await chatJobsOf(project.slug)).map((job) => job.state)).toEqual(['cancelled', 'queued']);
    });

    it('leaves out those of a turn that failed before the stop, which waits for the owner’s Retry', async () => {
      const project = await seedTrackerProject();
      const turn = await seedChatTurn(project, 'What is left?');
      const failed = { result: 'failed', summary: 'crashed', metrics: {} };
      const path = `/api/v1/runner/jobs/${turn.jobId}/finish`;
      expect((await sendAsRunner(turn.runner, 'POST', path, failed)).status).toBe(200);
      const stopId = await stopOwnAccount();
      expect(await promised()).toBe(0);
      await resumeOwnAccount(stopId);
      expect((await chatJobsOf(project.slug)).map((job) => job.state)).toEqual(['failed']);
    });

    it('starts no turn when the one cut off had answered everything', async () => {
      const project = await seedTrackerProject();
      const turn = await seedChatTurn(project, 'What is left?');
      const reply = { body: 'Two items.', clientKey: `${turn.jobId}:1` };
      const path = `${P}/${project.slug}/chat/replies`;
      expect((await sendAsJob(turn.runner, turn.jobToken, 'POST', path, reply)).status).toBe(201);
      const stopId = await stopOwnAccount();
      expect(await promised()).toBe(0);
      await resumeOwnAccount(stopId);
      expect(await chatJobsOf(project.slug)).toHaveLength(1);
    });

    it('leaves out those of a paused project, whose turn stays held by its pause', async () => {
      const project = await seedTrackerProject();
      await seedChatTurn(project, 'What is left?');
      expect((await send('POST', `${P}/${project.slug}/team/pause`, {})).status).toBe(201);
      await stopOwnAccount();
      expect(await promised()).toBe(0);
    });

    it('leaves a turn an earlier stop cut off to the owner’s Retry: a later stop neither counts nor starts it', async () => {
      const project = await seedTrackerProject();
      await seedChatTurn(project, 'What is left?');
      const first = await stopOwnAccount();
      const enqueue = vi.spyOn(JobsRepo.prototype, 'enqueue').mockRejectedValue(new Error('D1 is down'));
      await resumeOwnAccount(first);
      expect(enqueue).toHaveBeenCalledOnce();
      enqueue.mockRestore();
      const second = await stopOwnAccount();
      expect(await promised()).toBe(0);
      await resumeOwnAccount(second);
      expect((await chatJobsOf(project.slug)).map((job) => job.state)).toEqual(['cancelled']);
    });

    it('never fails the resume when the turn cannot be started', async () => {
      const project = await seedTrackerProject();
      await seedChatTurn(project, 'What is left?');
      const stopId = await stopOwnAccount();
      const enqueue = vi.spyOn(JobsRepo.prototype, 'enqueue').mockRejectedValue(new Error('D1 is down'));
      await resumeOwnAccount(stopId);
      expect(enqueue).toHaveBeenCalledOnce();
      expect(await openStops(OWNER_ACCOUNT_ID)).toBe(0);
    });
  });

  it('previews a budget stop apart from a pause, and a schedule that is switched off', async () => {
    const [spent, off, on] = [
      await seedTrackerProject(),
      await seedTrackerProject(),
      await seedTrackerProject(),
    ];
    const at = new Date().toISOString();
    await enqueueJob(spent.slug, { kind: 'digest' });
    await env.DB.prepare(
      `INSERT INTO team_state (project_slug, paused_at, paused_by, updated_at) VALUES (?1, ?2, 'system:budget', ?2)
       ON CONFLICT (project_slug) DO UPDATE SET paused_at = excluded.paused_at, paused_by = excluded.paused_by`,
    )
      .bind(spent.slug, at)
      .run();
    for (const [slug, enabled] of [
      [off.slug, 0],
      [on.slug, 1],
    ] as const) {
      await env.DB.prepare(
        `INSERT INTO schedules (project_slug, account_id, enabled, timezone, entries, updated_at, updated_by)
         VALUES (?1, ?2, ?3, 'UTC', '[{"days":[1],"time":"09:00"}]', ?4, 'owner')`,
      )
        .bind(slug, OWNER_ACCOUNT_ID, enabled, at)
        .run();
    }
    await stopOwnAccount();
    expect((await own()).preview).toEqual({
      queuedJobs: 0,
      runs: [],
      pmMessages: 0,
      pausedProjects: [],
      budgetStoppedProjects: [spent.slug],
      switchedOffSchedules: [off.slug],
    });
  });

  it('lists at most as many jobs as asked for and still counts them all', async () => {
    const [first, second] = [await seedTrackerProject(), await seedTrackerProject()];
    await runningStep(first.slug);
    await runningStep(second.slug);
    const stopId = await stopOwnAccount();
    const { count, jobs } = await new AccountStopsRepo(env.DB).jobsOf(OWNER_ACCOUNT_ID, stopId, 1);
    expect({ count, listed: jobs.length }).toEqual({ count: 2, listed: 1 });
  });

  it('names a claude.ai session it cannot stop, one started just as the stop landed included', async () => {
    const { slug } = await seedTrackerProject();
    await stopOwnAccount();
    expect((await own()).outside).toEqual([]);
    const at = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO slot_requests (slug, slot, requested_at, state, session_id) VALUES (?1, 'dev', ?2, 'fired', NULL)`,
    )
      .bind(slug, at)
      .run();
    expect((await own()).outside).toEqual([{ projectSlug: slug, startedAt: at }]);
  });
});

describe('a stopped account starts nothing', () => {
  it.each([
    ['the start of a run', async (slug: string) => startRun(slug)],
    ['Continue', async (slug: string) => send('POST', `${P}/${slug}/orchestration/continue`, {})],
    ['Run now', async (slug: string) => send('POST', `${P}/${slug}/jobs`, { kind: 'slot-qa' })],
  ])('refuses %s with 409 account-stopped, and queues nothing', async (which, ask) => {
    const { slug } = await seedTrackerProject();
    if (which === 'Continue') {
      await finishedStep(slug, 'owner');
    }
    const before = await countRows('jobs', slug);
    await stopAccount(OWNER_ACCOUNT_ID)();
    const response = await ask(slug);
    expect({ status: response.status, slug: await slugOf(response) }).toEqual({
      status: 409,
      slug: 'account-stopped',
    });
    expect(await countRows('jobs', slug)).toBe(before);
    await resumeAccounts();
    expect((await ask(slug)).status).toBeLessThan(300);
  });

  describe('the exchange of a run GitHub started', () => {
    async function dispatched() {
      const issuer = await createTestIssuer();
      const project = await seedActionsProject();
      const jobId = await seedActionsJob(project);
      const exchange = async (): Promise<{ status: number; slug: string | null }> => {
        const token = await actionsToken(issuer, runClaimsOf(project, dispatchedRunOf(jobId)));
        const response = await postExchange((await exchangeBodyOf(token, jobId)).body, issuer.bindings);
        return { status: response.status, slug: await slugOf(response) };
      };
      return { jobId, exchange };
    }

    it('is refused once the stop cancelled its job', async () => {
      const { jobId, exchange } = await dispatched();
      await stopAccount(OWNER_ACCOUNT_ID)();
      expect(await exchange()).toEqual({ status: 409, slug: 'oidc-exchange-refused' });
      const job = await env.DB.prepare(`SELECT state, runner_id FROM jobs WHERE id = ?1`).bind(jobId).first();
      expect(job).toEqual({ state: 'cancelled', runner_id: null });
    });

    it('is refused for a job still queued under a stop, and accepted after the resume', async () => {
      // No write of the product leaves a dispatched job under a stop; the exchange must not rely on that.
      await stopAccount(OWNER_ACCOUNT_ID)();
      const { exchange } = await dispatched();
      expect(await exchange()).toEqual({ status: 409, slug: 'oidc-exchange-refused' });
      await resumeAccounts();
      expect(await exchange()).toEqual({ status: 200, slug: null });
    });
  });
});

describe('the runner’s own path for a job’s calls', () => {
  it('refuses a read of a stopped job with 401', async () => {
    const { slug } = await seedTrackerProject();
    const { runner, jobToken, jobId } = await seedClaimedJob(slug);
    const door = jobProjectDoorPathOf(jobId, `${P}/${slug}/items`) ?? '';
    expect((await sendAsJob(runner, jobToken, 'GET', door)).status).toBe(200);
    await stopAccount(OWNER_ACCOUNT_ID)();
    const response = await sendAsJob(runner, jobToken, 'GET', door);
    expect({ status: response.status, slug: await slugOf(response) }).toEqual({
      status: 401,
      slug: 'job-token-invalid',
    });
  });
});

describe('a file’s link judges the job inside its own batch', () => {
  // The route reads the job's files again before it writes, so the stop has to land after that read.
  it.each(['a first link', 'a repeated link, which would add nothing'])('%s', async (which) => {
    const { write, rows } = await fileLinkWriter();
    if (which !== 'a first link') {
      expect((await write()).status).toBe(200);
    }
    const before = await rows();
    const linkToItem = AttachmentsRepo.prototype.linkToItem;
    vi.spyOn(AttachmentsRepo.prototype, 'linkToItem').mockImplementationOnce(async function (
      this: AttachmentsRepo,
      ...args
    ) {
      await stopAccount(OWNER_ACCOUNT_ID)();
      return linkToItem.apply(this, args);
    });
    const response = await write();
    expect({ status: response.status, slug: await slugOf(response) }).toEqual({
      status: 401,
      slug: 'job-token-invalid',
    });
    expect(await rows()).toBe(before);
  });
});

/** A live job with its real token and one write it may make; `rows` counts what the write adds. */
interface Writer {
  readonly write: () => Promise<Response>;
  readonly rows: () => Promise<number>;
}

const countOf = async (sql: string, slug: string): Promise<number> =>
  (await env.DB.prepare(sql).bind(slug).first<number>('n')) ?? 0;

const rowsIn = (table: string, slug: string) => () =>
  countOf(`SELECT COUNT(*) AS n FROM ${table} WHERE project_slug = ?1`, slug);

async function seedApprovedItem(project: SeededProject): Promise<void> {
  await seedItem(project);
  await env.DB.prepare(
    `UPDATE items SET status = 'approved', approved_at = created_at WHERE project_slug = ?1`,
  )
    .bind(project.slug)
    .run();
}

async function fileLinkWriter(): Promise<Writer> {
  await resetFileCounters();
  const project = await seedTrackerProject();
  const { path } = await seedItem(project);
  const file = await uploadFile(project.slug, pngOf());
  const { runner, jobToken } = await seedClaimedJob(project.slug, 'digest');
  // The job may link only a file already on an item it reads.
  const { path: other } = await seedItem(project);
  expect((await send('POST', `${other}/attachments`, { ids: [file.id] })).status).toBe(200);
  return {
    write: () => sendAsJob(runner, jobToken, 'POST', `${path}/attachments`, { ids: [file.id] }),
    rows: () =>
      countOf(
        `SELECT COUNT(*) AS n FROM attachment_links l JOIN attachments a ON a.id = l.attachment_id WHERE a.project_slug = ?1`,
        project.slug,
      ),
  };
}

const WRITERS: Readonly<Record<string, () => Promise<Writer>>> = {
  'a comment': async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project);
    const { runner, jobToken } = await seedClaimedJob(project.slug);
    return {
      write: () => sendAsJob(runner, jobToken, 'POST', `${path}/comments`, { body: 'Picked up' }),
      rows: () => countRows('comments', project.slug),
    };
  },
  'a comment, under the runner’s own path': async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project);
    const { runner, jobToken, jobId } = await seedClaimedJob(project.slug);
    const door = jobProjectDoorPathOf(jobId, `${path}/comments`) ?? '';
    return {
      write: () => sendAsJob(runner, jobToken, 'POST', door, { body: 'Picked up' }),
      rows: () => countRows('comments', project.slug),
    };
  },
  'a new item': async () => {
    const { slug } = await seedTrackerProject();
    const { runner, jobToken } = await seedClaimedJob(slug);
    return {
      write: () =>
        sendAsJob(runner, jobToken, 'POST', `${P}/${slug}/items`, { title: 'Next', kind: 'chore' }),
      rows: rowsIn('items', slug),
    };
  },
  'a step’s children': async () => {
    const project = await seedTrackerProject();
    await seedApprovedItem(project);
    const { children } = await runningStep(project.slug);
    return {
      write: () => children({ role: 'dev', items: [1] }),
      rows: rowsIn('jobs', project.slug),
    };
  },
  'a review request': async () => {
    const { slug } = await seedTrackerProject();
    await seedPullRequest(slug, 5, { headSha: 'b'.repeat(40) });
    const { runner, jobToken } = await seedClaimedJob(slug);
    return {
      write: () => sendAsJob(runner, jobToken, 'POST', `${P}/${slug}/prs/5/reviews`, { roles: ['qa'] }),
      rows: rowsIn('jobs', slug),
    };
  },
  'a verdict': async () => {
    const world = await seedReviewWorld();
    const submission = await signedSubmission(world);
    return { write: () => submitVerdict(world, submission), rows: rowsIn('verdicts', world.project.slug) };
  },
  'a file’s link to an item': fileLinkWriter,
  'a chat reply': async () => {
    const project = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'What is left?');
    return {
      write: () =>
        sendAsJob(turn.runner, turn.jobToken, 'POST', `${P}/${project.slug}/chat/replies`, {
          body: 'Two items.',
          clientKey: `${turn.jobId}:1`,
        }),
      rows: rowsIn('chat_messages', project.slug),
    };
  },
  'a chat action': async () => {
    const project = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'Create a task: export to CSV');
    return {
      write: () =>
        sendAsJob(turn.runner, turn.jobToken, 'POST', `${P}/${project.slug}/chat/actions`, createBody(turn)),
      rows: async () =>
        (await rowsIn('chat_actions', project.slug)()) + (await rowsIn('items', project.slug)()),
    };
  },
  'a design revision’s outcome': async () => {
    const { slug } = await seedTrackerProject();
    const revision = newUlid();
    await seedDesignRevision(slug, { id: revision, issue: 12, note: 'Larger' });
    const jobId = newUlid();
    await env.DB.prepare(
      `INSERT INTO jobs (id, account_id, project_slug, kind, role, payload, requested_by, created_at, dedupe_key)
       VALUES (?1, ?2, ?3, 'design-revision', 'ui-designer', ?4, 'owner', ?5, ?6)`,
    )
      .bind(
        jobId,
        OWNER_ACCOUNT_ID,
        slug,
        JSON.stringify({ items: [12], revision }),
        new Date().toISOString(),
        `design-revision:${slug}:${revision}`,
      )
      .run();
    const runner = await runnerOf(slug);
    const claimed = (await (
      await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})
    ).json()) as ClaimResponse;
    const started = await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${jobId}/events`, {
      events: [{ level: 'info', kind: 'started', payload: {} }],
    });
    expect(started.status).toBe(201);
    return {
      write: () =>
        sendAsJob(runner, claimed.jobToken, 'POST', `${P}/${slug}/designs/12/revisions/${revision}/outcome`, {
          applied: { commit: 'c'.repeat(40) },
        }),
      rows: () =>
        countOf(
          `SELECT COUNT(*) AS n FROM design_revisions WHERE project_slug = ?1 AND state <> 'open'`,
          slug,
        ),
    };
  },
};

describe.each(Object.entries(WRITERS))('a job writing %s', (_name, seed) => {
  it('is refused with 401 after the stop', async () => {
    const { write, rows } = await seed();
    const before = await rows();
    await stopAccount(OWNER_ACCOUNT_ID)();
    const response = await write();
    expect({ status: response.status, slug: await slugOf(response) }).toEqual({
      status: 401,
      slug: 'job-token-invalid',
    });
    expect(await rows()).toBe(before);
  });

  it('writes nothing when the stop commits between its authentication and its write', async () => {
    const { write, rows } = await seed();
    const before = await rows();
    commitDuringAuthentication(stopAccount(OWNER_ACCOUNT_ID));
    const response = await write();
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(await rows()).toBe(before);
  });

  it('is accepted while nothing is stopped', async () => {
    const { write, rows } = await seed();
    const before = await rows();
    const response = await write();
    expect(response.status, await response.clone().text()).toBeLessThan(300);
    expect(await rows()).toBeGreaterThan(before);
  });
});
