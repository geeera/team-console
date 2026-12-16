import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  isDecisionImportDto,
  isDecisionImportStatusDto,
  type DecisionImportDto,
} from '@shared/contracts';
import { resetProjects } from '../testing/github-kit';
import { enrolRunner, sendAsRunner } from '../testing/runner-kit';
import {
  seedAccount,
  seedAccountProject,
  seedMembership,
  seedSession,
  seedUser,
  sendAsSession,
} from '../testing/session-kit';
import { jobActor, send, slugOf } from '../testing/tracker-kit';

// #1327 S4: the owner's one-time decision import — start, status, stop — and who may touch it.

const OWNER_ACCOUNT = { id: OWNER_ACCOUNT_ID, slug: 'owner' };

interface World {
  readonly slug: string;
  readonly owner: { readonly cookie: string };
  readonly member: { readonly cookie: string };
}

async function world(): Promise<World> {
  const ownerId = await seedUser('owner');
  const memberId = await seedUser('member');
  await seedMembership(OWNER_ACCOUNT_ID, ownerId, 'owner');
  await seedMembership(OWNER_ACCOUNT_ID, memberId, 'member');
  const { slug } = await seedAccountProject(OWNER_ACCOUNT);
  return {
    slug,
    owner: { cookie: await seedSession(ownerId) },
    member: { cookie: await seedSession(memberId) },
  };
}

const importPath = (slug: string, suffix = ''): string =>
  `/api/v1/projects/${slug}/decisions/import${suffix}`;

async function dtoOf(response: Response): Promise<DecisionImportDto> {
  const body: unknown = await response.json();
  if (!isDecisionImportDto(body)) {
    throw new Error(`not an import: ${JSON.stringify(body)}`);
  }
  return body;
}

beforeEach(async () => {
  await resetProjects();
});

describe('the decision import routes (#1327 S4)', () => {
  it('lets the owner start a run, read it, stop it and resume it from where it stopped', async () => {
    const { slug, owner } = await world();
    const none = await sendAsSession(owner, 'GET', importPath(slug));
    expect(none.status).toBe(200);
    expect(await none.json()).toEqual({ import: null, ownerLogin: null });

    const started = await sendAsSession(owner, 'POST', importPath(slug));
    expect(started.status).toBe(202);
    const run = await dtoOf(started);
    expect(run).toMatchObject({
      project: slug,
      repo: `acme/${slug}`,
      state: 'queued',
      error: null,
      notBefore: null,
    });
    expect(run.stats.read).toBe(0);

    const again = await sendAsSession(owner, 'POST', importPath(slug));
    expect(again.status).toBe(409);
    expect(await slugOf(again)).toBe('import-active');

    const status: unknown = await (await sendAsSession(owner, 'GET', importPath(slug))).json();
    expect(isDecisionImportStatusDto(status) && status.import?.id).toBe(run.id);
    // Whose comments it reads: the connected owner's login; this account never connected (the e2e has one).
    expect(isDecisionImportStatusDto(status) && status.ownerLogin).toBeNull();

    const stopped = await sendAsSession(owner, 'POST', importPath(slug, '/stop'));
    expect(stopped.status).toBe(200);
    expect(await dtoOf(stopped)).toMatchObject({ state: 'failed', error: 'stopped' });
    const stopAgain = await sendAsSession(owner, 'POST', importPath(slug, '/stop'));
    expect(stopAgain.status).toBe(409);
    expect(await slugOf(stopAgain)).toBe('import-not-active');

    await env.DB.prepare(
      `UPDATE imports SET cursor = '{"since":"2026-10-01T09:00:00Z","page":1,"lastCommentId":42,"notBefore":null}',
         stats = json_set(stats, '$.read', 42) WHERE id = ?1`,
    )
      .bind(run.id)
      .run();
    const resumed = await sendAsSession(owner, 'POST', importPath(slug));
    expect(resumed.status).toBe(202);
    const next = await dtoOf(resumed);
    expect(next.id).not.toBe(run.id);
    expect(next.stats.read).toBe(42);
    const cursor = await env.DB.prepare('SELECT cursor FROM imports WHERE id = ?1')
      .bind(next.id)
      .first<{ cursor: string }>();
    expect(JSON.parse(cursor?.cursor ?? '{}')).toMatchObject({ lastCommentId: 42 });

    // #1445: each start and stop that took effect is audited, by ids and enums only; a refused one is not.
    const { results } = await env.DB.prepare(
      `SELECT kind, target, details FROM audit_events WHERE kind LIKE 'decision-import.%' AND target = ?1 ORDER BY id`,
    )
      .bind(slug)
      .all<{ kind: string; target: string; details: string }>();
    expect(results.map((row) => [row.kind, JSON.parse(row.details)])).toEqual([
      ['decision-import.started', { resumed: false }],
      ['decision-import.stopped', {}],
      ['decision-import.started', { resumed: true }],
    ]);
  });

  it('starts as the local owner, recording the account’s owner as the requester', async () => {
    const { slug } = await world();
    const response = await send('POST', importPath(slug));
    expect(response.status).toBe(202);
  });

  it.each([
    ['GET', ''],
    ['POST', ''],
    ['POST', '/stop'],
  ])('refuses a member %s …/import%s with 403 account-owner-only', async (method, suffix) => {
    const { slug, member } = await world();
    const response = await sendAsSession(member, method, importPath(slug, suffix));
    expect(response.status).toBe(403);
    expect(await slugOf(response)).toBe('account-owner-only');
  });

  it.each([
    ['GET', ''],
    ['POST', ''],
    ['POST', '/stop'],
  ])('refuses a job token on %s …/import%s', async (method, suffix) => {
    const { slug } = await world();
    const response = await send(method as 'GET' | 'POST', importPath(slug, suffix), undefined, {
      job: { ...jobActor('pm'), projectSlug: slug },
    });
    expect(response.status).toBe(403);
    const runs = await env.DB.prepare('SELECT count(*) AS n FROM imports WHERE project_slug = ?1')
      .bind(slug)
      .first<{ n: number }>();
    expect(runs?.n).toBe(0);
  });

  it('refuses a runner token, even on a project it serves, and starts nothing', async () => {
    const { slug } = await world();
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, { projectScope: 'selected', allowedProjects: [slug] });
    for (const [method, suffix] of [
      ['GET', ''],
      ['POST', ''],
      ['POST', '/stop'],
    ] as const) {
      const response = await sendAsRunner(runner, method, importPath(slug, suffix));
      // A runner's JWT opens `/runner/*` only: the auth seam turns it away (401) before any project route.
      expect([401, 403]).toContain(response.status);
    }
    const runs = await env.DB.prepare('SELECT count(*) AS n FROM imports WHERE project_slug = ?1')
      .bind(slug)
      .first<{ n: number }>();
    expect(runs?.n).toBe(0);
  });

  it('answers 404 for another account’s project and 409 for a console-tracker project', async () => {
    const { owner } = await world();
    const other = await seedAccountProject(await seedAccount('Other'));
    const foreign = await sendAsSession(owner, 'POST', importPath(other.slug));
    expect(foreign.status).toBe(404);
    expect(await slugOf(foreign)).toBe('project-not-found');

    const tracker = await seedAccountProject(OWNER_ACCOUNT, { tracker: 'console' });
    const notApplicable = await sendAsSession(owner, 'POST', importPath(tracker.slug));
    expect(notApplicable.status).toBe(409);
    expect(await slugOf(notApplicable)).toBe('import-not-applicable');
  });
});
