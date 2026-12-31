import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  isChatNoticeDto,
  isChatPageDto,
  isChatStatusDto,
  isChatNoticesModeDto,
  type ChatPageDto,
  type ChatSendDto,
  type ChatStatusDto,
} from '@shared/contracts';
import { newUlid, type Logger } from '@worker/core';
import type { Mock } from 'vitest';
import { ChatNoticesRepo } from '@worker/db';
import { wakeAfter } from '@worker/orchestration';
import { createBody, seedChatTurn, sendAction } from '../testing/chat-action-kit';
import { claim, finish, finishedStep, runningStep } from '../testing/orchestration-kit';
import { fetchApi } from '../testing/access-kit';
import { measured } from '../testing/metered-db';
import { cancelJobsInFlight } from '../testing/runner-kit';
import { seedMembership, seedSessionUser, sendAsSession } from '../testing/session-kit';
import {
  jobActor,
  newKey,
  seedAsk,
  seedItem,
  seedTrackerProject,
  send,
  slugOf,
} from '../testing/tracker-kit';

// #1553 slice 5a (ADR 0011 "As built (slice 5a)", threat model N1-N9): the team's notices in the PM chat through the
// whole app — each writer on its real path, the reads, the owner's switch. The SQL of each notice, with and without
// its host (S1) and every refusal of it (S2), is chat-notices.repo.spec.ts in @worker/db.

const P = '/api/v1/projects';

async function pageOf(slug: string, query = ''): Promise<ChatPageDto> {
  const response = await send('GET', `${P}/${slug}/chat${query}`);
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(isChatPageDto(body)).toBe(true);
  return body as ChatPageDto;
}

async function statusOf(slug: string): Promise<ChatStatusDto> {
  const response = await send('GET', `${P}/${slug}/chat/status`);
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(isChatStatusDto(body)).toBe(true);
  return body as ChatStatusDto;
}

const kindsOf = async (slug: string): Promise<string[]> =>
  ((await pageOf(slug)).notices ?? []).map((notice) => notice.kind);

const continueRun = (slug: string): Promise<Response> =>
  send('POST', `${P}/${slug}/orchestration/continue`, {});

const setMode = (slug: string, body: unknown) => send('PUT', `${P}/${slug}/notifications/chat-notices`, body);

beforeEach(async () => {
  // D1 is shared by the file's cases and the account's entitled concurrency counts them all (#746).
  await cancelJobsInFlight();
  await env.DB.prepare(`UPDATE team_state SET orchestrate_run_id = NULL, orchestrate_steps = 0`).run();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('run.waiting', () => {
  it('says each wait once: a repeated wake writes nothing, the next wait of the run is a second notice', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { kind: 'question' });
    await seedAsk(path);
    const step = await finishedStep(project.slug, 'owner');
    const [first, ...rest] = (await pageOf(project.slug)).notices ?? [];
    // The ask came before the run, so its line is a question notice; the wait is the newest.
    expect(rest.map((notice) => notice.kind)).toEqual(['question.opened']);
    expect(isChatNoticeDto(first)).toBe(true);
    expect(first).toMatchObject({
      kind: 'run.waiting',
      payload: { step: 1, reason: 'owner', items: [1], itemCount: 1 },
    });

    expect(await wakeAfter(env.DB, silentLogger(), project.slug, 'sweep', new Date())).toMatchObject({
      decision: 'wait-owner',
    });
    expect(await kindsOf(project.slug)).toEqual(['run.waiting', 'question.opened']);

    expect((await continueRun(project.slug)).status).toBe(200);
    const next = await claim(step.runner);
    expect(next.job.kind).toBe('orchestrate');
    expect((await finish(step.runner, next.job.id, 'owner')).status).toBe(200);
    expect(await kindsOf(project.slug)).toEqual(['run.waiting', 'run.waiting', 'question.opened']);
  });

  it('S3: a failed notice is logged by its error’s name and the wake’s result stands', async () => {
    const project = await seedTrackerProject();
    await finishedStep(project.slug, 'owner');
    vi.spyOn(ChatNoticesRepo.prototype, 'recordRunWaiting').mockRejectedValue(
      new TypeError('D1_ERROR: busy'),
    );
    const logger = silentLogger();
    const result = await wakeAfter(env.DB, logger, project.slug, 'sweep', new Date());
    expect(result).toMatchObject({ decision: 'wait-owner', reason: 'owner' });
    expect(logger.error).toHaveBeenCalledWith('chat notice not written', {
      slug: project.slug,
      kind: 'run.waiting',
      errorName: 'TypeError',
    });
  });
});

describe('run.ended', () => {
  it('says a run that ended by itself, with the steps it took', async () => {
    const project = await seedTrackerProject();
    await finishedStep(project.slug, 'done');
    const [ended] = (await pageOf(project.slug)).notices ?? [];
    expect(ended).toMatchObject({
      kind: 'run.ended',
      payload: { reason: 'done', steps: 1, items: [], itemCount: 0 },
    });
  });

  it('S13: the owner’s hard Stop cancels the run’s jobs and writes no notice', async () => {
    const project = await seedTrackerProject();
    const step = await runningStep(project.slug);
    expect((await send('POST', `${P}/${project.slug}/orchestration/stop`, {})).status).toBe(200);
    const row = await env.DB.prepare(`SELECT state FROM jobs WHERE id = ?1`)
      .bind(step.stepId)
      .first<{ state: string }>();
    expect(row?.state).toBe('cancelled');
    expect(await kindsOf(project.slug)).toEqual([]);
  });

  it('S13: the chat’s graceful stop keeps its receipt, and the end it leads to writes no notice', async () => {
    const project = await seedTrackerProject();
    const step = await runningStep(project.slug);
    const stopped = await send('POST', `${P}/${project.slug}/chat`, { body: 'стоп', clientKey: newKey() });
    expect(stopped.status).toBe(201);
    expect(((await stopped.json()) as ChatSendDto).action?.state).toBe('executed');
    expect((await finish(step.runner, step.stepId, 'done')).status).toBe(200);
    const run = await env.DB.prepare(
      `SELECT orchestrate_run_id, orchestrate_last_reason FROM team_state WHERE project_slug = ?1`,
    )
      .bind(project.slug)
      .first<{ orchestrate_run_id: string | null; orchestrate_last_reason: string }>();
    expect(run).toEqual({ orchestrate_run_id: null, orchestrate_last_reason: 'stopped' });
    expect(await kindsOf(project.slug)).toEqual([]);
  });
});

describe('GET …/chat and …/chat/status', () => {
  it('give the owner, a member and the pm job the same rows; another account’s slug is 404', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { kind: 'question' });
    await seedAsk(path);
    const owner = await pageOf(project.slug);
    expect(owner.notices).toHaveLength(1);

    const member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    const asMember = await sendAsSession(member, 'GET', `${P}/${project.slug}/chat`);
    expect(asMember.status).toBe(200);
    expect(((await asMember.json()) as ChatPageDto).notices).toEqual(owner.notices);

    const asJob = await send('GET', `${P}/${project.slug}/chat`, undefined, { job: jobActor('pm') });
    expect(asJob.status).toBe(200);
    expect(((await asJob.json()) as ChatPageDto).notices).toEqual(owner.notices);

    const stranger = await seedSessionUser('owner');
    const elsewhere = await sendAsSession(stranger, 'GET', `${P}/${project.slug}/chat`);
    expect(elsewhere.status).toBe(404);
    expect(await slugOf(elsewhere)).toBe('project-not-found');
  });

  it('say the newest notice, its newest change and the switch; a grown group moves the change only', async () => {
    const project = await seedTrackerProject();
    expect(await statusOf(project.slug)).toMatchObject({
      latestNoticeId: null,
      latestNoticeChangedAt: null,
      chatNotices: 'on',
    });
    const first = await seedItem(project, { kind: 'question' });
    await seedAsk(first.path);
    const before = await statusOf(project.slug);
    const second = await seedItem(project, { kind: 'question' });
    await seedAsk(second.path);
    const after = await statusOf(project.slug);
    expect(after.latestNoticeId).toBe(before.latestNoticeId);
    expect(after.latestNoticeChangedAt).not.toBeNull();
    expect((await pageOf(project.slug)).notices?.[0]?.payload).toMatchObject({ count: 2 });
  });

  it('page the notices with the messages that bound them, each once', async () => {
    const project = await seedTrackerProject();
    const say = (body: string) => send('POST', `${P}/${project.slug}/chat`, { body, clientKey: newKey() });
    expect((await say('one')).status).toBe(201);
    const { path } = await seedItem(project, { kind: 'question' });
    await seedAsk(path);
    expect((await say('two')).status).toBe(201);
    const newest = await pageOf(project.slug, '?limit=1');
    expect(newest.notices).toEqual([]);
    const older = await pageOf(project.slug, `?limit=1&before=${newest.nextCursor ?? ''}`);
    expect(older.notices?.map((notice) => notice.kind)).toEqual(['question.opened']);
    const tail = await pageOf(project.slug, `?after=${older.messages[0]?.id ?? ''}`);
    expect(tail.notices?.map((notice) => notice.kind)).toEqual(['question.opened']);
  });
});

describe('the reads’ cost', () => {
  /** `count` question notices of last year, each its own group, written as the writer would leave them. */
  async function seedOldNotices(slug: string, count: number): Promise<void> {
    const at = Date.parse('2025-07-01T00:00:00.000Z');
    const statements: D1PreparedStatement[] = [];
    for (let index = 0; index < count; index += 1) {
      const created = new Date(at + index * 60_000).toISOString();
      statements.push(
        env.DB.prepare(
          `INSERT INTO chat_notices (id, account_id, project_slug, kind, group_key, payload, created_at, updated_at)
           VALUES (?1, ?2, ?3, 'question.opened', ?4, ?5, ?6, ?6)`,
        ).bind(
          newUlid(at + index * 60_000),
          OWNER_ACCOUNT_ID,
          slug,
          `question:${String(index + 1)}`,
          JSON.stringify({ events: [{ at: created, item: 1, ask: index + 1, category: 'scope' }], count: 1 }),
          created,
        ),
      );
    }
    await env.DB.batch(statements);
  }

  async function readCost(slug: string): Promise<{ page: number; tail: number; status: number }> {
    const get = (path: string) =>
      measured(async (bindings) => {
        expect((await fetchApi(path, bindings)).status).toBe(200);
      });
    const page = await get(`${P}/${slug}/chat?limit=2`);
    const oldest = (await pageOf(slug, '?limit=2')).messages[0]?.id ?? '';
    const tail = await get(`${P}/${slug}/chat?after=${oldest}`);
    // The status route reads the runners and jobs of the whole account too; the notices' part is the repo's read.
    const status = await measured(async (bindings) => {
      expect(await new ChatNoticesRepo(bindings.DB).statusOf(slug)).not.toBeNull();
    });
    return { page: page.read, tail: tail.read, status: status.read };
  }

  it('read as many rows with hundreds of old notices as with one, and write none', async () => {
    const quiet = await seedTrackerProject();
    const busy = await seedTrackerProject();
    await seedOldNotices(quiet.slug, 1);
    await seedOldNotices(busy.slug, 300);
    for (const project of [quiet, busy]) {
      for (const body of ['a', 'b', 'c']) {
        expect((await send('POST', `${P}/${project.slug}/chat`, { body, clientKey: newKey() })).status).toBe(
          201,
        );
      }
    }
    expect(await readCost(busy.slug)).toEqual(await readCost(quiet.slug));
    const written = await measured(async (bindings) => {
      expect((await fetchApi(`${P}/${busy.slug}/chat`, bindings)).status).toBe(200);
    });
    expect(written.rows).toBe(0);
  });
});

describe('PUT …/notifications/chat-notices', () => {
  const projectAudits = async (slug: string): Promise<string[]> => {
    const { results } = await env.DB.prepare(
      `SELECT details FROM audit_events WHERE kind = 'project.updated' AND target = ?1 ORDER BY id`,
    )
      .bind(slug)
      .all<{ details: string }>();
    return results.map((row) => row.details);
  };

  it('sets the switch, audited on a real change only, and off writes no notice while the ask stands', async () => {
    const project = await seedTrackerProject();
    const set = await setMode(project.slug, { mode: 'off' });
    expect(set.status).toBe(200);
    const body: unknown = await set.json();
    expect(isChatNoticesModeDto(body) && body.mode).toBe('off');
    expect((await setMode(project.slug, { mode: 'off' })).status).toBe(200);
    expect((await projectAudits(project.slug)).map((details) => JSON.parse(details) as unknown)).toEqual([
      { fields: ['chat_notices'], mode: 'off' },
    ]);
    expect((await statusOf(project.slug)).chatNotices).toBe('off');
    const { path } = await seedItem(project, { kind: 'question' });
    expect((await seedAsk(path)).id).toBeGreaterThan(0);
    expect(await kindsOf(project.slug)).toEqual([]);
  });

  it('takes exactly {mode} and the owner of the project’s account only', async () => {
    const project = await seedTrackerProject();
    for (const bad of [{}, { mode: 'loud' }, { mode: 'on', extra: 1 }, []]) {
      expect((await setMode(project.slug, bad)).status).toBe(422);
    }
    const member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    const asMember = await sendAsSession(member, 'PUT', `${P}/${project.slug}/notifications/chat-notices`, {
      mode: 'off',
    });
    expect(asMember.status).toBe(403);
    const stranger = await seedSessionUser('owner');
    const elsewhere = await sendAsSession(
      stranger,
      'PUT',
      `${P}/${project.slug}/notifications/chat-notices`,
      {
        mode: 'off',
      },
    );
    expect([403, 404]).toContain(elsewhere.status);
    expect((await statusOf(project.slug)).chatNotices).toBe('on');
    expect(await projectAudits(project.slug)).toEqual([]);
  });
});

describe('S8: a notice is never an authorising message', () => {
  it('a notice’s id as an action’s authorisedBy is refused as not found', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { kind: 'question' });
    await seedAsk(path);
    const noticeId = (await pageOf(project.slug)).notices?.[0]?.id ?? '';
    const turn = await seedChatTurn(project, 'Заведи задачу');
    const response = await sendAction(project, turn, { ...createBody(turn), authorisedBy: noticeId });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: 'not-found' });
  });
});

function silentLogger(): Logger & { readonly error: Mock<Logger['error']> } {
  return { info: vi.fn<Logger['info']>(), warn: vi.fn<Logger['warn']>(), error: vi.fn<Logger['error']>() };
}
