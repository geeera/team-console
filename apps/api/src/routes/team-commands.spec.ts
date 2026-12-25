import { env } from 'cloudflare:test';
import { OwnWritesRepo } from '@worker/db';
import {
  DEFAULT_FREEZE_DAYS,
  OWNER_ACCOUNT_ID,
  isProblemDetails,
  problemSlugOf,
  type ProjectDto,
  type TeamStatusDto,
} from '@shared/contracts';
import type { FakeGitHubOAuth } from '@worker/github/testing';
import { FakeRoutines } from '@worker/routines/testing';
import { pauseCommentBody, resumeCommentBody } from '@worker/run-log';
import { ApiGitHub } from '../github';
import { resumeAccounts, stopAccount } from '../testing/account-stop-kit';
import {
  SERVICE_TOKEN_ID,
  accessEnv,
  createSigningKey,
  fetchApi,
  signAccessToken,
  stubJwksServer,
  uniqueTeamDomain,
} from '../testing/access-kit';
import {
  TOKEN_SENTINEL,
  json,
  localEnv,
  resetProjects,
  seedProject,
  stubGitHub,
  type GitHubCall,
} from '../testing/github-kit';
import { OWNER, fakeGitHub, resetOwnerConnections, seedConnection } from '../testing/owner-kit';
import { seedMembership, seedSession, seedUser, sendAsSession } from '../testing/session-kit';
import { MAX_COMMENT_PAGES } from '../team/run-log-reader';
import { COMMAND_REPLAY_WINDOW_MS, REQUEST_LOCK_MS } from './team-commands';

// #114: team status, pause / resume and "Run now", end to end through the Worker. The fake GitHub serves the run log
// (issue #22) to the installation token and takes the owner's writes; the fake routines API takes the fires. No
// real service is ever called, and every credential is a sentinel.

const REPO = 'geeera/team-console';
const LOG = 22;
const WRITE_HEADERS = { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' };
// Assembled at run time so the secret scanners never see a token-shaped literal.
const SLOT_TOKEN = ['sk', 'ant', 'oat01', 'TESTSENTINELslot'].join('-');
const PROJECT_YML = 'name: Team Console\nteam:\n  plugin_ref: stable\n  run_log_issue: 22\n';
const MINUTE = 60_000;

const SECRETS = {
  SLOT_TOKEN_TC_PM: SLOT_TOKEN,
  SLOT_ROUTINE_TC_PM: 'trig_pm01',
  SLOT_TOKEN_TC_DEV: SLOT_TOKEN,
  SLOT_ROUTINE_TC_DEV: 'trig_dev01',
};

interface Harness {
  readonly fake: FakeGitHubOAuth;
  readonly routines: FakeRoutines;
  readonly github: ApiGitHub;
  readonly calls: GitHubCall[];
  readonly logs: string[];
  readonly texts: string[];
  clock: number;
  /** Runs after GitHub answered each call, as if someone wrote to GitHub meanwhile (#143). */
  afterCall?: (call: GitHubCall) => void | Promise<void>;
  /** GitHub's answer to a call instead of the fake's, when it returns one. */
  replyTo?: ((call: GitHubCall) => Response | undefined) | undefined;
  /**
   * #1545: project.yml reads GitHub answers before it starts failing with a 500 (the run log's own read stays whole,
   * so only the sprint's freeze-days read fails); unset, every read is answered.
   */
  projectYmlReadsBeforeFailure?: number;
  /** project.yml instead of `PROJECT_YML`, which pins the run log. */
  projectYml?: string;
}

function toRequest(call: GitHubCall): Request {
  return new Request(call.url.href, {
    method: call.method,
    headers: call.headers,
    ...(call.body === undefined ? {} : { body: call.body }),
  });
}

function base64(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

const BOT = 'team-console-team[bot]';

/** `author`: who opened the run log — the owner (as on team-console's #22) or the team's bot (#141). */
function harness(labels: string[] = ['team:run-log'], author: string = OWNER.login): Harness {
  const h = { logs: [], texts: [], clock: Date.parse('2026-10-01T12:00:00.000Z') } as unknown as Harness;
  const fake = fakeGitHub({ tokenTag: 'TESTSENTINEL', now: () => h.clock });
  fake.seedIssue({
    repo: REPO,
    number: LOG,
    title: 'Team run log',
    author,
    labels,
    repoOwner: OWNER,
  });
  const stub = stubGitHub(async (call) => {
    if (call.url.pathname === `/repos/${REPO}/contents/.product-team/project.yml`) {
      if (h.projectYmlReadsBeforeFailure !== undefined) {
        if (h.projectYmlReadsBeforeFailure <= 0) {
          return json(500, { message: 'Server Error' });
        }
        h.projectYmlReadsBeforeFailure -= 1;
      }
      const yml = h.projectYml ?? PROJECT_YML;
      return json(200, {
        type: 'file',
        encoding: 'base64',
        size: yml.length,
        content: base64(yml),
      });
    }
    const response = h.replyTo?.(call) ?? (await fake.handle(toRequest(call)));
    await h.afterCall?.(call);
    return response;
  });
  Object.assign(h, {
    fake,
    routines: new FakeRoutines({ hangMs: 300 }),
    calls: stub.calls,
    github: new ApiGitHub({ fetch: stub.fetch, now: () => h.clock, sleep: async () => undefined }),
  });
  return h;
}

async function call(
  h: Harness,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  bindings = localEnv(SECRETS),
): Promise<Response> {
  const response = await fetchApi(`/api/v1/projects/tc${path}`, bindings, {
    method,
    headers: method === 'POST' ? WRITE_HEADERS : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    github: h.github,
    routinesFetch: h.routines.fetch,
    routinesDeadlineMs: 50,
    logSink: (line) => h.logs.push(line),
  });
  h.texts.push(await response.clone().text(), JSON.stringify([...response.headers.entries()]));
  return response;
}

const status = async (h: Harness): Promise<TeamStatusDto> => (await call(h, 'GET', '/team/status')).json();
const run = (h: Harness, slot: string): Promise<Response> => call(h, 'POST', '/runs', { slot });

async function slugOf(response: Response): Promise<{ slug: string | null; body: Record<string, unknown> }> {
  const body = (await response.json()) as Record<string, unknown>;
  if (!isProblemDetails(body)) {
    throw new Error(`not a problem: ${JSON.stringify(body)}`);
  }
  return { slug: problemSlugOf(body.type), body };
}

function teamEntry(h: Harness, id: string, slot: string, state: string, minutesAgo: number): void {
  h.fake.addComment(REPO, LOG, {
    body: `<!-- pt-run id=${id} slot=${slot} state=${state} -->\n**${slot}** ${state}`,
    author: OWNER.login,
    createdAt: h.clock - minutesAgo * MINUTE,
  });
}

function ownerWrites(h: Harness): string[] {
  return h.calls
    .filter((c) => c.method !== 'GET' && c.url.pathname.startsWith(`/repos/${REPO}/issues/${LOG}`))
    .map((c) => `${c.method} ${c.url.pathname.replace(`/repos/${REPO}/issues/${LOG}`, '')} ${c.body ?? ''}`);
}

beforeEach(async () => {
  await resetProjects();
  await resetOwnerConnections();
  await env.DB.prepare('DELETE FROM slot_requests').run();
  await env.DB.prepare('DELETE FROM own_writes').run();
  await env.DB.prepare('DELETE FROM own_write_claims').run();
  await seedProject('tc', REPO);
});

describe('GET /team/status', () => {
  it('reads the run log fresh: state, run-log link, setup per slot with secret names, last runs and locks', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    teamEntry(h, 'p1', 'slot-pm', 'started', 300);
    teamEntry(h, 'p1', 'slot-pm', 'finished', 250);
    teamEntry(h, 'd1', 'slot-dev', 'started', 30);

    const body = await status(h);
    expect(body).toMatchObject({
      state: 'running',
      pausedAt: null,
      runLogUrl: `https://github.com/${REPO}/issues/${LOG}`,
      ownerConnected: true,
      environment: 'local',
      snooze: { snoozed: false },
    });
    expect(body.slots).toEqual([
      {
        slot: 'pm',
        setup: 'present',
        secrets: { token: 'SLOT_TOKEN_TC_PM', routine: 'SLOT_ROUTINE_TC_PM' },
        lastRun: { at: '2026-10-01T07:50:00Z', state: 'finished' },
        lock: null,
      },
      {
        slot: 'dev',
        setup: 'present',
        secrets: { token: 'SLOT_TOKEN_TC_DEV', routine: 'SLOT_ROUTINE_TC_DEV' },
        lastRun: null,
        lock: {
          kind: 'started',
          runId: 'd1',
          since: '2026-10-01T11:30:00Z',
          until: '2026-10-01T14:30:00.000Z',
        },
      },
      {
        slot: 'qa',
        setup: 'missing',
        secrets: { token: 'SLOT_TOKEN_TC_QA', routine: 'SLOT_ROUTINE_TC_QA' },
        lastRun: null,
        lock: null,
      },
    ]);
  });

  it('a label without an owner record is the team pausing itself; an outsider entry is ignored', async () => {
    const h = harness(['team:run-log', 'team:paused']);
    h.fake.addComment(REPO, LOG, {
      body: '<!-- pt-run id=x slot=slot-dev state=started -->',
      author: 'outsider',
      createdAt: h.clock - MINUTE,
    });
    const body = await status(h);
    expect(body.state).toBe('paused-by-team');
    expect(body.ownerConnected).toBe(false);
    expect(body.slots[1]?.lock).toBeNull();
  });

  it('carries the project snooze for the panel (#221), from D1', async () => {
    const h = harness();
    await env.DB.prepare(
      "UPDATE projects SET snoozed_at = '2026-10-01T11:00:00.000Z', snoozed_until = NULL, snooze_allows_urgent = 0 WHERE slug = 'tc'",
    ).run();
    expect((await status(h)).snooze).toEqual({
      snoozed: true,
      until: null,
      allowsUrgent: false,
      since: '2026-10-01T11:00:00.000Z',
    });
  });
});

describe('POST /team/pause and /team/resume', () => {
  it('pause writes exactly what `runlog pause` writes, on the owner token; status shows who and when', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });

    const response = await call(h, 'POST', '/team/pause', { reason: 'отпуск до понедельника' });
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      state: 'paused-by-owner',
      runLogUrl: `https://github.com/${REPO}/issues/${LOG}`,
      replayed: false,
    });
    const body = pauseCommentBody({ reason: 'отпуск до понедельника', source: 'team-console' }, h.clock);
    expect(ownerWrites(h)).toEqual([
      'POST /labels {"labels":["team:paused"]}',
      `POST /comments ${JSON.stringify({ body })}`,
    ]);
    expect(h.fake.comments.at(-1)?.author).toBe(OWNER.login);
    expect(h.fake.labelsOf(REPO, LOG)).toContain('team:paused');
    await expect(status(h)).resolves.toMatchObject({
      state: 'paused-by-owner',
      pausedAt: '2026-10-01T12:00:00Z',
    });
  });

  // #1131: GitHub can deliver the comment's webhook before the console records it; the hooks Worker then matches it
  // by issue and body, so that mark must already hold while the comment is posted, and go once the record does.
  it('marks the comment as its own before posting it, and lets the mark go once it is recorded', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    const writes = new OwnWritesRepo(env.DB);
    const seen: boolean[] = [];
    h.afterCall = async (c) => {
      if (c.method === 'POST' && c.url.pathname.endsWith('/comments') && typeof c.body === 'string') {
        const { body } = JSON.parse(c.body) as { body: string };
        seen.push(await writes.isOwnComment({ commentId: 1, repo: REPO, issueNumber: LOG, body }, h.clock));
      }
    };

    expect((await call(h, 'POST', '/team/pause', { reason: 'x' })).status).toBe(201);
    expect(seen).toEqual([true]);
    const { results } = await env.DB.prepare('SELECT body_hash FROM own_write_claims').all();
    expect(results).toEqual([]);
  });

  it('lets the command claim go when the in-flight mark cannot be written, so a retry is not held off', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    vi.spyOn(OwnWritesRepo.prototype, 'markInFlight').mockRejectedValueOnce(new Error('D1 is down'));
    expect((await call(h, 'POST', '/team/pause', { reason: 'x' })).status).toBe(500);
    vi.restoreAllMocks();
    expect(ownerWrites(h)).toEqual([]);
    expect((await call(h, 'POST', '/team/pause', { reason: 'x' })).status).toBe(201);
  });

  it('lets the claims go when the label write fails before the comment, so a retry is not held off', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    h.replyTo = (c) =>
      c.method === 'POST' && c.url.pathname.endsWith('/labels')
        ? new Response(JSON.stringify({ message: 'bad gateway' }), { status: 502 })
        : undefined;
    expect((await call(h, 'POST', '/team/pause', { reason: 'x' })).status).toBe(502);
    expect(ownerWrites(h).filter((w) => w.startsWith('POST /comments'))).toEqual([]);

    h.replyTo = undefined;
    expect((await call(h, 'POST', '/team/pause', { reason: 'x' })).status).toBe(201);
  });

  it('a repeat within 60 s is replayed; after it, pausing a paused team changes nothing (409)', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    await call(h, 'POST', '/team/pause', {});
    const writes = ownerWrites(h).length;

    const repeat = await call(h, 'POST', '/team/pause', {});
    expect(repeat.status).toBe(200);
    expect(repeat.headers.get('Idempotent-Replayed')).toBe('true');
    expect(ownerWrites(h)).toHaveLength(writes);

    h.clock += COMMAND_REPLAY_WINDOW_MS + 1;
    const again = await call(h, 'POST', '/team/pause', {});
    expect(again.status).toBe(409);
    await expect(slugOf(again)).resolves.toMatchObject({
      slug: 'team-already-paused',
      body: { state: 'paused-by-owner', pausedAt: '2026-10-01T12:00:00Z' },
    });
    expect(ownerWrites(h)).toHaveLength(writes);
  });

  it('resume removes the label and records itself like `runlog resume`; a running team is 409', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    await call(h, 'POST', '/team/pause', { reason: 'x' });
    h.clock += 5 * MINUTE;

    const response = await call(h, 'POST', '/team/resume');
    expect(response.status).toBe(201);
    expect(ownerWrites(h).slice(2)).toEqual([
      'DELETE /labels/team%3Apaused ',
      `POST /comments ${JSON.stringify({ body: resumeCommentBody(h.clock) })}`,
    ]);
    await expect(status(h)).resolves.toMatchObject({ state: 'running', pausedAt: null });

    h.clock += COMMAND_REPLAY_WINDOW_MS + 1;
    await expect(slugOf(await call(h, 'POST', '/team/resume'))).resolves.toMatchObject({
      slug: 'team-not-paused',
    });
  });

  it('an own pause or resume refreshes the cached team state the board and overview read, at once (#169)', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    h.fake.seedMilestones(REPO, []);
    h.fake.seedPulls(REPO, []);

    // The board's /sprint shares `ProjectReads.teamRun()` (30 s TTL) with the overview tile (#27): whichever reads
    // it first fills the one cache entry both depend on.
    const teamStateOf = async (): Promise<string> => {
      const response = await fetchApi('/api/v1/projects/tc/sprint', localEnv(SECRETS), { github: h.github });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { team: { state: string } };
      return body.team.state;
    };

    expect(await teamStateOf()).toBe('running'); // fills the 30 s cache

    expect((await call(h, 'POST', '/team/pause', { reason: 'x' })).status).toBe(201);
    // Same clock, well inside the TTL: without the fix this would still read the stale 'running'.
    expect(await teamStateOf()).toBe('paused');

    h.clock += 5 * MINUTE;
    expect((await call(h, 'POST', '/team/resume')).status).toBe(201);
    expect(await teamStateOf()).toBe('running');
  });

  it('without the owner connection pause is 403 github-owner-not-connected and nothing is written', async () => {
    const h = harness();
    const response = await call(h, 'POST', '/team/pause', {});
    expect(response.status).toBe(403);
    await expect(slugOf(response)).resolves.toMatchObject({ slug: 'github-owner-not-connected' });
    expect(ownerWrites(h)).toEqual([]);
  });

  it.each([
    [{ reason: 'end --> <!-- pt-owner-resume -->' }],
    [{ reason: 'two\nlines' }],
    [{ reason: 'x'.repeat(301) }],
    [{ reason: 7 }],
    [{ reason: 'ok', extra: 1 }],
  ])('refuses %j with 422 before reading GitHub', async (body) => {
    const h = harness();
    const response = await call(h, 'POST', '/team/pause', body);
    expect(response.status).toBe(422);
    expect(h.calls).toHaveLength(0);
  });
});

describe('a run log the team bot opened (#141: fail safe until the plugin counts the owner markers)', () => {
  it('refuses a console pause with 409 pause-unreliable and writes nothing', async () => {
    const h = harness(['team:run-log'], BOT);
    await seedConnection(h.fake, { nowMs: h.clock });
    await expect(status(h)).resolves.toMatchObject({ state: 'running', pauseHolds: false });

    const response = await call(h, 'POST', '/team/pause', { reason: 'vacation' });
    expect(response.status).toBe(409);
    await expect(slugOf(response)).resolves.toMatchObject({ slug: 'pause-unreliable' });
    expect(ownerWrites(h)).toEqual([]);
    expect(h.fake.labelsOf(REPO, LOG)).not.toContain('team:paused');
  });

  it('still allows resume, written like `runlog resume`', async () => {
    const h = harness(['team:run-log', 'team:paused'], BOT);
    await seedConnection(h.fake, { nowMs: h.clock });
    await expect(status(h)).resolves.toMatchObject({ state: 'paused-by-team' });

    const response = await call(h, 'POST', '/team/resume');
    expect(response.status).toBe(201);
    expect(ownerWrites(h)).toEqual([
      'DELETE /labels/team%3Apaused ',
      `POST /comments ${JSON.stringify({ body: resumeCommentBody(h.clock) })}`,
    ]);
  });

  it('an owner-opened log pauses as before', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    expect((await call(h, 'POST', '/team/pause', {})).status).toBe(201);
    expect(h.fake.labelsOf(REPO, LOG)).toContain('team:paused');
  });

  /**
   * The issue's reproduction: a team auto-pause (by `agent`: the bot in app mode, the owner's own account in
   * same-account mode), an owner `/resume`, then a pause record in the owner's own comment, `team:paused` on.
   */
  function reproduction(logAuthor: string, agent: string): Harness {
    const h = harness(['team:run-log', 'team:paused'], logAuthor);
    h.fake.addComment(REPO, LOG, {
      body: '<!-- pt-paused -->\n**Team paused**: 3 failed runs in a row.',
      author: agent,
      createdAt: h.clock - 11 * 24 * 60 * MINUTE,
    });
    h.fake.addComment(REPO, LOG, {
      body: '/resume',
      author: OWNER.login,
      createdAt: h.clock - 10 * 24 * 60 * MINUTE,
    });
    h.fake.addComment(REPO, LOG, {
      body: pauseCommentBody({ reason: 'vacation', source: 'team-console' }, h.clock - 60 * MINUTE),
      author: OWNER.login,
      createdAt: h.clock - 60 * MINUTE,
    });
    return h;
  }

  it('status says Pause would not hold, and that the next run lifts an owner pause the team does not count', async () => {
    const h = reproduction(BOT, BOT);
    await seedConnection(h.fake, { nowMs: h.clock });
    await expect(status(h)).resolves.toMatchObject({
      state: 'paused-by-owner',
      pauseHolds: false,
      pauseLiftsAtNextRun: true,
    });
  });

  it.each([
    ['app mode: the team writes as its bot', BOT],
    ['same-account mode: the team writes as the owner', OWNER.login],
  ])('an owner-opened log (%s) keeps the same pause', async (_, agent) => {
    const h = reproduction(OWNER.login, agent);
    await seedConnection(h.fake, { nowMs: h.clock });
    await expect(status(h)).resolves.toMatchObject({
      state: 'paused-by-owner',
      pauseHolds: true,
      pauseLiftsAtNextRun: false,
    });
  });

  it.each([
    ['app mode', BOT],
    ['same-account mode', OWNER.login],
  ])('an owner-opened log (%s) takes a console pause after a team pause and a /resume', async (_, agent) => {
    const h = harness(['team:run-log'], OWNER.login);
    h.fake.addComment(REPO, LOG, {
      body: '<!-- pt-paused -->\n**Team paused**: 3 failed runs in a row.',
      author: agent,
      createdAt: h.clock - 2 * 24 * 60 * MINUTE,
    });
    h.fake.addComment(REPO, LOG, {
      body: '/resume',
      author: OWNER.login,
      createdAt: h.clock - 24 * 60 * MINUTE,
    });
    await seedConnection(h.fake, { nowMs: h.clock });
    await expect(status(h)).resolves.toMatchObject({ pauseHolds: true, pauseLiftsAtNextRun: false });

    expect((await call(h, 'POST', '/team/pause', { reason: 'vacation' })).status).toBe(201);
    h.clock += MINUTE;
    await expect(status(h)).resolves.toMatchObject({
      state: 'paused-by-owner',
      pauseHolds: true,
      pauseLiftsAtNextRun: false,
    });
  });
});

describe('the Access service identity (#114 grooming: owner-only)', () => {
  it.each([
    ['/team/pause', { reason: 'x' }],
    ['/team/resume', {}],
    ['/runs', { slot: 'dev' }],
  ])('POST %s answers 403 owner-only; nothing read, written or fired', async (path, body) => {
    const h = harness(['team:run-log', 'team:paused']);
    await seedConnection(h.fake, { nowMs: h.clock });
    const jwks = stubJwksServer();
    const teamDomain = uniqueTeamDomain();
    const key = await createSigningKey();
    jwks.set(teamDomain, { keys: [key.publicJwk] });
    const token = await signAccessToken(key, teamDomain, {
      claims: { email: undefined, common_name: SERVICE_TOKEN_ID },
    });
    const response = await fetchApi(
      `/api/v1/projects/tc${path}`,
      accessEnv(teamDomain, { ...SECRETS, ENVIRONMENT: 'dev' }),
      {
        method: 'POST',
        headers: { ...WRITE_HEADERS, 'Cf-Access-Jwt-Assertion': token },
        body: JSON.stringify(body),
        github: h.github,
        routinesFetch: h.routines.fetch,
      },
    );
    expect(response.status).toBe(403);
    await expect(slugOf(response)).resolves.toMatchObject({ slug: 'owner-only' });
    expect(h.calls).toEqual([]);
    expect(h.routines.fires).toEqual([]);
  });
});

describe('POST /runs', () => {
  it('fires the slot routine once without the owner connection, then locks the slot for 15 minutes', async () => {
    const h = harness();
    const response = await run(h, 'dev');
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({
      slot: 'dev',
      requestedAt: '2026-10-01T12:00:00.000Z',
      lockedUntil: '2026-10-01T12:15:00.000Z',
      runLogUrl: `https://github.com/${REPO}/issues/${LOG}`,
    });
    expect(h.routines.fires).toEqual([
      expect.objectContaining({
        routineId: 'trig_dev01',
        text: `product=tc repo=${REPO} slot=slot-dev source=team-console requested_at=2026-10-01T12:00:00.000Z`,
        anthropicVersion: '2023-06-01',
        hasBetaHeader: false,
        bearerShaped: true,
      }),
    ]);
    expect(ownerWrites(h)).toEqual([]);

    h.clock += 5 * MINUTE;
    const again = await run(h, 'dev');
    expect(again.status).toBe(409);
    await expect(slugOf(again)).resolves.toMatchObject({
      slug: 'run-requested',
      body: { since: '2026-10-01T12:00:00.000Z', until: '2026-10-01T12:15:00.000Z', lock: 'requested' },
    });
    await expect(status(h)).resolves.toMatchObject({
      slots: [
        { lock: null },
        { lock: { kind: 'requested', since: '2026-10-01T12:00:00.000Z' } },
        { lock: null },
      ],
    });

    h.clock += REQUEST_LOCK_MS;
    expect((await run(h, 'dev')).status).toBe(202);
    expect(h.routines.fires).toHaveLength(2);
  });

  it('once the run log shows the run, the 3-hour overlap window refuses with the run id', async () => {
    const h = harness();
    await run(h, 'dev');
    h.clock += 3 * MINUTE;
    teamEntry(h, '20261001T120300Z-slot-dev', 'slot-dev', 'started', 0);

    const response = await run(h, 'dev');
    expect(response.status).toBe(409);
    await expect(slugOf(response)).resolves.toMatchObject({
      slug: 'run-in-progress',
      body: {
        runId: '20261001T120300Z-slot-dev',
        since: '2026-10-01T12:03:00Z',
        until: '2026-10-01T15:03:00.000Z',
      },
    });
    expect(h.routines.fires).toHaveLength(1);
  });

  it('two taps at once fire once', async () => {
    const h = harness();
    const answers = await Promise.all([run(h, 'pm'), run(h, 'pm')]);
    expect(answers.map((r) => r.status).sort()).toEqual([202, 409]);
    expect(h.routines.fires).toHaveLength(1);
  });

  it('a paused team is refused before anything is fired', async () => {
    const h = harness(['team:run-log', 'team:paused']);
    await expect(slugOf(await run(h, 'dev'))).resolves.toMatchObject({ slug: 'run-paused' });
    expect(h.routines.fires).toEqual([]);
  });

  it('a stopped account is refused before anything is fired (#1559)', async () => {
    const h = harness();
    await stopAccount(OWNER_ACCOUNT_ID)();
    try {
      const response = await run(h, 'dev');
      expect(response.status).toBe(409);
      expect((await slugOf(response)).slug).toBe('account-stopped');
      expect(h.routines.fires).toEqual([]);
    } finally {
      await resumeAccounts();
    }
    expect((await run(h, 'dev')).status).toBe(202);
  });

  it('a missing secret names every slot that is not set up, and nothing is read or fired', async () => {
    const h = harness();
    const response = await run(h, 'qa');
    expect(response.status).toBe(409);
    await expect(slugOf(response)).resolves.toMatchObject({
      slug: 'routine-not-configured',
      body: { missing: ['qa'] },
    });
    expect(h.calls).toHaveLength(0);
    expect(h.routines.fires).toEqual([]);
  });

  it('a rate limit is a plain 429 with Retry-After, and the slot stays free', async () => {
    const h = harness();
    h.routines.next('rate-limited');
    const response = await run(h, 'dev');
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('1200');
    await expect(slugOf(response)).resolves.toMatchObject({ slug: 'routine-rate-limited' });
    expect((await run(h, 'dev')).status).toBe(202);
  });

  it.each([
    ['paused', 409, 'routine-paused', {}],
    ['unauthorized', 409, 'routine-not-configured', { step: 'token' }],
    ['not-found', 409, 'routine-not-configured', { step: 'routine' }],
    ['forbidden', 502, 'routine-unavailable', {}],
    ['unavailable', 502, 'routine-unavailable', {}],
  ] as const)(
    'maps the routine answer %s to %i %s and frees the slot',
    async (outcome, code, slug, extra) => {
      const h = harness();
      h.routines.next(outcome);
      const response = await run(h, 'pm');
      expect(response.status).toBe(code);
      await expect(slugOf(response)).resolves.toMatchObject({ slug, body: extra });
      expect((await run(h, 'pm')).status).toBe(202);
    },
  );

  it('no answer within the deadline: unknown, never retried, and the slot locked 15 minutes', async () => {
    const h = harness();
    h.routines.next('hang');
    const response = await run(h, 'dev');
    expect(response.status).toBe(504);
    await expect(slugOf(response)).resolves.toMatchObject({
      slug: 'routine-unknown',
      body: { until: '2026-10-01T12:15:00.000Z' },
    });
    expect(h.routines.fires).toHaveLength(1);
    await expect(slugOf(await run(h, 'dev'))).resolves.toMatchObject({
      slug: 'run-requested',
      body: { lock: 'unknown' },
    });
    await expect(status(h)).resolves.toMatchObject({ slots: [{}, { lock: { kind: 'unknown' } }, {}] });

    h.clock += REQUEST_LOCK_MS + 1;
    expect((await run(h, 'dev')).status).toBe(202);
  });

  it.each([[{ slot: 'burn' }], [{ slot: 'dev', extra: 1 }], [{}], ['dev']])(
    'refuses %j with 422',
    async (body) => {
      const h = harness();
      expect((await call(h, 'POST', '/runs', body)).status).toBe(422);
      expect(h.routines.fires).toEqual([]);
    },
  );

  it('a malformed routine id is a setup problem, refused before anything is sent', async () => {
    const h = harness();
    const response = await call(
      h,
      'POST',
      '/runs',
      { slot: 'dev' },
      localEnv({ ...SECRETS, SLOT_ROUTINE_TC_DEV: '../x' }),
    );
    await expect(slugOf(response)).resolves.toMatchObject({
      slug: 'routine-not-configured',
      body: { step: 'routine' },
    });
    expect(h.routines.fires).toEqual([]);
  });
});

describe('a console-tracker project: the state is team_state (#738), and Run now honours it (#731)', () => {
  const STREAK = 'system:failure-streak';
  const BUDGET = 'system:budget';
  const PAUSED_AT = '2026-10-01T11:00:00.000Z';

  beforeEach(async () => {
    await env.DB.prepare(
      `UPDATE projects SET tracker = 'console', key_prefix = 'TC' WHERE slug = 'tc'`,
    ).run();
  });

  // Both rows reference the project, which the next case's reset deletes.
  afterEach(async () => {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM team_state WHERE project_slug = 'tc'`),
      env.DB.prepare(`DELETE FROM project_spend WHERE project_slug = 'tc'`),
      env.DB.prepare(`DELETE FROM sprints WHERE project_slug = 'tc'`),
    ]);
  });

  async function pausedBy(by: string): Promise<void> {
    await env.DB.prepare(
      `INSERT INTO team_state (project_slug, paused_at, paused_by, failed_streak, updated_at) VALUES ('tc', ?1, ?2, 0, ?1)`,
    )
      .bind(PAUSED_AT, by)
      .run();
  }

  it('reads running from no team_state row, whatever label the run log carries; a pause there always holds', async () => {
    const h = harness(['team:run-log', 'team:paused'], BOT);
    await expect(status(h)).resolves.toMatchObject({
      state: 'running',
      pausedAt: null,
      pauseHolds: true,
      pauseLiftsAtNextRun: false,
      budget: { month: '2026-10', spentUsd: 0, budgetUsd: null, waivedAt: null },
    });
  });

  it('carries what the team is doing and its runners, and the tracker’s sprint instead of milestones (#1545)', async () => {
    const h = harness();
    const body = await status(h);
    // No run is on and no runner may serve the project: the panel and the questions say so, never «at work».
    expect(body.consoleTeam).toEqual({ activity: 'idle', runnerAvailability: 'none' });
    // The tracker holds no sprint yet, so none is current and the next is the tracker's first, whatever GitHub has.
    expect(body.sprint).toBeNull();
    expect(body.progress).toBeNull();
    expect(body.calendar).toMatchObject({ nextTitle: 'Sprint 01' });
  });

  it('keeps the tracker’s sprint with the default freeze days when project.yml cannot be read (#1545)', async () => {
    await env.DB.prepare(
      `INSERT INTO sprints (project_slug, number, title, title_key, due_on, state, description, created_at)
       VALUES ('tc', 1, 'Sprint 01', 'sprint 01', '2026-10-14', 'open', '', '2026-09-30T00:00:00.000Z')`,
    ).run();
    const h = harness();
    h.projectYmlReadsBeforeFailure = 1;
    const body = await status(h);
    expect(body.sprint).toMatchObject({
      number: 1,
      title: 'Sprint 01',
      due: '2026-10-14',
      freeze: { from: '2026-10-12', to: '2026-10-14' },
    });
    expect(body.calendar).toMatchObject({ freezeDays: DEFAULT_FREEZE_DAYS });
    // The default came from the failed read, not from a file that names none.
    expect(h.logs.some((line) => line.includes('tracker sprint with the default freeze days'))).toBe(true);
  });

  it('the owner’s pause from the console reads paused by the owner, with when, and Run now is 409 run-paused', async () => {
    const h = harness();
    expect((await call(h, 'POST', '/team/pause', {})).status).toBe(201);
    const body = await status(h);
    expect(body.state).toBe('paused-by-owner');
    expect(body.pausedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const refused = await run(h, 'dev');
    expect(refused.status).toBe(409);
    await expect(slugOf(refused)).resolves.toMatchObject({ slug: 'run-paused' });
    expect(h.routines.fires).toEqual([]);
    expect(ownerWrites(h)).toEqual([]);
  });

  it('the failure streak’s pause reads as the team pausing itself', async () => {
    const h = harness();
    await pausedBy(STREAK);
    await expect(status(h)).resolves.toMatchObject({ state: 'paused-by-team', pausedAt: PAUSED_AT });
    await expect(slugOf(await run(h, 'pm'))).resolves.toMatchObject({ slug: 'run-paused' });
    expect(h.routines.fires).toEqual([]);
  });

  it('the budget stop reads paused by the budget, with the month’s figures, and Run now fires nothing', async () => {
    const h = harness();
    await pausedBy(BUDGET);
    await env.DB.prepare(
      `INSERT INTO project_spend (project_slug, month, spent_usd, jobs) VALUES ('tc', '2026-10', 1.5, 1)`,
    ).run();
    await expect(status(h)).resolves.toMatchObject({
      state: 'paused-by-budget',
      pausedAt: PAUSED_AT,
      budget: { month: '2026-10', spentUsd: 1.5, waivedAt: null },
    });
    const refused = await run(h, 'dev');
    expect(refused.status).toBe(409);
    await expect(slugOf(refused)).resolves.toMatchObject({ slug: 'run-paused' });
    expect(h.routines.fires).toEqual([]);
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM slot_requests`).first<{ n: number }>()).toEqual({
      n: 0,
    });
    // Paused comes first: even a slot not set up for Run now answers run-paused, with nothing read from GitHub.
    const calls = h.calls.length;
    await expect(slugOf(await run(h, 'qa'))).resolves.toMatchObject({ slug: 'run-paused' });
    expect(h.calls).toHaveLength(calls);

    // The panel's plain resume lifts it; Run now then fires again.
    expect((await call(h, 'POST', '/team/resume', {})).status).toBe(201);
    await expect(status(h)).resolves.toMatchObject({ state: 'running', pausedAt: null });
    expect((await run(h, 'dev')).status).toBe(202);
    expect(h.routines.fires).toHaveLength(1);
  });

  it('shows a waived month as waived (#737)', async () => {
    const h = harness();
    await env.DB.prepare(
      `INSERT INTO project_spend (project_slug, month, spent_usd, jobs, waived_at) VALUES ('tc', '2026-10', 3, 2, ?1)`,
    )
      .bind(PAUSED_AT)
      .run();
    await expect(status(h)).resolves.toMatchObject({
      state: 'running',
      budget: { month: '2026-10', spentUsd: 3, waivedAt: PAUSED_AT },
    });
  });

  // #1419, #1428 (ADR 0013): the month's spend and the budget are the account owner's; a member reads the month
  // without either key — absent is hidden, `budgetUsd: null` would claim "no budget".
  it('answers an account member the budget month without spentUsd or budgetUsd, and an owner with both', async () => {
    const h = harness();
    await pausedBy(BUDGET);
    await env.DB.prepare(
      `INSERT INTO project_spend (project_slug, month, spent_usd, jobs) VALUES ('tc', '2026-10', 7.25, 3)`,
    ).run();
    const statusAs = async (role: 'owner' | 'member'): Promise<TeamStatusDto> => {
      const userId = await seedUser(role);
      await seedMembership(OWNER_ACCOUNT_ID, userId, role);
      const response = await sendAsSession(
        { cookie: await seedSession(userId) },
        'GET',
        '/api/v1/projects/tc/team/status',
        undefined,
        { github: h.github },
        localEnv({ ...SECRETS, AUTH_MODE: undefined }),
      );
      expect(response.status).toBe(200);
      return (await response.json()) as TeamStatusDto;
    };

    const member = await statusAs('member');
    expect(member.state).toBe('paused-by-budget');
    expect(member.budget).toEqual({ month: '2026-10', waivedAt: null });
    expect(Object.keys(member.budget ?? {}).sort()).toEqual(['month', 'waivedAt']);

    const owner = await statusAs('owner');
    expect(owner.budget).toEqual({ month: '2026-10', spentUsd: 7.25, budgetUsd: null, waivedAt: null });
  });
});

describe('a GitHub-tracker project paused in team_state (#1614)', () => {
  const STREAK = 'system:failure-streak';
  const BUDGET = 'system:budget';
  const PAUSED_AT = '2026-10-01T11:00:00.000Z';

  const clear = async (): Promise<void> => {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM team_state WHERE project_slug = 'tc'`),
      env.DB.prepare(`DELETE FROM project_spend WHERE project_slug = 'tc'`),
      env.DB.prepare(`DELETE FROM team_configs WHERE project_slug = 'tc'`),
    ]);
  };
  // Audit rows are append-only: each case reads only the ones written since it began.
  let auditedBefore = 0;
  beforeEach(async () => {
    const row = await env.DB.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit_events').first<{
      id: number;
    }>();
    auditedBefore = row?.id ?? 0;
  });
  // The rows reference the project, which the next case's reset deletes.
  afterEach(clear);

  async function pausedBy(by: string, failedStreak = 3): Promise<void> {
    await env.DB.prepare(
      `INSERT INTO team_state (project_slug, paused_at, paused_by, failed_streak, updated_at) VALUES ('tc', ?1, ?2, ?3, ?1)`,
    )
      .bind(PAUSED_AT, by, failedStreak)
      .run();
  }
  const teamRow = () =>
    env.DB.prepare(
      `SELECT paused_at, paused_by, failed_streak FROM team_state WHERE project_slug = 'tc'`,
    ).first();
  const audited = async (): Promise<{ kind: string; details: unknown }[]> => {
    const { results } = await env.DB.prepare(
      `SELECT kind, details FROM audit_events WHERE target = 'tc' AND id > ?1 ORDER BY kind`,
    )
      .bind(auditedBefore)
      .all<{ kind: string; details: string }>();
    return results.map((row) => ({ kind: row.kind, details: JSON.parse(row.details) }));
  };
  const STREAK_RESUMED = {
    kind: 'team.resumed',
    details: { previousPausedBy: STREAK, failedStreak: 3 },
  };

  it('only team_state paused: shown, and resume lifts it with no GitHub connection, the streak at zero, audited', async () => {
    const h = harness();
    await pausedBy(STREAK);
    await expect(status(h)).resolves.toMatchObject({
      state: 'paused-by-team',
      pausedAt: PAUSED_AT,
      pauses: [{ source: 'console', state: 'paused-by-team', pausedAt: PAUSED_AT }],
      ownerConnected: false,
    });

    expect((await call(h, 'POST', '/team/resume', {})).status).toBe(201);
    expect(await teamRow()).toEqual({ paused_at: null, paused_by: null, failed_streak: 0 });
    expect(await audited()).toEqual([STREAK_RESUMED]);
    expect(ownerWrites(h)).toEqual([]);
    await expect(status(h)).resolves.toMatchObject({ state: 'running', pausedAt: null, pauses: [] });
    await expect(slugOf(await call(h, 'POST', '/team/resume', {}))).resolves.toMatchObject({
      slug: 'team-not-paused',
    });
  });

  it('only the run log paused: shown, and resume writes it on GitHub and audits nothing in team_state', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    await call(h, 'POST', '/team/pause', {});
    await expect(status(h)).resolves.toMatchObject({
      state: 'paused-by-owner',
      pauses: [{ source: 'run-log', state: 'paused-by-owner' }],
    });

    h.clock += 5 * MINUTE;
    expect((await call(h, 'POST', '/team/resume', {})).status).toBe(201);
    expect(ownerWrites(h)).toContain('DELETE /labels/team%3Apaused ');
    expect(await audited()).toEqual([]);
    await expect(status(h)).resolves.toMatchObject({ state: 'running', pauses: [] });
  });

  it('both paused: both are shown and one resume lifts both', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    await call(h, 'POST', '/team/pause', {});
    await pausedBy(STREAK);
    await expect(status(h)).resolves.toMatchObject({
      state: 'paused-by-team',
      pauses: [
        { source: 'console', state: 'paused-by-team' },
        { source: 'run-log', state: 'paused-by-owner' },
      ],
    });

    h.clock += 5 * MINUTE;
    expect((await call(h, 'POST', '/team/resume', {})).status).toBe(201);
    expect(ownerWrites(h)).toContain('DELETE /labels/team%3Apaused ');
    expect(await teamRow()).toEqual({ paused_at: null, paused_by: null, failed_streak: 0 });
    expect(await audited()).toEqual([STREAK_RESUMED]);
    await expect(status(h)).resolves.toMatchObject({ state: 'running', pauses: [] });
  });

  it('both paused and the owner not connected to GitHub: 403, and neither pause is lifted', async () => {
    const h = harness(['team:run-log', 'team:paused']);
    await pausedBy(STREAK);
    const response = await call(h, 'POST', '/team/resume', {});
    expect(response.status).toBe(403);
    await expect(slugOf(response)).resolves.toMatchObject({ slug: 'github-owner-not-connected' });
    expect(await teamRow()).toMatchObject({ paused_by: STREAK, failed_streak: 3 });
    expect(await audited()).toEqual([]);
  });

  // #1627: a log that cannot be used must not hide or lock the pause the console itself holds.
  describe.each([
    [
      'ambiguous',
      (): Harness => {
        const h = harness(['team:run-log', 'team:paused']);
        h.projectYml = 'name: Team Console\n';
        const log = (number: number) => ({
          number,
          html_url: `https://github.com/${REPO}/issues/${String(number)}`,
          labels: [{ name: 'team:run-log' }],
          user: { login: OWNER.login },
          comments: 0,
        });
        h.replyTo = (c) =>
          c.url.pathname === `/repos/${REPO}/issues` ? json(200, [log(LOG), log(LOG + 1)]) : undefined;
        return h;
      },
    ],
    [
      'untrusted',
      (): Harness => {
        return harness(['team:run-log'], 'outsider');
      },
    ],
  ] as const)('a run log that is %s', (reason, build) => {
    it('with a team_state pause: shown with the reason, resume lifts it, nothing written to GitHub', async () => {
      const h = build();
      await pausedBy(STREAK);
      await expect(status(h)).resolves.toMatchObject({
        state: 'paused-by-team',
        pauses: [{ source: 'console', state: 'paused-by-team', pausedAt: PAUSED_AT }],
        runLogProblem: reason,
        runLogUrl: null,
        pauseHolds: false,
      });
      expect((await slugOf(await run(h, 'dev'))).slug).toBe('run-paused');

      expect((await call(h, 'POST', '/team/resume', {})).status).toBe(201);
      expect(await teamRow()).toEqual({ paused_at: null, paused_by: null, failed_streak: 0 });
      expect(await audited()).toEqual([STREAK_RESUMED]);
      expect(h.calls.filter((c) => c.method !== 'GET' && c.url.pathname.startsWith('/repos/'))).toEqual([]);
    });

    it('without one: status, pause, resume and Run now answer 409 run-log-missing with the reason', async () => {
      const h = build();
      for (const response of [
        await call(h, 'GET', '/team/status'),
        await call(h, 'POST', '/team/pause', {}),
        await call(h, 'POST', '/team/resume', {}),
        await run(h, 'dev'),
      ]) {
        expect(response.status).toBe(409);
        await expect(slugOf(response)).resolves.toMatchObject({ slug: 'run-log-missing', body: { reason } });
      }
      expect(h.routines.fires).toEqual([]);
      expect(await audited()).toEqual([]);
    });
  });

  it('a run log GitHub did not give stays a try-again, and the team_state pause stays on (#1627)', async () => {
    const h = harness();
    await pausedBy(STREAK);
    h.replyTo = (c) =>
      c.url.pathname.endsWith(`/issues/${String(LOG)}/comments`) || c.url.pathname.endsWith('/issues')
        ? json(502, { message: 'Bad gateway' })
        : undefined;
    expect((await call(h, 'GET', '/team/status')).status).toBeGreaterThanOrEqual(500);
    expect((await call(h, 'POST', '/team/resume', {})).status).toBeGreaterThanOrEqual(500);
    expect(await teamRow()).toMatchObject({ paused_by: STREAK, failed_streak: 3 });
    expect(await audited()).toEqual([]);
  });

  it('a team_state pause that begins right after a resume is lifted by the next one, never answered as a replay', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    await call(h, 'POST', '/team/pause', {});
    expect((await call(h, 'POST', '/team/resume', {})).status).toBe(201);
    await pausedBy(STREAK);

    const again = await call(h, 'POST', '/team/resume', {});
    expect(again.status).toBe(201);
    expect(again.headers.get('Idempotent-Replayed')).toBeNull();
    expect(await teamRow()).toMatchObject({ paused_at: null });
  });

  it('Run now is refused while team_state holds a pause', async () => {
    const h = harness();
    await pausedBy(STREAK);
    await expect(slugOf(await run(h, 'dev'))).resolves.toMatchObject({ slug: 'run-paused' });
    expect(h.routines.fires).toEqual([]);
  });

  it('the board reads the pause at once, beside the cached run log', async () => {
    const h = harness();
    h.fake.seedMilestones(REPO, []);
    h.fake.seedPulls(REPO, []);
    const boardState = async (): Promise<string> => {
      const response = await fetchApi('/api/v1/projects/tc/sprint', localEnv(SECRETS), { github: h.github });
      return ((await response.json()) as { team: { state: string } }).team.state;
    };
    expect(await boardState()).toBe('running');
    await pausedBy(STREAK);
    expect(await boardState()).toBe('failing');
  });

  it('the budget stop is shown without a budget month, and “Resume this month” waives the month', async () => {
    const h = harness();
    await pausedBy(BUDGET, 0);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO project_spend (project_slug, month, spent_usd, jobs) VALUES ('tc', strftime('%Y-%m', 'now'), 2, 1)`,
      ),
      env.DB.prepare(
        `INSERT INTO team_configs (project_slug, config, revision, updated_at, updated_by)
         VALUES ('tc', '{"schema":1,"budget":{"monthly_usd":1}}', 1, ?1, 'owner')`,
      ).bind(PAUSED_AT),
    ]);
    await expect(status(h)).resolves.toMatchObject({ state: 'paused-by-budget', budget: null });

    expect((await call(h, 'POST', '/team/resume', { waiveBudget: true })).status).toBe(201);
    expect(await teamRow()).toMatchObject({ paused_at: null });
    expect((await audited()).map((row) => row.kind)).toEqual(['team.budget-waived', 'team.resumed']);
  });
});

describe('a run log past 1000 comments (#143: the newest entries, never the oldest pages)', () => {
  const DAY = 24 * 60 * MINUTE;
  const LONG_LOG = 1250;

  /** `count` comments of finished runs, oldest first, all older than `daysAgo` days — months of a product's life. */
  function oldRuns(h: Harness, count: number, daysAgo = 30): void {
    for (let i = 0; i < count; i += 1) {
      const id = `old${Math.floor(i / 2)}-slot-dev`;
      const state = i % 2 === 0 ? 'started' : 'finished';
      h.fake.addComment(REPO, LOG, {
        body: `<!-- pt-run id=${id} slot=slot-dev state=${state} -->\n**slot-dev** ${state}`,
        author: OWNER.login,
        createdAt: h.clock - daysAgo * DAY - (count - i) * 30 * MINUTE,
      });
    }
  }

  function commentReads(h: Harness): URL[] {
    return h.calls
      .filter((c) => c.method === 'GET' && c.url.pathname === `/repos/${REPO}/issues/${LOG}/comments`)
      .map((c) => c.url);
  }

  it('reads the newest pages: the running run is seen, so Run now is refused as overlap and nothing fires', async () => {
    const h = harness();
    oldRuns(h, LONG_LOG - 1);
    teamEntry(h, '20261001T113000Z-slot-dev', 'slot-dev', 'started', 30);

    const body = await status(h);
    expect(body.state).toBe('running');
    expect(body.slots[1]?.lock).toMatchObject({ kind: 'started', runId: '20261001T113000Z-slot-dev' });
    // Pages 4–13 of 13: the newest 1000, never the oldest; within MAX_COMMENT_PAGES reads.
    const pages = commentReads(h).map((url) => Number(url.searchParams.get('page') ?? 1));
    expect(pages).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(pages.length).toBeLessThanOrEqual(MAX_COMMENT_PAGES);

    const response = await run(h, 'dev');
    expect(response.status).toBe(409);
    await expect(slugOf(response)).resolves.toMatchObject({
      slug: 'run-in-progress',
      body: { runId: '20261001T113000Z-slot-dev', since: '2026-10-01T11:30:00Z' },
    });
    expect(h.routines.fires).toEqual([]);
  });

  it('sees the owner pause at the end of a long log: paused by the owner, with when', async () => {
    const h = harness(['team:run-log', 'team:paused']);
    await seedConnection(h.fake, { nowMs: h.clock });
    oldRuns(h, LONG_LOG - 1);
    h.fake.addComment(REPO, LOG, {
      body: pauseCommentBody({ reason: 'отпуск', source: 'team-console' }, h.clock - 60 * MINUTE),
      author: OWNER.login,
      createdAt: h.clock - 60 * MINUTE,
    });

    await expect(status(h)).resolves.toMatchObject({
      state: 'paused-by-owner',
      pausedAt: '2026-10-01T11:00:00Z',
    });
    await expect(slugOf(await call(h, 'POST', '/team/pause', {}))).resolves.toMatchObject({
      slug: 'team-already-paused',
      body: { state: 'paused-by-owner', pausedAt: '2026-10-01T11:00:00Z' },
    });
    await expect(slugOf(await run(h, 'dev'))).resolves.toMatchObject({ slug: 'run-paused' });
    expect(ownerWrites(h)).toEqual([]);
    expect(h.routines.fires).toEqual([]);
  });

  it('a log that grew past the window while it was read fails closed: 503, nothing written or fired', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    oldRuns(h, 1000);
    // The issue says 1000 comments; by the time the pages are read the team has written 150 more.
    h.afterCall = (c) => {
      if (c.url.pathname === `/repos/${REPO}/issues/${LOG}`) {
        oldRuns(h, 150, 0);
      }
    };

    const loaded = await call(h, 'GET', '/team/status');
    expect(loaded.status).toBe(503);
    await expect(slugOf(loaded)).resolves.toMatchObject({
      slug: 'run-log-incomplete',
      body: { reason: 'not-at-end' },
    });
    for (const response of [
      await run(h, 'dev'),
      await call(h, 'POST', '/team/pause', {}),
      await call(h, 'POST', '/team/resume'),
    ]) {
      expect(response.status).toBe(503);
      await expect(slugOf(response)).resolves.toMatchObject({ slug: 'run-log-incomplete' });
    }
    expect(commentReads(h).length).toBeLessThanOrEqual(4 * MAX_COMMENT_PAGES);
    expect(ownerWrites(h)).toEqual([]);
    expect(h.routines.fires).toEqual([]);
    expect(h.logs.some((line) => line.includes('run log not read in full'))).toBe(true);
  });

  it('a paused log whose pause record is older than the window never guesses who paused (503)', async () => {
    const h = harness(['team:run-log', 'team:paused']);
    h.fake.addComment(REPO, LOG, {
      body: pauseCommentBody({ reason: 'x', source: 'team-console' }, h.clock - 40 * DAY),
      author: OWNER.login,
      createdAt: h.clock - 40 * DAY,
    });
    // An outsider's chatter after the pause pushes the record out of the newest 1000 comments.
    for (let i = 0; i < 1100; i += 1) {
      h.fake.addComment(REPO, LOG, {
        body: 'ping',
        author: 'outsider',
        createdAt: h.clock - (1100 - i) * MINUTE,
      });
    }

    const response = await call(h, 'GET', '/team/status');
    expect(response.status).toBe(503);
    await expect(slugOf(response)).resolves.toMatchObject({
      slug: 'run-log-incomplete',
      body: { reason: 'pause-before-window' },
    });
  });
});

describe('ProjectDto.slots', () => {
  it('reports per slot whether Run now is set up, by presence only', async () => {
    const h = harness();
    const response = await fetchApi('/api/v1/projects', localEnv(SECRETS), { github: h.github });
    const [project] = (await response.json()) as ProjectDto[];
    expect(project?.slots).toEqual({ pm: 'present', dev: 'present', qa: 'missing' });
  });
});

describe('secrets never leave the Worker', () => {
  const FORBIDDEN = ['sk-ant-', 'TESTSENTINELslot', TOKEN_SENTINEL, 'ghs_', 'ghu_', 'ghr_'];

  it('no trigger token or GitHub token in any response or log line, whatever the outcome', async () => {
    const h = harness();
    await seedConnection(h.fake, { nowMs: h.clock });
    h.routines.next('ok', 'rate-limited', 'unauthorized', 'hang');
    await status(h);
    for (const slot of ['dev', 'pm', 'pm', 'pm', 'qa']) {
      await run(h, slot);
      h.clock += REQUEST_LOCK_MS + 1;
    }
    await call(h, 'POST', '/team/pause', { reason: 'r' });
    await call(h, 'POST', '/team/resume');
    for (const text of [...h.texts, ...h.logs]) {
      for (const forbidden of FORBIDDEN) {
        expect(text, forbidden).not.toContain(forbidden);
      }
    }
    expect(h.logs.length).toBeGreaterThan(0);
  });
});
