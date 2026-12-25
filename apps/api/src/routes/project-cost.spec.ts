import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, isProjectCostDto, type ItemDto } from '@shared/contracts';
import {
  seedAccountProject,
  seedMembership,
  seedSession,
  seedSessionUser,
  seedUser,
  sendAsSession,
} from '../testing/session-kit';
import { seedTrackerProject, sendAsService, slugOf } from '../testing/tracker-kit';

// #1326 S2: `GET …/cost?item=|run=` — a task's or a run's cost, the account owner's alone.

let seeded = 0;

async function seedFinishedJob(
  accountId: string,
  slug: string,
  role: string,
  payload: Record<string, unknown>,
  cost: number | null,
): Promise<void> {
  seeded += 1;
  await env.DB.prepare(
    `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, payload, created_at, started_at,
       finished_at, result)
     VALUES (?1, ?2, ?3, 'task', ?4, 'owner', 'finished', ?5, ?6, ?6, ?6, ?7)`,
  )
    .bind(
      `01M6YSNJ0000000000PC${String(seeded).padStart(6, '0')}`,
      accountId,
      slug,
      role,
      JSON.stringify(payload),
      new Date().toISOString(),
      cost === null ? null : JSON.stringify({ metrics: { total_cost_usd: cost } }),
    )
    .run();
}

const costPath = (slug: string, query: string): string => `/api/v1/projects/${slug}/cost?${query}`;

describe('GET /projects/:slug/cost', () => {
  it('answers the owner a task’s cost: total, families, missing figures and API-price reading', async () => {
    const owner = await seedSessionUser('owner');
    const { slug } = await seedAccountProject(owner.account);
    await seedFinishedJob(owner.account.id, slug, 'dev', { items: [12] }, 9.1);
    await seedFinishedJob(owner.account.id, slug, 'qa', { items: [12] }, 3.3);
    await seedFinishedJob(owner.account.id, slug, 'dev', { items: [12] }, null);
    await seedFinishedJob(owner.account.id, slug, 'dev', { items: [13] }, 40);

    const response = await sendAsSession(owner, 'GET', costPath(slug, 'item=12'));
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(isProjectCostDto(body)).toBe(true);
    expect(body).toEqual({
      usd: 12.4,
      jobs: 3,
      missing: 1,
      running: 0,
      byFamily: { build: 9.1, check: 3.3 },
      pricing: 'api-estimate',
      detail: {
        stages: [{ stage: 'dev', usd: 12.4, jobs: 3, missing: 1 }],
        models: [{ model: 'claude-opus-5-5', usd: 12.4 }],
        unsplit: 2,
        tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
        tokensMissing: 3,
        limit: [{ runner: null, share: null, unknown: 3 }],
        sprint: null,
      },
    });
  });

  it('answers a sprint’s cost with its dearest tasks (#1562)', async () => {
    const owner = await seedSessionUser('owner');
    const { slug } = await seedAccountProject(owner.account, { tracker: 'console' });
    await env.DB.prepare(
      `INSERT INTO sprints (project_slug, number, title, title_key, created_at) VALUES (?1, 3, 'Sprint 03', 'sprint 03', '2026-12-01T00:00:00.000Z')`,
    )
      .bind(slug)
      .run();
    const created = await sendAsSession(owner, 'POST', `/api/v1/projects/${slug}/items`, {
      title: 'Pay an invoice',
      kind: 'feature',
      sprint: 3,
    });
    const { number } = (await created.json()) as ItemDto;
    await seedFinishedJob(owner.account.id, slug, 'dev', { items: [number] }, 9.1);
    await seedFinishedJob(owner.account.id, slug, 'dev', { items: [number + 1] }, 40);

    const response = await sendAsSession(owner, 'GET', costPath(slug, 'sprint=3'));
    const body: unknown = await response.json();
    expect(isProjectCostDto(body)).toBe(true);
    expect(body).toMatchObject({
      usd: 9.1,
      jobs: 1,
      detail: { sprint: { tasks: 1, top: [{ number, title: 'Pay an invoice', usd: 9.1, missing: 0 }] } },
    });
  });

  it('answers a run with no jobs as nothing spent', async () => {
    const owner = await seedSessionUser('owner');
    const { slug } = await seedAccountProject(owner.account);
    const response = await sendAsSession(owner, 'GET', costPath(slug, 'run=01M6YSNJ00000000000000RRN9'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ usd: 0, jobs: 0 });
  });

  it.each(['', 'item=1&run=01M6YSNJ00000000000000RRN9', 'item=1&sprint=1', 'item=0', 'sprint=x', 'run=nope'])(
    'refuses the selector “%s” with 422',
    async (query) => {
      const owner = await seedSessionUser('owner');
      const { slug } = await seedAccountProject(owner.account);
      const refused = await sendAsSession(owner, 'GET', costPath(slug, query));
      expect(refused.status).toBe(422);
      expect(await slugOf(refused)).toBe('analytics-invalid');
    },
  );

  it('is the owner’s: a member gets 403, another account’s owner the 404 of a missing project', async () => {
    const owner = await seedSessionUser('owner');
    const { slug } = await seedAccountProject(owner.account);
    const memberId = await seedUser('member');
    await seedMembership(owner.account.id, memberId, 'member');
    const member = { cookie: await seedSession(memberId) };
    const asMember = await sendAsSession(member, 'GET', costPath(slug, 'item=1'));
    expect(asMember.status).toBe(403);
    expect(await slugOf(asMember)).toBe('account-owner-only');
    expect((await sendAsSession(member, 'GET', costPath(slug, 'sprint=1'))).status).toBe(403);
    const stranger = await seedSessionUser('owner');
    const asStranger = await sendAsSession(stranger, 'GET', costPath(slug, 'item=1'));
    expect(asStranger.status).toBe(404);
    expect(await slugOf(asStranger)).toBe('project-not-found');
  });

  // #1446 (ADR 0013): `canManageProject` always admits the dev/stage service identity (the team's own e2e
  // perimeter, policy since #1419) — this route is not behind `trackerAccess`, so the service identity reaches
  // that boolean and reads cost exactly like the owner. The route's `findProject` scopes it to the owner account.
  it('the service identity (dev, ALLOW_SERVICE_TOKEN=true) reads cost like the owner', async () => {
    const project = await seedTrackerProject();
    await seedFinishedJob(OWNER_ACCOUNT_ID, project.slug, 'dev', { items: [12] }, 9.1);

    const response = await sendAsService('GET', costPath(project.slug, 'item=12'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ usd: 9.1, jobs: 1 });
  });
});
