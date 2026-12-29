import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  TEAM_CONFIG_PRESET_ROLES,
  TEAM_CONFIG_SCHEMA,
  isResolvedTeamConfig,
  type ClaimResponse,
  type ResolvedTeamConfigDto,
  type TeamConfigDto,
  type TeamConfigImportDto,
  type TeamConfigRevisionDto,
  type TeamConfigRevisionListDto,
} from '@shared/contracts';
import type { PushNotification } from '@worker/push';
import { FakePushService } from '@worker/push/testing';
import { ApiGitHub } from '../github';
import { json } from '../testing/github-kit';
import { accountNoticesOf, seedPushDevice } from '../testing/push-kit';
import {
  enqueueJob,
  enrolRunner,
  inOneRateWindow,
  seedClaimedJob,
  sendAsJob,
  sendAsRunner,
} from '../testing/runner-kit';
import {
  seedAccount,
  seedAccountProject,
  seedMembership,
  seedSessionUser,
  seedUser,
  sendAsSession,
} from '../testing/session-kit';
import {
  jobActor,
  pullRequestsGitHub,
  seedTrackerProject,
  send,
  sendAsService,
  slugOf,
  type SeededProject,
} from '../testing/tracker-kit';
import { IMPORTS_PER_WINDOW, auditPathsOf } from './team-config';

// #687 (ADR 0009 d.9; threat model C12): the team-config routes through the whole app — the auth seam, CSRF, the route
// matrix and the scoped lookup all run.

const P = '/api/v1/projects';
const base = (project: SeededProject): string => `${P}/${project.slug}/team-config`;
const doc = (members: Record<string, unknown> = {}) => ({ schema: TEAM_CONFIG_SCHEMA, ...members });

async function put(
  project: SeededProject,
  config: unknown,
  ifMatch: string,
  extra: Record<string, unknown> = {},
): Promise<Response> {
  return send('PUT', base(project), { config, ...extra }, { ifMatch });
}

async function saved(project: SeededProject, config: unknown, ifMatch = '"0"'): Promise<TeamConfigDto> {
  const response = await put(project, config, ifMatch);
  if (response.status !== 200) {
    throw new Error(`saving answered ${String(response.status)}: ${await response.text()}`);
  }
  return (await response.json()) as TeamConfigDto;
}

async function auditRows(slug: string): Promise<{ actor: string; details: string }[]> {
  const { results } = await env.DB.prepare(
    `SELECT actor, details FROM audit_events WHERE kind = 'team-config.changed' AND target = ?1 ORDER BY id`,
  )
    .bind(slug)
    .all<{ actor: string; details: string }>();
  return results;
}

/** Every key of a JSON value, at any depth. */
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(keysOf);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, member]) => [key, ...keysOf(member)]);
  }
  return [];
}

/** Every primitive value of a JSON value, at any depth. */
function leavesOf(value: unknown): unknown[] {
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap(leavesOf);
  }
  return [value];
}

/**
 * No budget field and none of the amounts anywhere in a member's DTO. Judged on the parsed value: a substring of the
 * serialized body also matches ids and timestamps (#1456).
 */
function expectNoBudgetAmount(dto: unknown, ...amounts: number[]): void {
  expect(keysOf(dto).filter((key) => /budget|monthly_usd/i.test(key))).toEqual([]);
  const leaves = leavesOf(dto);
  for (const amount of amounts) {
    expect(leaves).not.toContain(amount);
    expect(leaves).not.toContain(String(amount));
  }
}

const CREDENTIAL_KEYS = /credential|token|^kind$|secret|password|api_?key/i;

describe('GET …/team-config', () => {
  it('answers recommended for a project with no document, revision 0, with its ETag', async () => {
    const project = await seedTrackerProject();
    const response = await send('GET', base(project));
    expect(response.status).toBe(200);
    expect(response.headers.get('ETag')).toBe('"0"');
    const body = (await response.json()) as TeamConfigDto;
    expect(body).toMatchObject({
      config: null,
      revision: 0,
      preset: 'recommended',
      budget: { monthly_usd: null },
      updatedAt: null,
    });
    expect(body.resolved.access).toEqual({ source: 'subscription' });
    expect(body.resolved.roles).toEqual(TEAM_CONFIG_PRESET_ROLES.recommended);
  });

  it('is read by a member of the account as well, who is told they cannot manage it (#688)', async () => {
    const project = await seedTrackerProject();
    const member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    const response = await sendAsSession(member, 'GET', base(project));
    expect(response.status).toBe(200);
    expect(((await response.json()) as TeamConfigDto).canManage).toBe(false);
  });

  it('tells the owner they can manage it, and that a subscription is open with no hosted path (#688)', async () => {
    const project = await seedTrackerProject();
    const body = (await (await send('GET', base(project))).json()) as TeamConfigDto;
    expect(body).toMatchObject({ canManage: true, subscriptionBlocked: false, updatedByName: null });
  });

  it('names the author by login, never by email, and the owner identity by none (#688)', async () => {
    const account = await seedAccount();
    const owner = await seedSessionUser('owner');
    await seedMembership(account.id, owner.userId, 'owner');
    await env.DB.prepare(`UPDATE users SET email = 'owner@example.test' WHERE id = ?1`)
      .bind(owner.userId)
      .run();
    const { slug } = await seedAccountProject(account, { tracker: 'console' });
    const path = `${P}/${slug}/team-config`;
    const put = await sendAsSession(
      owner,
      'PUT',
      path,
      { config: doc({ access: { source: 'api_key' } }) },
      { headers: { 'If-Match': '"0"' } },
    );
    expect(put.status).toBe(200);
    const body = (await put.json()) as TeamConfigDto;
    const login = (
      await env.DB.prepare(`SELECT login FROM users WHERE id = ?1`)
        .bind(owner.userId)
        .first<{ login: string }>()
    )?.login;
    expect(body.updatedByName).toBe(login);
    expect(JSON.stringify(body)).not.toContain('owner@example.test');

    // The history names the same author by login on the list and on the revision, never by email (#688 slice 2).
    const list = await sendAsSession(owner, 'GET', `${path}/revisions`);
    const listed = (await list.json()) as TeamConfigRevisionListDto;
    expect(listed.revisions.map((revision) => revision.createdByName)).toEqual([login]);
    const one = await sendAsSession(owner, 'GET', `${path}/revisions/1`);
    const revision = (await one.json()) as TeamConfigRevisionDto;
    expect(revision.createdByName).toBe(login);
    expect(JSON.stringify([listed, revision])).not.toContain('owner@example.test');
  });

  it("carries the current revision's reason as stored text, null before any revision or without one (#688)", async () => {
    const project = await seedTrackerProject();
    expect(((await (await send('GET', base(project))).json()) as TeamConfigDto).reason).toBeNull();
    const reason = '<img src=x onerror=alert(1)> QA on Sonnet';
    const saved = await send(
      'PUT',
      base(project),
      { config: doc({ access: { source: 'api_key' } }), reason },
      { ifMatch: '"0"' },
    );
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as TeamConfigDto).reason).toBe(reason);
    expect(((await (await send('GET', base(project))).json()) as TeamConfigDto).reason).toBe(reason);
    const next = await send(
      'PUT',
      base(project),
      { config: doc({ access: { source: 'api_key' }, language: 'en' }) },
      { ifMatch: '"1"' },
    );
    expect(((await next.json()) as TeamConfigDto).reason).toBeNull();
  });
});

describe('PUT …/team-config', () => {
  it('saves revision 1 over If-Match "0", answering the new view and ETag', async () => {
    const project = await seedTrackerProject();
    const response = await put(project, doc({ preset: 'economy', access: { source: 'api_key' } }), '"0"');
    expect(response.status).toBe(200);
    expect(response.headers.get('ETag')).toBe('"1"');
    const body = (await response.json()) as TeamConfigDto;
    expect(body.revision).toBe(1);
    expect(body.preset).toBe('economy');
    expect(body.resolved.access.source).toBe('api_key');
    expect(body.resolved.roles.dev.model).toBe('claude-sonnet-5');
    expect(body.updatedBy).toBe('local-owner');
  });

  it('stores the access source it had when the document names none', async () => {
    const project = await seedTrackerProject();
    const body = await saved(project, doc());
    expect(body.config?.access).toEqual({ source: 'subscription' });
  });

  it('answers 428 without If-Match, and 412 team-config-stale for an old or a future revision, writing nothing', async () => {
    const project = await seedTrackerProject();
    const missing = await send('PUT', base(project), { config: doc() });
    expect(missing.status).toBe(428);
    expect(await slugOf(missing)).toBe('team-config-version-required');
    await saved(project, doc());
    for (const ifMatch of ['"0"', '"5"']) {
      const stale = await put(project, doc({ preset: 'max' }), ifMatch);
      expect(stale.status).toBe(412);
      expect(await slugOf(stale)).toBe('team-config-stale');
    }
    expect(await auditRows(project.slug)).toHaveLength(1);
  });

  it('gives two concurrent PUTs with the same If-Match one 200 and one 412', async () => {
    const project = await seedTrackerProject();
    await saved(project, doc());
    const statuses = await Promise.all([
      put(project, doc({ preset: 'max' }), '"1"'),
      put(project, doc({ preset: 'economy' }), '"1"'),
    ]);
    expect(statuses.map((response) => response.status).sort()).toEqual([200, 412]);
    expect(await auditRows(project.slug)).toHaveLength(2);
  });

  it.each([
    ['an unknown top-level key', doc({ budgets: {} }), 'budgets'],
    ['an unknown role', doc({ roles: { intern: {} } }), 'roles.intern'],
    ['an unknown nested key', doc({ gates: { qa: 'always', extra: 1 } }), 'gates.extra'],
    ['security’s enabled', doc({ roles: { security: { enabled: true } } }), 'roles.security.enabled'],
    ['a never-off role switched off', doc({ roles: { pm: { enabled: false } } }), 'roles.pm.enabled'],
    ['a model outside the allow-list', doc({ roles: { dev: { model: 'opus' } } }), 'roles.dev.model'],
    ['a numeric string', doc({ roles: { dev: { max_turns: '400' } } }), 'roles.dev.max_turns'],
  ])('refuses %s with 422 team-config-invalid naming the path', async (_, config, field) => {
    const project = await seedTrackerProject();
    const response = await put(project, config, '"0"');
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      type: expect.stringContaining('team-config-invalid') as unknown,
      field,
    });
    expect(await auditRows(project.slug)).toHaveLength(0);
  });

  it('refuses another schema with 422 team-config-schema', async () => {
    const project = await seedTrackerProject();
    const response = await put(project, { schema: 'team-config/v2' }, '"0"');
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      type: expect.stringContaining('team-config-schema') as unknown,
      field: 'schema',
    });
  });

  it('refuses a body member other than config and reason, and a reason over 500 characters', async () => {
    const project = await seedTrackerProject();
    const extra = await put(project, doc(), '"0"', { revision: 3 });
    expect(await extra.json()).toMatchObject({ field: 'body' });
    const long = await put(project, doc(), '"0"', { reason: 'x'.repeat(501) });
    expect(long.status).toBe(422);
    expect(await long.json()).toMatchObject({ field: 'reason' });
    expect((await put(project, doc(), '"0"', { reason: 'x'.repeat(500) })).status).toBe(200);
  });

  it('refuses a cross-origin PUT (CSRF) before it writes', async () => {
    const project = await seedTrackerProject();
    const response = await send(
      'PUT',
      base(project),
      { config: doc() },
      { ifMatch: '"0"', headers: { 'Sec-Fetch-Site': 'cross-site' } },
    );
    expect(response.status).toBe(403);
    expect(await slugOf(response)).toBe('csrf');
    expect(await auditRows(project.slug)).toHaveLength(0);
  });

  it('answers 403 owner-only to a member, a job of every role and the service identity', async () => {
    const project = await seedTrackerProject();
    const member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    const memberResponse = await sendAsSession(
      member,
      'PUT',
      base(project),
      { config: doc() },
      { headers: { 'If-Match': '"0"' } },
    );
    expect(await slugOf(memberResponse)).toBe('owner-only');
    for (const role of ['orchestrator', 'pm', 'dev', 'security']) {
      const response = await send(
        'PUT',
        base(project),
        { config: doc() },
        { ifMatch: '"0"', job: jobActor(role) },
      );
      expect(response.status, role).toBe(403);
      expect(await slugOf(response), role).toBe('owner-only');
    }
    const service = await sendAsService('PUT', base(project), { config: doc() });
    expect(await slugOf(service)).toBe('owner-only');
    expect(await auditRows(project.slug)).toHaveLength(0);
  });
});

describe('the audit row of a change (threat model C12 row 3)', () => {
  it('holds only revision_from, revision_to and the changed paths, never a value', async () => {
    const project = await seedTrackerProject();
    const sentinel = `SENTINEL${crypto.randomUUID().replaceAll('-', '')}`;
    await saved(
      project,
      doc({ gates: { code_paths: [`${sentinel}/**`] }, roles: { dev: { model: 'claude-fable-5-1' } } }),
    );
    const [row] = await auditRows(project.slug);
    expect(row?.details).not.toContain(sentinel);
    expect(row?.details).not.toContain('claude-fable-5-1');
    const details = JSON.parse(row?.details ?? '{}') as Record<string, unknown>;
    expect(Object.keys(details).sort()).toEqual(['paths', 'revision_from', 'revision_to']);
    expect(details).toEqual({
      revision_from: 0,
      revision_to: 1,
      paths: ['access.source', 'gates.code_paths', 'roles.dev.model', 'schema'],
    });
  });

  it('names a large change by its sections rather than growing past the bound', () => {
    const diff = Array.from({ length: 40 }, (_, i) => ({
      path: `roles.r${String(i % 14)}.max_turns${String(i)}`,
    }));
    const paths = auditPathsOf(diff);
    expect(paths.length).toBeLessThanOrEqual(32);
    expect(paths).toContain('roles.r0');
  });

  it('redacts the reason before it is stored', async () => {
    const project = await seedTrackerProject();
    // Built at run time so no token-shaped literal is in the repository.
    const token = ['ghp', 'A'.repeat(36)].join('_');
    expect((await put(project, doc(), '"0"', { reason: `rotate after ${token} leaked` })).status).toBe(200);
    const revision = (await (
      await send('GET', `${base(project)}/revisions/1`)
    ).json()) as TeamConfigRevisionDto;
    expect(revision.reason).not.toContain(token);
    expect(revision.reason).toContain('rotate after');
  });
});

describe('access source and placement (ADR 0009 d.3, threat model C12 row 6)', () => {
  async function hostedRunner(accountId = OWNER_ACCOUNT_ID): Promise<string> {
    const id = `01M6YSNJ0000000000HXST${String(Math.floor(Math.random() * 9000) + 1000)}`;
    await env.DB.prepare(
      `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, hosted, isolation, allowed_projects, version, enrolled_at)
       VALUES (?1, ?2, 'hosted', ?3, '{"local":false,"maxConcurrency":1}', 1, 'container', '[]', '0.1.0', '2026-11-16T00:00:00.000Z')`,
    )
      .bind(id, accountId, JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'h'.repeat(43) }))
      .run();
    return id;
  }

  it('refuses a subscription save while a hosted runner is admitted, and the reverse placement change', async () => {
    const account = await seedAccount();
    const owner = await seedSessionUser('owner');
    await seedMembership(account.id, owner.userId, 'owner');
    const { slug } = await seedAccountProject(account, { tracker: 'console', repoId: 912_345 });
    const path = `${P}/${slug}/team-config`;
    const hosted = await hostedRunner(account.id);

    const refused = await sendAsSession(
      owner,
      'PUT',
      path,
      { config: doc({ access: { source: 'subscription' } }) },
      { headers: { 'If-Match': '"0"' } },
    );
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      type: expect.stringContaining('access-source-hosted') as unknown,
      field: 'access.source',
    });

    // The read says so, for Settings to show the choice disabled with its reason (#688).
    const blockedOf = async (): Promise<boolean> =>
      ((await (await sendAsSession(owner, 'GET', path)).json()) as TeamConfigDto).subscriptionBlocked;
    expect(await blockedOf()).toBe(true);

    // Pinned to a self-hosted runner, a subscription is fine; then pointing the placement at the hosted one is refused.
    const mac = await enrolRunner(account.id, { allowedProjects: [slug], as: owner });
    expect(
      (await sendAsSession(owner, 'PUT', `${P}/${slug}/runner-policy`, { mode: 'pinned', runner: mac.id }))
        .status,
    ).toBe(200);
    expect(await blockedOf()).toBe(false);
    expect(
      (
        await sendAsSession(
          owner,
          'PUT',
          path,
          { config: doc({ access: { source: 'subscription' } }) },
          { headers: { 'If-Match': '"0"' } },
        )
      ).status,
    ).toBe(200);
    const reverse = await sendAsSession(owner, 'PUT', `${P}/${slug}/runner-policy`, {
      mode: 'pinned',
      runner: hosted,
    });
    expect(reverse.status).toBe(422);
    expect(await slugOf(reverse)).toBe('access-source-hosted');
    const accountDefault = await sendAsSession(owner, 'PUT', `/api/v1/accounts/${account.id}/runner-policy`, {
      mode: 'any',
    });
    expect(accountDefault.status).toBe(200);
    expect((await sendAsSession(owner, 'PUT', `${P}/${slug}/runner-policy`, null)).status).toBe(422);

    // On an API key the hosted runner is allowed.
    expect(
      (
        await sendAsSession(
          owner,
          'PUT',
          path,
          { config: doc({ access: { source: 'api_key' } }) },
          { headers: { 'If-Match': '"1"' } },
        )
      ).status,
    ).toBe(200);
    expect(
      (await sendAsSession(owner, 'PUT', `${P}/${slug}/runner-policy`, { mode: 'pinned', runner: hosted }))
        .status,
    ).toBe(200);
  });
});

describe('two accounts (threat model C12 row 2, C9)', () => {
  const ROUTES = [
    ['GET', ''],
    ['PUT', ''],
    ['POST', '/reset'],
    ['POST', '/import'],
    ['GET', '/revisions'],
    ['GET', '/revisions/1'],
    ['GET', '/resolved'],
  ] as const;

  it('answers a user of A on B’s project 404 project-not-found on every route', async () => {
    const a = await seedSessionUser('owner');
    const b = await seedAccount();
    const { slug } = await seedAccountProject(b, { tracker: 'console', repoId: 912_346 });
    for (const [method, suffix] of ROUTES) {
      const response = await sendAsSession(
        a,
        method,
        `${P}/${slug}/team-config${suffix}`,
        method === 'GET' ? undefined : {},
        {
          headers: { 'If-Match': '"0"' },
        },
      );
      expect(response.status, `${method} ${suffix}`).toBe(404);
      expect(await slugOf(response)).toBe('project-not-found');
    }
  });

  it('answers a job of project X on project Y of the same account 404 project-not-found on every route', async () => {
    const x = await seedTrackerProject();
    const y = await seedTrackerProject();
    for (const [method, suffix] of ROUTES) {
      const response = await send(
        method,
        `${P}/${y.slug}/team-config${suffix}`,
        method === 'GET' ? undefined : {},
        {
          ifMatch: '"0"',
          job: { ...jobActor('pm'), projectSlug: x.slug },
        },
      );
      expect(response.status, `${method} ${suffix}`).toBe(404);
      expect(await slugOf(response)).toBe('project-not-found');
    }
  });
});

describe('…/resolved for a job (threat model C12 row 2, T2)', () => {
  it('answers the revision the claim stamped, whatever the request names', async () => {
    const project = await seedTrackerProject();
    await saved(project, doc({ preset: 'economy', access: { source: 'api_key' } }));
    const { runner, jobToken } = await seedClaimedJob(project.slug);
    await saved(project, doc({ preset: 'max', access: { source: 'api_key' } }), '"1"');
    for (const query of ['', '?revision=2', '?revision=0']) {
      const response = await sendAsJob(runner, jobToken, 'GET', `${base(project)}/resolved${query}`);
      expect(response.status).toBe(200);
      const view = (await response.json()) as ResolvedTeamConfigDto;
      expect(view.revision).toBe(1);
      expect(view.roles.dev.model).toBe(TEAM_CONFIG_PRESET_ROLES.economy.dev.model);
    }
    // The owner reads the current revision.
    expect(
      ((await (await send('GET', `${base(project)}/resolved`)).json()) as ResolvedTeamConfigDto).revision,
    ).toBe(2);
  });

  it('resolves a job claimed before any document to recommended plus the project’s access source', async () => {
    const project = await seedTrackerProject();
    const { runner, jobToken } = await seedClaimedJob(project.slug);
    await saved(project, doc({ preset: 'max', access: { source: 'api_key' } }));
    const view = (await (
      await sendAsJob(runner, jobToken, 'GET', `${base(project)}/resolved`)
    ).json()) as ResolvedTeamConfigDto;
    expect(view.revision).toBe(0);
    expect(view.roles).toEqual(TEAM_CONFIG_PRESET_ROLES.recommended);
    expect(view.access.source).toBe('api_key');
  });

  it('carries no budget, preset, reason, author, diff or credential key (key set, not a snapshot)', async () => {
    const project = await seedTrackerProject();
    await saved(project, doc({ budget: { monthly_usd: 400 } }));
    const { runner, jobToken } = await seedClaimedJob(project.slug);
    const view: unknown = await (
      await sendAsJob(runner, jobToken, 'GET', `${base(project)}/resolved`)
    ).json();
    expect(isResolvedTeamConfig(view)).toBe(true);
    expect(Object.keys(view as object).sort()).toEqual([
      'access',
      'caps',
      'cost',
      'gates',
      'language',
      'revision',
      'roles',
      'schema',
      'sprint',
    ]);
    for (const key of ['budget', 'preset', 'reason', 'created_by', 'createdBy', 'diff']) {
      expect(keysOf(view)).not.toContain(key);
    }
  });

  it.each(['', '/revisions', '/revisions/1'])(
    'refuses a job on …/team-config%s with 403 owner-only',
    async (suffix) => {
      const project = await seedTrackerProject();
      await saved(project, doc());
      const { runner, jobToken } = await seedClaimedJob(project.slug);
      const response = await sendAsJob(runner, jobToken, 'GET', `${base(project)}${suffix}`);
      expect(response.status).toBe(403);
      expect(await slugOf(response)).toBe('owner-only');
    },
  );
});

describe('no credential in any team-config DTO (threat model C12 row 6)', () => {
  it('names no credential, token or kind key in the view, the history, a revision or the claim', async () => {
    const project = await seedTrackerProject();
    await saved(project, doc({ access: { source: 'api_key' } }));
    const bodies: unknown[] = [];
    for (const path of ['', '/resolved', '/revisions', '/revisions/1']) {
      bodies.push(await (await send('GET', `${base(project)}${path}`)).json());
    }
    await enqueueJob(project.slug, { kind: 'slot-qa' });
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
    const claim = (await (
      await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})
    ).json()) as ClaimResponse;
    bodies.push(claim.teamConfig);
    expect(bodies.flatMap(keysOf).filter((key) => CREDENTIAL_KEYS.test(key))).toEqual([]);
  });
});

describe('the claim response (ADR 0009 d.7)', () => {
  it('carries the resolved view of the stamped revision; a later change applies to the next claim', async () => {
    const project = await seedTrackerProject();
    await saved(project, doc({ preset: 'economy', access: { source: 'api_key' } }));
    await enqueueJob(project.slug, { kind: 'slot-qa' });
    // Not a second slot: they share `<slug>:orchestrator` since #1039. `dev` is read below from the same view.
    await enqueueJob(project.slug, { kind: 'chat' });
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, {
      allowedProjects: [project.slug],
      enrol: { capabilities: { local: true, maxConcurrency: 2 } },
    });
    const first = (await (
      await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})
    ).json()) as ClaimResponse;
    expect(first.teamConfigRevision).toBe(1);
    expect(first.teamConfig.revision).toBe(1);
    expect(isResolvedTeamConfig(first.teamConfig)).toBe(true);
    await saved(project, doc({ preset: 'max', access: { source: 'api_key' } }), '"1"');
    const second = (await (
      await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})
    ).json()) as ClaimResponse;
    expect(second.teamConfigRevision).toBe(2);
    expect(second.teamConfig.roles.dev.model).toBe('claude-fable-5-1');
  });

  it('carries recommended and a null revision for a project with no document', async () => {
    const project = await seedTrackerProject();
    await enqueueJob(project.slug, { kind: 'slot-qa' });
    const runner = await enrolRunner(OWNER_ACCOUNT_ID, { allowedProjects: [project.slug] });
    const claim = (await (
      await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})
    ).json()) as ClaimResponse;
    expect(claim.teamConfigRevision).toBeNull();
    expect(claim.teamConfig.roles).toEqual(TEAM_CONFIG_PRESET_ROLES.recommended);
  });
});

describe('revisions', () => {
  it('lists the history oldest first with a cursor, and reads one by its number only', async () => {
    const project = await seedTrackerProject();
    await saved(project, doc());
    await saved(project, doc({ language: 'en' }), '"1"');
    const page = (await (
      await send('GET', `${base(project)}/revisions?limit=1`)
    ).json()) as TeamConfigRevisionListDto;
    expect(page.revisions.map((row) => row.revision)).toEqual([1]);
    expect(page.nextCursor).toBe(1);
    const next = (await (
      await send('GET', `${base(project)}/revisions?after=1`)
    ).json()) as TeamConfigRevisionListDto;
    expect(next.revisions).toEqual([
      expect.objectContaining({ revision: 2, paths: ['language'], reason: null }),
    ]);
    const second = (await (
      await send('GET', `${base(project)}/revisions/2`)
    ).json()) as TeamConfigRevisionDto;
    expect(second.diff).toEqual([{ path: 'language', to: 'en' }]);
    const { id } = (await env.DB.prepare(
      `SELECT id FROM team_config_revisions WHERE project_slug = ?1 AND revision = 1`,
    )
      .bind(project.slug)
      .first<{ id: string }>()) ?? { id: '' };
    for (const n of [id, '0', '3', '01', '-1']) {
      const response = await send('GET', `${base(project)}/revisions/${n}`);
      expect(response.status, n).toBe(404);
      expect(await slugOf(response)).toBe('team-config-revision-not-found');
    }
  });
});

// #1428 (ADR 0013): the budget amount is the account owner's alone. A member reads the document, its history and
// which paths changed, never the amount: no `budget` key, no `config.budget`, no `from`/`to` on a budget change.
describe('the budget amount reaches the account owner only (#1428)', () => {
  async function asRole(role: 'owner' | 'member', path: string): Promise<unknown> {
    const user = await seedSessionUser(role);
    await seedMembership(OWNER_ACCOUNT_ID, user.userId, role);
    const response = await sendAsSession(user, 'GET', path);
    expect(response.status, path).toBe(200);
    return response.json();
  }

  it('GET …/team-config: a member gets neither budget nor config.budget; the owner gets both', async () => {
    const project = await seedTrackerProject();
    await saved(project, doc({ language: 'en', budget: { monthly_usd: 300 } }));

    const member = (await asRole('member', base(project))) as TeamConfigDto;
    expect(member.canManage).toBe(false);
    expect(Object.keys(member)).not.toContain('budget');
    expect(member.config).not.toBeNull();
    expect(Object.keys(member.config ?? {})).not.toContain('budget');
    expect(member.config?.language).toBe('en');
    expectNoBudgetAmount(member, 300);

    const owner = (await asRole('owner', base(project))) as TeamConfigDto;
    expect(owner.canManage).toBe(true);
    expect(owner.budget).toEqual({ monthly_usd: 300 });
    expect(owner.config?.budget).toEqual({ monthly_usd: 300 });
  });

  it('GET …/team-config with no budget: a member is not told "no budget" either', async () => {
    const project = await seedTrackerProject();
    const member = (await asRole('member', base(project))) as TeamConfigDto;
    expect(Object.keys(member)).not.toContain('budget');
    const owner = (await asRole('owner', base(project))) as TeamConfigDto;
    expect(owner.budget).toEqual({ monthly_usd: null });
  });

  it('GET …/revisions/:n: a member gets the budget change marked ownerOnly, without values; the owner gets them', async () => {
    const project = await seedTrackerProject();
    await saved(project, doc({ budget: { monthly_usd: 300 } }));
    await saved(project, doc({ language: 'en', budget: { monthly_usd: 450 } }), '"1"');
    const path = `${base(project)}/revisions/2`;

    const member = (await asRole('member', path)) as TeamConfigRevisionDto;
    expect(Object.keys(member.config)).not.toContain('budget');
    expect(member.diff).toEqual([
      { path: 'budget.monthly_usd', ownerOnly: true },
      { path: 'language', to: 'en' },
    ]);
    expectNoBudgetAmount(member, 300, 450);

    const owner = (await asRole('owner', path)) as TeamConfigRevisionDto;
    expect(owner.config.budget).toEqual({ monthly_usd: 450 });
    expect(owner.diff).toEqual([
      { path: 'budget.monthly_usd', from: 300, to: 450 },
      { path: 'language', to: 'en' },
    ]);

    // The first revision adds the whole budget: still a path for the member, never its value.
    const first = (await asRole('member', `${base(project)}/revisions/1`)) as TeamConfigRevisionDto;
    expect(first.diff.filter((change) => change.path.startsWith('budget'))).toEqual([
      { path: 'budget.monthly_usd', ownerOnly: true },
    ]);

    // The list names paths only, as before.
    const list = (await asRole('member', `${base(project)}/revisions`)) as TeamConfigRevisionListDto;
    expect(list.revisions.at(-1)?.paths).toEqual(['budget.monthly_usd', 'language']);
  });
});

describe('POST …/team-config/reset', () => {
  it('applies a preset to every role and keeps the rest of the document', async () => {
    const project = await seedTrackerProject();
    await saved(
      project,
      doc({ preset: 'max', language: 'en', roles: { dev: { model: 'claude-sonnet-5' } } }),
    );
    const response = await send('POST', `${base(project)}/reset`, { preset: 'economy' }, { ifMatch: '"1"' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as TeamConfigDto;
    expect(body.config).toEqual({
      schema: TEAM_CONFIG_SCHEMA,
      preset: 'economy',
      language: 'en',
      access: { source: 'subscription' },
    });
    expect(body.revision).toBe(2);
  });

  it('defaults to the preset of the access source (#631: economy for an API key) and needs If-Match', async () => {
    const project = await seedTrackerProject();
    await saved(project, doc({ access: { source: 'api_key' } }));
    expect((await send('POST', `${base(project)}/reset`, {})).status).toBe(428);
    const body = (await (
      await send('POST', `${base(project)}/reset`, {}, { ifMatch: '"1"' })
    ).json()) as TeamConfigDto;
    expect(body.preset).toBe('economy');
    const invalid = await send('POST', `${base(project)}/reset`, { preset: 'custom' }, { ifMatch: '"2"' });
    expect(await invalid.json()).toMatchObject({ field: 'preset' });
  });
});

describe('POST …/team-config/import (threat model C12 row 7)', () => {
  const CONTENTS = /^\/repos\/[^/]+\/[^/]+\/contents\/\.product-team\/project\.yml$/;

  function base64Of(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (const byte of bytes) {
      binary += String.fromCharCode(byte);
    }
    return btoa(binary);
  }

  /** GitHub with the project's repository by its recorded id, and `file` as its project.yml on `dev`. */
  function gitHubWith(file: string | { readonly size: number } | null): {
    github: ApiGitHub;
    contentReads: () => URL[];
  } {
    const { github, stub } = pullRequestsGitHub(
      () => null,
      (call) => {
        if (!CONTENTS.test(call.url.pathname)) {
          return null;
        }
        if (file === null) {
          return json(404, { message: 'Not Found' });
        }
        if (typeof file !== 'string') {
          return json(200, {
            type: 'file',
            size: file.size,
            sha: 'c'.repeat(40),
            encoding: 'none',
            content: '',
          });
        }
        const content = base64Of(file);
        return json(200, {
          type: 'file',
          size: new TextEncoder().encode(file).length,
          sha: 'c'.repeat(40),
          encoding: 'base64',
          content,
        });
      },
    );
    return {
      github,
      contentReads: () =>
        stub
          .reads()
          .filter((call) => CONTENTS.test(call.url.pathname))
          .map((call) => call.url),
    };
  }

  const importAs = (project: SeededProject, github: ApiGitHub, body: unknown = {}) =>
    send('POST', `${base(project)}/import`, body, { github });

  const YML = [
    'name: Acme',
    'model: claude-fable-5-1',
    'review:',
    '  qa: never',
    '  reviewer: code',
    '  code_paths: ["apps/**", "libs/**"]',
    '  max_rework_rounds: 2',
    '  model: claude-fable-5-1',
    'caps:',
    '  burn: { dev_tasks: 4, parallel_devs: 2 }',
    'sprint:',
    '  length_days: 14',
    '  freeze_days: 2',
    'owner:',
    '  language: en',
    'access:',
    '  source: subscription',
    'budget:',
    '  monthly_usd: 100000',
    'cost:',
    '  batch_api: true',
    'roles:',
    '  dev: { model: claude-fable-5-1 }',
  ].join('\n');

  it('answers a draft for PUT from the default branch, never saving it', async () => {
    const project = await seedTrackerProject();
    const { github, contentReads } = gitHubWith(YML);
    const response = await importAs(project, github);
    expect(response.status).toBe(200);
    const body = (await response.json()) as TeamConfigImportDto;
    expect(body.draft).toEqual({
      schema: TEAM_CONFIG_SCHEMA,
      preset: 'recommended',
      gates: { qa: 'code', reviewer: 'code', code_paths: ['apps/**', 'libs/**'], max_rework_rounds: 2 },
      caps: { burn: { dev_tasks: 4, parallel_devs: 2 } },
      sprint: { length_days: 14, freeze_days: 2 },
      language: 'en',
    });
    expect(body.notes).toEqual(
      expect.arrayContaining([
        { path: 'review.qa', code: 'never-as-code' },
        { path: 'model', code: 'model-ignored' },
        { path: 'review.model', code: 'model-ignored' },
        { path: 'roles.dev.model', code: 'model-ignored' },
      ]),
    );
    expect(body.source).toEqual({ path: '.product-team/project.yml', ref: 'dev', sha: 'c'.repeat(40) });
    // Read from the registered repository on its default branch; nothing saved.
    expect(contentReads().map((url) => `${url.pathname}${url.search}`)).toEqual([
      `/repos/acme/${project.slug}/contents/.product-team/project.yml?ref=dev`,
    ]);
    expect((await (await send('GET', base(project))).json()) as TeamConfigDto).toMatchObject({
      revision: 0,
      config: null,
    });
    // The draft saves as it is.
    expect((await put(project, body.draft, '"0"')).status).toBe(200);
  });

  it('refuses an alias bomb (billion laughs) without expanding it', async () => {
    const project = await seedTrackerProject();
    const bomb = [
      'a: &a ["lol","lol","lol","lol","lol","lol","lol","lol","lol"]',
      'b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]',
      'c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]',
      'review: { qa: *c }',
    ].join('\n');
    const response = await importAs(project, gitHubWith(bomb).github);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      type: expect.stringContaining('team-config-import-invalid') as unknown,
      field: 'project.yml',
    });
  });

  it('refuses a 1 MB file before reading its content', async () => {
    const project = await seedTrackerProject();
    const response = await importAs(project, gitHubWith({ size: 1024 * 1024 }).github);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ field: 'project.yml' });
  });

  it('never reads a __proto__ key into the draft', async () => {
    const project = await seedTrackerProject();
    const yml = ['__proto__: { preset: max }', 'review:', '  __proto__: { qa: never }', '  qa: always'].join(
      '\n',
    );
    const body = (await (await importAs(project, gitHubWith(yml).github)).json()) as TeamConfigImportDto;
    expect(body.draft).toEqual({
      schema: TEAM_CONFIG_SCHEMA,
      preset: 'recommended',
      gates: { qa: 'always' },
    });
    expect(body.notes).toContainEqual({ path: 'review.__proto__', code: 'key-ignored' });
    expect(Object.getPrototypeOf(body.draft)).toBe(Object.prototype);
  });

  it('answers 422 naming the project.yml path of a value the schema refuses', async () => {
    const project = await seedTrackerProject();
    const response = await importAs(project, gitHubWith('review:\n  max_rework_rounds: 9\n').github);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ field: 'review.max_rework_rounds' });
  });

  it('answers 422 when the default branch has no project.yml', async () => {
    const project = await seedTrackerProject();
    const response = await importAs(project, gitHubWith(null).github);
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('team-config-import-invalid');
  });

  it('never reads a repository named in the body', async () => {
    const project = await seedTrackerProject();
    const { github, contentReads } = gitHubWith(YML);
    const response = await importAs(project, github, { repo: 'evil/other', ref: 'main' });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ field: 'body' });
    expect(contentReads()).toEqual([]);
  });

  it(`is limited to ${String(IMPORTS_PER_WINDOW)} imports per project per window`, async () => {
    await inOneRateWindow(async () => {
      const project = await seedTrackerProject();
      const { github } = gitHubWith('owner: { language: ru }\n');
      for (let n = 0; n < IMPORTS_PER_WINDOW; n += 1) {
        expect((await importAs(project, github)).status).toBe(200);
      }
      const limited = await importAs(project, github);
      expect(limited.status).toBe(429);
      expect(limited.headers.get('Retry-After')).not.toBeNull();
      // Another project has its own budget.
      expect((await importAs(await seedTrackerProject(), github)).status).toBe(200);
    });
  });
});

// #793 slice 3: a project switching to a subscription that `all`-scope runners serve tells every owner of the
// account — after the save took, never on a 412 — one notice per revision and one push per owner device.
describe('PUT …/team-config notifies the account owners when account-wide runners serve a new subscription (#793)', () => {
  function pushHarness(): {
    service: FakePushService;
    lines: Record<string, unknown>[];
    extra: { pushFetch: FakePushService['fetch']; logSink: (line: string) => void };
  } {
    const service = new FakePushService();
    const lines: Record<string, unknown>[] = [];
    return {
      service,
      lines,
      extra: {
        pushFetch: service.fetch,
        logSink: (line) => {
          lines.push(JSON.parse(line) as Record<string, unknown>);
        },
      },
    };
  }

  async function putAs(
    owner: Awaited<ReturnType<typeof seedSessionUser>>,
    path: string,
    source: 'subscription' | 'api_key',
    ifMatch: string,
    extra: ReturnType<typeof pushHarness>['extra'],
  ): Promise<Response> {
    return sendAsSession(
      owner,
      'PUT',
      path,
      { config: doc({ access: { source } }) },
      { headers: { 'If-Match': ifMatch }, ...extra },
    );
  }

  it('one notice and one push per owner device on hosted → subscription with an `all` runner; 412 adds none; a later switch is a new notice', async () => {
    const account = await seedAccount();
    const owner = await seedSessionUser('owner');
    await seedMembership(account.id, owner.userId, 'owner');
    const ownerB = await seedUser('owner-b');
    await seedMembership(account.id, ownerB, 'owner');
    const member = await seedUser('member');
    await seedMembership(account.id, member, 'member');
    const { slug } = await seedAccountProject(account, { tracker: 'console', repoId: 793_001 });
    // D3: with two owners an `all` runner serves the projects its enroller created.
    await env.DB.prepare('UPDATE projects SET created_by = ?2 WHERE slug = ?1')
      .bind(slug, owner.userId)
      .run();
    const runner = await enrolRunner(account.id, { projectScope: 'all', as: owner });
    // #1085: enrolling the `all` runner onto the existing project is its own notice; this case is about the save's.
    await env.DB.prepare('DELETE FROM account_notices WHERE account_id = ?1').bind(account.id).run();
    const h = pushHarness();
    const aRu = await seedPushDevice(h.service, owner.userId, 'ru');
    const bEn = await seedPushDevice(h.service, ownerB, 'en', 'web.push.apple.com');
    const memberDevice = await seedPushDevice(h.service, member, 'ru');
    const path = `${P}/${slug}/team-config`;

    const saved = await putAs(owner, path, 'subscription', '"0"', h.extra);
    expect(saved.status).toBe(200);
    const notices = await accountNoticesOf(account.id);
    expect(notices).toEqual([
      {
        id: expect.any(String) as unknown,
        dedupe_key: `subscription:${slug}:1`,
        payload: { projectSlug: slug, trigger: 'subscription', runnerCount: 1 },
      },
    ]);
    expect(h.service.deliveries.map((delivery) => delivery.endpoint).sort()).toEqual([aRu, bEn].sort());
    expect(h.service.deliveriesTo(memberDevice)).toEqual([]);
    expect((h.service.deliveriesTo(aRu)[0]?.payload as PushNotification).notification).toMatchObject({
      title: '[Dev] Новый проект на общих раннерах',
      body: `Проект «${slug}»: подробности в консоли.`,
    });
    expect((h.service.deliveriesTo(bEn)[0]?.payload as PushNotification).notification.title).toBe(
      '[Dev] New project on account-wide runners',
    );
    expect(h.service.deliveries.every((delivery) => delivery.headers.topic === notices[0]?.id)).toBe(true);
    expect(JSON.stringify(h.service.deliveries.map((delivery) => delivery.payload))).not.toContain(runner.id);
    const audit = await auditRows(slug);
    expect(JSON.parse(audit[0]?.details ?? '{}')).toMatchObject({ servedByRunners: [runner.id] });

    // The same request again is stale: nothing written, nothing pushed.
    const replay = await putAs(owner, path, 'subscription', '"0"', h.extra);
    expect(replay.status).toBe(412);
    expect(await accountNoticesOf(account.id)).toHaveLength(1);
    expect(h.service.deliveriesTo(aRu)).toHaveLength(1);

    // Away from a subscription and back: a new revision, a new, legitimate notice.
    expect((await putAs(owner, path, 'api_key', '"1"', h.extra)).status).toBe(200);
    expect(await accountNoticesOf(account.id)).toHaveLength(1);
    expect((await putAs(owner, path, 'subscription', '"2"', h.extra)).status).toBe(200);
    expect((await accountNoticesOf(account.id)).map((notice) => notice.dedupe_key)).toEqual([
      `subscription:${slug}:1`,
      `subscription:${slug}:3`,
    ]);
    expect(h.service.deliveriesTo(aRu)).toHaveLength(2);
  });

  it('with no account-wide runner serving the project: the save goes through with no notice and no push', async () => {
    const account = await seedAccount();
    const owner = await seedSessionUser('owner');
    await seedMembership(account.id, owner.userId, 'owner');
    const { slug } = await seedAccountProject(account, { tracker: 'console', repoId: 793_002 });
    await enrolRunner(account.id, { allowedProjects: [slug], as: owner });
    const h = pushHarness();
    const device = await seedPushDevice(h.service, owner.userId, 'ru');

    const saved = await putAs(owner, `${P}/${slug}/team-config`, 'subscription', '"0"', h.extra);
    expect(saved.status).toBe(200);
    expect(await accountNoticesOf(account.id)).toEqual([]);
    expect(h.service.deliveriesTo(device)).toEqual([]);
    expect(JSON.parse((await auditRows(slug))[0]?.details ?? '{}')).not.toHaveProperty('servedByRunners');
  });

  it('a notice that cannot be written leaves the save and its audit row, logged by error name', async () => {
    const account = await seedAccount();
    const owner = await seedSessionUser('owner');
    await seedMembership(account.id, owner.userId, 'owner');
    const { slug } = await seedAccountProject(account, { tracker: 'console', repoId: 793_003 });
    await enrolRunner(account.id, { projectScope: 'all', as: owner });
    // #1085: enrolling the `all` runner onto the existing project is its own notice; this case is about the save's.
    await env.DB.prepare('DELETE FROM account_notices WHERE account_id = ?1').bind(account.id).run();
    const h = pushHarness();
    await seedPushDevice(h.service, owner.userId, 'ru');
    await env.DB.prepare(
      `CREATE TRIGGER spec_block_notices BEFORE INSERT ON account_notices BEGIN SELECT RAISE(ABORT, 'spec: blocked'); END`,
    ).run();
    let saved: Response;
    try {
      saved = await putAs(owner, `${P}/${slug}/team-config`, 'subscription', '"0"', h.extra);
    } finally {
      await env.DB.prepare('DROP TRIGGER spec_block_notices').run();
    }
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as TeamConfigDto).revision).toBe(1);
    expect(await accountNoticesOf(account.id)).toEqual([]);
    expect(await auditRows(slug)).toHaveLength(1);
    expect(h.service.deliveries).toEqual([]);
    expect(h.lines).toContainEqual(
      expect.objectContaining({ level: 'error', message: 'account notice not written', error: 'Error' }),
    );
  });
});
