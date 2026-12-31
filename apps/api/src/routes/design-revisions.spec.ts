import { env } from 'cloudflare:test';
import {
  TEAM_CONFIG_SCHEMA,
  type DesignRevisionDto,
  type DesignRevisionListDto,
  type JobDto,
} from '@shared/contracts';
import { commandLines, designRevisionMarkerOf } from '@shared/owner-grammar';
import { JobsRepo, RunnerRefusedKindsRepo } from '@worker/db';
import type { FakeGitHubOAuth } from '@worker/github/testing';
import { ApiGitHub } from '../github';
import { fetchApi } from '../testing/access-kit';
import { seedRunningDesignerJob } from '../testing/design-revision-kit';
import { json, localEnv, seedProject, stubGitHub, type GitHubCall } from '../testing/github-kit';
import { runnerOf } from '../testing/orchestration-kit';
import { OWNER, fakeGitHub, resetOwnerConnections, seedConnection } from '../testing/owner-kit';
import { seedAccountProject, seedSessionUser, sendAsSession } from '../testing/session-kit';
import { jobActor, send, sendAsService, slugOf } from '../testing/tracker-kit';

// #1171 (#780 S6) through the routes in workerd: the owner's revision checked against the round's document at the
// head it was read at, stored, and asked for with one comment on the owner's token; the reads, the withdrawal and
// the `ui-designer` job's answer; and every role × route of the matrix rows.

const ISSUE = 781;
const DEV_SHA = '2'.repeat(40);
const COMMIT = 'c'.repeat(40);
const RAW = 'application/vnd.github.raw+json';
const NOW = Date.parse('2026-12-07T09:00:00.000Z');
const LAYOUT = {
  dir: 'col',
  gap: 'space-4',
  pad: 'space-0',
  align: 'stretch',
  justify: 'start',
  wrap: false,
  grow: false,
  surface: 'none',
};
const DOC = JSON.stringify({
  schema: 'tc-design/v1',
  issue: ISSUE,
  round: 'v3',
  title: 'Команда',
  frames: [
    {
      id: 'f-mac',
      name: 'Идёт прогон',
      state: 'running',
      device: 'mac',
      root: {
        id: 'root',
        type: 'stack',
        layout: LAYOUT,
        children: [
          { id: 't1', type: 'text', text: 'Обновлено 15:11', style: 'body-sm', color: 'text-2' },
          { id: 's1', type: 'component', component: 'Stat', props: { label: 'В работе', tone: 'neutral' } },
          { id: 's2', type: 'component', component: 'Stat', props: { label: 'Влито', tone: 'neutral' } },
        ],
      },
    },
  ],
});
const DOC_PATH = `docs/design/${String(ISSUE)}-team/v3/design.json`;
const DOC_BLOB = 'd'.repeat(40);

const REVISION = {
  round: 'v3',
  baseSha: DEV_SHA,
  ops: [
    { op: 'setText', id: 't1', text: 'Обновлено только что' },
    { op: 'move', id: 's2', index: 1 },
  ],
  comments: [{ id: 'c1', target: 's1', text: 'Крупнее, пожалуйста' }],
  note: 'Посмотрите',
};

interface Harness {
  readonly slug: string;
  readonly repo: string;
  readonly fake: FakeGitHubOAuth;
  readonly github: ApiGitHub;
  readonly calls: GitHubCall[];
  projectYml: string;
  /** The comment POST answers 500, as a GitHub outage would. */
  failComment: boolean;
}

function toRequest(call: GitHubCall): Request {
  return new Request(call.url.href, {
    method: call.method,
    headers: call.headers,
    ...(call.body === undefined ? {} : { body: call.body }),
  });
}

const base64 = (text: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

let counter = 0;
let jobs = 0;
/** A job id as the queue mints them (a ULID), unique per case. */
const jobUlid = (): string => {
  jobs += 1;
  return `01M6YSNJ0000000000JB${String(jobs).padStart(6, '0')}`;
};

/** A fresh project per case: revisions are append-only and reference their project, so no case reuses one. */
async function harness(): Promise<Harness> {
  counter += 1;
  const slug = `dr${String(counter)}`;
  const repo = `acme/design-${String(counter)}`;
  await seedProject(slug, repo);
  const fake = fakeGitHub({ tokenTag: 'TESTSENTINEL', now: () => NOW });
  fake.seedIssue({ repo, number: ISSUE, title: 'Команда', author: OWNER.login, repoOwner: OWNER });
  const h = { slug, repo, fake, projectYml: 'owner:\n  language: ru\n', failComment: false } as Harness;
  const stub = stubGitHub(async (call) => {
    const path = call.url.pathname.replace(`/repos/${repo}`, '');
    if (call.method === 'GET') {
      if (call.url.pathname === `/repos/${repo}`) {
        // The fake answers the owner's permission check; the design reads also need the default branch.
        const answer = await fake.handle(toRequest(call));
        const body = answer.ok ? ((await answer.json()) as Record<string, unknown>) : {};
        return json(200, { ...body, default_branch: 'dev' });
      }
      if (path === '/branches/dev') return json(200, { name: 'dev', commit: { sha: DEV_SHA } });
      if (path === '/pulls') return json(200, []);
      if (path === `/git/trees/${DEV_SHA}`) {
        return json(200, {
          sha: DEV_SHA,
          truncated: false,
          tree: [{ path: DOC_PATH, type: 'blob', sha: DOC_BLOB, size: DOC.length }],
        });
      }
      if (path === `/git/blobs/${DOC_BLOB}` && call.headers.get('accept') === RAW) {
        return new Response(DOC, { status: 200, headers: { 'Content-Type': 'application/vnd.github.raw' } });
      }
      if (path === '/contents/.product-team/project.yml') {
        return json(200, {
          type: 'file',
          encoding: 'base64',
          size: h.projectYml.length,
          content: base64(h.projectYml),
        });
      }
    }
    if (h.failComment && call.method === 'POST' && path.endsWith('/comments')) {
      return json(500, { message: 'Server Error' });
    }
    return fake.handle(toRequest(call));
  });
  Object.assign(h, {
    calls: stub.calls,
    github: new ApiGitHub({ fetch: stub.fetch, now: () => NOW, sleep: async () => undefined }),
  });
  await seedConnection(fake, { nowMs: NOW });
  return h;
}

const revisionsPath = (h: { slug: string }): string =>
  `/api/v1/projects/${h.slug}/designs/${String(ISSUE)}/revisions`;

function post(h: Harness, body: unknown = REVISION): Promise<Response> {
  return fetchApi(revisionsPath(h), localEnv(), {
    method: 'POST',
    headers: { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    github: h.github,
  });
}

async function created(h: Harness): Promise<DesignRevisionDto> {
  const response = await post(h);
  expect(response.status).toBe(201);
  return (await response.json()) as DesignRevisionDto;
}

const writes = (h: Harness): string[] =>
  h.calls
    .filter((c) => c.method !== 'GET' && !c.url.pathname.startsWith('/app/'))
    .map((c) => `${c.method} ${c.url.pathname}`);

async function auditKinds(target: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    'SELECT kind, details FROM audit_events WHERE target = ?1 ORDER BY id',
  )
    .bind(target)
    .all<{ kind: string; details: string }>();
  for (const row of results) {
    // Ids, counts and enums only: never the owner's or the agent's words.
    expect(row.details).not.toMatch(/Обновлено|Крупнее|Посмотрите|тон/);
  }
  return results.map((row) => row.kind);
}

beforeEach(async () => {
  await resetOwnerConnections();
  for (const table of ['own_writes', 'own_write_claims']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
});

describe('POST …/designs/:issue/revisions', () => {
  it('stores the revision with its words and asks the designer with one comment on the owner token', async () => {
    const h = await harness();
    const revision = await created(h);

    expect(revision).toMatchObject({
      issue: ISSUE,
      round: 'v3',
      baseSha: DEV_SHA,
      ops: REVISION.ops,
      comments: REVISION.comments,
      note: 'Посмотрите',
      state: 'open',
      outcomeCommit: null,
      words: [
        'Text t1: “Обновлено 15:11” → “Обновлено только что” (draft)',
        'Order in stack root: Stat “Влито” (s2) from 3 to 2 of 3',
        'Comment on Stat “В работе” (s1): “Крупнее, пожалуйста”',
      ],
    });
    expect(writes(h)).toEqual([`POST /repos/${h.repo}/issues/${String(ISSUE)}/comments`]);
    const body = h.fake.comments[0]?.body ?? '';
    expect(designRevisionMarkerOf(body)).toEqual({ id: revision.id, round: 'v3' });
    expect(body.split('\n')[1]).toBe('Правка дизайна #781 · раунд v3: изменений — 2, комментариев — 1.');
    expect(commandLines(body, true)).toEqual([]);
    expect(revision.requestUrl).toMatch(/^https:\/\/github\.com\//);
    expect(await auditKinds(revision.id)).toEqual(['design-revision.created']);
  });

  it('queues one design-revision job of the ui-designer holding the issue, its payload ids only (#1172)', async () => {
    const h = await harness();
    const revision = await created(h);
    const { results } = await env.DB.prepare(
      `SELECT kind, role, state, payload, dedupe_key, requested_by FROM jobs WHERE project_slug = ?1`,
    )
      .bind(h.slug)
      .all<{
        kind: string;
        role: string;
        state: string;
        payload: string;
        dedupe_key: string;
        requested_by: string;
      }>();
    expect(results).toEqual([
      {
        kind: 'design-revision',
        role: 'ui-designer',
        state: 'queued',
        payload: JSON.stringify({ items: [ISSUE], revision: revision.id, round: 'v3' }),
        dedupe_key: `design-revision:${h.slug}:${revision.id}`,
        requested_by: 'owner',
      },
    ]);
    const listed = await send('GET', `/api/v1/projects/${h.slug}/jobs`);
    const [job] = ((await listed.json()) as { jobs: JobDto[] }).jobs;
    expect(job).toMatchObject({
      kind: 'design-revision',
      role: 'ui-designer',
      items: [ISSUE],
      designRevision: { revision: revision.id, round: 'v3' },
    });
  });

  it('keeps the revision when the ui-designer role is switched off, and queues nothing', async () => {
    const h = await harness();
    const saved = await send(
      'PUT',
      `/api/v1/projects/${h.slug}/team-config`,
      { config: { schema: TEAM_CONFIG_SCHEMA, roles: { 'ui-designer': { enabled: false } } } },
      { ifMatch: '"0"' },
    );
    expect(saved.status).toBe(200);
    const revision = await created(h);
    expect(revision.state).toBe('open');
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM jobs WHERE project_slug = ?1')
      .bind(h.slug)
      .first<{ n: number }>();
    expect(row?.n).toBe(0);
  });

  it('keeps the revision while the connected runner runs no such job (#1734), and queues nothing', async () => {
    const h = await harness();
    const runner = await runnerOf(h.slug);
    await new RunnerRefusedKindsRepo(env.DB).record(runner.id, 'design-revision', new Date().toISOString());
    expect((await created(h)).state).toBe('open');
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM jobs WHERE project_slug = ?1')
      .bind(h.slug)
      .first<{ n: number }>();
    expect(row?.n).toBe(0);
  });

  it('answers 201 and keeps the revision when queueing its job throws (#1263); nothing is queued', async () => {
    const h = await harness();
    const enqueue = vi.spyOn(JobsRepo.prototype, 'enqueue').mockRejectedValue(new Error('D1_ERROR: busy'));
    try {
      const revision = await created(h);
      expect(revision.state).toBe('open');
      expect(enqueue).toHaveBeenCalledTimes(1);
    } finally {
      enqueue.mockRestore();
    }
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM jobs WHERE project_slug = ?1')
      .bind(h.slug)
      .first<{ n: number }>();
    expect(row?.n).toBe(0);
    expect(h.fake.comments).toHaveLength(1);
  });

  it('409 design-moved when the console read another head or round; nothing stored or written', async () => {
    const h = await harness();
    for (const body of [
      { ...REVISION, baseSha: '3'.repeat(40) },
      { ...REVISION, round: 'v2' },
    ]) {
      const response = await post(h, body);
      expect(response.status).toBe(409);
      expect(await slugOf(response)).toBe('design-moved');
      await expect(response.json()).resolves.toMatchObject({ sha: DEV_SHA, round: 'v3' });
    }
    expect(writes(h)).toEqual([]);
    const list = (await (
      await send('GET', revisionsPath(h), undefined, { github: h.github })
    ).json()) as DesignRevisionListDto;
    expect(list.revisions).toEqual([]);
  });

  it.each<[string, unknown, string]>([
    [
      'an op that does not fit the round',
      { ...REVISION, ops: [{ op: 'setText', id: 's1', text: 'x' }] },
      'ops[0]',
    ],
    ['an unknown node', { ...REVISION, ops: [{ op: 'delete', id: 'gone' }] }, 'ops[0]'],
    [
      'a value off the registry',
      { ...REVISION, ops: [{ op: 'setProp', id: 's1', key: 'tone', value: 'pink' }] },
      'ops',
    ],
    [
      'a comment pinned nowhere',
      { ...REVISION, comments: [{ id: 'c1', target: 'nope', text: 'x' }] },
      'comments[0].target',
    ],
    ['a bad shape', { ...REVISION, ops: 'all' }, 'ops'],
  ])('422 design-revision-invalid for %s', async (_, body, field) => {
    const h = await harness();
    const response = await post(h, body);
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('design-revision-invalid');
    await expect(response.json()).resolves.toMatchObject({ field });
    expect(writes(h)).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['text', { ops: [{ op: 'setText', id: 't1', text: 'ghp_' + 'a'.repeat(36) }] }, 'ops[0].text'],
    [
      'a comment',
      { comments: [{ id: 'c1', target: 's1', text: 'key sk-ant-api03-' + 'a'.repeat(90) }] },
      'comments[0].text',
    ],
    ['the note', { note: 'token ghp_' + 'b'.repeat(36) }, 'note'],
  ])('422 body-secret for a credential in %s, before GitHub is asked', async (_, change, field) => {
    const h = await harness();
    const response = await post(h, { ...REVISION, ...change });
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('body-secret');
    const problem = (await response.json()) as Record<string, unknown>;
    expect(problem['field']).toBe(field);
    expect(JSON.stringify(problem)).not.toMatch(/ghp_|sk-ant/);
    expect(h.calls.filter((c) => !c.url.pathname.startsWith('/app/'))).toEqual([]);
  });

  it('409 design-revision-open while one waits for the designer, and takes a new one once it is withdrawn', async () => {
    const h = await harness();
    const first = await created(h);
    const second = await post(h);
    expect(second.status).toBe(409);
    expect(await slugOf(second)).toBe('design-revision-open');
    expect(h.fake.comments).toHaveLength(1);
    expect((await send('POST', `${revisionsPath(h)}/${first.id}/withdraw`, {})).status).toBe(200);
    expect((await post(h)).status).toBe(201);
  });

  it('withdraws the revision when the request comment cannot be written, so a new one can be sent', async () => {
    const h = await harness();
    h.failComment = true;
    const response = await post(h);
    expect(response.status).toBeGreaterThanOrEqual(500);
    const list = (await (await send('GET', revisionsPath(h))).json()) as DesignRevisionListDto;
    expect(list.revisions.map((item) => item.state)).toEqual(['withdrawn']);
    expect(await auditKinds(list.revisions[0]?.id ?? '')).toEqual([
      'design-revision.created',
      'design-revision.withdrawn',
    ]);
    h.failComment = false;
    expect((await post(h)).status).toBe(201);
  });
});

describe('GET, withdraw and the job’s outcome', () => {
  it('lists newest first and reads one; 404 for another issue, a bad id or an unknown one', async () => {
    const h = await harness();
    const revision = await created(h);
    const list = (await (await send('GET', revisionsPath(h))).json()) as DesignRevisionListDto;
    expect(list.revisions.map((item) => item.id)).toEqual([revision.id]);
    expect((await send('GET', `${revisionsPath(h)}/${revision.id}`)).status).toBe(200);
    for (const path of [
      `/api/v1/projects/${h.slug}/designs/782/revisions/${revision.id}`,
      `${revisionsPath(h)}/not-a-ulid`,
      `${revisionsPath(h)}/01JF0000000000000000000000`,
    ]) {
      const response = await send('GET', path);
      expect(response.status).toBe(404);
      expect(await slugOf(response)).toBe('design-revision-not-found');
    }
  });

  it('the holding ui-designer job reads it and answers applied; a second answer is 409', async () => {
    const h = await harness();
    const revision = await created(h);
    const job = { ...jobActor('ui-designer', jobUlid(), [ISSUE]) };
    await seedRunningDesignerJob(h.slug, job.jobId ?? '', 'task');
    const read = await send('GET', `${revisionsPath(h)}/${revision.id}`, undefined, { job });
    expect(read.status).toBe(200);
    await expect(read.json()).resolves.toMatchObject({ words: revision.words });

    const outcome = await send(
      'POST',
      `${revisionsPath(h)}/${revision.id}/outcome`,
      { applied: { commit: COMMIT } },
      { job },
    );
    expect(outcome.status).toBe(200);
    await expect(outcome.json()).resolves.toMatchObject({ state: 'applied', outcomeCommit: COMMIT });
    const again = await send(
      'POST',
      `${revisionsPath(h)}/${revision.id}/outcome`,
      { question: { text: 'Ещё?' } },
      { job },
    );
    expect(again.status).toBe(409);
    expect(await slugOf(again)).toBe('design-revision-closed');
    expect(await auditKinds(revision.id)).toEqual(['design-revision.created', 'design-revision.answered']);
  });

  it('takes a question, refuses a secret in it, and 409 job-finished for a job that is not running', async () => {
    const h = await harness();
    const revision = await created(h);
    const job = jobActor('ui-designer', jobUlid(), [ISSUE]);
    const path = `${revisionsPath(h)}/${revision.id}/outcome`;
    const notRunning = await send('POST', path, { question: { text: 'Какой тон?' } }, { job });
    expect(notRunning.status).toBe(409);
    expect(await slugOf(notRunning)).toBe('job-finished');

    await seedRunningDesignerJob(h.slug, job.jobId ?? '', 'task');
    const secret = await send('POST', path, { question: { text: 'ghp_' + 'c'.repeat(36) } }, { job });
    expect(secret.status).toBe(422);
    expect(await slugOf(secret)).toBe('body-secret');
    const asked = await send('POST', path, { question: { text: 'Какой тон?' } }, { job });
    expect(asked.status).toBe(200);
    await expect(asked.json()).resolves.toMatchObject({ state: 'question', outcomeText: 'Какой тон?' });
  });

  it('403 item-not-held for a ui-designer job that does not hold the issue', async () => {
    const h = await harness();
    const revision = await created(h);
    const job = jobActor('ui-designer', jobUlid(), [ISSUE + 1]);
    await seedRunningDesignerJob(h.slug, job.jobId ?? '', 'task');
    const response = await send(
      'POST',
      `${revisionsPath(h)}/${revision.id}/outcome`,
      { applied: { commit: COMMIT } },
      { job },
    );
    expect(response.status).toBe(403);
    expect(await slugOf(response)).toBe('design-revision-role');
  });

  it('withdrawing cancels the revision’s still-queued job, audited (#1263)', async () => {
    const h = await harness();
    const revision = await created(h);
    const response = await send('POST', `${revisionsPath(h)}/${revision.id}/withdraw`, {});
    expect(response.status).toBe(200);
    const job = await env.DB.prepare(
      `SELECT id, state, result, token_hash FROM jobs WHERE project_slug = ?1 AND kind = 'design-revision'`,
    )
      .bind(h.slug)
      .first<{ id: string; state: string; result: string; token_hash: string | null }>();
    expect(job).toMatchObject({
      state: 'cancelled',
      token_hash: null,
      result: '{"reason":"revision-withdrawn"}',
    });
    expect(await auditKinds(job?.id ?? '')).toEqual(['job.dispatched', 'job.cancelled']);
  });

  it('withdrawing leaves a running job alone; its answer then meets 409 design-revision-closed', async () => {
    const h = await harness();
    const revision = await created(h);
    const queued = await env.DB.prepare(
      `SELECT id FROM jobs WHERE project_slug = ?1 AND kind = 'design-revision'`,
    )
      .bind(h.slug)
      .first<{ id: string }>();
    await env.DB.prepare(`UPDATE jobs SET state = 'cancelled', finished_at = ?2 WHERE id = ?1`)
      .bind(queued?.id ?? '', new Date(NOW).toISOString())
      .run();
    const job = jobActor('ui-designer', jobUlid(), [ISSUE]);
    await seedRunningDesignerJob(h.slug, job.jobId ?? '');
    await env.DB.prepare(`UPDATE jobs SET dedupe_key = ?2 WHERE id = ?1`)
      .bind(job.jobId ?? '', `design-revision:${h.slug}:${revision.id}`)
      .run();

    expect((await send('POST', `${revisionsPath(h)}/${revision.id}/withdraw`, {})).status).toBe(200);
    const running = await env.DB.prepare('SELECT state FROM jobs WHERE id = ?1')
      .bind(job.jobId ?? '')
      .first<{ state: string }>();
    expect(running?.state).toBe('running');
    const answer = await send(
      'POST',
      `${revisionsPath(h)}/${revision.id}/outcome`,
      { applied: { commit: COMMIT } },
      { job },
    );
    expect(answer.status).toBe(409);
    expect(await slugOf(answer)).toBe('design-revision-closed');
  });

  it('a withdrawal that fails to cancel the job still answers 200 with the revision withdrawn', async () => {
    const h = await harness();
    const revision = await created(h);
    const reads = vi
      .spyOn(JobsRepo.prototype, 'findLiveByDedupeKeys')
      .mockRejectedValue(new Error('D1_ERROR: busy'));
    try {
      const response = await send('POST', `${revisionsPath(h)}/${revision.id}/withdraw`, {});
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ state: 'withdrawn' });
    } finally {
      reads.mockRestore();
    }
  });

  it('403 item-not-held when a ui-designer job reads the revisions of an issue it does not hold (#1266 S6)', async () => {
    const h = await harness();
    const revision = await created(h);
    const job = jobActor('ui-designer', jobUlid(), [ISSUE + 1]);
    await seedRunningDesignerJob(h.slug, job.jobId ?? '', 'task');
    for (const path of [revisionsPath(h), `${revisionsPath(h)}/${revision.id}`]) {
      const response = await send('GET', path, undefined, { job });
      expect(response.status, path).toBe(403);
      expect(await slugOf(response)).toBe('design-revision-role');
      const body = JSON.stringify(await response.json());
      expect(body).toContain('item-not-held');
      expect(body).not.toMatch(/Обновлено|Крупнее/);
    }
    // The owner still reads every issue's revisions.
    expect((await send('GET', `${revisionsPath(h)}/${revision.id}`)).status).toBe(200);
  });

  it('the owner withdraws once; 409 after', async () => {
    const h = await harness();
    const revision = await created(h);
    const path = `${revisionsPath(h)}/${revision.id}/withdraw`;
    const first = await send('POST', path, {});
    expect(first.status).toBe(200);
    await expect(first.json()).resolves.toMatchObject({ state: 'withdrawn' });
    expect((await send('POST', path, {})).status).toBe(409);
  });
});

describe('every role × route', () => {
  const id = '01JF0000000000000000000000';
  const routes = (slug: string): readonly (readonly ['GET' | 'POST', string, unknown])[] => [
    ['GET', `/api/v1/projects/${slug}/designs/${String(ISSUE)}/revisions`, undefined],
    ['GET', `/api/v1/projects/${slug}/designs/${String(ISSUE)}/revisions/${id}`, undefined],
    ['POST', `/api/v1/projects/${slug}/designs/${String(ISSUE)}/revisions`, REVISION],
    ['POST', `/api/v1/projects/${slug}/designs/${String(ISSUE)}/revisions/${id}/withdraw`, {}],
    [
      'POST',
      `/api/v1/projects/${slug}/designs/${String(ISSUE)}/revisions/${id}/outcome`,
      { applied: { commit: COMMIT } },
    ],
  ];

  it('a member of the account gets 403 on every route, reads included', async () => {
    const member = await seedSessionUser('member');
    const { slug } = await seedAccountProject(member.account);
    for (const [method, path, body] of routes(slug)) {
      const response = await sendAsSession(member, method, path, body);
      expect(response.status, `${method} ${path}`).toBe(403);
    }
  });

  it('a session owner of the account reads and withdraws, but sends no request on the environment owner’s token', async () => {
    const owner = await seedSessionUser('owner');
    const { slug } = await seedAccountProject(owner.account);
    const [list, one, create, withdraw, outcome] = routes(slug);
    for (const [route, status] of [
      [list, 200],
      [one, 404],
      [create, 403],
      [withdraw, 404],
      [outcome, 403],
    ] as const) {
      const [method, path, body] = route ?? ['GET', '', undefined];
      const response = await sendAsSession(owner, method, path, body);
      expect(response.status, `${method} ${path}`).toBe(status);
    }
  });

  it('the service identity gets 403 on every route', async () => {
    const h = await harness();
    for (const [method, path, body] of routes(h.slug)) {
      expect((await sendAsService(method, path, body)).status, `${method} ${path}`).toBe(403);
    }
  });

  it.each(['pm', 'dev', 'reviewer', 'ux-designer'])('a %s job gets 403 on every route', async (role) => {
    const h = await harness();
    const job = jobActor(role, 'job-other', [ISSUE]);
    for (const [method, path, body] of routes(h.slug)) {
      expect((await send(method, path, body, { job })).status, `${method} ${path}`).toBe(403);
    }
  });

  it('the ui-designer job reads and answers, but never creates or withdraws', async () => {
    const h = await harness();
    const job = jobActor('ui-designer', 'job-ui', [ISSUE]);
    const [list, one, create, withdraw, outcome] = routes(h.slug);
    for (const [route, status] of [
      [list, 200],
      [one, 404],
      [create, 403],
      [withdraw, 403],
      [outcome, 404],
    ] as const) {
      const [method, path, body] = route ?? ['GET', '', undefined];
      expect((await send(method, path, body, { job })).status, `${method} ${path}`).toBe(status);
    }
  });

  it('a job of another project gets 404 project-not-found', async () => {
    const h = await harness();
    const job = { ...jobActor('ui-designer', 'job-ui', [ISSUE]), projectSlug: 'elsewhere' };
    const [list] = routes(h.slug);
    const response = await send('GET', list?.[1] ?? '', undefined, { job });
    expect(response.status).toBe(404);
  });
});
