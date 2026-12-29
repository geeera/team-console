import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, isProblemDetails, problemSlugOf } from '@shared/contracts';
import { createApiApp } from '../app';
import { ApiGitHub } from '../github';
import { fetchApi } from '../testing/access-kit';
import { json, localEnv, stubGitHub } from '../testing/github-kit';
import { enrolRunner, sendAsRunner } from '../testing/runner-kit';
import { seedAccountProject, seedSessionUser, sendAsSession, type SessionUser } from '../testing/session-kit';
import { jobActor, newKey, seedTrackerProject, send, sendAsService } from '../testing/tracker-kit';
import { ROUTE_SCOPES, routeScopeOf, type ScopeRule, type ScopedRoute } from './route-scope';

// ADR 0008 decision 2, threat model C9 (#466): every route registered on the Hono app declares a scope rule, and the
// rule holds — a second account sees nothing of the first across every route, and a route added without a row fails
// here before it ships. RR12: the chokepoint is this spec plus `projects/lookup.ts`.

function normalised(path: string): string {
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

const registered: readonly string[] = [
  ...new Set(
    createApiApp()
      .routes.filter((route) => route.method !== 'ALL' && route.path.startsWith('/api/'))
      .map((route) => `${route.method} ${normalised(route.path)}`),
  ),
];

const ofRule = (rule: ScopeRule): ScopedRoute[] =>
  (Object.keys(ROUTE_SCOPES) as ScopedRoute[]).filter((route) => ROUTE_SCOPES[route] === rule);

/** The problem slug of a JSON problem answer; `null` for anything else (a 204, a file, a plain body). */
async function slugOf(response: Response): Promise<string | null> {
  if (!(response.headers.get('content-type') ?? '').includes('json')) {
    return null;
  }
  const body: unknown = await response.clone().json();
  return isProblemDetails(body) ? problemSlugOf(body.type) : null;
}

/** A GitHub that answers nothing, so a route that reaches it fails fast and never with a project's data. */
const github = () => new ApiGitHub({ fetch: stubGitHub(() => json(404, { message: 'Not Found' })).fetch });

function concrete(route: string, slug: string): { method: string; path: string } {
  const [method = '', pattern = ''] = route.split(' ');
  return { method, path: pattern.replace(':slug', slug).replace(/:[a-z]+/g, '1') };
}

describe('the deny-by-default route inventory', () => {
  it('finds the registered routes (the inventory is not vacuous)', () => {
    expect(registered).toEqual(
      expect.arrayContaining([
        'GET /api/v1/needs-you',
        'GET /api/v1/overview',
        // #1162: analytics over the scope's projects and its drill-down.
        'GET /api/v1/analytics',
        'GET /api/v1/analytics/items',
        // #1327 S2: the decision log and one entry.
        'GET /api/v1/decisions',
        'GET /api/v1/decisions/:id',
        // #1327 S4: the owner's one-time decision import.
        'GET /api/v1/projects/:slug/decisions/import',
        'POST /api/v1/projects/:slug/decisions/import',
        'POST /api/v1/projects/:slug/decisions/import/stop',
        'GET /api/v1/github/installation/repositories',
        'PUT /api/v1/push/subscriptions',
        'GET /api/v1/environment/status',
        'GET /api/v1/accounts/:id/audit',
        // #687: the team configuration, every route of ADR 0009 d.9.
        'GET /api/v1/projects/:slug/team-config',
        'PUT /api/v1/projects/:slug/team-config',
        'POST /api/v1/projects/:slug/team-config/reset',
        'POST /api/v1/projects/:slug/team-config/import',
        'GET /api/v1/projects/:slug/team-config/revisions',
        'GET /api/v1/projects/:slug/team-config/revisions/:n',
        'GET /api/v1/projects/:slug/team-config/resolved',
        // #1039: console-driven orchestration, every route of slice 1a.
        'POST /api/v1/projects/:slug/orchestration/start',
        'POST /api/v1/projects/:slug/orchestration/stop',
        // #1035: Continue of a run that waits for the owner.
        'POST /api/v1/projects/:slug/orchestration/continue',
        'GET /api/v1/projects/:slug/orchestration',
        'POST /api/v1/projects/:slug/jobs/:id/children',
        'GET /api/v1/projects/:slug/jobs/:id/children',
        'POST /api/v1/projects/:slug/jobs/:id/cancel',
      ]),
    );
  });

  it.each(registered)('%s declares a scope rule', (route) => {
    expect(
      ROUTE_SCOPES[route as ScopedRoute],
      `add ${route} to ROUTE_SCOPES with its scope rule`,
    ).toBeDefined();
  });

  it('lists no route that is not registered', () => {
    expect(Object.keys(ROUTE_SCOPES).filter((route) => !registered.includes(route))).toEqual([]);
  });

  it('gives every :slug route the project rule', () => {
    const slugRoutes = registered.filter((route) => route.includes('/projects/:slug'));
    expect(slugRoutes.length).toBeGreaterThan(0);
    expect(slugRoutes.filter((route) => ROUTE_SCOPES[route as ScopedRoute] !== 'project')).toEqual([]);
  });

  it('matches the router’s path, HEAD as GET, and nothing it does not list', () => {
    expect(routeScopeOf('GET', '/api/v1/projects/acme/items/TC-1')).toEqual({
      route: 'GET /api/v1/projects/:slug/items/:key',
      rule: 'project',
    });
    expect(routeScopeOf('HEAD', '/api/v1/overview')?.rule).toBe('projects');
    expect(routeScopeOf('GET', '/api/v1/projects/a/b/items')).toBeNull();
    expect(routeScopeOf('DELETE', '/api/v1/overview')).toBeNull();
    expect(routeScopeOf('GET', '/api/v1/nope')).toBeNull();
  });

  // The chokepoint at run time: an unknown path and an unknown method answer the same 404 for every identity.
  it('refuses a path the inventory does not list before any route code, for the owner too', async () => {
    const response = await send('GET', '/api/v1/projects/x/unlisted');
    expect(response.status).toBe(404);
    expect(await slugOf(response)).toBe('not-found');
  });
});

describe('account scope on every route (threat model C9, RR12)', () => {
  let other: SessionUser;

  beforeAll(async () => {
    other = await seedSessionUser('owner');
  });

  // A user of account B against a project of account A must be told exactly what it is told for a slug that does
  // not exist — the same status and the same problem type — so nothing behind a slug is enumerable. The owner of A
  // (the local bypass) is never told `project-not-found` for it.
  describe.each(ofRule('project'))('%s', (route) => {
    it('answers a user of another account as it answers a slug that does not exist', async () => {
      const project = await seedTrackerProject();
      const { method, path } = concrete(route, project.slug);
      const nowhere = concrete(route, 'zz-no-such-project');
      const body = method === 'GET' ? undefined : {};

      const crossAccount = await sendAsSession(other, method, path, body, { github: github() });
      const unknown = await sendAsSession(other, nowhere.method, nowhere.path, body, { github: github() });

      expect(crossAccount.status, 'never a success for another account').toBeGreaterThanOrEqual(400);
      expect([crossAccount.status, await slugOf(crossAccount)]).toEqual([
        unknown.status,
        await slugOf(unknown),
      ]);
      expect([403, 404]).toContain(crossAccount.status);
    });

    it('does not answer project-not-found to the project’s own account', async () => {
      const project = await seedTrackerProject();
      const { method, path } = concrete(route, project.slug);
      // The owner through the local bypass, with the GitHub stub: a GitHub-backed read must never reach the network.
      const response = await fetchApi(path, localEnv(), {
        method,
        headers: {
          'Sec-Fetch-Site': 'same-origin',
          'Content-Type': 'application/json',
          'Idempotency-Key': newKey(),
        },
        ...(method === 'GET' ? {} : { body: '{}' }),
        github: github(),
      });
      expect(await slugOf(response)).not.toBe('project-not-found');
    });

    it('never succeeds for a job of another project', async () => {
      const project = await seedTrackerProject();
      const { method, path } = concrete(route, project.slug);
      const response = await send(method as 'GET', path, method === 'GET' ? undefined : {}, {
        job: { ...jobActor('pm'), projectSlug: 'zz-other-project' },
      });
      expect([403, 404]).toContain(response.status);
    });
  });

  describe('listings show the scope’s projects only', () => {
    it.each([
      'GET /api/v1/projects',
      'GET /api/v1/needs-you',
      'GET /api/v1/overview',
      'GET /api/v1/analytics',
    ] as const)('%s', async (route) => {
      const theirs = await seedTrackerProject();
      // A repository name that does not carry the slug, so the check is on names as well as slugs (#482 QA).
      const hiddenRepo = `hidden-org/${crypto.randomUUID().slice(0, 8)}`;
      await env.DB.prepare('UPDATE projects SET repo = ?2 WHERE slug = ?1')
        .bind(theirs.slug, hiddenRepo)
        .run();
      const mine = await seedAccountProject(other.account, { tracker: 'console' });
      const { method, path } = concrete(route, '');

      const response = await sendAsSession(other, method, path, undefined, { github: github() });
      const text = await response.text();

      expect(response.status).toBe(200);
      expect(text).toContain(mine.slug);
      expect(text).not.toContain(theirs.slug);
      expect(text).not.toContain(hiddenRepo);
      expect(text).not.toContain('hidden-org');
    });

    it('GET /api/v1/projects?include=archived', async () => {
      const theirs = await seedTrackerProject();
      const response = await sendAsSession(other, 'GET', '/api/v1/projects?include=archived');
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain(theirs.slug);
    });

    // The environment map and the installation list are the environment owner's (ownerOnlyMiddleware, T-4 binds
    // them per user); a session user gets the same 403 as the service identity, with no slug in it.
    it.each(['GET /api/v1/environment/status', 'GET /api/v1/github/installation/repositories'] as const)(
      '%s names no project or repository of another account',
      async (route) => {
        const theirs = await seedTrackerProject();
        const { method, path } = concrete(route, '');
        const response = await sendAsSession(other, method, path, undefined, { github: github() });
        expect(response.status).toBe(403);
        expect(await slugOf(response)).toBe('owner-only');
        const text = await response.text();
        expect(text).not.toContain(theirs.slug);
        expect(text).not.toContain('acme/');
        expect(text).not.toContain('repositories');
      },
    );

    it('a job lists its own project only', async () => {
      const theirs = await seedTrackerProject();
      const own = await seedTrackerProject();
      for (const path of [
        '/api/v1/projects',
        '/api/v1/needs-you',
        '/api/v1/overview',
        '/api/v1/analytics',
        '/api/v1/analytics/items?metric=merged',
        '/api/v1/decisions',
        '/api/v1/decisions/1',
      ]) {
        const response = await send('GET', path, undefined, {
          job: { ...jobActor('pm'), projectSlug: own.slug },
        });
        // Off the matrix, a job is refused before the listing (#444); the listing never names another project.
        expect(response.status).toBe(403);
        expect(await response.text()).not.toContain(theirs.slug);
      }
    });
  });

  describe('own-user routes', () => {
    it.each(ofRule('own-user'))('%s refuses a session user with 403 owner-only until T-4', async (route) => {
      const { method, path } = concrete(route, '');
      const response = await sendAsSession(other, method, path, method === 'GET' ? undefined : {});
      expect(response.status).toBe(403);
      expect(await slugOf(response)).toBe('owner-only');
    });

    it.each(ofRule('own-user'))('%s refuses a job and the service identity', async (route) => {
      const { method, path } = concrete(route, '');
      const job = await send(method as 'GET', path, method === 'GET' ? undefined : {}, {
        job: jobActor('pm'),
      });
      expect(job.status).toBe(403);
      const service = await sendAsService(method, path, method === 'GET' ? undefined : {});
      expect(service.status).toBe(403);
    });
  });

  // #793: push devices are per user; any account owner's session reaches the routes, over their own rows.
  describe('own-devices routes', () => {
    it('lists the push routes', () => {
      expect(ofRule('own-devices')).toEqual(
        expect.arrayContaining(['PUT /api/v1/push/subscriptions', 'POST /api/v1/push/test']),
      );
    });

    it.each(ofRule('own-devices'))('%s admits a session user who owns an account', async (route) => {
      const { method, path } = concrete(route, '');
      const response = await sendAsSession(other, method, path, method === 'GET' ? undefined : {});
      expect(response.status, route).not.toBe(403);
    });

    it.each(ofRule('own-devices'))('%s refuses a member with 403 account-owner-only', async (route) => {
      const member = await seedSessionUser('member');
      const { method, path } = concrete(route, '');
      const response = await sendAsSession(member, method, path, method === 'GET' ? undefined : {});
      expect(response.status).toBe(403);
      expect(await slugOf(response)).toBe('account-owner-only');
    });

    it.each(ofRule('own-devices'))('%s refuses a job and the service identity', async (route) => {
      const { method, path } = concrete(route, '');
      const job = await send(method as 'GET', path, method === 'GET' ? undefined : {}, {
        job: jobActor('pm'),
      });
      expect(job.status).toBe(403);
      const service = await sendAsService(method, path, method === 'GET' ? undefined : {});
      expect(service.status).toBe(403);
      expect(await slugOf(service)).toBe('owner-only');
    });
  });

  describe('held-device routes', () => {
    it('lists the release of a push subscription alone', () => {
      expect(ofRule('held-device')).toEqual(['POST /api/v1/push/release']);
    });

    it.each(ofRule('held-device'))('%s admits a member, and no job or service identity', async (route) => {
      const { method, path } = concrete(route, '');
      const member = await sendAsSession(await seedSessionUser('member'), method, path, {});
      expect(member.status).toBe(422);
      const job = await send(method as 'POST', path, {}, { job: jobActor('pm') });
      expect(job.status).toBe(403);
      const service = await sendAsService(method, path, {});
      expect(service.status).toBe(403);
      expect(await slugOf(service)).toBe('owner-only');
    });
  });

  // #793 slice 4: the notice inbox is per user over the accounts they own; a member is refused as on the push routes.
  describe('own-notices routes', () => {
    it('lists the notice routes', () => {
      expect(ofRule('own-notices')).toEqual([
        'GET /api/v1/notices',
        'POST /api/v1/notices/read-all',
        'POST /api/v1/notices/:id/read',
      ]);
    });

    it.each(ofRule('own-notices'))('%s admits a session user who owns an account', async (route) => {
      const { method, path } = concrete(route, '');
      const response = await sendAsSession(other, method, path, method === 'GET' ? undefined : {});
      expect(response.status, route).not.toBe(403);
    });

    it.each(ofRule('own-notices'))('%s refuses a member with 403 account-owner-only', async (route) => {
      const member = await seedSessionUser('member');
      const { method, path } = concrete(route, '');
      const response = await sendAsSession(member, method, path, method === 'GET' ? undefined : {});
      expect(response.status).toBe(403);
      expect(await slugOf(response)).toBe('account-owner-only');
    });

    it.each(ofRule('own-notices'))('%s refuses a job and the service identity', async (route) => {
      const { method, path } = concrete(route, '');
      const job = await send(method as 'GET', path, method === 'GET' ? undefined : {}, {
        job: jobActor('pm'),
      });
      expect(job.status).toBe(403);
      const service = await sendAsService(method, path, method === 'GET' ? undefined : {});
      expect(service.status).toBe(403);
      expect(await slugOf(service)).toBe('owner-only');
    });
  });

  describe('account routes', () => {
    it.each(ofRule('account'))(
      '%s is unreachable for a job and answers the service identity 404',
      async (route) => {
        const [method = '', pattern = ''] = route.split(' ');
        const path = pattern
          .replace(':id', other.account.id)
          .replace(/:[a-z]+/g, '01M6YSNJ0000000000000RUNR1');
        const job = await send(method as 'GET', path, undefined, { job: jobActor('pm') });
        expect(job.status).toBe(403);
        const service = await sendAsService(method, path);
        expect(service.status).toBe(404);
        expect(await slugOf(service)).toBe('account-not-found');
      },
    );

    it.each(ofRule('account').filter((route) => route.includes('/runners/:runner')))(
      '%s answers another account’s runner as it answers one that does not exist',
      async (route) => {
        const [method = '', pattern = ''] = route.split(' ');
        const theirs = await enrolRunner(OWNER_ACCOUNT_ID);
        const body = method === 'GET' ? undefined : { allowedProjects: [] };
        const foreign = await sendAsSession(
          other,
          method,
          pattern.replace(':id', other.account.id).replace(':runner', theirs.id),
          body,
        );
        const unknown = await sendAsSession(
          other,
          method,
          pattern.replace(':id', other.account.id).replace(':runner', '01M6YSNJ0000000000000NOPE1'),
          body,
        );
        expect(foreign.status).toBe(404);
        expect([foreign.status, await slugOf(foreign)]).toEqual([unknown.status, await slugOf(unknown)]);
      },
    );
  });

  // The runner's door (#467): the JWT alone mints `runner`, and nothing else reaches a `runner` route — not the
  // local owner, not a session, not a job, not the service identity (the auth seam answers 401 before the rule).
  describe('runner routes', () => {
    it.each(ofRule('runner'))('%s refuses every identity but a runner', async (route) => {
      const { method, path } = concrete(route, '');
      const body = method === 'GET' ? undefined : {};
      for (const [response, slug] of [
        [await send(method as 'GET', path, body), 'runner-jwt-missing'],
        [await sendAsSession(other, method, path, body, {}, localEnv()), 'runner-jwt-missing'],
        // The job stand-in is a bearer, read as a would-be runner JWT and refused as one.
        [await send(method as 'GET', path, body, { job: jobActor('pm') }), 'runner-jwt-invalid'],
        [await sendAsService(method, path, body), 'runner-jwt-missing'],
      ] as const) {
        expect(response.status).toBe(401);
        expect(await slugOf(response)).toBe(slug);
      }
      // A runner is admitted: whatever the route then says about the placeholder id, it is never the door's 401/403.
      const runner = await enrolRunner(OWNER_ACCOUNT_ID);
      expect([401, 403]).not.toContain((await sendAsRunner(runner, method, path, body)).status);
    });

    it('lists exactly the identity-less calls of the runner door under the enrolment rule (#668, #634)', () => {
      expect(ofRule('enrolment')).toEqual([
        'POST /api/v1/runner/enrol',
        'POST /api/v1/runner/oidc-exchange',
        'POST /api/v1/runner/enrol/start',
        'POST /api/v1/runner/enrol/poll',
      ]);
    });

    it.each(ofRule('enrolment'))(
      '%s is open to the enrolment identity only, judged by the code',
      async (route) => {
        const { method, path } = concrete(route, '');
        // A session cookie or the owner's bypass grants nothing here: the body's code decides (422 without one).
        const asOwner = await send(method as 'GET', path, {});
        expect(asOwner.status).toBe(422);
        const asSession = await sendAsSession(other, method, path, {}, {}, localEnv());
        expect(asSession.status).toBe(422);
      },
    );

    it('never lets a runner reach a project, listing, own-user or account route with its JWT', async () => {
      const runner = await enrolRunner(OWNER_ACCOUNT_ID);
      for (const route of [
        ...ofRule('project'),
        ...ofRule('projects'),
        ...ofRule('own-user'),
        ...ofRule('own-devices'),
        ...ofRule('held-device'),
        ...ofRule('account'),
      ]) {
        const [method = '', pattern = ''] = route.split(' ');
        const path = pattern
          .replace(':slug', 'zz-slug')
          .replace(':id', OWNER_ACCOUNT_ID)
          .replace(/:[a-z]+/g, '1');
        const response = await sendAsRunner(runner, method, path, method === 'GET' ? undefined : {});
        expect(response.status, route).toBe(401);
      }
    });
  });
});
