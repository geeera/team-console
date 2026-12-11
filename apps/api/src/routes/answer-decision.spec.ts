import { env } from 'cloudflare:test';
import { isProblemDetails, problemSlugOf } from '@shared/contracts';
import { answerComment } from '@shared/owner-grammar';
import { DecisionLogRepo } from '@worker/db';
import type { FakeGitHubOAuth } from '@worker/github/testing';
import { ApiGitHub } from '../github';
import {
  OWNER as OWNER_EMAIL,
  SERVICE_TOKEN_ID,
  accessEnv,
  createSigningKey,
  fetchApi,
  signAccessToken,
  stubJwksServer,
  uniqueTeamDomain,
} from '../testing/access-kit';
import {
  json,
  localEnv,
  resetProjects,
  seedProject,
  stubGitHub,
  type GitHubCall,
  type StubGitHub,
} from '../testing/github-kit';
import { OWNER, fakeGitHub, resetOwnerConnections, seedConnection } from '../testing/owner-kit';
import { seedAccountProject, seedMembership, seedSessionUser, seedUser } from '../testing/session-kit';

// #1323 slice 2a: an answer on an option card, bound to the revision of the questions the owner saw, end to end
// through the Worker. The fake GitHub takes the comments; the stub serves the live issue, whose body a case may edit
// between the owner's read and the write.

const REPO = 'geeera/team-console';
const PATH = (issue: number): string => `/api/v1/projects/tc/issues/${String(issue)}/answer`;
const WRITE_HEADERS = { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' };
/** 2026-12-10T09:15:00Z: the date the comment carries. */
const DECIDED_AT = Date.parse('2026-12-10T09:15:00.000Z');

const QUESTIONS =
  'Groomed by the PM.\n\n## Questions for the owner\n\n**Q1. Which storage do we use?**\n' +
  '- (a) Cloudflare R2, free up to 10 GB (recommended)\n- (b) Self-hosted SeaweedFS\n\n' +
  '**Q2. Who can answer from the phone?**\n- (a) The owner only (recommended)\n- (b) The owner and an approver\n';
/** `ownerQuestionsRevisionOf` of that card: `revisions["two questions, en"]` of the grammar's fixture. */
const REVISION = '4fdbcf007ba5a92712945378e5051f6db059e9303a5135d02d997c944e936e36';
/** `comments["as recommended"].body` of @shared/owner-grammar's fixtures/owner-decisions.json, byte for byte. */
const AS_RECOMMENDED =
  '/approve — owner (2026-12-10, team console): «Как рекомендовано»\n\n' +
  '- Q1. Which storage do we use? → (a)\n' +
  '  - (a) Cloudflare R2, free up to 10 GB — recommended\n' +
  '  - (b) Self-hosted SeaweedFS\n' +
  '- Q2. Who can answer from the phone? → (a)\n' +
  '  - (a) The owner only — recommended\n' +
  '  - (b) The owner and an approver\n\n' +
  `<!-- pt-owner-decision {"n":2,"rev":"${REVISION}","v":1} -->\n`;

const RECOMMENDED = [
  { number: 1, letter: 'a' },
  { number: 2, letter: 'a' },
];
const SECOND_CHANGED = [
  { number: 1, letter: 'a' },
  { number: 2, letter: 'b' },
];

interface Issue {
  readonly labels: readonly string[];
  readonly body: string;
  readonly association?: string;
}

const ISSUES: Readonly<Record<number, Issue>> = {
  1: { labels: ['kind:chore', 'needs:owner', 'owner:scope'], body: QUESTIONS },
  2: { labels: ['kind:chore', 'needs:owner', 'owner:money', 'owner:scope'], body: QUESTIONS },
  3: { labels: ['kind:chore', 'needs:owner', 'owner:scope'], body: QUESTIONS, association: 'NONE' },
  4: { labels: ['kind:chore', 'needs:owner', 'owner:scope', 'e2e:fixture'], body: QUESTIONS },
  5: { labels: ['kind:chore', 'needs:owner', 'owner:scope'], body: QUESTIONS },
};

interface Harness {
  readonly fake: FakeGitHubOAuth;
  readonly stub: StubGitHub;
  readonly github: ApiGitHub;
  clock: number;
  /** The issue bodies as the team edited them since the owner's read. */
  readonly bodies: Map<number, string>;
}

function toRequest(call: GitHubCall): Request {
  return new Request(call.url.href, {
    method: call.method,
    headers: call.headers,
    ...(call.body === undefined ? {} : { body: call.body }),
  });
}

function harness(): Harness {
  const fake = fakeGitHub({ tokenTag: 'TESTSENTINEL' });
  const h: Harness = {
    fake,
    clock: DECIDED_AT,
    bodies: new Map(),
    stub: stubGitHub(async (call) => {
      const path = call.url.pathname;
      if (call.url.origin === 'https://github.com' || path === '/user' || path.endsWith('/comments')) {
        return fake.handle(toRequest(call));
      }
      const issue = /^\/repos\/geeera\/team-console\/issues\/(\d+)$/.exec(path);
      if (call.method === 'GET' && issue !== null) {
        const number = Number(issue[1]);
        const found = ISSUES[number];
        if (found === undefined) {
          return json(404, { message: 'Not Found' });
        }
        const association = found.association ?? 'OWNER';
        return json(200, {
          number,
          state: 'open',
          labels: found.labels.map((name) => ({ name })),
          body: h.bodies.get(number) ?? found.body,
          html_url: `https://github.com/${REPO}/issues/${String(number)}`,
          author_association: association,
          user:
            association === 'NONE'
              ? { login: 'stranger', type: 'User' }
              : { login: OWNER.login, type: 'User' },
        });
      }
      if (/\/issues\/\d+\/events$/.test(path)) {
        return json(200, []);
      }
      if (call.method === 'GET' && path === `/repos/${REPO}`) {
        return json(200, { full_name: REPO, private: false, default_branch: 'dev', owner: OWNER });
      }
      return json(404, { message: 'Not Found' });
    }),
    github: undefined as unknown as ApiGitHub,
  };
  Object.assign(h, { github: new ApiGitHub({ fetch: h.stub.fetch, now: () => h.clock }) });
  return h;
}

async function answer(
  h: Harness,
  issue: number,
  body: unknown,
  options: { bindings?: ReturnType<typeof localEnv>; headers?: Record<string, string>; suffix?: string } = {},
): Promise<Response> {
  return fetchApi(`${PATH(issue)}${options.suffix ?? ''}`, options.bindings ?? localEnv(), {
    method: 'POST',
    headers: options.headers ?? WRITE_HEADERS,
    body: JSON.stringify(body),
    github: h.github,
  });
}

function approve(
  choices: readonly { number: number; letter: string }[] = RECOMMENDED,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    command: 'approve',
    ownerSaid: 'Как рекомендовано',
    decision: { revision: REVISION, choices, confirmed: false },
    ...overrides,
  };
}

async function problemOf(
  response: Response,
): Promise<{ slug: string | null; body: Record<string, unknown> }> {
  const body = (await response.json()) as Record<string, unknown>;
  if (!isProblemDetails(body)) {
    throw new Error(`not a problem: ${JSON.stringify(body)}`);
  }
  return { slug: problemSlugOf(body.type), body };
}

async function ownWrites(): Promise<Record<string, unknown>[]> {
  const { results } = await env.DB.prepare(
    'SELECT comment_id, issue_number, kind, revision FROM own_writes ORDER BY created_at, comment_id',
  ).all();
  return results;
}

beforeEach(async () => {
  await resetProjects();
  await resetOwnerConnections();
  await env.DB.prepare('DELETE FROM own_writes').run();
  await env.DB.prepare('DELETE FROM own_write_claims').run();
  await seedProject('tc', REPO);
});

describe('an approve on an option card', () => {
  it('201: writes the decision record byte for byte as the owner and records the revision', async () => {
    const h = harness();
    await seedConnection(h.fake);
    const response = await answer(h, 1, approve());
    expect(response.status).toBe(201);
    const comment = h.fake.comments[0];
    expect(await response.json()).toEqual({
      commentId: comment?.id,
      url: `https://github.com/${REPO}/issues/1#issuecomment-${String(comment?.id)}`,
      section: 'question',
      command: 'approve',
      replayed: false,
    });
    expect(h.fake.comments).toEqual([
      { id: comment?.id, repo: REPO, issue: 1, author: OWNER.login, body: AS_RECOMMENDED },
    ]);
    expect(await ownWrites()).toEqual([
      { comment_id: comment?.id, issue_number: 1, kind: 'answer', revision: REVISION },
    ]);
  });

  it('writes a Qn line for a changed choice, the words and via push on the head line', async () => {
    const h = harness();
    await seedConnection(h.fake);
    const response = await answer(
      h,
      1,
      approve(SECOND_CHANGED, { ownerSaid: 'Ответить так. Давайте сначала без approver', via: 'push' }),
    );
    expect(response.status).toBe(201);
    const body = h.fake.comments[0]?.body ?? '';
    expect(body.split('\n').slice(0, 3)).toEqual([
      '/approve — owner (2026-12-10, team console, push): «Ответить так. Давайте сначала без approver»',
      'Q2: b',
      '',
    ]);
    expect(body).toContain('- Q2. Who can answer from the phone? → (b)\n');
  });

  it('replays the same answer (200), and refuses another choice on the answered revision (409 already-answered)', async () => {
    const h = harness();
    await seedConnection(h.fake);
    const first = await answer(h, 1, approve());
    expect(first.status).toBe(201);
    const url = `https://github.com/${REPO}/issues/1#issuecomment-${String(h.fake.comments[0]?.id)}`;

    h.clock += 1_000;
    const replay = await answer(h, 1, approve());
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotent-Replayed')).toBe('true');

    // Past the replay window the same bytes are still this answer, found by the revision.
    h.clock += 120_000;
    const late = await answer(h, 1, approve());
    expect(late.status).toBe(200);
    expect(((await late.json()) as { replayed: boolean }).replayed).toBe(true);

    const other = await answer(h, 1, approve(SECOND_CHANGED));
    expect(other.status).toBe(409);
    const { slug, body } = await problemOf(other);
    expect(slug).toBe('already-answered');
    expect(body).toMatchObject({ url, decidedAt: new Date(DECIDED_AT).toISOString() });
    expect(h.fake.comments).toHaveLength(1);
  });

  it('lets the owner answer again once the team changed the questions', async () => {
    const h = harness();
    await seedConnection(h.fake);
    expect((await answer(h, 1, approve())).status).toBe(201);
    h.bodies.set(1, QUESTIONS.replace('Self-hosted SeaweedFS', 'Self-hosted MinIO'));
    const changed = await answer(h, 1, approve());
    const { body } = await problemOf(changed);
    const live = String(body['revision']);
    expect(
      (
        await answer(
          h,
          1,
          approve(RECOMMENDED, { decision: { revision: live, choices: RECOMMENDED, confirmed: false } }),
        )
      ).status,
    ).toBe(201);
    expect(h.fake.comments).toHaveLength(2);
  });
});

describe('refusals, nothing written', () => {
  it('409 question-changed with the live revision when the body was edited between the read and the write', async () => {
    const h = harness();
    await seedConnection(h.fake);
    h.bodies.set(
      1,
      QUESTIONS.replace('(a) The owner only (recommended)', '(a) The owner only').replace(
        '(b) The owner and an approver',
        '(b) The owner and an approver (recommended)',
      ),
    );
    const response = await answer(h, 1, approve());
    expect(response.status).toBe(409);
    const { slug, body } = await problemOf(response);
    expect(slug).toBe('question-changed');
    expect(body['revision']).toMatch(/^[0-9a-f]{64}$/);
    expect(body['revision']).not.toBe(REVISION);
    expect(h.fake.comments).toEqual([]);
    expect(await ownWrites()).toEqual([]);
  });

  it('409 question-changed with revision null when the item holds no option card any more', async () => {
    const h = harness();
    await seedConnection(h.fake);
    h.bodies.set(1, 'The questions were answered in chat.');
    const response = await answer(h, 1, approve());
    expect(response.status).toBe(409);
    expect(await problemOf(response)).toMatchObject({ slug: 'question-changed', body: { revision: null } });
    expect(h.fake.comments).toEqual([]);
  });

  it("409 question-changed on an outsider's body: it never makes an option card", async () => {
    const h = harness();
    await seedConnection(h.fake);
    const response = await answer(h, 3, approve());
    expect(response.status).toBe(409);
    expect(await problemOf(response)).toMatchObject({ slug: 'question-changed', body: { revision: null } });
  });

  it('422 answer-confirmation-required on an owner:money item without the confirmation; 201 with it', async () => {
    const h = harness();
    await seedConnection(h.fake);
    const refused = await answer(h, 2, approve());
    expect(refused.status).toBe(422);
    expect(await problemOf(refused)).toMatchObject({
      slug: 'answer-confirmation-required',
      body: { categories: ['money'] },
    });
    expect(h.fake.comments).toEqual([]);
    const confirmed = await answer(
      h,
      2,
      approve(RECOMMENDED, { decision: { revision: REVISION, choices: RECOMMENDED, confirmed: true } }),
    );
    expect(confirmed.status).toBe(201);
  });

  it('422 answer-confirmation-required for a plain approve on an owner:money option card; nothing written', async () => {
    const h = harness();
    await seedConnection(h.fake);
    const refused = await answer(h, 2, { command: 'approve', ownerSaid: 'Как рекомендовано' });
    expect(refused.status).toBe(422);
    expect(await problemOf(refused)).toMatchObject({
      slug: 'answer-confirmation-required',
      body: { categories: ['money'] },
    });
    expect(h.fake.comments).toEqual([]);
    expect(await ownWrites()).toEqual([]);
  });

  it('keeps a plain approve on a scope option card working: today’s screens send no decision', async () => {
    const h = harness();
    await seedConnection(h.fake);
    const response = await answer(h, 1, { command: 'approve', ownerSaid: 'Как рекомендовано' });
    expect(response.status).toBe(201);
    expect(h.fake.comments.map((comment) => comment.body)).toEqual([
      '/approve\n\n_Answered by the owner in the team console: «Как рекомендовано»_\n',
    ]);
  });

  it.each([
    [
      'a letter the question does not offer',
      [
        { number: 1, letter: 'a' },
        { number: 2, letter: 'c' },
      ],
    ],
    ['a question left out', [{ number: 1, letter: 'a' }]],
    ['a question the item does not ask', [...RECOMMENDED, { number: 3, letter: 'a' }]],
  ])('422 answer-choices-invalid on %s', async (_name, choices) => {
    const h = harness();
    await seedConnection(h.fake);
    const response = await answer(h, 1, approve(choices));
    expect(response.status).toBe(422);
    expect(await problemOf(response)).toMatchObject({
      slug: 'answer-choices-invalid',
      body: { field: 'decision.choices' },
    });
    expect(h.fake.comments).toEqual([]);
  });

  it.each([
    [
      'choices on a reject',
      {
        command: 'reject',
        text: 'no',
        ownerSaid: 'нет',
        decision: { revision: REVISION, choices: RECOMMENDED, confirmed: false },
      },
    ],
    ['words in text next to choices', approve(RECOMMENDED, { text: 'Так' })],
    [
      'an approve without choices',
      { command: 'approve', ownerSaid: 'да', decision: { revision: REVISION, confirmed: false } },
    ],
    [
      'a revision that is not hex',
      approve(RECOMMENDED, { decision: { revision: 'x', choices: RECOMMENDED, confirmed: false } }),
    ],
    [
      'an unknown member in decision',
      approve(RECOMMENDED, {
        decision: { revision: REVISION, choices: RECOMMENDED, confirmed: false, chosen: 'a' },
      }),
    ],
    [
      'a question chosen twice',
      approve([
        { number: 1, letter: 'a' },
        { number: 1, letter: 'b' },
      ]),
    ],
    ['another via', approve(RECOMMENDED, { via: 'email' })],
  ])('422 validation on %s, before any GitHub read', async (_name, body) => {
    const h = harness();
    await seedConnection(h.fake);
    const response = await answer(h, 1, body);
    expect(response.status).toBe(422);
    expect((await problemOf(response)).slug).toBe('validation');
    expect(h.stub.calls.filter((call) => call.url.pathname.includes('/issues/'))).toEqual([]);
  });
});

describe('a reject on an option card', () => {
  it('writes the plain answer, bound to the revision: a later approve of the same questions is already-answered', async () => {
    const h = harness();
    await seedConnection(h.fake);
    const rejected = await answer(h, 5, {
      command: 'reject',
      text: 'Не сейчас',
      ownerSaid: 'Отклонить',
      decision: { revision: REVISION, confirmed: false },
    });
    expect(rejected.status).toBe(201);
    expect(h.fake.comments[0]?.body).toBe(
      answerComment({
        command: 'reject',
        text: 'Не сейчас',
        ownerSaid: 'Отклонить',
        section: 'question',
        via: 'console',
      }),
    );
    expect(await ownWrites()).toMatchObject([{ issue_number: 5, revision: REVISION }]);
    expect((await problemOf(await answer(h, 5, approve()))).slug).toBe('already-answered');
  });
});

describe('the lookup (#120) of an answer on an option card', () => {
  it('finds the comment by the revision, and answers null before anything was written', async () => {
    const h = harness();
    await seedConnection(h.fake);
    const lookup = { ...approve(), sentAgoMs: 300_000 };
    const before = await answer(h, 1, lookup, { suffix: '/lookup' });
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual({ answer: null });

    expect((await answer(h, 1, approve())).status).toBe(201);
    h.clock += 24 * 60 * 60 * 1000;
    const after = await answer(h, 1, lookup, { suffix: '/lookup' });
    expect(after.status).toBe(200);
    expect(await after.json()).toEqual({
      answer: {
        commentId: h.fake.comments[0]?.id,
        url: `https://github.com/${REPO}/issues/1#issuecomment-${String(h.fake.comments[0]?.id)}`,
        section: 'question',
        command: 'approve',
        replayed: true,
      },
    });
    expect(h.fake.comments).toHaveLength(1);
  });

  it('never returns another answer to the revision as this one: 409 already-answered with its own link and date', async () => {
    const h = harness();
    await seedConnection(h.fake);
    expect((await answer(h, 1, approve())).status).toBe(201);
    const url = `https://github.com/${REPO}/issues/1#issuecomment-${String(h.fake.comments[0]?.id)}`;
    h.clock += 300_000;

    for (const other of [
      approve(SECOND_CHANGED),
      approve(RECOMMENDED, { ownerSaid: 'Другие слова' }),
      {
        command: 'reject',
        ownerSaid: 'Отклонить',
        text: 'Не сейчас',
        decision: { revision: REVISION, confirmed: false },
      },
    ]) {
      const looked = await answer(h, 1, { ...other, sentAgoMs: 300_000 }, { suffix: '/lookup' });
      expect(looked.status).toBe(409);
      const { slug, body } = await problemOf(looked);
      expect(slug).toBe('already-answered');
      expect(body).toMatchObject({ url, decidedAt: new Date(DECIDED_AT).toISOString() });
      // The caller's own command or choices never come back as if they were recorded.
      expect(body).not.toHaveProperty('command');
      expect(body).not.toHaveProperty('choices');
      expect(body).not.toHaveProperty('answer');
    }
    expect(h.fake.comments).toHaveLength(1);
  });
});

describe('a retry across UTC midnight (#1323 rework)', () => {
  it("is still this answer: composed with the write's own date, it replays, and the lookup finds it", async () => {
    const h = harness();
    await seedConnection(h.fake);
    h.clock = Date.parse('2026-12-10T23:59:30.000Z');
    expect((await answer(h, 1, approve(SECOND_CHANGED))).status).toBe(201);

    h.clock = Date.parse('2026-12-11T00:01:00.000Z');
    const replay = await answer(h, 1, approve(SECOND_CHANGED));
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { replayed: boolean }).replayed).toBe(true);

    const looked = await answer(
      h,
      1,
      { ...approve(SECOND_CHANGED), sentAgoMs: 90_000 },
      { suffix: '/lookup' },
    );
    expect(looked.status).toBe(200);
    expect(((await looked.json()) as { answer: { commentId: number } | null }).answer?.commentId).toBe(
      h.fake.comments[0]?.id,
    );

    const other = await answer(h, 1, approve());
    expect(other.status).toBe(409);
    expect((await problemOf(other)).slug).toBe('already-answered');
    expect(h.fake.comments).toHaveLength(1);
  });
});

describe('who may answer an option card', () => {
  it('403 service-protected-item for the service identity on an e2e:fixture option card; nothing written', async () => {
    const h = harness();
    await seedConnection(h.fake, { environment: 'stage' });
    const jwks = stubJwksServer();
    const teamDomain = uniqueTeamDomain();
    const key = await createSigningKey();
    jwks.set(teamDomain, { keys: [key.publicJwk] });
    const token = await signAccessToken(key, teamDomain, {
      claims: { email: undefined, common_name: SERVICE_TOKEN_ID },
    });
    const response = await answer(h, 4, approve(), {
      bindings: accessEnv(teamDomain, { ENVIRONMENT: 'stage' }),
      headers: { ...WRITE_HEADERS, 'Cf-Access-Jwt-Assertion': token },
    });
    expect(response.status).toBe(403);
    expect((await problemOf(response)).slug).toBe('service-protected-item');
    expect(h.fake.comments).toEqual([]);
    expect(await ownWrites()).toEqual([]);
  });

  it('403 account-owner-only for a member of the project’s account; no GitHub call, nothing written', async () => {
    const h = harness();
    const linked = await seedUser('linked');
    const other = await seedSessionUser('owner');
    await seedMembership(other.account.id, linked, 'member');
    await env.DB.prepare('UPDATE users SET access_subject = ?2 WHERE id = ?1')
      .bind(linked, 'linked-decision-member')
      .run();
    const project = await seedAccountProject(other.account);
    const jwks = stubJwksServer();
    const teamDomain = uniqueTeamDomain();
    const key = await createSigningKey();
    jwks.set(teamDomain, { keys: [key.publicJwk] });
    const token = await signAccessToken(key, teamDomain, {
      claims: { email: OWNER_EMAIL },
      subject: 'linked-decision-member',
    });
    const response = await fetchApi(
      `/api/v1/projects/${project.slug}/issues/1/answer`,
      accessEnv(teamDomain),
      {
        method: 'POST',
        headers: { ...WRITE_HEADERS, 'Cf-Access-Jwt-Assertion': token },
        body: JSON.stringify(approve()),
        github: h.github,
      },
    );
    expect(response.status).toBe(403);
    expect((await problemOf(response)).slug).toBe('account-owner-only');
    expect(h.stub.calls).toEqual([]);
    expect(h.fake.comments).toEqual([]);
    expect(await ownWrites()).toEqual([]);
  });
});

describe('the decision log (#1327)', () => {
  it('records the option-card decision as written: questions, choice, words, revision, kind, via', async () => {
    const h = harness();
    await seedConnection(h.fake);
    const response = await answer(
      h,
      2,
      approve(SECOND_CHANGED, {
        ownerSaid: 'Ответить так',
        via: 'push',
        decision: { revision: REVISION, choices: SECOND_CHANGED, confirmed: true },
      }),
    );
    expect(response.status).toBe(201);
    const id = h.fake.comments[0]?.id ?? 0;
    expect(await new DecisionLogRepo(env.DB).findByComment('tc', id)).toMatchObject({
      form: 'decision',
      command: 'approve',
      itemNumber: 2,
      itemUrl: `https://github.com/${REPO}/issues/2`,
      ownerSaid: 'Ответить так',
      text: '',
      revision: REVISION,
      questions: [
        expect.objectContaining({ number: 1, recommended: 'a', chosen: 'a' }),
        expect.objectContaining({
          number: 2,
          recommended: 'a',
          chosen: 'b',
          text: 'Who can answer from the phone?',
        }),
      ],
      categories: ['money', 'scope'],
      kind: 'money',
      decidedBy: OWNER.login,
      decidedByUserId: String(OWNER.id),
      via: 'push',
      channel: 'team console',
    });
  });

  it('records a reject on an option card bound to its revision, and a replay adds nothing', async () => {
    const h = harness();
    await seedConnection(h.fake);
    const reject = {
      command: 'reject',
      text: 'not now',
      ownerSaid: 'нет',
      decision: { revision: REVISION, confirmed: false },
    };
    expect((await answer(h, 1, reject)).status).toBe(201);
    h.clock += 1_000;
    expect((await answer(h, 1, reject)).status).toBe(200);
    const { results } = await env.DB.prepare(
      `SELECT form, command, text, owner_said, revision, questions FROM decision_log WHERE project_slug = 'tc'`,
    ).all();
    expect(results).toEqual([
      {
        form: 'plain',
        command: 'reject',
        text: 'not now',
        owner_said: 'нет',
        revision: REVISION,
        questions: null,
      },
    ]);
  });

  it('writes nothing to the log on a refusal', async () => {
    const h = harness();
    await seedConnection(h.fake);
    expect((await answer(h, 2, approve())).status).toBe(422);
    expect(await env.DB.prepare(`SELECT count(*) AS n FROM decision_log`).first()).toEqual({ n: 0 });
  });
});
