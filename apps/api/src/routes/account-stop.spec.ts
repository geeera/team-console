import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  jobProjectDoorPathOf,
  type AccountStopDto,
  type ClaimResponse,
} from '@shared/contracts';
import { newUlid } from '@worker/core';
import { AttachmentsRepo } from '@worker/db';
import { resumeAccounts, stopAccount } from '../testing/account-stop-kit';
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
import { createBody, seedChatTurn } from '../testing/chat-action-kit';
import { seedDesignRevision } from '../testing/design-revision-kit';
import { runnerOf, runningStep, startRun } from '../testing/orchestration-kit';
import {
  cancelJobsInFlight,
  commitDuringAuthentication,
  enqueueJob,
  enrolRunner,
  seedClaimedJob,
  sendAsJob,
  sendAsRunner,
  withRateBucketAt,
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
  send,
  sendAsService,
  slugOf,
} from '../testing/tracker-kit';
import { seedReviewWorld, signedSubmission, submitVerdict } from '../testing/verdict-kit';
import { ACCOUNT_STOPS_PER_WINDOW } from './account-stop';

// #1559, docs/security/1559-stop-everything.md: who may stop an account, and that a stopped job writes nothing more.

const P = '/api/v1/projects';
const pathOf = (accountId: string): string => `/api/v1/accounts/${accountId}/stop`;
const ON = { accountStop: true } as const;

const press = (user: SessionUser, accountId = user.account.id): Promise<Response> =>
  sendAsSession(user, 'POST', pathOf(accountId), {}, ON);

const openStops = async (accountId: string): Promise<number> =>
  (await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM account_stops WHERE account_id = ?1 AND resumed_at IS NULL`,
  )
    .bind(accountId)
    .first<number>('n')) ?? 0;

beforeEach(async () => {
  await cancelJobsInFlight();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await resumeAccounts();
});

describe('POST /accounts/:id/stop', () => {
  it('is 404 until it is switched on, and stops nothing', async () => {
    const owner = await seedSessionUser('owner');
    const response = await sendAsSession(owner, 'POST', pathOf(owner.account.id), {});
    expect(response.status).toBe(404);
    expect(await slugOf(response)).toBe('not-found');
    expect(await openStops(owner.account.id)).toBe(0);
  });

  it('stops the account for its owner, names the person in the audit, and answers a repeat with the same stop', async () => {
    const owner = await seedSessionUser('owner');
    const { slug } = await seedAccountProject(owner.account, { tracker: 'console' });
    const runner = await enrolRunner(owner.account.id, { allowedProjects: [slug], as: owner });
    const jobId = await enqueueJob(slug, {}, owner);
    expect((await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})).status).toBe(200);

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
    await enqueueJob(slug, { kind: 'slot-qa' }, owner);
    expect((await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})).status).toBe(204);

    const again = await press(owner);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ...body, cancelledJobs: 0 });
  });

  it('names the sign-in door when no person is linked to it', async () => {
    const response = await send('POST', pathOf(OWNER_ACCOUNT_ID), {}, ON);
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
    expect((await sendAsService('POST', pathOf(OWNER_ACCOUNT_ID), {}, ON)).status).toBe(404);
    const { slug } = await seedTrackerProject();
    const { runner, jobToken } = await seedClaimedJob(slug);
    const asJob = await sendAsJob(runner, jobToken, 'POST', pathOf(OWNER_ACCOUNT_ID), {}, ON);
    const asRunner = await sendAsRunner(runner, 'POST', pathOf(OWNER_ACCOUNT_ID), {}, ON);
    expect([401, 403, 404]).toContain(asJob.status);
    expect([401, 403, 404]).toContain(asRunner.status);
    expect(await openStops(owner.account.id)).toBe(0);
    expect(await openStops(OWNER_ACCOUNT_ID)).toBe(0);
  });

  it('refuses a cross-site request and a form', async () => {
    const owner = await seedSessionUser('owner');
    const send = (headers: Record<string, string>): Promise<Response> =>
      sendAsSession(owner, 'POST', pathOf(owner.account.id), {}, { ...ON, headers });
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
    await withRateBucketAt(`account-stop:${owner.account.id}`, ACCOUNT_STOPS_PER_WINDOW, async () => {
      const response = await press(owner);
      expect(response.status).toBe(429);
      expect(response.headers.get('Retry-After')).not.toBeNull();
    });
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

describe('a stopped account starts nothing', () => {
  it('refuses the start of a run with 409 account-stopped', async () => {
    const { slug } = await seedTrackerProject();
    await stopAccount(OWNER_ACCOUNT_ID)();
    const response = await startRun(slug);
    expect({ status: response.status, slug: await slugOf(response) }).toEqual({
      status: 409,
      slug: 'account-stopped',
    });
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
    await seedItem(project);
    await env.DB.prepare(
      `UPDATE items SET status = 'approved', approved_at = created_at WHERE project_slug = ?1`,
    )
      .bind(project.slug)
      .run();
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
