import { env } from 'cloudflare:test';
import {
  CHAT_ACTION_KINDS,
  OWNER_ACCOUNT_ID,
  isChatActionDto,
  isChatSendDto,
  isOrchestrationDto,
  type ChatActionDto,
  type ChatCommandRefusal,
  type ChatSendDto,
  type OrchestrationDto,
} from '@shared/contracts';
import { ChatActionsRepo, TeamStateRepo } from '@worker/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resumeAccounts, stopAccount } from '../testing/account-stop-kit';
import { setChatRunStartForSpecs } from '../chat/chat-run-switch';
import { actionBody, seedChatTurn, sendAction, type ChatTurn } from '../testing/chat-action-kit';
import { claim, orchestrationOf, runnerOf, startRun, stepsOf } from '../testing/orchestration-kit';
import {
  cancelJobsInFlight,
  enqueueJob,
  sendAsJob,
  sendAsRunner,
  type TestRunner,
} from '../testing/runner-kit';
import { seedMembership, seedSessionUser, sendAsSession, type SessionUser } from '../testing/session-kit';
import {
  newKey,
  seedItem,
  seedTrackerProject,
  send,
  sendAsService,
  slugOf,
  type SeededProject,
} from '../testing/tracker-kit';

// #1553 slice 3 (ADR 0011 d.7, d.9–11): the owner starts, stops, pauses and resumes the team from the PM chat. A
// command word that is the whole message runs in the owner's own send; the PM only ever proposes a card, run by the
// owner's tap or a confirming send. Each runs through the buttons' code, and each refusal is answered with its reason.

const P = '/api/v1/projects';

// This file runs every kind, the start included; `chat-run-start-off.spec.ts` holds the start as it ships: off.
beforeAll(() => {
  setChatRunStartForSpecs(true);
});
afterAll(() => {
  setChatRunStartForSpecs(null);
});

beforeEach(async () => {
  await cancelJobsInFlight();
});

async function say(
  project: SeededProject,
  body: string,
  clientKey = newKey().slice(0, 60),
): Promise<Response> {
  return send('POST', `${P}/${project.slug}/chat`, { body, clientKey });
}

async function sent(response: Response, status: 200 | 201 = 201): Promise<ChatSendDto> {
  expect(response.status, await response.clone().text()).toBe(status);
  const body: unknown = await response.json();
  expect(isChatSendDto(body)).toBe(true);
  return body as ChatSendDto;
}

async function teamOf(slug: string): Promise<{ paused_at: string | null; paused_by: string | null }> {
  return (
    (await env.DB.prepare('SELECT paused_at, paused_by FROM team_state WHERE project_slug = ?1')
      .bind(slug)
      .first<{ paused_at: string | null; paused_by: string | null }>()) ?? {
      paused_at: null,
      paused_by: null,
    }
  );
}

async function actionRows(
  slug: string,
): Promise<{ id: string; kind: string; state: string; job_id: string | null }[]> {
  const { results } = await env.DB.prepare(
    'SELECT id, kind, state, job_id FROM chat_actions WHERE project_slug = ?1 ORDER BY id',
  )
    .bind(slug)
    .all<{ id: string; kind: string; state: string; job_id: string | null }>();
  return results;
}

async function auditsOf(target: string): Promise<{ kind: string; details: Record<string, unknown> }[]> {
  const { results } = await env.DB.prepare(
    `SELECT kind, details FROM audit_events WHERE target = ?1 ORDER BY id`,
  )
    .bind(target)
    .all<{ kind: string; details: string }>();
  return results.map((row) => ({
    kind: row.kind,
    details: JSON.parse(row.details) as Record<string, unknown>,
  }));
}

async function teamAudits(slug: string, kind: string): Promise<number> {
  const row = await env.DB.prepare('SELECT count(*) AS n FROM audit_events WHERE target = ?1 AND kind = ?2')
    .bind(slug, kind)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

const pause = (slug: string) => send('POST', `${P}/${slug}/team/pause`, {});
const resume = (slug: string) => send('POST', `${P}/${slug}/team/resume`, {});

/** A project on the console tracker with a runner of its own online: enrolled, then seen at an empty poll. */
async function readyProject(): Promise<{ project: SeededProject; runner: TestRunner }> {
  const project = await seedTrackerProject();
  const runner = await runnerOf(project.slug);
  expect((await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})).status).toBe(204);
  return { project, runner };
}

async function bindingOf(project: SeededProject, id: string | undefined): Promise<unknown> {
  return (await new ChatActionsRepo(env.DB).find(project.slug, id ?? ''))?.binding ?? null;
}

async function silence(runnerId: string): Promise<void> {
  await env.DB.prepare(`UPDATE runners SET last_seen_at = '2026-01-01T00:00:00.000Z' WHERE id = ?1`)
    .bind(runnerId)
    .run();
}

describe('the owner’s command word runs through the buttons’ code', () => {
  it('pauses on «пауза»: the effect, the receipt under the message and the audit rows in one write', async () => {
    const project = await seedTrackerProject();
    const body = await sent(await say(project, 'Пауза'));
    expect(body.commandRefused).toBeUndefined();
    const action = body.action as ChatActionDto;
    expect(isChatActionDto(action)).toBe(true);
    expect(action).toMatchObject({
      kind: 'team.pause',
      state: 'executed',
      messageId: body.message.id,
      authorisedBy: body.message.id,
      matchedWord: 'пауза',
    });
    expect(body.message.action?.id).toBe(action.id);
    expect((await teamOf(project.slug)).paused_at).not.toBeNull();
    expect(await teamAudits(project.slug, 'team.paused')).toBe(1);
    const audits = await auditsOf(action.id);
    expect(audits.map((row) => row.kind)).toEqual(['chat.action-executed']);
    expect(audits[0]?.details).toMatchObject({
      kind: 'team.pause',
      message: body.message.id,
      via: 'word',
      matchedWord: 'пауза',
      job: null,
    });
    // The receipt is listed with the thread's cards.
    const cards = await send('GET', `${P}/${project.slug}/chat/actions`);
    expect(((await cards.json()) as { actions: ChatActionDto[] }).actions.map((row) => row.id)).toContain(
      action.id,
    );
  });

  it('resumes on «продолжай» and English «resume.»', async () => {
    const project = await seedTrackerProject();
    expect((await pause(project.slug)).status).toBe(201);
    const body = await sent(await say(project, 'продолжай'));
    expect(body.action).toMatchObject({ kind: 'team.resume', state: 'executed' });
    expect((await teamOf(project.slug)).paused_at).toBeNull();
    expect((await pause(project.slug)).status).toBe(201);
    expect((await sent(await say(project, 'resume.'))).action).toMatchObject({ kind: 'team.resume' });
  });

  it('starts a run on «запускай» with a runner ready, as the Start button does', async () => {
    const { project } = await readyProject();
    const body = await sent(await say(project, 'запускай'));
    expect(body.action).toMatchObject({ kind: 'run.start', state: 'executed' });
    expect(await bindingOf(project, body.action?.id)).toEqual({ run: null });
    const run = await orchestrationOf(project.slug);
    expect(run.state).toBe('running');
    expect(await teamAudits(project.slug, 'orchestration.started')).toBe(1);
  });

  it('stops a run gracefully on «стоп», binding the run it stopped', async () => {
    const { project } = await readyProject();
    expect((await startRun(project.slug)).status).toBe(201);
    const runId = (await orchestrationOf(project.slug)).runId;
    const body = await sent(await say(project, 'Стоп!'));
    expect(body.action).toMatchObject({ kind: 'run.stop', state: 'executed' });
    expect(await bindingOf(project, body.action?.id)).toEqual({ run: runId });
    // Nothing of the run was running, so the wake ended it at once, as the Stop button does.
    expect((await orchestrationOf(project.slug)).state).toBe('idle');
    expect(await teamAudits(project.slug, 'orchestration.stopping')).toBe(1);
  });

  it('runs a replayed send once and answers the same receipt', async () => {
    const project = await seedTrackerProject();
    const key = newKey().slice(0, 60);
    const first = await sent(await say(project, 'пауза', key));
    const again = await sent(await say(project, 'пауза', key), 200);
    expect(again.message.id).toBe(first.message.id);
    expect(again.action?.id).toBe(first.action?.id);
    expect(await actionRows(project.slug)).toHaveLength(1);
    expect(await teamAudits(project.slug, 'team.paused')).toBe(1);
  });

  it.each([
    'не запускай',
    'поставь на паузу до завтра',
    'запускай команду',
    'пауза?',
    'стоп, паузу не надо',
    '> пауза',
    'start the team',
  ])('runs nothing for %j: an ordinary message for the PM', async (text) => {
    const { project } = await readyProject();
    const body = await sent(await say(project, text));
    expect(body.action).toBeUndefined();
    expect(body.commandRefused).toBeUndefined();
    expect(await actionRows(project.slug)).toEqual([]);
    expect((await teamOf(project.slug)).paused_at).toBeNull();
    expect((await orchestrationOf(project.slug)).state).toBe('idle');
  });
});

describe('two stops at the same instant', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('give one receipt and one audit row; the other is refused `run-stopping`', async () => {
    const { project, runner } = await readyProject();
    expect((await startRun(project.slug)).status).toBe(201);
    // A claimed step keeps the run stopping, so the second request judges a live run too.
    expect((await claim(runner)).job.kind).toBe('orchestrate');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const [a, b] = await Promise.all([say(project, 'стоп'), say(project, 'stop')]);
    const bodies = [await sent(a), await sent(b)];
    vi.useRealTimers();
    expect(bodies.filter((body) => body.action?.state === 'executed')).toHaveLength(1);
    expect(bodies.filter((body) => body.commandRefused?.reason === 'run-stopping')).toHaveLength(1);
    expect((await actionRows(project.slug)).filter((row) => row.state === 'executed')).toHaveLength(1);
    const executed = await env.DB.prepare(
      `SELECT count(*) AS n FROM audit_events WHERE kind = 'chat.action-executed' AND json_extract(details, '$.slug') = ?1`,
    )
      .bind(project.slug)
      .first<{ n: number }>();
    expect(executed?.n).toBe(1);
    expect(await teamAudits(project.slug, 'orchestration.stopping')).toBe(1);
    expect((await orchestrationOf(project.slug)).state).toBe('stopping');
  });
});

describe('a command the team’s state refuses stores the message and says why', () => {
  async function refusedWith(
    project: SeededProject,
    text: string,
    reason: ChatCommandRefusal,
  ): Promise<void> {
    const before = await actionRows(project.slug);
    const body = await sent(await say(project, text));
    expect(body.commandRefused?.reason).toBe(reason);
    expect(body.action).toBeUndefined();
    expect(body.message.body).toBe(text);
    expect(await actionRows(project.slug)).toEqual(before);
  }

  it('not-console-tracker: a project being cut over keeps its buttons', async () => {
    const project = await seedTrackerProject();
    await env.DB.prepare(`UPDATE projects SET tracker = 'cutover' WHERE slug = ?1`).bind(project.slug).run();
    await refusedWith(project, 'пауза', 'not-console-tracker');
    expect((await teamOf(project.slug)).paused_at).toBeNull();
  });

  it('team-paused: no start while paused', async () => {
    const { project } = await readyProject();
    await pause(project.slug);
    await refusedWith(project, 'старт', 'team-paused');
    expect((await orchestrationOf(project.slug)).state).toBe('idle');
  });

  it('run-active: no second start', async () => {
    const { project } = await readyProject();
    await startRun(project.slug);
    await refusedWith(project, 'запускай', 'run-active');
  });

  it('run-stopping: neither a start nor a second stop while the run winds down', async () => {
    const { project, runner } = await readyProject();
    await startRun(project.slug);
    // A claimed step keeps the run alive through the graceful stop.
    expect((await claim(runner)).job.kind).toBe('orchestrate');
    expect((await send('POST', `${P}/${project.slug}/orchestration/stop`, { mode: 'graceful' })).status).toBe(
      200,
    );
    expect((await orchestrationOf(project.slug)).state).toBe('stopping');
    await refusedWith(project, 'стоп', 'run-stopping');
    await refusedWith(project, 'запускай', 'run-stopping');
  });

  it('run-idle: nothing to stop', async () => {
    const project = await seedTrackerProject();
    await refusedWith(project, 'stop', 'run-idle');
  });

  it('team-already-paused and team-not-paused', async () => {
    const project = await seedTrackerProject();
    await refusedWith(project, 'продолжай', 'team-not-paused');
    await pause(project.slug);
    await refusedWith(project, 'пауза', 'team-already-paused');
  });

  it('no-runner: no runner may serve the project', async () => {
    const project = await seedTrackerProject();
    await refusedWith(project, 'запускай', 'no-runner');
    expect((await orchestrationOf(project.slug)).state).toBe('idle');
  });

  it('runner-offline: a runner serves it but is not online now', async () => {
    const { project, runner } = await readyProject();
    await silence(runner.id);
    await refusedWith(project, 'запускай', 'runner-offline');
  });

  it('access-source-hosted: an Actions project on a subscription is never dispatched', async () => {
    const project = await seedTrackerProject();
    await env.DB.prepare(`UPDATE projects SET dispatch = 'actions' WHERE slug = ?1`).bind(project.slug).run();
    await refusedWith(project, 'запускай', 'access-source-hosted');
    expect(
      await env.DB.prepare(`SELECT 1 FROM jobs WHERE project_slug = ?1 AND kind = 'orchestrate'`)
        .bind(project.slug)
        .first(),
    ).toBeNull();
  });

  it('job-exists: Run now’s orchestrator slot holds the key', async () => {
    const { project } = await readyProject();
    await enqueueJob(project.slug, { kind: 'slot-dev' });
    await refusedWith(project, 'запускай', 'job-exists');
    expect((await orchestrationOf(project.slug)).state).toBe('idle');
  });

  it('budget-stop: a budget pause is lifted only by the console’s own confirm', async () => {
    const project = await seedTrackerProject();
    await env.DB.prepare(
      `INSERT INTO team_state (project_slug, paused_at, paused_by, updated_at) VALUES (?1, ?2, 'system:budget', ?2)`,
    )
      .bind(project.slug, new Date().toISOString())
      .run();
    await refusedWith(project, 'продолжай', 'budget-stop');
    expect((await teamOf(project.slug)).paused_by).toBe('system:budget');
  });
});

describe('only the account’s owner runs a command', () => {
  let member: SessionUser;
  let owner: SessionUser;

  beforeAll(async () => {
    member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    owner = await seedSessionUser('owner');
    await seedMembership(OWNER_ACCOUNT_ID, owner.userId, 'owner');
  });

  const body = () => ({ body: 'пауза', clientKey: newKey().slice(0, 60) });

  it('refuses a member, the service identity and a job, writing nothing', async () => {
    const project = await seedTrackerProject();
    const asMember = await sendAsSession(member, 'POST', `${P}/${project.slug}/chat`, body());
    expect(asMember.status).toBe(403);
    const asService = await sendAsService('POST', `${P}/${project.slug}/chat`, body());
    expect(asService.status).toBe(403);
    const turn = await seedChatTurn(project, 'Привет');
    const asJob = await send('POST', `${P}/${project.slug}/chat`, body(), {
      key: null,
      job: { role: 'pm', kind: 'chat', jobId: turn.jobId },
    });
    expect(asJob.status).toBe(403);
    expect((await teamOf(project.slug)).paused_at).toBeNull();
    expect(await actionRows(project.slug)).toEqual([]);
  });

  it('runs a session owner’s word', async () => {
    const project = await seedTrackerProject();
    const response = await sendAsSession(owner, 'POST', `${P}/${project.slug}/chat`, body());
    expect(response.status, await response.clone().text()).toBe(201);
    expect((await teamOf(project.slug)).paused_by).toBe(owner.userId);
  });
});

describe('text the owner did not send runs nothing', () => {
  it('a command word in a task body or in the PM’s reply', async () => {
    const project = await seedTrackerProject();
    await seedItem(project, { title: 'пауза', body: 'пауза' });
    const turn = await seedChatTurn(project, 'Что нового?');
    const reply = await sendAsJob(turn.runner, turn.jobToken, 'POST', `${P}/${project.slug}/chat/replies`, {
      body: 'пауза',
      clientKey: `${turn.jobId}:r1`,
    });
    expect(reply.status, await reply.clone().text()).toBe(201);
    expect((await teamOf(project.slug)).paused_at).toBeNull();
    expect(await actionRows(project.slug)).toEqual([]);
  });

  it('the PM’s proposal after a plain sentence is a card, never a run', async () => {
    const project = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'поставь на паузу до завтра');
    const response = await sendAction(project, turn, pauseCard(turn));
    expect(response.status, await response.clone().text()).toBe(201);
    expect(await response.json()).toMatchObject({ kind: 'team.pause', state: 'proposed', matchedWord: null });
    expect((await teamOf(project.slug)).paused_at).toBeNull();
  });
});

const pauseCard = (turn: ChatTurn): Record<string, unknown> =>
  actionBody(turn, { kind: 'team.pause', target: {}, binding: { pausedAt: null } });
const startCard = (turn: ChatTurn): Record<string, unknown> =>
  actionBody(turn, { kind: 'run.start', target: {}, binding: { run: null } });

async function proposed(
  project: SeededProject,
  turn: ChatTurn,
  body: Record<string, unknown>,
): Promise<ChatActionDto> {
  const response = await sendAction(project, turn, body);
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json()) as ChatActionDto;
}

const tap = (project: SeededProject, id: string) =>
  send('POST', `${P}/${project.slug}/chat/actions/${id}/confirm`, {});
const confirmBy = (project: SeededProject, id: string, body: string) =>
  send('POST', `${P}/${project.slug}/chat`, { body, clientKey: newKey().slice(0, 60), confirms: id });

describe('a PM card runs by the owner’s tap or confirming send', () => {
  it('pauses on a tap, audited `via: tap`', async () => {
    const project = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'поставь на паузу');
    const card = await proposed(project, turn, pauseCard(turn));
    const response = await tap(project, card.id);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({ id: card.id, state: 'executed' });
    expect((await teamOf(project.slug)).paused_at).not.toBeNull();
    const audits = await auditsOf(card.id);
    expect(audits.map((row) => row.kind)).toEqual([
      'chat.action-proposed',
      'chat.action-confirmed',
      'chat.action-executed',
    ]);
    expect(audits[2]?.details).toMatchObject({ via: 'tap', message: turn.messageId, confirmedBy: null });
    // A second tap answers the executed card and runs nothing.
    expect(await (await tap(project, card.id)).json()).toMatchObject({ state: 'executed' });
    expect(await teamAudits(project.slug, 'team.paused')).toBe(1);
  });

  it('starts on «да» naming the card, and on the card’s own word, audited `via: card`', async () => {
    const { project } = await readyProject();
    const turn = await seedChatTurn(project, 'запускай команду');
    const card = await proposed(project, turn, startCard(turn));
    const wrongWord = await confirmBy(project, card.id, 'пауза');
    expect(wrongWord.status).toBe(422);
    expect(await slugOf(wrongWord)).toBe('chat-confirm-word');
    const body = await sent(await confirmBy(project, card.id, 'Да'));
    expect(body.action).toMatchObject({ id: card.id, state: 'executed' });
    expect((await orchestrationOf(project.slug)).state).toBe('running');
    expect((await auditsOf(card.id))[2]?.details).toMatchObject({
      via: 'card',
      confirmedBy: body.message.id,
    });

    const other = await seedTrackerProject();
    const next = await seedChatTurn(other, 'поставь на паузу');
    const pauseIt = await proposed(other, next, pauseCard(next));
    expect((await sent(await confirmBy(other, pauseIt.id, 'пауза'))).action).toMatchObject({
      state: 'executed',
    });
  });

  it('ends a card that saw another state `stale`, running nothing', async () => {
    const project = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'поставь на паузу');
    const card = await proposed(project, turn, pauseCard(turn));
    await pause(project.slug);
    const response = await tap(project, card.id);
    expect(response.status).toBe(409);
    expect(await slugOf(response)).toBe('chat-action-stale');
    expect(await new ChatActionsRepo(env.DB).find(project.slug, card.id)).toMatchObject({ state: 'stale' });
    expect(await teamAudits(project.slug, 'team.paused')).toBe(1);
  });

  it('refuses a tap the team cannot take now, keeping the card open', async () => {
    const project = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'запускай команду');
    const card = await proposed(project, turn, startCard(turn));
    await silence(turn.runner.id);
    const response = await tap(project, card.id);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      type: expect.stringContaining('chat-command-refused') as unknown,
      reason: 'runner-offline',
    });
    expect(await new ChatActionsRepo(env.DB).find(project.slug, card.id)).toMatchObject({
      state: 'proposed',
    });
  });

  it('refuses a proposal that could not run now, or that saw another state', async () => {
    const project = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'продолжай работу');
    const resumeCard = actionBody(turn, {
      kind: 'team.resume',
      target: {},
      binding: { pausedAt: '2026-12-01T00:00:00.000Z' },
    });
    const stale = await sendAction(project, turn, resumeCard);
    expect(stale.status).toBe(409);
    expect(await slugOf(stale)).toBe('chat-action-stale');
    const stopCard = actionBody(turn, { kind: 'run.stop', target: {}, binding: { run: null } });
    const invalid = await sendAction(project, turn, stopCard);
    expect(invalid.status).toBe(422);
    await silence(turn.runner.id);
    const offline = await sendAction(project, turn, startCard(turn));
    expect(offline.status).toBe(409);
    expect(await offline.json()).toMatchObject({ reason: 'runner-offline' });
    expect(await actionRows(project.slug)).toEqual([]);
  });

  it('keeps a hard stop and a waiver out of the PM’s reach: no such kind', async () => {
    const project = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'останови всё сейчас');
    for (const kind of ['run.cancel', 'team.waive']) {
      const response = await sendAction(project, turn, actionBody(turn, { kind, target: {}, binding: {} }));
      expect(response.status).toBe(422);
    }
    expect(await resume(project.slug).then((r) => r.status)).toBe(409);
  });
});

// #1559: a stopped account. The chat's start answers as the button does; a resume lifts the project's own pause only,
// and while the account stays stopped no job is handed out and no step is taken. The chat has no account kind.
describe('on a stopped account', () => {
  afterEach(async () => {
    await resumeAccounts();
  });

  it('refuses «запускай» with `account-stopped`, starting nothing', async () => {
    const { project } = await readyProject();
    await stopAccount(OWNER_ACCOUNT_ID)();
    const body = await sent(await say(project, 'запускай'));
    expect(body.commandRefused).toEqual({ kind: 'run.start', reason: 'account-stopped' });
    expect((await orchestrationOf(project.slug)).runId).toBeNull();
  });

  it('lets «продолжай» lift the project’s pause, but hands out no job and takes no step', async () => {
    const { project, runner } = await readyProject();
    expect((await startRun(project.slug)).status).toBe(201);
    expect((await pause(project.slug)).status).toBe(201);
    const steps = (await stepsOf(project.slug)).length;
    await stopAccount(OWNER_ACCOUNT_ID)();

    const body = await sent(await say(project, 'продолжай'));
    expect(body.action).toMatchObject({
      kind: 'team.resume',
      state: 'executed',
      liftedPause: 'owner',
      liftedWhileAccountStopped: true,
    });
    expect((await teamOf(project.slug)).paused_at).toBeNull();

    expect((await sendAsRunner(runner, 'POST', '/api/v1/runner/jobs/claim', {})).status).toBe(204);
    expect((await stepsOf(project.slug)).length).toBe(steps);
  });

  it('offers no chat kind for the account’s stop or resume', () => {
    expect(CHAT_ACTION_KINDS.filter((kind) => kind.startsWith('account.'))).toEqual([]);
  });
});

// What a resume lifted travels with its receipt (stored with the row), so a reload and a replay word it the same.
describe('what a resume lifted', () => {
  const seedPause = (slug: string, by: string, at = new Date().toISOString()) =>
    env.DB.prepare(
      `INSERT INTO team_state (project_slug, paused_at, paused_by, updated_at) VALUES (?1, ?2, ?3, ?2)
       ON CONFLICT (project_slug) DO UPDATE SET paused_at = ?2, paused_by = ?3, updated_at = ?2`,
    )
      .bind(slug, at, by)
      .run();

  it('names the team’s own pause after failed runs, on the send, a reload and a replay', async () => {
    const project = await seedTrackerProject();
    await seedPause(project.slug, 'system:failure-streak');
    const key = newKey().slice(0, 60);
    const body = await sent(await say(project, 'возобнови', key));
    expect(body.action).toMatchObject({
      kind: 'team.resume',
      state: 'executed',
      liftedPause: 'failure-streak',
    });
    expect(body.action?.liftedWhileAccountStopped).toBeUndefined();
    expect((await teamOf(project.slug)).paused_at).toBeNull();

    const page = await send('GET', `${P}/${project.slug}/chat`);
    const reloaded = (
      (await page.json()) as { messages: { id: string; action?: ChatActionDto }[] }
    ).messages.find((message) => message.id === body.message.id);
    expect(reloaded?.action).toMatchObject({ liftedPause: 'failure-streak' });
    const replay = await sent(await say(project, 'возобнови', key), 200);
    expect(replay.action).toMatchObject({ id: body.action?.id, liftedPause: 'failure-streak' });
  });

  it('names the owner’s own pause', async () => {
    const project = await seedTrackerProject();
    expect((await pause(project.slug)).status).toBe(201);
    const body = await sent(await say(project, 'продолжить'));
    expect(body.action).toMatchObject({ kind: 'team.resume', liftedPause: 'owner' });
  });

  it('stores it on a PM card as it runs, and the card shows it once tapped', async () => {
    const project = await seedTrackerProject();
    const pausedAt = new Date().toISOString();
    // The PM's turn is claimed first: a paused team hands out no job.
    const turn = await seedChatTurn(project, 'продолжай');
    await seedPause(project.slug, 'system:failure-streak', pausedAt);
    const card = await proposed(
      project,
      turn,
      actionBody(turn, { kind: 'team.resume', target: {}, binding: { pausedAt } }),
    );
    expect(card.liftedPause).toBeUndefined();
    const response = await tap(project, card.id);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({ state: 'executed', liftedPause: 'failure-streak' });
  });

  it('ends a resume card stale when the pause changed in between, lifting nothing', async () => {
    const project = await seedTrackerProject();
    const first = new Date(Date.now() - 60_000).toISOString();
    const turn = await seedChatTurn(project, 'продолжай');
    await seedPause(project.slug, 'owner', first);
    const card = await proposed(
      project,
      turn,
      actionBody(turn, { kind: 'team.resume', target: {}, binding: { pausedAt: first } }),
    );
    await seedPause(project.slug, 'system:failure-streak');
    const response = await tap(project, card.id);
    expect(response.status).toBe(409);
    expect(await slugOf(response)).toBe('chat-action-stale');
    expect((await teamOf(project.slug)).paused_by).toBe('system:failure-streak');
  });

  // #1553 slice 3: the PM's job learns the pause from `GET …/orchestration` and binds its card to that instant.
  describe('a resume card bound to the pause the chat job read', () => {
    async function readPause(turn: ChatTurn, slug: string): Promise<OrchestrationDto> {
      const response = await sendAsJob(turn.runner, turn.jobToken, 'GET', `${P}/${slug}/orchestration`);
      expect(response.status, await response.clone().text()).toBe(200);
      const body: unknown = await response.json();
      expect(isOrchestrationDto(body)).toBe(true);
      return body as OrchestrationDto;
    }

    async function proposeResume(
      turn: ChatTurn,
      slug: string,
      pausedAt: string | null,
    ): Promise<ChatActionDto> {
      const response = await sendAsJob(
        turn.runner,
        turn.jobToken,
        'POST',
        `${P}/${slug}/chat/actions`,
        actionBody(turn, { kind: 'team.resume', target: {}, binding: { pausedAt } }),
      );
      expect(response.status, await response.clone().text()).toBe(201);
      return (await response.json()) as ChatActionDto;
    }

    it('lifts that pause once the owner taps', async () => {
      const project = await seedTrackerProject();
      const turn = await seedChatTurn(project, 'продолжай');
      expect((await pause(project.slug)).status).toBe(201);
      const read = await readPause(turn, project.slug);
      // Named as the chat's own status names it: one mapping of `paused_by`.
      const status = await send('GET', `${P}/${project.slug}/chat/status`);
      expect(read.pausedBy).toBe(((await status.json()) as { pausedBy: unknown }).pausedBy);
      expect(read.pausedBy).not.toBeNull();
      expect(read.pausedAt).toBe((await teamOf(project.slug)).paused_at);

      const card = await proposeResume(turn, project.slug, read.pausedAt ?? null);
      expect(card).toMatchObject({ kind: 'team.resume', state: 'proposed' });
      const response = await tap(project, card.id);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toMatchObject({ state: 'executed', liftedPause: 'owner' });
      expect((await teamOf(project.slug)).paused_at).toBeNull();
      expect(await readPause(turn, project.slug)).toMatchObject({ pausedAt: null, pausedBy: null });
    });

    it('ends the card stale and lifts nothing when the pause changed before the tap', async () => {
      const project = await seedTrackerProject();
      const turn = await seedChatTurn(project, 'продолжай');
      await seedPause(project.slug, 'owner', new Date(Date.now() - 60_000).toISOString());
      const read = await readPause(turn, project.slug);
      const card = await proposeResume(turn, project.slug, read.pausedAt ?? null);
      const later = new Date().toISOString();
      await seedPause(project.slug, 'system:failure-streak', later);

      const response = await tap(project, card.id);
      expect(response.status).toBe(409);
      expect(await slugOf(response)).toBe('chat-action-stale');
      expect(await new ChatActionsRepo(env.DB).find(project.slug, card.id)).toMatchObject({ state: 'stale' });
      expect(await teamOf(project.slug)).toEqual({ paused_at: later, paused_by: 'system:failure-streak' });
      expect(await teamAudits(project.slug, 'team.resumed')).toBe(0);
    });
  });

  it('lifts the pause a card was judged against, even when a later read would see another', async () => {
    const project = await seedTrackerProject();
    const bound = new Date(Date.now() - 60_000).toISOString();
    const turn = await seedChatTurn(project, 'продолжай');
    await seedPause(project.slug, 'owner', bound);
    const card = await proposed(
      project,
      turn,
      actionBody(turn, { kind: 'team.resume', target: {}, binding: { pausedAt: bound } }),
    );
    // A second read of the team's run row (as `chatRunStateOf` makes) after the judgement sees a newer pause.
    const original = TeamStateRepo.prototype.orchestrationOf;
    let reads = 0;
    vi.spyOn(TeamStateRepo.prototype, 'orchestrationOf').mockImplementation(async function (
      this: TeamStateRepo,
      slug,
    ) {
      reads += 1;
      if (reads === 2) {
        await seedPause(project.slug, 'system:failure-streak');
      }
      return original.call(this, slug);
    });
    try {
      const response = await tap(project, card.id);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await response.json()).toMatchObject({ state: 'executed', liftedPause: 'owner' });
    } finally {
      vi.restoreAllMocks();
    }
    expect(await teamAudits(project.slug, 'team.resumed')).toBe(1);
  });

  it('answers a word `pause-changed` and lifts nothing when the pause changed before the write', async () => {
    const project = await seedTrackerProject();
    await seedPause(project.slug, 'owner', new Date(Date.now() - 60_000).toISOString());
    const later = new Date().toISOString();
    const original = TeamStateRepo.prototype.resume;
    vi.spyOn(TeamStateRepo.prototype, 'resume').mockImplementationOnce(async function (
      this: TeamStateRepo,
      ...args
    ) {
      await seedPause(project.slug, 'system:failure-streak', later);
      return original.apply(this, args);
    });
    try {
      const body = await sent(await say(project, 'продолжай'));
      expect(body.commandRefused).toEqual({ kind: 'team.resume', reason: 'pause-changed' });
      expect(body.action).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
    }
    expect(await teamOf(project.slug)).toEqual({ paused_at: later, paused_by: 'system:failure-streak' });
    expect(await teamAudits(project.slug, 'team.resumed')).toBe(0);
    expect(await actionRows(project.slug)).toEqual([]);
  });

  it('of two pauses sent together, one runs with one receipt and one audit row', async () => {
    const project = await seedTrackerProject();
    const [a, b] = await Promise.all([say(project, 'пауза'), say(project, 'приостанови')]);
    const bodies = [await sent(a), await sent(b)];
    expect(bodies.filter((body) => body.action?.state === 'executed')).toHaveLength(1);
    expect(bodies.filter((body) => body.commandRefused?.reason === 'team-already-paused')).toHaveLength(1);
    expect(await teamAudits(project.slug, 'team.paused')).toBe(1);
    expect((await actionRows(project.slug)).filter((row) => row.state === 'executed')).toHaveLength(1);
  });
});
