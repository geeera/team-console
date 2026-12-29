import { env } from 'cloudflare:test';
import type { RunnerWorkflowRendering } from '@shared/actions-workflow';
import { actionsSetupBranchOf } from '@shared/actions-workflow';
import {
  ACTIONS_ENVIRONMENT,
  ACTIONS_INFERENCE_KEY_SECRET,
  ACTIONS_SETUP_DTO_KEYS,
  ACTIONS_SETUP_ITEMS,
  OWNER_ACCOUNT_ID,
  isActionsSetupDto,
  isProblemDetails,
  problemSlugOf,
  type ActionsSetupDto,
  type ActionsSetupItemDto,
  type ActionsSetupItemId,
  type ActionsSetupStatus,
} from '@shared/contracts';
import { ActionsWorkflowStateRepo, rateWindowOf } from '@worker/db';
import { ApiGitHub } from '../github';
import { fetchApi } from '../testing/access-kit';
import {
  ENVIRONMENT_ID,
  SETUP_ORIGIN,
  SETUP_PR_NUMBER,
  answerSetupRead,
  consolePull,
  earlierRelease,
  isAllowedSetupPath,
  readyWorld,
  renderingFor,
  type SetupWorld,
} from '../testing/actions-setup-kit';
import { saveAccessSource } from '../testing/actions-oidc-kit';
import {
  INSTALLATION_ID,
  TOKEN_SENTINEL,
  json,
  localEnv,
  stubGitHub,
  type StubGitHub,
} from '../testing/github-kit';
import { inOneRateWindow } from '../testing/runner-kit';
import {
  seedAccountProject,
  seedMembership,
  seedSession,
  seedSessionUser,
  seedUser,
  sendAsSession,
} from '../testing/session-kit';
import { seedTrackerProject } from '../testing/tracker-kit';
import {
  READINESS_CHECKS_PER_ACCOUNT_WINDOW,
  READINESS_CHECKS_PER_WINDOW,
  READINESS_WINDOW_SECONDS,
} from './actions-setup-problems';

// #759 PR 3: `GET …/actions-setup`, the Actions readiness check (architect note §4; security note rows "Readiness
// over-reads or leaks", "Readiness used as authorisation", "Cross-tenant or member trigger", "A PR that is not the
// console's is shown as the console's"; SEC 5 of PR 1's review).

/** An installation whose mint the kit answers (refused or not); `stubGitHub` mints INSTALLATION_ID itself. */
const SCRIPTED_INSTALLATION = 7781;
/** An installation linked to another account. */
const FOREIGN_INSTALLATION = 7782;
const ACCOUNT_B = '01M6YSNJ00000000000000RDB2';
// Assembled at run time: names that must never leave GitHub's answers.
const REVIEWER_SENTINEL = ['reviewer', 'SENTINEL', 'login'].join('-');
const OTHER_SECRET_SENTINEL = ['OTHER', 'SECRET', 'SENTINEL'].join('_');
const DATE_SENTINEL = '2026-11-02T00:00:00Z';

async function linkInstallation(accountId: string, installationId: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO installations (account_id, provider, installation_id, account_login, linked_at)
     SELECT ?1, 'github', ?2, 'acme', '2026-11-01T00:00:00.000Z'
     WHERE NOT EXISTS (SELECT 1 FROM installations WHERE provider = 'github' AND installation_id = ?2 AND unlinked_at IS NULL)`,
  )
    .bind(accountId, String(installationId))
    .run();
}

let rendering: RunnerWorkflowRendering;

beforeAll(async () => {
  await env.DB.prepare(
    `INSERT INTO accounts (id, slug, name, created_at) SELECT ?1, 'rd-b', 'B', '2026-11-01T00:00:00.000Z'
     WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE id = ?1)`,
  )
    .bind(ACCOUNT_B)
    .run();
  await linkInstallation(OWNER_ACCOUNT_ID, INSTALLATION_ID);
  await linkInstallation(OWNER_ACCOUNT_ID, SCRIPTED_INSTALLATION);
  await linkInstallation(ACCOUNT_B, FOREIGN_INSTALLATION);
  rendering = await renderingFor();
});

beforeEach(async () => {
  // Every project of this file is the owner account's: each case starts with fresh counters (#802).
  await env.DB.prepare(`DELETE FROM rate_limits WHERE key LIKE '%:actions-readiness'`).run();
});

interface Fixture {
  readonly slug: string;
  readonly repo: string;
  readonly world: SetupWorld;
  readonly stub: StubGitHub;
}

async function seedReadyProject(
  options: { installationId?: number; source?: 'api_key' | 'subscription' } = {},
): Promise<Fixture> {
  const { slug } = await seedTrackerProject();
  const row = await env.DB.prepare(`SELECT repo, repo_id FROM projects WHERE slug = ?1`)
    .bind(slug)
    .first<{ repo: string; repo_id: number }>();
  if (row === null) {
    throw new Error('seeded project missing');
  }
  const installationId = options.installationId ?? INSTALLATION_ID;
  await env.DB.prepare(`UPDATE projects SET installation_id = ?2 WHERE slug = ?1`)
    .bind(slug, installationId)
    .run();
  if ((options.source ?? 'api_key') === 'api_key') {
    const project = {
      slug,
      accountId: OWNER_ACCOUNT_ID,
      repoId: row.repo_id,
      repo: row.repo,
      defaultBranch: 'main',
    };
    expect(await saveAccessSource(project, 'api_key', 0)).toBe('saved');
  }
  const world = readyWorld(row.repo_id, rendering);
  world.installationId = installationId;
  const stub = stubGitHub(
    (call) => answerSetupRead(world, row.repo, rendering, call) ?? json(404, { message: 'Not Found' }),
  );
  return { slug, repo: row.repo, world, stub };
}

interface CheckOptions {
  readonly origin?: string;
  readonly logs?: string[];
  readonly bindings?: Readonly<Record<string, string | undefined>>;
}

async function check(fixture: Fixture, options: CheckOptions = {}): Promise<Response> {
  const bindings = localEnv({ CONSOLE_PUBLIC_ORIGIN: SETUP_ORIGIN, ...options.bindings });
  return fetchApi(`/api/v1/projects/${fixture.slug}/actions-setup`, bindings, {
    origin: options.origin ?? SETUP_ORIGIN,
    github: new ApiGitHub({ fetch: fixture.stub.fetch }),
    ...(options.logs === undefined ? {} : { logSink: (line: string) => options.logs?.push(line) }),
  });
}

async function setupOf(
  fixture: Fixture,
  logs?: string[],
  bindings?: CheckOptions['bindings'],
): Promise<ActionsSetupDto> {
  const response = await check(fixture, {
    ...(logs === undefined ? {} : { logs }),
    ...(bindings === undefined ? {} : { bindings }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const body: unknown = await response.json();
  expect(isActionsSetupDto(body)).toBe(true);
  return body as ActionsSetupDto;
}

function itemOf(setup: ActionsSetupDto, id: ActionsSetupItemId): ActionsSetupItemDto {
  const found = setup.items.find((entry) => entry.id === id);
  if (found === undefined) {
    throw new Error(`no ${id} item`);
  }
  return found;
}

const statuses = (setup: ActionsSetupDto): Record<string, ActionsSetupStatus> =>
  Object.fromEntries(setup.items.map((entry) => [entry.id, entry.status]));

async function slugOf(response: Response): Promise<string | null> {
  const body: unknown = await response.clone().json();
  return isProblemDetails(body) ? problemSlugOf(body.type) : null;
}

const scopedMints = (stub: StubGitHub) =>
  stub.calls.filter(
    (call) => call.url.pathname.endsWith('/access_tokens') && (call.body ?? '').includes('repository_ids'),
  );
const revokes = (stub: StubGitHub) =>
  stub.calls.filter((call) => call.method === 'DELETE' && call.url.pathname === '/installation/token');

describe('GET /api/v1/projects/:slug/actions-setup: a ready repository', () => {
  it('answers every item ok in the page’s order, ready, with the exact key set', async () => {
    const fixture = await seedReadyProject();
    const setup = await setupOf(fixture);
    expect(setup.ready).toBe(true);
    expect(setup.dispatch).toBe('pull');
    expect(setup.accessSource).toBe('api_key');
    expect(setup.items.map((entry) => entry.id)).toEqual([...ACTIONS_SETUP_ITEMS]);
    expect(setup.items.every((entry) => entry.status === 'ok')).toBe(true);
    expect(Object.keys(setup).sort()).toEqual([...ACTIONS_SETUP_DTO_KEYS].sort());
    expect(Object.keys(setup).sort()).toEqual([
      'accessSource',
      'checkedAt',
      'defaultBranch',
      'dispatch',
      'items',
      'ready',
      'versions',
      'workflowPr',
    ]);
    expect(setup.defaultBranch).toBe('main');
    expect(setup.versions).toEqual({
      expected: rendering.pins,
      current: rendering.pins,
      minRunner: null,
      runnerSupport: 'supported',
    });
    // An ok item carries no link and no PR: nothing to fix, nothing to merge.
    expect(setup.items.every((entry) => Object.keys(entry).sort().join(',') === 'id,status')).toBe(true);
  });

  it('mints environment-read once for the one repository, revokes it, and reads only the allowed paths', async () => {
    const fixture = await seedReadyProject();
    await setupOf(fixture);
    const [mint, ...more] = scopedMints(fixture.stub);
    expect(more).toEqual([]);
    expect(JSON.parse(mint?.body ?? '{}')).toEqual({
      repository_ids: [fixture.world.repoId],
      permissions: { actions: 'read', environments: 'read' },
    });
    expect(revokes(fixture.stub)).toHaveLength(1);
    expect(
      fixture.stub.calls
        .filter((call) => !isAllowedSetupPath(fixture.repo, call))
        .map((call) => call.url.pathname),
    ).toEqual([]);
    expect(fixture.stub.calls.some((call) => /\/variables|\/secrets$/.test(call.url.pathname))).toBe(false);
    expect(
      fixture.stub.calls.every(
        (call) =>
          call.method === 'GET' || call.method === 'DELETE' || call.url.pathname.endsWith('/access_tokens'),
      ),
    ).toBe(true);
  });

  it('is never cached: Cache-Control no-store, and each call reads GitHub again', async () => {
    const fixture = await seedReadyProject();
    const response = await check(fixture);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const first = fixture.stub.calls.length;
    await setupOf(fixture);
    expect(fixture.stub.calls.length).toBeGreaterThan(first);
  });
});

describe('each missing piece is named, with where to fix it on GitHub', () => {
  it('no Environment: environment, branch policy and secret missing, linked to the new-Environment page', async () => {
    const fixture = await seedReadyProject();
    fixture.world.environment = null;
    const setup = await setupOf(fixture);
    expect(setup.ready).toBe(false);
    expect(statuses(setup)).toMatchObject({
      environment: 'missing',
      'branch-policy': 'missing',
      secret: 'missing',
      'protection-rules': 'unknown',
    });
    expect(itemOf(setup, 'environment').link).toBe(
      `https://github.com/${fixture.repo}/settings/environments/new`,
    );
  });

  it.each([
    ['every branch may deploy', { deployment_branch_policy: null }, null, 'missing'],
    [
      'protected branches instead of a rule',
      { deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } },
      null,
      'wrong',
    ],
    [
      'a second rule',
      {},
      [
        { name: 'main', type: 'branch' },
        { name: 'release-*', type: 'branch' },
      ],
      'wrong',
    ],
    ['a tag rule', {}, [{ name: 'main', type: 'tag' }], 'wrong'],
    ['another branch', {}, [{ name: 'dev', type: 'branch' }], 'wrong'],
    ['no rule listed', {}, [], 'missing'],
  ])('branch policy: %s → %s', async (_case, environmentPatch, policies, expected) => {
    const fixture = await seedReadyProject();
    fixture.world.environment = { ...fixture.world.environment, ...environmentPatch };
    if (policies !== null) {
      fixture.world.branchPolicies = policies;
    }
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'branch-policy').status).toBe(expected);
    expect(itemOf(setup, 'branch-policy').link).toBe(
      `https://github.com/${fixture.repo}/settings/environments/${String(ENVIRONMENT_ID)}/edit`,
    );
    expect(setup.ready).toBe(false);
  });

  it('required reviewers or a wait timer warn and never hold the switch back (owner decision on #759)', async () => {
    const fixture = await seedReadyProject();
    fixture.world.environment = {
      ...fixture.world.environment,
      protection_rules: [
        {
          id: 1,
          type: 'required_reviewers',
          reviewers: [{ type: 'User', reviewer: { login: REVIEWER_SENTINEL } }],
        },
        { id: 2, type: 'wait_timer', wait_timer: 5 },
        { id: 3, type: 'branch_policy' },
      ],
    };
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'protection-rules').status).toBe('wrong');
    expect(setup.ready).toBe(true);
  });

  it('no secret: missing, linked to the Environment', async () => {
    const fixture = await seedReadyProject();
    fixture.world.secrets = [OTHER_SECRET_SENTINEL];
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'secret')).toEqual({
      id: 'secret',
      status: 'missing',
      link: `https://github.com/${fixture.repo}/settings/environments/${String(ENVIRONMENT_ID)}/edit`,
    });
  });

  it('no workflow file: missing, linked to GitHub’s new-file page on the default branch', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = null;
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'workflow')).toEqual({
      id: 'workflow',
      status: 'missing',
      link: `https://github.com/${fixture.repo}/new/main?filename=.github/workflows/team-console-runner.yml`,
    });
  });

  it('a workflow that differs by one byte is modified, never ok', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = `${rendering.text} `;
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'workflow').status).toBe('modified');
    expect(itemOf(setup, 'workflow').link).toBe(
      `https://github.com/${fixture.repo}/blob/main/.github/workflows/team-console-runner.yml`,
    );
    expect(setup.ready).toBe(false);
  });

  it('a subscription project: access-source missing, and the switch is held back', async () => {
    const fixture = await seedReadyProject({ source: 'subscription' });
    const setup = await setupOf(fixture);
    expect(setup.accessSource).toBe('subscription');
    expect(itemOf(setup, 'access-source').status).toBe('missing');
    expect(setup.ready).toBe(false);
  });
});

describe('permissions the installer has not accepted read as unknown, never ok (SEC 5)', () => {
  it('without environments: read granted: no environment-read mint, the Environment items unknown, the app link', async () => {
    const fixture = await seedReadyProject();
    fixture.world.permissions = { metadata: 'read', contents: 'read', actions: 'write' };
    const setup = await setupOf(fixture);
    expect(statuses(setup)).toMatchObject({
      'app-permissions': 'missing',
      environment: 'unknown',
      'branch-policy': 'unknown',
      'protection-rules': 'unknown',
      secret: 'unknown',
    });
    expect(itemOf(setup, 'app-permissions').link).toBe(fixture.world.htmlUrl);
    expect(scopedMints(fixture.stub)).toEqual([]);
    expect(setup.ready).toBe(false);
  });

  it('when GitHub refuses the environment-read mint (422), the Environment items are unknown', async () => {
    const fixture = await seedReadyProject({ installationId: SCRIPTED_INSTALLATION });
    fixture.world.otherMint = 'refused';
    const setup = await setupOf(fixture);
    expect(statuses(setup)).toMatchObject({
      environment: 'unknown',
      'branch-policy': 'unknown',
      'protection-rules': 'unknown',
      secret: 'unknown',
    });
    expect(setup.ready).toBe(false);
    expect(revokes(fixture.stub)).toEqual([]);
  });

  it('without actions: write, app-permissions is missing although the reads succeed', async () => {
    const fixture = await seedReadyProject();
    fixture.world.permissions = { metadata: 'read', contents: 'read', actions: 'read', environments: 'read' };
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'app-permissions').status).toBe('missing');
    expect(itemOf(setup, 'environment').status).toBe('ok');
    expect(setup.ready).toBe(false);
  });

  it('a suspended installation reads nothing more and mints nothing', async () => {
    const fixture = await seedReadyProject();
    fixture.world.suspended = true;
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'app-permissions').status).toBe('missing');
    expect(
      setup.items
        .filter((entry) => !['access-source', 'app-permissions'].includes(entry.id))
        .every((entry) => entry.status === 'unknown'),
    ).toBe(true);
    expect(scopedMints(fixture.stub)).toEqual([]);
  });
});

describe('the console’s setup PR and its provenance', () => {
  it('shows the console’s own PR on the workflow item', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = null;
    fixture.world.pull = consolePull(fixture.world, fixture.repo, rendering);
    fixture.world.pullFiles = ['.github/workflows/team-console-runner.yml'];
    fixture.world.pullWorkflow = rendering.text;
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'workflow').pr).toEqual({
      number: SETUP_PR_NUMBER,
      url: `https://github.com/${fixture.repo}/pull/${String(SETUP_PR_NUMBER)}`,
      provenance: 'console',
    });
  });

  type PullPatch = (pull: Record<string, unknown>, owner: string) => Record<string, unknown>;
  it.each<[string, PullPatch, string]>([
    ['opened by a person', (pull) => ({ ...pull, user: { login: 'someone', type: 'User' } }), 'foreign'],
    [
      'opened by another bot',
      (pull) => ({ ...pull, user: { login: 'other-app[bot]', type: 'Bot' } }),
      'foreign',
    ],
    [
      'with its head in another repository',
      // The head label still names the console's branch under the owner, as GitHub's filter matched it.
      (pull, owner) => ({
        ...pull,
        head: { ...(pull['head'] as Record<string, unknown>), repo: { id: 1, owner: { login: owner } } },
      }),
      'foreign',
    ],
    ['with a second commit', (pull) => ({ ...pull, commits: 2 }), 'changed'],
  ])('a PR %s is %s, never the console’s', async (_case, patch, provenance) => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = null;
    fixture.world.pull = patch(
      consolePull(fixture.world, fixture.repo, rendering),
      fixture.repo.split('/')[0] ?? '',
    );
    fixture.world.pullFiles = ['.github/workflows/team-console-runner.yml'];
    fixture.world.pullWorkflow = rendering.text;
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'workflow').pr?.provenance).toBe(provenance);
  });

  it('a console PR whose file differs from the rendering is changed', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = null;
    fixture.world.pull = consolePull(fixture.world, fixture.repo, rendering);
    fixture.world.pullFiles = ['.github/workflows/team-console-runner.yml'];
    fixture.world.pullWorkflow = `${rendering.text}# appended\n`;
    expect(itemOf(await setupOf(fixture), 'workflow').pr?.provenance).toBe('changed');
  });

  it('a PR whose html_url is not GitHub’s is not shown at all', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = null;
    fixture.world.pull = consolePull(fixture.world, fixture.repo, rendering, {
      html_url: 'https://evil.example.com/pull/1',
    });
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'workflow').pr).toBeUndefined();
    expect(JSON.stringify(setup)).not.toContain('evil.example.com');
  });
});

describe('links point at GitHub’s own UI only', () => {
  it('drops an installation html_url outside https://github.com/', async () => {
    const fixture = await seedReadyProject();
    fixture.world.permissions = { metadata: 'read' };
    fixture.world.htmlUrl = 'https://evil.example.com/settings/installations/777';
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'app-permissions')).toEqual({ id: 'app-permissions', status: 'missing' });
    expect(JSON.stringify(setup)).not.toContain('evil.example.com');
  });

  it('every link of a broken world starts with https://github.com/', async () => {
    const fixture = await seedReadyProject();
    fixture.world.environment = null;
    fixture.world.workflow = null;
    fixture.world.permissions = { metadata: 'read', actions: 'write', environments: 'read' };
    const setup = await setupOf(fixture);
    const links = setup.items.flatMap((entry) => (entry.link === undefined ? [] : [entry.link]));
    expect(links.length).toBeGreaterThan(2);
    expect(links.every((link) => link.startsWith('https://github.com/'))).toBe(true);
  });
});

describe('nothing of GitHub’s answers leaks (sentinel)', () => {
  it('no reviewer login, other secret name, date or token in the answer or the logs', async () => {
    const fixture = await seedReadyProject();
    fixture.world.environment = {
      ...fixture.world.environment,
      created_at: DATE_SENTINEL,
      protection_rules: [
        {
          id: 1,
          type: 'required_reviewers',
          reviewers: [{ type: 'User', reviewer: { login: REVIEWER_SENTINEL } }],
        },
      ],
    };
    fixture.world.secrets = [OTHER_SECRET_SENTINEL];
    const logs: string[] = [];
    const response = await check(fixture, { logs });
    expect(response.status).toBe(200);
    const text = await response.text();
    for (const sentinel of [REVIEWER_SENTINEL, OTHER_SECRET_SENTINEL, DATE_SENTINEL, TOKEN_SENTINEL]) {
      expect(text).not.toContain(sentinel);
      expect(logs.join('\n')).not.toContain(sentinel);
    }
    expect(logs.join('\n')).toContain('actions readiness checked');
  });
});

describe('refusals', () => {
  it('answers 502 github-unavailable on a GitHub 5xx, with no partial items', async () => {
    const fixture = await seedReadyProject();
    fixture.world.unavailable = '/deployment-branch-policies';
    const response = await check(fixture);
    expect(response.status).toBe(502);
    expect(await slugOf(response)).toBe('github-unavailable');
    expect(await response.text()).not.toContain('"items"');
    // The scoped token is revoked even though its read failed.
    expect(revokes(fixture.stub)).toHaveLength(1);
  });

  it('answers 503 console-origin-misconfigured on another origin, before any GitHub call', async () => {
    const fixture = await seedReadyProject();
    const response = await check(fixture, { origin: 'http://localhost:4200' });
    expect(response.status).toBe(503);
    expect(await slugOf(response)).toBe('console-origin-misconfigured');
    expect(fixture.stub.calls).toEqual([]);
  });

  it('answers 422 dispatch-repository-unverified when GitHub names another repository, without minting', async () => {
    const fixture = await seedReadyProject();
    fixture.world.repoId += 1;
    const response = await check(fixture);
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('dispatch-repository-unverified');
    expect(scopedMints(fixture.stub)).toEqual([]);
  });

  it(`answers 429 rate-limited past ${String(READINESS_CHECKS_PER_WINDOW)} checks of a project, without calling GitHub`, async () => {
    await inOneRateWindow(async () => {
      const fixture = await seedReadyProject();
      for (let index = 0; index < READINESS_CHECKS_PER_WINDOW; index += 1) {
        expect((await check(fixture)).status).toBe(200);
      }
      const before = fixture.stub.calls.length;
      const limited = await check(fixture);
      expect(limited.status).toBe(429);
      expect(await slugOf(limited)).toBe('rate-limited');
      expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
      expect(fixture.stub.calls.length).toBe(before);
      // Another project keeps its own budget.
      expect((await check(await seedReadyProject())).status).toBe(200);
    });
  });
});

describe('two accounts and members (security note row "Cross-tenant or member trigger")', () => {
  it('another account’s owner gets 404 and a member of the account 403 owner-only, both with zero GitHub calls', async () => {
    const fixture = await seedReadyProject();
    const github = new ApiGitHub({ fetch: fixture.stub.fetch });
    const bindings = { ...localEnv({ CONSOLE_PUBLIC_ORIGIN: SETUP_ORIGIN, AUTH_MODE: undefined }) };
    const path = `/api/v1/projects/${fixture.slug}/actions-setup`;

    const ownerOfB = await seedSessionUser('owner');
    const foreign = await sendAsSession(
      ownerOfB,
      'GET',
      path,
      undefined,
      { github, origin: SETUP_ORIGIN },
      bindings,
    );
    expect(foreign.status).toBe(404);
    expect(await slugOf(foreign)).toBe('project-not-found');

    const memberId = await seedUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, memberId, 'member');
    const member = { cookie: await seedSession(memberId) };
    const refused = await sendAsSession(
      member,
      'GET',
      path,
      undefined,
      { github, origin: SETUP_ORIGIN },
      bindings,
    );
    expect(refused.status).toBe(403);
    expect(await slugOf(refused)).toBe('owner-only');

    expect(fixture.stub.calls).toEqual([]);
  });

  it('an installation linked to another account is never asked: app-permissions missing, zero GitHub calls', async () => {
    const fixture = await seedReadyProject({ installationId: FOREIGN_INSTALLATION });
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'app-permissions')).toEqual({ id: 'app-permissions', status: 'missing' });
    expect(setup.ready).toBe(false);
    expect(fixture.stub.calls).toEqual([]);
  });
});

describe('the default branch, the PR path and the versions (#870)', () => {
  beforeEach(async () => {
    await env.DB.prepare(`DELETE FROM operator_stops`).run();
  });

  it('names the default branch GitHub reads, even before any switch recorded it', async () => {
    const fixture = await seedReadyProject();
    fixture.world.defaultBranch = 'trunk';
    fixture.world.branchPolicies = [{ id: 2, name: 'trunk', type: 'branch' }];
    const setup = await setupOf(fixture);
    expect(setup.defaultBranch).toBe('trunk');
    expect(setup.ready).toBe(true);
  });

  it('answers a null default branch and no current pins when the repository was not read', async () => {
    const fixture = await seedReadyProject();
    fixture.world.suspended = true;
    const setup = await setupOf(fixture);
    expect(setup.defaultBranch).toBeNull();
    expect(setup.versions.current).toBeNull();
    expect(setup.versions.runnerSupport).toBe('unknown');
    expect(setup.versions.expected).toEqual(rendering.pins);
  });

  it.each([
    ['the var on', { ALLOW_ACTIONS_SETUP_WRITE: 'true' }, 'enabled'],
    ['the var off', { ALLOW_ACTIONS_SETUP_WRITE: 'false' }, 'disabled'],
    ['the var unset', { ALLOW_ACTIONS_SETUP_WRITE: undefined }, 'disabled'],
    ['the var not exactly true', { ALLOW_ACTIONS_SETUP_WRITE: 'TRUE' }, 'disabled'],
  ])('says the PR path is %s → %s', async (_case, bindings, expected) => {
    const fixture = await seedReadyProject();
    expect((await setupOf(fixture, undefined, bindings)).workflowPr).toBe(expected);
  });

  it('says the PR path is disabled under an operator stop, with the var on', async () => {
    const fixture = await seedReadyProject();
    await env.DB.prepare(
      `INSERT INTO operator_stops (name, stopped_at, reason) VALUES ('actions-setup-write', '2026-11-21T10:00:00Z', 'drill')`,
    ).run();
    expect((await setupOf(fixture, undefined, { ALLOW_ACTIONS_SETUP_WRITE: 'true' })).workflowPr).toBe(
      'disabled',
    );
  });

  it('names the environment’s minimum runner version, or null when it is unset or malformed', async () => {
    const fixture = await seedReadyProject();
    expect((await setupOf(fixture, undefined, { RUNNER_MINIMUM_VERSION: '0.1.0' })).versions.minRunner).toBe(
      '0.1.0',
    );
    expect((await setupOf(fixture, undefined, { RUNNER_MINIMUM_VERSION: '' })).versions.minRunner).toBeNull();
    expect(
      (await setupOf(fixture, undefined, { RUNNER_MINIMUM_VERSION: '0.1 beta' })).versions.minRunner,
    ).toBeNull();
  });
});

describe('an earlier rendering on the default branch (#870)', () => {
  it('is outdated, does not hold the switch back, and names the file’s pins', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = earlierRelease(rendering.text);
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'workflow').status).toBe('outdated');
    expect(itemOf(setup, 'workflow').link).toBe(
      `https://github.com/${fixture.repo}/blob/main/.github/workflows/team-console-runner.yml`,
    );
    expect(setup.ready).toBe(true);
    expect(setup.versions.current).toEqual({ runner: '0.0.9', node: '22.1.0', claudeCode: '2.0.0' });
    expect(setup.versions.runnerSupport).toBe('supported');
  });

  it('is unsupported, and holds the switch back, when its runner is below the environment’s minimum', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = earlierRelease(rendering.text);
    const setup = await setupOf(fixture, undefined, { RUNNER_MINIMUM_VERSION: rendering.pins.runner });
    expect(itemOf(setup, 'workflow').status).toBe('unsupported');
    expect(setup.ready).toBe(false);
    expect(setup.versions.runnerSupport).toBe('unsupported');
    expect(setup.versions.minRunner).toBe(rendering.pins.runner);
  });

  it('is modified when it pins a higher version than the rendering: the console never vouches for a downgrade', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = earlierRelease(rendering.text, '99.0.0');
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'workflow').status).toBe('modified');
    expect(setup.ready).toBe(false);
    expect(setup.versions.current?.runner).toBe('99.0.0');
  });

  it('is modified when anything beyond the pins and checksums differs', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = `${earlierRelease(rendering.text)}# appended\n`;
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'workflow').status).toBe('modified');
    expect(setup.ready).toBe(false);
  });

  it('a modified file below the minimum stays modified, and says its runner is unsupported', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = `${earlierRelease(rendering.text)}# appended\n`;
    const setup = await setupOf(fixture, undefined, { RUNNER_MINIMUM_VERSION: rendering.pins.runner });
    expect(itemOf(setup, 'workflow').status).toBe('modified');
    expect(setup.versions.runnerSupport).toBe('unsupported');
  });
});

describe('a PR left open for an earlier rendering (#870)', () => {
  const EARLIER_BRANCH = 'team-console/runner-000000000000';

  function withStalePull(fixture: Fixture, file: string, overrides: Record<string, unknown> = {}): void {
    const pull = consolePull(fixture.world, fixture.repo, rendering, overrides);
    fixture.world.workflow = earlierRelease(rendering.text, '0.0.8');
    fixture.world.setupBranches = [actionsSetupBranchOf(rendering.sha256), EARLIER_BRANCH];
    fixture.world.pullBranch = EARLIER_BRANCH;
    fixture.world.pull = {
      ...pull,
      head: { ...(pull['head'] as Record<string, unknown>), ref: EARLIER_BRANCH },
    };
    fixture.world.pullFiles = ['.github/workflows/team-console-runner.yml'];
    fixture.world.pullWorkflow = file;
  }

  it('is shown as stale, and the console’s when its file is an earlier rendering', async () => {
    const fixture = await seedReadyProject();
    withStalePull(fixture, earlierRelease(rendering.text));
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'workflow').pr).toEqual({
      number: SETUP_PR_NUMBER,
      url: `https://github.com/${fixture.repo}/pull/${String(SETUP_PR_NUMBER)}`,
      provenance: 'console',
      stale: true,
    });
    expect(
      fixture.stub.calls
        .filter((call) => !isAllowedSetupPath(fixture.repo, call))
        .map((call) => call.url.pathname),
    ).toEqual([]);
  });

  it('is changed when its file differs beyond the release values', async () => {
    const fixture = await seedReadyProject();
    withStalePull(fixture, `${earlierRelease(rendering.text)}# appended\n`);
    expect(itemOf(await setupOf(fixture), 'workflow').pr).toMatchObject({
      provenance: 'changed',
      stale: true,
    });
  });

  it('is foreign when someone else opened it', async () => {
    const fixture = await seedReadyProject();
    withStalePull(fixture, earlierRelease(rendering.text), { user: { login: 'someone', type: 'User' } });
    expect(itemOf(await setupOf(fixture), 'workflow').pr).toMatchObject({
      provenance: 'foreign',
      stale: true,
    });
  });

  it('is not looked for when the file on the default branch is already the rendering', async () => {
    const fixture = await seedReadyProject();
    withStalePull(fixture, earlierRelease(rendering.text));
    fixture.world.workflow = rendering.text;
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'workflow')).toEqual({ id: 'workflow', status: 'ok' });
    expect(fixture.stub.calls.some((call) => call.url.pathname.includes('/git/matching-refs/'))).toBe(false);
  });

  it('gives way to an open PR of the current rendering, which is never stale', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = null;
    fixture.world.setupBranches = [EARLIER_BRANCH];
    fixture.world.pull = consolePull(fixture.world, fixture.repo, rendering);
    fixture.world.pullFiles = ['.github/workflows/team-console-runner.yml'];
    fixture.world.pullWorkflow = rendering.text;
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'workflow').pr).toEqual(expect.objectContaining({ provenance: 'console' }));
    expect(itemOf(setup, 'workflow').pr?.stale).toBeUndefined();
    expect(fixture.stub.calls.some((call) => call.url.pathname.includes('/git/matching-refs/'))).toBe(false);
  });

  it('no earlier branch, no PR: nothing more is asked', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = null;
    const setup = await setupOf(fixture);
    expect(itemOf(setup, 'workflow').pr).toBeUndefined();
    expect(
      fixture.stub.calls.filter((call) => call.url.pathname === `/repos/${fixture.repo}/pulls`),
    ).toHaveLength(1);
  });

  it('answers 502 github-unavailable when the branch listing fails, with no partial items', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = null;
    fixture.world.unavailable = '/git/matching-refs/heads/team-console/runner-';
    const response = await check(fixture);
    expect(response.status).toBe(502);
    expect(await slugOf(response)).toBe('github-unavailable');
  });
});

describe('the workflow judgement kept for Needs you (#874)', () => {
  const storedOf = (slug: string) =>
    env.DB.prepare(
      `SELECT actions_workflow_status AS status, actions_workflow_sha256 AS sha256, actions_workflow_checked_at AS checkedAt
       FROM projects WHERE slug = ?1`,
    )
      .bind(slug)
      .first<{ status: string | null; sha256: string | null; checkedAt: string | null }>();

  it('records the workflow item’s status, the rendering’s sha256 and the check’s time, and nothing else', async () => {
    const fixture = await seedReadyProject();
    fixture.world.workflow = `${rendering.text} `;
    const setup = await setupOf(fixture);
    expect(await storedOf(fixture.slug)).toEqual({
      status: 'modified',
      sha256: rendering.sha256,
      checkedAt: setup.checkedAt,
    });

    fixture.world.workflow = rendering.text;
    const again = await setupOf(fixture);
    expect(await storedOf(fixture.slug)).toEqual({
      status: 'ok',
      sha256: rendering.sha256,
      checkedAt: again.checkedAt,
    });
  });

  it('records nothing when the check could not read the file', async () => {
    const fixture = await seedReadyProject();
    fixture.world.suspended = true;
    await setupOf(fixture);
    expect(await storedOf(fixture.slug)).toEqual({ status: null, sha256: null, checkedAt: null });
  });

  it('never lets an older judgement replace a later one', async () => {
    const fixture = await seedReadyProject();
    await env.DB.prepare(
      `UPDATE projects SET actions_workflow_status = 'missing', actions_workflow_checked_at = '2999-01-01T00:00:00.000Z' WHERE slug = ?1`,
    )
      .bind(fixture.slug)
      .run();
    await setupOf(fixture);
    expect(await storedOf(fixture.slug)).toEqual({
      status: 'missing',
      sha256: null,
      checkedAt: '2999-01-01T00:00:00.000Z',
    });
  });

  it('answers the check even when the write fails, and logs it', async () => {
    const fixture = await seedReadyProject();
    const logs: string[] = [];
    const record = vi
      .spyOn(ActionsWorkflowStateRepo.prototype, 'record')
      .mockRejectedValueOnce(new Error('D1 unavailable'));
    const setup = await setupOf(fixture, logs);
    expect(setup.ready).toBe(true);
    expect(record).toHaveBeenCalledOnce();
    expect(logs.some((line) => line.includes('actions workflow judgement not recorded'))).toBe(true);
    record.mockRestore();
  });
});

describe('a 403 on a scoped Environment read leaves the items unknown (#803)', () => {
  const SCOPED_READS = {
    environment: `/environments/${ACTIONS_ENVIRONMENT}`,
    'branch policies': `/environments/${ACTIONS_ENVIRONMENT}/deployment-branch-policies`,
    secret: `/environments/${ACTIONS_ENVIRONMENT}/secrets/${ACTIONS_INFERENCE_KEY_SECRET}`,
  } as const;

  /** The ready world, except that a GET of a path ending in `suffix` answers `answer()`. */
  async function seedRefusingRead(suffix: string, answer: () => Response): Promise<Fixture> {
    const fixture = await seedReadyProject();
    const stub = stubGitHub((call) =>
      call.method === 'GET' && call.url.pathname.endsWith(suffix)
        ? answer()
        : (answerSetupRead(fixture.world, fixture.repo, rendering, call) ??
          json(404, { message: 'Not Found' })),
    );
    return { ...fixture, stub };
  }

  const asked = (stub: StubGitHub, suffix: string) =>
    stub.calls.filter((call) => call.method === 'GET' && call.url.pathname.endsWith(suffix));

  for (const [read, suffix] of Object.entries(SCOPED_READS)) {
    it(`a 403 on the ${read} read: the Environment items unknown, not 503, and the token revoked`, async () => {
      const fixture = await seedRefusingRead(suffix, () =>
        json(403, { message: 'Resource not accessible by integration' }),
      );
      const logs: string[] = [];
      const setup = await setupOf(fixture, logs);
      expect(asked(fixture.stub, suffix)).toHaveLength(1);
      expect(statuses(setup)).toMatchObject({
        'app-permissions': 'ok',
        environment: 'unknown',
        'branch-policy': 'unknown',
        'protection-rules': 'unknown',
        secret: 'unknown',
        workflow: 'ok',
      });
      expect(setup.ready).toBe(false);
      expect(scopedMints(fixture.stub)).toHaveLength(1);
      expect(revokes(fixture.stub)).toHaveLength(1);
      expect(logs.some((line) => line.includes('actions readiness read forbidden'))).toBe(true);
    });

    it(`a 401 on the ${read} read still answers 503 github-auth, and the token is revoked`, async () => {
      const fixture = await seedRefusingRead(suffix, () => json(401, { message: 'Bad credentials' }));
      const response = await check(fixture);
      expect(response.status).toBe(503);
      expect(await slugOf(response)).toBe('github-auth');
      expect(await response.text()).not.toContain('"items"');
      expect(revokes(fixture.stub)).toHaveLength(1);
    });

    it(`a 5xx on the ${read} read still answers 502 github-unavailable, and the token is revoked`, async () => {
      const fixture = await seedRefusingRead(suffix, () => json(500, { message: 'Server Error' }));
      const response = await check(fixture);
      expect(response.status).toBe(502);
      expect(await slugOf(response)).toBe('github-unavailable');
      expect(await response.text()).not.toContain('"items"');
      expect(revokes(fixture.stub)).toHaveLength(1);
    });
  }

  it('a rate limit GitHub sends as 403 stays a rate limit, never unknown items', async () => {
    const fixture = await seedRefusingRead(SCOPED_READS.secret, () =>
      json(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' }),
    );
    const response = await check(fixture);
    expect(response.status).toBe(429);
    expect(await slugOf(response)).toBe('github-rate-limit');
    expect(await response.text()).not.toContain('"items"');
    expect(revokes(fixture.stub)).toHaveLength(1);
  });
});

describe('the account limit across projects (#802)', () => {
  /** One clock for the cases, so a case's checks never straddle a window. */
  const at = Date.now();
  const window = rateWindowOf(at, READINESS_WINDOW_SECONDS);
  const githubAt = (stub: StubGitHub): ApiGitHub => new ApiGitHub({ fetch: stub.fetch, now: () => at });

  async function checkAt(fixture: Fixture, logs?: string[]): Promise<Response> {
    return fetchApi(
      `/api/v1/projects/${fixture.slug}/actions-setup`,
      localEnv({ CONSOLE_PUBLIC_ORIGIN: SETUP_ORIGIN }),
      {
        origin: SETUP_ORIGIN,
        github: githubAt(fixture.stub),
        ...(logs === undefined ? {} : { logSink: (line: string) => logs.push(line) }),
      },
    );
  }

  async function countOf(key: string): Promise<number | null> {
    const row = await env.DB.prepare(`SELECT count FROM rate_limits WHERE key = ?1 AND window_start = ?2`)
      .bind(key, window)
      .first<{ count: number }>();
    return row?.count ?? null;
  }

  async function spendAccount(accountId: string): Promise<void> {
    await env.DB.prepare(`INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, ?3)`)
      .bind(`account:${accountId}:actions-readiness`, window, READINESS_CHECKS_PER_ACCOUNT_WINDOW)
      .run();
  }

  async function expectAccountRefusal(response: Response): Promise<void> {
    expect(response.status).toBe(429);
    const body: unknown = await response.clone().json();
    expect(isProblemDetails(body)).toBe(true);
    expect(body).toMatchObject({
      title: 'Too Many Requests',
      status: 429,
      detail: `At most ${String(READINESS_CHECKS_PER_ACCOUNT_WINDOW)} readiness checks per ${String(READINESS_WINDOW_SECONDS / 60)} minutes for an account`,
    });
    expect(await slugOf(response)).toBe('rate-limited');
    const retryAfter = Number(response.headers.get('Retry-After'));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(READINESS_WINDOW_SECONDS);
  }

  it(`answers 429 past ${String(READINESS_CHECKS_PER_ACCOUNT_WINDOW)} checks of an account, each project under its own limit, without calling GitHub`, async () => {
    const perProject = READINESS_CHECKS_PER_WINDOW / 2;
    const fixtures: Fixture[] = [];
    for (let project = 0; project < READINESS_CHECKS_PER_ACCOUNT_WINDOW / perProject; project += 1) {
      const fixture = await seedReadyProject();
      fixtures.push(fixture);
      for (let index = 0; index < perProject; index += 1) {
        expect((await checkAt(fixture)).status).toBe(200);
      }
    }
    expect(await countOf(`account:${OWNER_ACCOUNT_ID}:actions-readiness`)).toBe(
      READINESS_CHECKS_PER_ACCOUNT_WINDOW,
    );

    const fresh = await seedReadyProject();
    const logs: string[] = [];
    await expectAccountRefusal(await checkAt(fresh, logs));
    expect(fresh.stub.calls).toEqual([]);
    // A project with budget of its own left is refused as well: the account's count is the one spent.
    const [first] = fixtures;
    if (first === undefined) {
      throw new Error('no project seeded');
    }
    const before = first.stub.calls.length;
    await expectAccountRefusal(await checkAt(first));
    expect(first.stub.calls.length).toBe(before);

    const line = logs
      .map((entry) => JSON.parse(entry) as Record<string, unknown>)
      .find((entry) => entry['message'] === 'actions readiness rate limited');
    expect(line).toMatchObject({ level: 'warn', slug: fresh.slug, scope: 'account' });
  });

  it('leaves the projects of another account unaffected', async () => {
    await spendAccount(OWNER_ACCOUNT_ID);
    await expectAccountRefusal(await checkAt(await seedReadyProject()));

    const ownerOfB = await seedSessionUser('owner');
    const installationId = 7783;
    const repoId = 990_802;
    await linkInstallation(ownerOfB.account.id, installationId);
    const { slug } = await seedAccountProject(ownerOfB.account, { tracker: 'console', repoId });
    await env.DB.prepare(`UPDATE projects SET installation_id = ?2 WHERE slug = ?1`)
      .bind(slug, installationId)
      .run();
    const repo = `acme/${slug}`;
    const project = { slug, accountId: ownerOfB.account.id, repoId, repo, defaultBranch: 'main' };
    expect(await saveAccessSource(project, 'api_key', 0)).toBe('saved');
    const world = readyWorld(repoId, rendering);
    world.installationId = installationId;
    const stub = stubGitHub(
      (call) => answerSetupRead(world, repo, rendering, call) ?? json(404, { message: 'Not Found' }),
    );
    const response = await sendAsSession(
      ownerOfB,
      'GET',
      `/api/v1/projects/${slug}/actions-setup`,
      undefined,
      { github: githubAt(stub), origin: SETUP_ORIGIN },
      localEnv({ CONSOLE_PUBLIC_ORIGIN: SETUP_ORIGIN, AUTH_MODE: undefined }),
    );
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await countOf(`account:${ownerOfB.account.id}:actions-readiness`)).toBe(1);
  });

  it('still refuses past the per-project limit, and a check its project refuses spends nothing of the account', async () => {
    const fixture = await seedReadyProject();
    for (let index = 0; index < READINESS_CHECKS_PER_WINDOW; index += 1) {
      expect((await checkAt(fixture)).status).toBe(200);
    }
    const limited = await checkAt(fixture);
    expect(limited.status).toBe(429);
    expect(await slugOf(limited)).toBe('rate-limited');
    expect(await limited.clone().json()).toMatchObject({
      detail: `At most ${String(READINESS_CHECKS_PER_WINDOW)} readiness checks per ${String(READINESS_WINDOW_SECONDS / 60)} minutes for a project`,
    });
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await countOf(`account:${OWNER_ACCOUNT_ID}:actions-readiness`)).toBe(READINESS_CHECKS_PER_WINDOW);
  });

  it('refuses the switch to actions too once the account is spent, before any GitHub call', async () => {
    await spendAccount(OWNER_ACCOUNT_ID);
    const fixture = await seedReadyProject();
    const response = await fetchApi(
      `/api/v1/projects/${fixture.slug}/dispatch`,
      localEnv({ CONSOLE_PUBLIC_ORIGIN: SETUP_ORIGIN }),
      {
        method: 'PUT',
        origin: SETUP_ORIGIN,
        github: githubAt(fixture.stub),
        headers: { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
        body: JSON.stringify({ dispatch: 'actions' }),
      },
    );
    await expectAccountRefusal(response);
    expect(fixture.stub.calls).toEqual([]);
    const row = await env.DB.prepare(`SELECT dispatch FROM projects WHERE slug = ?1`)
      .bind(fixture.slug)
      .first<{ dispatch: string }>();
    expect(row?.dispatch).toBe('pull');
  });
});
