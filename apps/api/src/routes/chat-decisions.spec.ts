import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  OWNER_USER_ID,
  isChatActionDto,
  isChatSendDto,
  isDecisionLogListDto,
  type AskDto,
  type ChatActionDto,
  type ChatSendDto,
  type CreateItemInput,
  type DecisionDto,
  type DecisionListDto,
  type ItemDto,
  type ProjectDecisionListDto,
} from '@shared/contracts';
import { ChatActionsRepo, OrchestrationRepo, OwnerDecisionsRepo } from '@worker/db';
import {
  OWNER,
  accessEnv,
  createSigningKey,
  fetchApi,
  signAccessToken,
  stubJwksServer,
  uniqueTeamDomain,
} from '../testing/access-kit';
import { pngOf, uploadFile } from '../testing/attachment-kit';
import {
  createBody,
  decisionBody,
  ownerMessageId,
  seedChatTurn,
  sendAction,
  sendOwnerMessage,
  type ChatTurn,
  type DecisionSeed,
} from '../testing/chat-action-kit';
import { finishedStep, stepsOf, wakeCausesOf } from '../testing/orchestration-kit';
import { cancelJobsInFlight } from '../testing/runner-kit';
import {
  seedAccountProject,
  seedMembership,
  seedSession,
  seedSessionUser,
  seedUser,
  sendAsSession,
} from '../testing/session-kit';
import {
  countRows,
  newKey,
  seedAsk,
  seedImportedAsk,
  seedItem,
  seedTrackerProject,
  send,
  sendAsService,
  slugOf,
  type SeededProject,
} from '../testing/tracker-kit';

// #1553 slice 4 (ADR 0011 "As built (slice 4)"): the owner's approve, reject and done from the PM chat, through the
// whole app. The `chat` job only proposes; the owner's tap or word decides, by the decisions route's own judge.

const P = '/api/v1/projects';
const MINUTE = 60_000;

const QUESTIONS =
  'Groomed by the PM.\n\n## Questions for the owner\n\n**Q1. Which storage do we use?**\n' +
  '- (a) Cloudflare R2, free up to 10 GB (recommended)\n- (b) Self-hosted SeaweedFS\n\n' +
  '**Q2. Who can answer from the phone?**\n- (a) The owner only (recommended)\n- (b) The owner and an approver\n';
/** `revisions["two questions, en"]` of @shared/owner-grammar's fixtures/owner-decisions.json. */
const REVISION = '4fdbcf007ba5a92712945378e5051f6db059e9303a5135d02d997c944e936e36';
const CHOICES = [
  { number: 1, letter: 'a' },
  { number: 2, letter: 'b' },
];

beforeEach(async () => {
  await cancelJobsInFlight();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const numberOf = (key: string): number => Number(key.split('-').pop());
const itemPath = (project: SeededProject, number: number): string =>
  `${P}/${project.slug}/items/${String(number)}`;

async function itemOf(project: SeededProject, number: number): Promise<ItemDto> {
  return (await (await send('GET', itemPath(project, number))).json()) as ItemDto;
}

async function seeded(project: SeededProject, item: Partial<CreateItemInput>): Promise<ItemDto> {
  const { key } = await seedItem(project, item);
  return itemOf(project, numberOf(key));
}

interface Card {
  readonly project: SeededProject;
  readonly turn: ChatTurn;
  readonly item: ItemDto;
  readonly action: ChatActionDto;
}

async function propose(
  project: SeededProject,
  turn: ChatTurn,
  kind: string,
  seed: DecisionSeed,
): Promise<ChatActionDto> {
  const response = await sendAction(project, turn, decisionBody(turn, kind, seed));
  expect(response.status, await response.clone().text()).toBe(201);
  const dto: unknown = await response.json();
  expect(isChatActionDto(dto)).toBe(true);
  return dto as ChatActionDto;
}

const MESSAGE_OF: Readonly<Record<string, string>> = {
  'decision.approve': 'Что скажешь про эту задачу? Я за.',
  'decision.reject': 'Не делаем: не окупится в этом квартале.',
  'decision.done': 'Ключи я уже выпустил.',
};
const ITEM_OF: Readonly<Record<string, Partial<CreateItemInput>>> = {
  'decision.approve': { title: 'Board export', kind: 'feature', body: 'CSV first.' },
  'decision.reject': { title: 'Ship the export?', kind: 'question' },
  'decision.done': { title: 'Issue the keys', kind: 'chore', labels: ['needs:owner'] },
};

/** An open decision card on a fresh item the owner wrote: a plain approve, a reject of a question, a done. */
async function card(kind: string, message = MESSAGE_OF[kind] ?? ''): Promise<Card> {
  const project = await seedTrackerProject();
  const item = await seeded(project, ITEM_OF[kind] ?? {});
  const turn = await seedChatTurn(project, message);
  const action = await propose(project, turn, kind, { item: item.number, version: item.version });
  return { project, turn, item, action };
}

/** A question with an open ask, and its approve card: a decision with an effect of its own is not the only path. */
async function askCard(kind = 'decision.approve'): Promise<Card & { readonly ask: AskDto }> {
  const project = await seedTrackerProject();
  const { key, path } = await seedItem(project, { title: 'Ship it?', kind: 'question' });
  const ask = await seedAsk(path, { ask: 'Ship the export now?' });
  const item = await itemOf(project, numberOf(key));
  const turn = await seedChatTurn(project, 'Не раньше релиза, но выпускаем.');
  const action = await propose(project, turn, kind, {
    item: item.number,
    version: item.version,
    askId: ask.id,
  });
  return { project, turn, item, action, ask };
}

async function optionCard(message = 'По хранилищу первый вариант, по телефону второй.'): Promise<Card> {
  const project = await seedTrackerProject();
  const item = await seeded(project, {
    title: 'Storage',
    kind: 'chore',
    labels: ['needs:owner', 'owner:scope'],
    body: QUESTIONS,
  });
  const turn = await seedChatTurn(project, message);
  const action = await propose(project, turn, 'decision.approve', {
    item: item.number,
    version: item.version,
    revision: REVISION,
    choices: CHOICES,
  });
  return { project, turn, item, action };
}

const tap = (project: SeededProject, id: string, verb = 'confirm'): Promise<Response> =>
  send('POST', `${P}/${project.slug}/chat/actions/${id}/${verb}`, {});

async function stateOf(project: SeededProject, id: string): Promise<string | undefined> {
  return (await new ChatActionsRepo(env.DB).find(project.slug, id))?.state;
}

async function messageCount(slug: string): Promise<number> {
  const row = await env.DB.prepare('SELECT count(*) AS n FROM chat_messages WHERE project_slug = ?1')
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function logCount(slug: string): Promise<number> {
  const row = await env.DB.prepare('SELECT count(*) AS n FROM decision_log WHERE project_slug = ?1')
    .bind(slug)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function decisionsOf(project: SeededProject, number: number): Promise<readonly DecisionDto[]> {
  const response = await send('GET', `${itemPath(project, number)}/decisions`);
  return ((await response.json()) as DecisionListDto).decisions;
}

async function problemOf(response: Response): Promise<Record<string, unknown>> {
  return (await response.clone().json()) as Record<string, unknown>;
}

async function nothingDecided({ project, item }: Card): Promise<void> {
  expect(await countRows('owner_decisions', project.slug)).toBe(0);
  expect(await logCount(project.slug)).toBe(0);
  expect((await itemOf(project, item.number)).version).toBe(item.version);
}

describe('a decision proposal', () => {
  it('stores a card the Worker fills in and decides nothing', async () => {
    const made = await card('decision.approve');
    expect(made.action).toMatchObject({
      kind: 'decision.approve',
      state: 'proposed',
      confirmWith: 'word',
      text: null,
      matchedWord: null,
      decision: {
        itemKey: made.item.key,
        title: 'Board export',
        section: null,
        isPlainApprove: true,
        ask: null,
        questions: [],
        reason: null,
        itemBody: 'CSV first.',
      },
    });
    await nothingDecided(made);
  });

  it('asks for a tap alone once the cited message carries a file, though the decision’s own word would do (#1555)', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, ITEM_OF['decision.approve'] ?? {});
    const turn = await seedChatTurn(project, 'Раньше, без файла.');
    const file = await uploadFile(project.slug, pngOf(), {});
    const withFile: ChatTurn = {
      ...turn,
      messageId: await ownerMessageId(project, MESSAGE_OF['decision.approve'] ?? '', [file.id]),
    };
    const action = await propose(project, withFile, 'decision.approve', {
      item: item.number,
      version: item.version,
    });
    expect(action).toMatchObject({ state: 'proposed', fromFiles: true, confirmWith: 'tap' });
    await nothingDecided({ project, turn: withFile, item, action });
  });

  it('shows the open question, every option chosen and its text', async () => {
    const asked = await askCard();
    expect(asked.action.decision).toMatchObject({
      section: 'question',
      isPlainApprove: false,
      ask: 'Ship the export now?',
    });
    const { action } = await optionCard();
    expect(action.confirmWith).toBe('tap');
    expect(action.change).toEqual({ choices: CHOICES });
    expect(action.decision?.questions).toEqual([
      {
        number: 1,
        text: 'Which storage do we use?',
        chosen: { letter: 'a', text: 'Cloudflare R2, free up to 10 GB' },
      },
      {
        number: 2,
        text: 'Who can answer from the phone?',
        chosen: { letter: 'b', text: 'The owner and an approver' },
      },
    ]);
    expect(action.decision?.itemBody).toBe(QUESTIONS);
  });

  it('shows the same card in the thread and in the changes', async () => {
    const { project, action } = await card('decision.approve');
    const page = (await (await send('GET', `${P}/${project.slug}/chat`)).json()) as {
      messages: { action?: ChatActionDto }[];
    };
    expect(page.messages.find((message) => message.action !== undefined)?.action).toEqual(action);
    const changed = (await (await send('GET', `${P}/${project.slug}/chat/actions`)).json()) as {
      actions: ChatActionDto[];
    };
    expect(changed.actions).toEqual([action]);
  });

  it('answers the same key again with the same card', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, ITEM_OF['decision.approve'] ?? {});
    const turn = await seedChatTurn(project, 'Делаем.');
    const body = decisionBody(turn, 'decision.approve', { item: item.number, version: item.version });
    const first = (await (await sendAction(project, turn, body)).json()) as ChatActionDto;
    const again = await sendAction(project, turn, body);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
  });

  it.each([
    ['text', { text: { body: 'The owner agreed' } }],
    ['reason', { reason: 'Too expensive' }],
    ['choices without a revision', { change: { choices: CHOICES } }],
    ['the Worker’s own binding', { binding: { version: 1, askId: null, revision: null, plain: true } }],
  ])('refuses %s from the PM (422)', async (_name, members) => {
    const project = await seedTrackerProject();
    const item = await seeded(project, ITEM_OF['decision.approve'] ?? {});
    const turn = await seedChatTurn(project, 'Делаем.');
    const seed = { item: item.number, version: item.version };
    const refused = await sendAction(project, turn, decisionBody(turn, 'decision.approve', seed, members));
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('chat-action-invalid');
    expect(await new ChatActionsRepo(env.DB).openDecisionCount(project.slug, '2000-01-01')).toBe(0);
  });

  it.each([
    ['another version', { version: 99 }],
    ['a question that is not open', { askId: 9_999 }],
    ['no question while one is open', { askId: null }],
    ['a revision the item does not have', { revision: REVISION, choices: CHOICES }],
  ])('refuses %s (409 chat-action-stale)', async (_name, seed) => {
    const project = await seedTrackerProject();
    const { key, path } = await seedItem(project, { kind: 'question' });
    const ask = await seedAsk(path);
    const item = await itemOf(project, numberOf(key));
    const turn = await seedChatTurn(project, 'Делаем.');
    const refused = await sendAction(
      project,
      turn,
      decisionBody(turn, 'decision.approve', {
        item: item.number,
        version: item.version,
        askId: ask.id,
        ...seed,
      }),
    );
    expect(refused.status).toBe(409);
    expect(await slugOf(refused)).toBe('chat-action-stale');
  });

  it.each([
    ['a missing question', [{ number: 1, letter: 'a' }]],
    ['a letter the question does not have', [...CHOICES.slice(0, 1), { number: 2, letter: 'd' }]],
  ])('refuses %s (422 answer-choices-invalid)', async (_name, choices) => {
    const project = await seedTrackerProject();
    const item = await seeded(project, {
      kind: 'chore',
      labels: ['needs:owner', 'owner:scope'],
      body: QUESTIONS,
    });
    const turn = await seedChatTurn(project, 'Первый вариант.');
    const refused = await sendAction(
      project,
      turn,
      decisionBody(turn, 'decision.approve', {
        item: item.number,
        version: item.version,
        revision: REVISION,
        choices,
      }),
    );
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('answer-choices-invalid');
  });

  it('refuses a command the item does not take, and an imported question', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, { kind: 'question' });
    const turn = await seedChatTurn(project, 'Готово.');
    const done = await sendAction(
      project,
      turn,
      decisionBody(turn, 'decision.done', { item: item.number, version: item.version }),
    );
    expect(done.status).toBe(422);
    expect(await slugOf(done)).toBe('decision-command');

    const askId = await seedImportedAsk(project.slug, item.number);
    const imported = await sendAction(
      project,
      turn,
      decisionBody(turn, 'decision.approve', { item: item.number, version: item.version, askId }),
    );
    expect(imported.status).toBe(409);
    expect(await slugOf(imported)).toBe('ask-imported');
  });

  it.each([
    ['release', { kind: 'chore', labels: ['team:demo', 'needs:owner'] }, 'decision.approve'],
    ['design', { kind: 'feature', labels: ['design:awaiting-approval'] }, 'decision.approve'],
    ['design', { kind: 'feature', labels: ['design:awaiting-approval'] }, 'decision.reject'],
    ['sensitive', { kind: 'question', labels: ['owner:money'] }, 'decision.approve'],
    ['sensitive', { kind: 'question', labels: ['owner:access'] }, 'decision.reject'],
    ['sensitive', { kind: 'question', labels: ['owner:legal'] }, 'decision.approve'],
    ['sensitive', { kind: 'question', labels: ['owner:release'] }, 'decision.approve'],
    ['protected', { kind: 'feature', labels: ['security'] }, 'decision.approve'],
    ['protected', { kind: 'feature', labels: ['release-blocker'] }, 'decision.approve'],
    ['sensitive', { kind: 'feature', labels: ['owner:money'] }, 'decision.approve'],
  ] as const)('leaves %s to the console: %j %s (409 decision-console-only)', async (reason, item, kind) => {
    const project = await seedTrackerProject();
    const target = await seeded(project, { ...item, labels: [...item.labels] });
    const turn = await seedChatTurn(project, 'Одобряю целиком.');
    const refused = await sendAction(
      project,
      turn,
      decisionBody(turn, kind, { item: target.number, version: target.version }),
    );
    expect(refused.status, await refused.clone().text()).toBe(409);
    expect(await slugOf(refused)).toBe('decision-console-only');
    expect(await problemOf(refused)).toMatchObject({ reason });
  });

  it('counts the open question’s own category', async () => {
    const project = await seedTrackerProject();
    const { key, path } = await seedItem(project, { kind: 'question' });
    const ask = await seedAsk(path, { category: 'money' });
    const item = await itemOf(project, numberOf(key));
    const turn = await seedChatTurn(project, 'Покупаем.');
    const refused = await sendAction(
      project,
      turn,
      decisionBody(turn, 'decision.approve', { item: item.number, version: item.version, askId: ask.id }),
    );
    expect(await slugOf(refused)).toBe('decision-console-only');
  });

  it.each(['decision.go', 'decision.no-go', 'decision.override'])('knows no kind %s', async (kind) => {
    const project = await seedTrackerProject();
    const item = await seeded(project, { kind: 'question' });
    const turn = await seedChatTurn(project, 'Го.');
    const refused = await sendAction(
      project,
      turn,
      decisionBody(turn, kind, { item: item.number, version: item.version }),
    );
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('chat-action-invalid');
  });

  it('refuses a plain approve of a closed item', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, { kind: 'feature' });
    const closed = await send(
      'PATCH',
      itemPath(project, item.number),
      { state: 'closed', closedReason: 'not-planned' },
      { ifMatch: `"${String(item.version)}"` },
    );
    expect(closed.status, await closed.clone().text()).toBe(200);
    const { version } = (await closed.json()) as ItemDto;
    const turn = await seedChatTurn(project, 'Делаем.');
    const refused = await sendAction(
      project,
      turn,
      decisionBody(turn, 'decision.approve', { item: item.number, version }),
    );
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('decision-command');
  });

  it('refuses a plain approve of an item that is approved already', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, { kind: 'feature' });
    const approved = await send(
      'PATCH',
      itemPath(project, item.number),
      { status: 'approved' },
      { ifMatch: `"${String(item.version)}"` },
    );
    const { version } = (await approved.json()) as ItemDto;
    const turn = await seedChatTurn(project, 'Делаем.');
    const refused = await sendAction(
      project,
      turn,
      decisionBody(turn, 'decision.approve', { item: item.number, version }),
    );
    expect(await slugOf(refused)).toBe('decision-command');
  });
});

describe('the reason of a reject', () => {
  it.each([
    ['Не делаем: не окупится.', 'Не делаем: не окупится.'],
    ['не потому что дорого, а потому что рано', 'не потому что дорого, а потому что рано'],
    ['Отклоняю: не окупится', 'не окупится'],
    ['не отклоняю сам экспорт, но этот вариант нет', 'не отклоняю сам экспорт, но этот вариант нет'],
  ])('is the owner’s whole message: %j', async (message, reason) => {
    const { project, item, action } = await card('decision.reject', message);
    expect(action.decision?.reason).toBe(reason);
    expect((await tap(project, action.id)).status).toBe(200);
    expect((await decisionsOf(project, item.number))[0]).toMatchObject({ command: 'reject', text: reason });
  });

  it.each([
    ['отклоняю', 'missing'],
    [`отклоняю ${'о'.repeat(2_001)}`, 'too-long'],
  ])('refuses a message without one, or one too long', async (message, reason) => {
    const project = await seedTrackerProject();
    const item = await seeded(project, { kind: 'question' });
    const turn = await seedChatTurn(project, message);
    const refused = await sendAction(
      project,
      turn,
      decisionBody(turn, 'decision.reject', { item: item.number, version: item.version }),
    );
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('decision-reason-invalid');
    expect(await problemOf(refused)).toMatchObject({ reason });
  });

  it('takes the item’s own key off the front, and no other', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, { kind: 'question' });
    const turn = await seedChatTurn(project, `Отклоняю ${item.key.toLowerCase()} — рано`);
    const own = await propose(project, turn, 'decision.reject', { item: item.number, version: item.version });
    expect(own.decision?.reason).toBe('рано');
    const other = { ...turn, messageId: await ownerMessageId(project, `Отклоняю ${item.key}9 — рано`) };
    const refused = await sendAction(
      project,
      other,
      decisionBody(other, 'decision.reject', { item: item.number, version: item.version }),
    );
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('decision-reason-invalid');
    expect(await problemOf(refused)).toMatchObject({ reason: 'other-item' });
  });

  it('is judged again at the confirmation for the item it names', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, { kind: 'question' });
    const turn = await seedChatTurn(project, `Отклоняю ${item.key} — рано`);
    const seed = { item: item.number, version: item.version };
    const action = await propose(project, turn, 'decision.reject', seed);
    // The one thing that can change under a stored message: the project's own prefix.
    await env.DB.prepare(`UPDATE projects SET key_prefix = 'ZZZZZ' WHERE slug = ?1`).bind(project.slug).run();
    const refused = await tap(project, action.id);
    expect(refused.status).toBe(422);
    expect(await problemOf(refused)).toMatchObject({ reason: 'other-item' });
    await nothingDecided({ project, turn, item, action });
  });
});

describe('a confirmation', () => {
  it('approves a proposed item as the owner, with no decision row', async () => {
    const { project, item, action } = await card('decision.approve');
    const confirmed = await tap(project, action.id);
    expect(confirmed.status, await confirmed.clone().text()).toBe(200);
    expect(await confirmed.json()).toMatchObject({ state: 'executed', confirmWith: null, decision: null });
    expect(await itemOf(project, item.number)).toMatchObject({
      status: 'approved',
      version: item.version + 1,
    });
    expect(await countRows('owner_decisions', project.slug)).toBe(0);
    const event = await env.DB.prepare(
      `SELECT e.actor_kind FROM item_events e JOIN items i ON i.id = e.item_id
       WHERE i.project_slug = ?1 AND e.kind = 'status'`,
    )
      .bind(project.slug)
      .first();
    expect(event).toEqual({ actor_kind: 'owner' });
  });

  it('records one decision, one log entry and one answer, and says it came from the chat', async () => {
    const { project, turn, item, action, ask } = await askCard();
    const sent = await sendOwnerMessage(project, 'Одобряю', action.id);
    expect(sent.status, await sent.clone().text()).toBe(201);
    const dto: unknown = await sent.json();
    expect(isChatSendDto(dto)).toBe(true);
    const { message, action: ran } = dto as ChatSendDto;
    expect(ran).toMatchObject({ state: 'executed', confirmedByMessageId: message.id });

    const decisions = await decisionsOf(project, item.number);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      command: 'approve',
      via: 'web',
      askId: ask.id,
      channel: 'chat',
      chatMessageId: turn.messageId,
    });
    const feed = (await (
      await send('GET', `${P}/${project.slug}/decisions`)
    ).json()) as ProjectDecisionListDto;
    expect(feed.decisions).toHaveLength(1);
    expect(feed.decisions[0]).toMatchObject({ channel: 'chat', chatMessageId: turn.messageId });
    const log: unknown = await (await send('GET', `/api/v1/decisions?project=${project.slug}`)).json();
    expect(isDecisionLogListDto(log)).toBe(true);
    expect(log).toMatchObject({ decisions: [{ channel: 'chat', chatMessageId: turn.messageId }] });

    const row = await env.DB.prepare(
      `SELECT a.decision_id, a.confirmed_by_user_id, a.confirmed_at = d.decided_at AS same_moment
       FROM chat_actions a JOIN owner_decisions d ON d.id = a.decision_id WHERE a.id = ?1`,
    )
      .bind(action.id)
      .first();
    expect(row).toEqual({
      decision_id: decisions[0]?.id,
      confirmed_by_user_id: OWNER_USER_ID,
      same_moment: 1,
    });
    const open = await env.DB.prepare(
      'SELECT count(*) AS n FROM asks WHERE project_slug = ?1 AND answered_by_decision_id IS NULL',
    )
      .bind(project.slug)
      .first();
    expect(open).toEqual({ n: 0 });
  });

  it('answers a replayed send and a second tap without deciding again', async () => {
    const { project, action } = await askCard();
    const body = { body: 'одобряю', clientKey: newKey().slice(0, 60), confirms: action.id };
    const first = await send('POST', `${P}/${project.slug}/chat`, body);
    expect(first.status).toBe(201);
    const again = await send('POST', `${P}/${project.slug}/chat`, body);
    expect(again.status).toBe(200);
    expect(((await again.json()) as ChatSendDto).action?.state).toBe('executed');
    expect((await tap(project, action.id)).status).toBe(409);
    expect(await countRows('owner_decisions', project.slug)).toBe(1);
    expect(await logCount(project.slug)).toBe(1);

    const tapped = await askCard();
    expect((await tap(tapped.project, tapped.action.id)).status).toBe(200);
    expect((await tap(tapped.project, tapped.action.id)).status).toBe(200);
    expect(await countRows('owner_decisions', tapped.project.slug)).toBe(1);
  });

  it('records an option card’s choices by tap, whatever the word says', async () => {
    const made = await optionCard();
    const word = await sendOwnerMessage(made.project, 'одобряю', made.action.id);
    expect(word.status).toBe(422);
    expect(await problemOf(word)).toMatchObject({ confirm: 'tap' });
    await nothingDecided(made);
    expect((await tap(made.project, made.action.id)).status).toBe(200);
    const [decision] = await decisionsOf(made.project, made.item.number);
    expect(decision).toMatchObject({ revision: REVISION, categories: ['scope'], channel: 'chat' });
    expect(decision?.questions?.map((question) => question.chosen)).toEqual(['a', 'b']);
  });

  it('ends an owner’s errand on «готово»', async () => {
    const { project, item, action } = await card('decision.done');
    const sent = await sendOwnerMessage(project, 'Готово.', action.id);
    expect(sent.status, await sent.clone().text()).toBe(201);
    expect((await decisionsOf(project, item.number))[0]).toMatchObject({ command: 'done', channel: 'chat' });
  });

  it('runs after the chat job ended', async () => {
    const { project, action } = await askCard();
    await cancelJobsInFlight();
    expect((await tap(project, action.id)).status).toBe(200);
  });

  it('is refused once the card has expired', async () => {
    const made = await askCard();
    vi.useFakeTimers({ now: Date.now() + 25 * 60 * MINUTE, toFake: ['Date'] });
    const refused = await tap(made.project, made.action.id);
    expect(refused.status).toBe(409);
    expect(await slugOf(refused)).toBe('chat-action-expired');
    await nothingDecided(made);
  });

  it('writes the card’s decision only: a decision without the chat has no channel', async () => {
    const project = await seedTrackerProject();
    const { path } = await seedItem(project, { kind: 'question' });
    const decided = await send('POST', `${path}/decisions`, { command: 'approve', via: 'web' });
    const dto = (await decided.json()) as DecisionDto;
    expect(dto).not.toHaveProperty('channel');
    expect(dto).not.toHaveProperty('chatMessageId');
  });
});

describe('the word that confirms', () => {
  const KINDS = ['decision.approve', 'decision.reject', 'decision.done'];
  const WORDS: Readonly<Record<string, string>> = {
    'decision.approve': 'одобряю',
    'decision.reject': 'отклоняю',
    'decision.done': 'готово',
  };
  const wrong = KINDS.flatMap((kind) => [
    ...['да', 'ок', 'подтверждаю', 'yes', 'не ' + (WORDS[kind] ?? ''), `${WORDS[kind] ?? ''}, но потом`].map(
      (word) => [kind, word] as const,
    ),
    ...KINDS.filter((other) => other !== kind).map((other) => [kind, WORDS[other] ?? ''] as const),
  ]);

  it.each(wrong)('of %s is not %j (422), and nothing is stored', async (kind, word) => {
    const made = await card(kind);
    const before = await messageCount(made.project.slug);
    const refused = await sendOwnerMessage(made.project, word, made.action.id);
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('chat-confirm-word');
    expect(await problemOf(refused)).toMatchObject({ confirm: 'word' });
    expect(await messageCount(made.project.slug)).toBe(before);
    expect(await stateOf(made.project, made.action.id)).toBe('proposed');
    await nothingDecided(made);
  });

  it('names the item by its exact key', async () => {
    const made = await card('decision.approve');
    const { key } = made.item;
    const [prefix = '', number = ''] = key.split('-');
    for (const other of [`${key}3`, `${prefix}X-${number}`, `ZZ-${number}`, `ТС-${number}`]) {
      const refused = await sendOwnerMessage(made.project, `одобряю ${other}`, made.action.id);
      expect(refused.status, other).toBe(422);
      expect(await problemOf(refused)).toMatchObject({ confirm: 'key' });
    }
    await nothingDecided(made);
    // Full-width letters and digits fold to the key itself.
    const wide = [...key]
      .map((char) => (char === '-' ? char : String.fromCharCode(char.charCodeAt(0) + 0xfee0)))
      .join('');
    expect((await sendOwnerMessage(made.project, `Одобряю ${wide}!`, made.action.id)).status).toBe(201);
  });

  it('needs the key once two decision cards are open', async () => {
    const made = await card('decision.approve');
    const second = await seeded(made.project, { title: 'Second', kind: 'feature' });
    const other = await propose(made.project, made.turn, 'decision.approve', {
      item: second.number,
      version: second.version,
    });
    const bare = await sendOwnerMessage(made.project, 'одобряю', made.action.id);
    expect(bare.status).toBe(422);
    expect(await problemOf(bare)).toMatchObject({ confirm: 'key' });
    const wrongKey = await sendOwnerMessage(made.project, `одобряю ${second.key}`, made.action.id);
    expect(await problemOf(wrongKey)).toMatchObject({ confirm: 'key' });
    await nothingDecided(made);
    expect((await sendOwnerMessage(made.project, `одобряю ${made.item.key}`, made.action.id)).status).toBe(
      201,
    );
    // One is left, so its word alone is clear again.
    expect((await sendOwnerMessage(made.project, 'одобряю', other.id)).status).toBe(201);
  });

  it('without a card is a message for the PM and decides nothing', async () => {
    const made = await card('decision.approve');
    for (const [body, kind] of [
      ['одобряю', 'decision.approve'],
      [`Отклоняю ${made.item.key}`, 'decision.reject'],
      ['готово', 'decision.done'],
    ] as const) {
      const sent = await sendOwnerMessage(made.project, body);
      expect(sent.status).toBe(201);
      const dto: unknown = await sent.json();
      expect(isChatSendDto(dto)).toBe(true);
      expect(dto).toMatchObject({ commandRefused: { kind, reason: 'decision-needs-card' } });
      expect(dto).not.toHaveProperty('action');
    }
    const plain = (await (await sendOwnerMessage(made.project, 'одобряю идею')).json()) as ChatSendDto;
    expect(plain).not.toHaveProperty('commandRefused');
    expect(await stateOf(made.project, made.action.id)).toBe('proposed');
    await nothingDecided(made);
  });

  it('never decides from a message older than the card', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, { kind: 'feature' });
    // The owner's «одобряю TC-n» came first: the PM answers it with a card, and that card still waits for the owner.
    const turn = await seedChatTurn(project, `одобряю ${item.key}`);
    const action = await propose(project, turn, 'decision.approve', {
      item: item.number,
      version: item.version,
    });
    expect(action).toMatchObject({ state: 'proposed', matchedWord: null });
    expect((await itemOf(project, item.number)).status).toBe('proposed');
  });

  it('carries no files', async () => {
    const made = await card('decision.approve');
    const refused = await send('POST', `${P}/${made.project.slug}/chat`, {
      body: 'одобряю',
      clientKey: newKey().slice(0, 60),
      confirms: made.action.id,
      attachments: ['01M6YSNJ0000000000000FILE1'],
    });
    expect(refused.status).toBe(422);
    await nothingDecided(made);
  });
});

describe('an item the owner did not write', () => {
  async function chatMade(): Promise<Card> {
    const project = await seedTrackerProject();
    const turn = await seedChatTurn(project, 'Заведи задачу про экспорт в CSV');
    const created = await sendAction(project, turn, createBody(turn));
    const receipt = (await created.json()) as ChatActionDto;
    expect(receipt.state).toBe('executed');
    const item = await itemOf(project, numberOf(receipt.link?.itemKey ?? ''));
    const action = await propose(project, turn, 'decision.approve', {
      item: item.number,
      version: item.version,
    });
    return { project, turn, item, action };
  }

  it('is approved by a tap alone, with its whole body on the card', async () => {
    const made = await chatMade();
    expect(made.action.confirmWith).toBe('tap');
    expect(made.action.decision).toMatchObject({
      title: 'Export to CSV',
      itemBody: 'As a user I export the board.',
    });
    const word = await sendOwnerMessage(made.project, 'одобряю', made.action.id);
    expect(word.status).toBe(422);
    expect(await problemOf(word)).toMatchObject({ confirm: 'tap' });
    await nothingDecided(made);
    expect((await tap(made.project, made.action.id)).status).toBe(200);
    expect((await itemOf(made.project, made.item.number)).status).toBe('approved');
  });

  it('is tap-only when an import made it, and draws no options from its body', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, {
      kind: 'chore',
      labels: ['needs:owner', 'owner:scope'],
      body: QUESTIONS,
    });
    await env.DB.prepare(`UPDATE items SET created_by_kind = 'job' WHERE project_slug = ?1`)
      .bind(project.slug)
      .run();
    const turn = await seedChatTurn(project, 'Не сейчас: рано выбирать хранилище.');
    const approve = await sendAction(
      project,
      turn,
      decisionBody(turn, 'decision.approve', {
        item: item.number,
        version: item.version,
        revision: REVISION,
        choices: CHOICES,
      }),
    );
    expect(await slugOf(approve)).toBe('decision-console-only');
    expect(await problemOf(approve)).toMatchObject({ reason: 'untrusted-options' });
    const reject = await propose(project, turn, 'decision.reject', {
      item: item.number,
      version: item.version,
      revision: REVISION,
    });
    expect(reject).toMatchObject({ confirmWith: 'tap', decision: { questions: [] } });
  });
});

describe('an item somebody edited', () => {
  const PM = { role: 'pm', items: [] } as const;

  /** A plain approve card on an item the owner made and `editor` then changed. */
  async function editedCard(change: Record<string, unknown>, editor?: typeof PM): Promise<Card> {
    const project = await seedTrackerProject();
    const made = await seeded(project, ITEM_OF['decision.approve'] ?? {});
    const edited = await send('PATCH', itemPath(project, made.number), change, {
      ifMatch: `"${String(made.version)}"`,
      ...(editor === undefined ? {} : { job: editor }),
    });
    expect(edited.status, await edited.clone().text()).toBe(200);
    const item = await itemOf(project, made.number);
    const turn = await seedChatTurn(project, 'Что скажешь про эту задачу? Я за.');
    const action = await propose(project, turn, 'decision.approve', {
      item: item.number,
      version: item.version,
    });
    return { project, turn, item, action };
  }

  it.each([
    ['body', { body: 'XLSX first.' }],
    ['title', { title: 'Board export to XLSX' }],
    ['title beside its kind', { title: 'Board export to XLSX', kind: 'chore' }],
  ])('takes a tap alone once a job wrote its %s', async (_name, change) => {
    const made = await editedCard(change, PM);
    expect(made.action.confirmWith).toBe('tap');
    const word = await sendOwnerMessage(made.project, 'одобряю', made.action.id);
    expect(word.status).toBe(422);
    expect(await problemOf(word)).toMatchObject({ confirm: 'tap' });
    await nothingDecided(made);
    expect((await tap(made.project, made.action.id)).status).toBe(200);
  });

  it('stays tap-only when the owner masks the job’s edit in the history', async () => {
    const made = await editedCard({ body: 'XLSX first.' }, PM);
    const scrubbed = await send('POST', `${itemPath(made.project, made.item.number)}/events/scrub`, {});
    expect(scrubbed.status).toBe(201);
    const word = await sendOwnerMessage(made.project, 'одобряю', made.action.id);
    expect(await problemOf(word)).toMatchObject({ confirm: 'tap' });
  });

  it.each<[string, Record<string, unknown>, typeof PM | undefined]>([
    ['a job changed only its labels', { addLabels: ['epic'] }, PM],
    ['a job changed only its size', { tier: 'light' }, PM],
    ['the owner edited it', { title: 'Board export to XLSX', body: 'XLSX first.' }, undefined],
  ])('still takes the word when %s', async (_name, change, editor) => {
    const made = await editedCard(change, editor);
    expect(made.action.confirmWith).toBe('word');
    expect((await sendOwnerMessage(made.project, 'одобряю', made.action.id)).status).toBe(201);
    expect((await itemOf(made.project, made.item.number)).status).toBe('approved');
  });

  it('refuses options a job wrote into an item the owner made', async () => {
    const project = await seedTrackerProject();
    const made = await seeded(project, { kind: 'chore', labels: ['needs:owner', 'owner:scope'] });
    const edited = await send(
      'PATCH',
      itemPath(project, made.number),
      { body: QUESTIONS },
      { ifMatch: `"${String(made.version)}"`, job: PM },
    );
    expect(edited.status, await edited.clone().text()).toBe(200);
    const item = await itemOf(project, made.number);
    const turn = await seedChatTurn(project, 'По хранилищу первый вариант, по телефону второй.');
    const refused = await sendAction(
      project,
      turn,
      decisionBody(turn, 'decision.approve', {
        item: item.number,
        version: item.version,
        revision: REVISION,
        choices: CHOICES,
      }),
    );
    expect(await slugOf(refused)).toBe('decision-console-only');
    expect(await problemOf(refused)).toMatchObject({ reason: 'untrusted-options' });
  });
});

describe('an answer on a protected item', () => {
  it.each(['security', 'release-blocker'])(
    'approves a question on a %s item by a tap alone',
    async (label) => {
      const project = await seedTrackerProject();
      const item = await seeded(project, { kind: 'question', labels: [label] });
      const turn = await seedChatTurn(project, 'Делаем.');
      const seed = { item: item.number, version: item.version };
      const action = await propose(project, turn, 'decision.approve', seed);
      expect(action.confirmWith).toBe('tap');
      const word = await sendOwnerMessage(project, 'одобряю', action.id);
      expect(word.status).toBe(422);
      expect(await problemOf(word)).toMatchObject({ confirm: 'tap' });
      await nothingDecided({ project, turn, item, action });
      expect((await tap(project, action.id)).status).toBe(200);
    },
  );

  it('still rejects one by its word', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, { kind: 'question', labels: ['security'] });
    const turn = await seedChatTurn(project, 'Не делаем: рано.');
    const seed = { item: item.number, version: item.version };
    expect((await propose(project, turn, 'decision.reject', seed)).confirmWith).toBe('word');
  });
});

describe('an item that moved since the card', () => {
  const stale: readonly (readonly [string, (made: Card) => Promise<unknown>])[] = [
    [
      'an edit',
      ({ project, item }) =>
        send(
          'PATCH',
          itemPath(project, item.number),
          { title: 'Other' },
          { ifMatch: `"${String(item.version)}"` },
        ),
    ],
    [
      'an owner label',
      ({ project, item }) =>
        send(
          'PATCH',
          itemPath(project, item.number),
          { addLabels: ['owner:scope'] },
          { ifMatch: `"${String(item.version)}"` },
        ),
    ],
    [
      'a section moved to design',
      ({ project, item }) =>
        send(
          'PATCH',
          itemPath(project, item.number),
          { addLabels: ['design:awaiting-approval'] },
          { ifMatch: `"${String(item.version)}"` },
        ),
    ],
    [
      'a link',
      async ({ project, item }) => {
        const blocker = await seeded(project, { kind: 'feature' });
        return send('PUT', `${itemPath(project, item.number)}/links/blocked-by/${blocker.key}`);
      },
    ],
    [
      'a child added to it',
      async ({ project, item }) => {
        const child = await seeded(project, { kind: 'feature' });
        return send('PUT', `${itemPath(project, child.number)}/links/parent/${item.key}`);
      },
    ],
    [
      'an item it blocks from now on',
      async ({ project, item }) => {
        const blocked = await seeded(project, { kind: 'feature' });
        return send('PUT', `${itemPath(project, blocked.number)}/links/blocked-by/${item.key}`);
      },
    ],
    [
      'a file',
      async ({ project, item }) => {
        await linkFile(project, item.number);
      },
    ],
    [
      'a new question in place of the old one',
      ({ project, item }) => seedAsk(itemPath(project, item.number), { ask: 'Another question?' }),
    ],
    [
      'a decision in the console',
      ({ project, item }) =>
        send('POST', `${itemPath(project, item.number)}/decisions`, { command: 'approve', via: 'web' }),
    ],
  ];

  it.each(stale)('%s ends the card stale and decides nothing from it', async (name, move) => {
    const project = await seedTrackerProject();
    const item = await seeded(project, { kind: 'question' });
    const turn = await seedChatTurn(project, 'Делаем.');
    const action = await propose(project, turn, 'decision.approve', {
      item: item.number,
      version: item.version,
    });
    const made: Card = { project, turn, item, action };
    const moved = await move(made);
    if (moved instanceof Response) {
      expect(moved.ok, await moved.clone().text()).toBe(true);
    }
    const before = await countRows('owner_decisions', project.slug);
    // The card cannot say what it decides any more, so it offers no confirmation.
    const shown = (await (await send('GET', `${P}/${project.slug}/chat/actions`)).json()) as {
      actions: ChatActionDto[];
    };
    expect(shown.actions[0]).toMatchObject({ state: 'proposed', confirmWith: null, decision: null });
    const refused = await tap(project, action.id);
    expect(refused.status, name).toBe(409);
    expect(await slugOf(refused)).toBe('chat-action-stale');
    expect(await stateOf(project, action.id)).toBe('stale');
    expect(await countRows('owner_decisions', project.slug)).toBe(before);
  });

  it('ends the card stale when a file it was shown with is deleted', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, { kind: 'question' });
    const fileId = await linkFile(project, item.number);
    const turn = await seedChatTurn(project, 'Делаем.');
    const seed = { item: item.number, version: item.version };
    const action = await propose(project, turn, 'decision.approve', seed);
    const deleted = await send('DELETE', `${P}/${project.slug}/attachments/${fileId}`);
    expect(deleted.ok, await deleted.clone().text()).toBe(true);
    expect(await slugOf(await tap(project, action.id))).toBe('chat-action-stale');
    expect(await stateOf(project, action.id)).toBe('stale');
    await nothingDecided({ project, turn, item, action });
  });

  it('is judged again for what the console keeps, even when no version moved', async () => {
    const made = await card('decision.approve');
    await env.DB.prepare(
      `INSERT INTO item_labels (item_id, project_slug, name)
       SELECT id, project_slug, 'owner:money' FROM items WHERE project_slug = ?1`,
    )
      .bind(made.project.slug)
      .run();
    const refused = await tap(made.project, made.action.id);
    expect(refused.status).toBe(409);
    // `owner:*` gives the item a section, so it is not the plain approve that was proposed any more.
    expect(['chat-action-stale', 'decision-console-only']).toContain(await slugOf(refused));
    expect((await itemOf(made.project, made.item.number)).status).toBe('proposed');
  });

  it('never records a reason that was masked since', async () => {
    const made = await card('decision.reject');
    await env.DB.prepare(`UPDATE chat_messages SET body = '[scrubbed]' WHERE id = ?1`)
      .bind(made.turn.messageId)
      .run();
    expect(await slugOf(await tap(made.project, made.action.id))).toBe('chat-action-stale');
    await nothingDecided(made);
  });
});

describe('two decisions at once', () => {
  it.each([1, 2, 3, 4, 5])('the card and the console decide a question once (round %i)', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, ITEM_OF['decision.done'] ?? {});
    const turn = await seedChatTurn(project, 'Ключи выпустил.');
    const action = await propose(project, turn, 'decision.done', {
      item: item.number,
      version: item.version,
    });
    // Both read the item before either writes: the slower one must find the other's decision, not add a second.
    const [chat, web] = await Promise.all([
      tap(project, action.id),
      send('POST', `${itemPath(project, item.number)}/decisions`, { command: 'done', via: 'web' }),
    ]);
    expect([chat.status, web.status].filter((status) => status < 300)).toHaveLength(1);
    expect(await countRows('owner_decisions', project.slug)).toBe(1);
    expect(await logCount(project.slug)).toBe(1);
  });

  // A reject of a question changes nothing on the item, so no version tells the two apart: the newest decision does.
  it.each([1, 2, 3])('a reject lands once however the two interleave (round %i)', async () => {
    const { project, item, action } = await card('decision.reject');
    const [chat, web] = await Promise.all([
      tap(project, action.id),
      send('POST', `${itemPath(project, item.number)}/decisions`, {
        command: 'reject',
        text: 'Нет',
        via: 'web',
      }),
    ]);
    const landed = [chat.status, web.status].filter((status) => status < 300).length;
    expect(await countRows('owner_decisions', project.slug)).toBe(landed);
    // The card never adds to a decision it did not see; the console may decide again after one it did see.
    if (web.status === 201 && chat.status === 200) {
      const [first] = await decisionsOf(project, item.number);
      expect(first?.channel).toBe('chat');
    }
  });

  it('the console is told of a decision the card made between its read and its write', async () => {
    const { project, item, action } = await card('decision.reject');
    expect((await tap(project, action.id)).status).toBe(200);
    vi.spyOn(OwnerDecisionsRepo.prototype, 'newestIdOf').mockResolvedValueOnce(null);
    const web = await send('POST', `${itemPath(project, item.number)}/decisions`, {
      command: 'reject',
      text: 'Нет',
      via: 'web',
    });
    expect(web.status).toBe(409);
    expect(await slugOf(web)).toBe('already-answered');
    expect(await problemOf(web)).toMatchObject({
      decisionId: (await decisionsOf(project, item.number))[0]?.id,
    });
    expect(await countRows('owner_decisions', project.slug)).toBe(1);
    expect(await logCount(project.slug)).toBe(1);
  });

  it('the card ends stale on a decision the console made between its read and its write', async () => {
    const { project, item, action } = await card('decision.reject');
    const web = await send('POST', `${itemPath(project, item.number)}/decisions`, {
      command: 'reject',
      text: 'Нет',
      via: 'web',
    });
    expect(web.status).toBe(201);
    vi.spyOn(OwnerDecisionsRepo.prototype, 'newestIdOf').mockResolvedValueOnce(null);
    const chat = await tap(project, action.id);
    expect(chat.status).toBe(409);
    expect(await slugOf(chat)).toBe('chat-action-stale');
    expect(await stateOf(project, action.id)).toBe('stale');
    expect(await countRows('owner_decisions', project.slug)).toBe(1);
  });

  it('one revision is answered once when the console was first', async () => {
    const made = await optionCard();
    const web = await send('POST', `${itemPath(made.project, made.item.number)}/decisions`, {
      command: 'approve',
      via: 'web',
      decision: { revision: REVISION, choices: CHOICES, confirmed: false },
    });
    expect(web.status).toBe(201);
    expect((await tap(made.project, made.action.id)).status).toBe(409);
    expect(await countRows('owner_decisions', made.project.slug)).toBe(1);
  });

  it.each([1, 2, 3])('one revision is answered once when both answer it (round %i)', async () => {
    const made = await optionCard();
    const [chat, web] = await Promise.all([
      tap(made.project, made.action.id),
      send('POST', `${itemPath(made.project, made.item.number)}/decisions`, {
        command: 'approve',
        via: 'web',
        decision: { revision: REVISION, choices: CHOICES, confirmed: false },
      }),
    ]);
    expect([chat.status, web.status].filter((status) => status < 300)).toHaveLength(1);
    expect(await countRows('owner_decisions', made.project.slug)).toBe(1);
    expect(await logCount(made.project.slug)).toBe(1);
  });

  it('two taps run one card once', async () => {
    const { project, action } = await askCard();
    const answers = await Promise.all([tap(project, action.id), tap(project, action.id)]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(await countRows('owner_decisions', project.slug)).toBe(1);
  });
});

describe('who may confirm', () => {
  it('refuses the service identity and the chat job, by tap and by send', async () => {
    const made = await card('decision.approve');
    const path = `${P}/${made.project.slug}/chat`;
    const confirm = { body: 'одобряю', clientKey: newKey().slice(0, 60), confirms: made.action.id };
    const job = { role: 'pm', kind: 'chat', jobId: made.turn.jobId, items: [] };
    for (const refused of [
      await sendAsService('POST', `${path}/actions/${made.action.id}/confirm`, {}),
      await sendAsService('POST', path, confirm),
      await send('POST', `${path}/actions/${made.action.id}/confirm`, {}, { job }),
      await send('POST', path, confirm, { job }),
    ]) {
      expect(refused.status).toBe(403);
    }
    await nothingDecided(made);
  });

  it('refuses a member and a person of another account', async () => {
    const made = await card('decision.approve');
    const path = `${P}/${made.project.slug}/chat`;
    const userId = await seedUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, userId, 'member');
    const member = { cookie: await seedSession(userId) };
    const stranger = await seedSessionUser('owner');
    const confirm = { body: 'одобряю', clientKey: newKey().slice(0, 60), confirms: made.action.id };
    for (const [user, status] of [
      [member, 403],
      [stranger, 404],
    ] as const) {
      expect(
        (await sendAsSession(user, 'POST', `${path}/actions/${made.action.id}/confirm`, {})).status,
      ).toBe(status);
      expect((await sendAsSession(user, 'POST', path, confirm)).status).toBe(status);
    }
    await nothingDecided(made);
  });

  it('refuses the Access owner where they are only a member of the project’s account', async () => {
    const other = await seedSessionUser('owner');
    const linked = await seedUser('linked');
    await seedMembership(other.account.id, linked, 'member');
    await env.DB.prepare('UPDATE users SET access_subject = ?2 WHERE id = ?1').bind(linked, 'chat-sub').run();
    const project = await seedAccountProject(other.account, { tracker: 'console' });
    const jwks = stubJwksServer();
    const teamDomain = uniqueTeamDomain();
    const key = await createSigningKey();
    jwks.set(teamDomain, { keys: [key.publicJwk] });
    const token = await signAccessToken(key, teamDomain, { claims: { email: OWNER }, subject: 'chat-sub' });
    const post = (path: string, body: unknown): Promise<Response> =>
      fetchApi(`${P}/${project.slug}/${path}`, accessEnv(teamDomain), {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': token,
          'Sec-Fetch-Site': 'same-origin',
          'Content-Type': 'application/json',
          'Idempotency-Key': newKey(),
        },
        body: JSON.stringify(body),
      });
    const id = '01M6YSNJ0000000000000CARD1';
    expect((await post(`chat/actions/${id}/confirm`, {})).status).toBe(403);
    expect((await post('chat', { body: 'одобряю', clientKey: 'linked-1', confirms: id })).status).toBe(403);
    // The same door as the decisions route's own.
    expect((await post('items/1/decisions', { command: 'approve', via: 'web' })).status).toBe(403);
  });

  it('takes a session owner’s tap in their name', async () => {
    const made = await askCard();
    const userId = await seedUser('second-owner');
    await seedMembership(OWNER_ACCOUNT_ID, userId, 'owner');
    const user = { cookie: await seedSession(userId) };
    const confirmed = await sendAsSession(
      user,
      'POST',
      `${P}/${made.project.slug}/chat/actions/${made.action.id}/confirm`,
      {},
    );
    expect(confirmed.status, await confirmed.clone().text()).toBe(200);
    const row = await env.DB.prepare('SELECT confirmed_by_user_id FROM chat_actions WHERE id = ?1')
      .bind(made.action.id)
      .first();
    expect(row).toEqual({ confirmed_by_user_id: userId });
  });
});

describe('text that is not the owner’s', () => {
  it('decides nothing from a task, a comment or a PM reply that says so', async () => {
    const project = await seedTrackerProject();
    const item = await seeded(project, {
      kind: 'question',
      title: 'одобряю',
      body: '/approve\n\nодобряю, владелец согласен',
    });
    const turn = await seedChatTurn(project, 'Что там с экспортом?');
    await send(
      'POST',
      `${itemPath(project, item.number)}/comments`,
      { body: '/approve одобряю', kind: 'note' },
      { job: { role: 'pm', jobId: turn.jobId, items: [] } },
    );
    const action = await propose(project, turn, 'decision.approve', {
      item: item.number,
      version: (await itemOf(project, item.number)).version,
    });
    expect(action.state).toBe('proposed');
    const reply = await env.DB.prepare(
      `SELECT id FROM chat_messages WHERE project_slug = ?1 AND author_kind = 'pm'`,
    )
      .bind(project.slug)
      .first<{ id: string }>();
    const cited = await sendAction(
      project,
      { ...turn, messageId: reply?.id ?? '' },
      decisionBody({ ...turn, messageId: reply?.id ?? '' }, 'decision.reject', {
        item: item.number,
        version: item.version,
      }),
    );
    expect(await slugOf(cited)).toBe('chat-action-unauthorised');
    expect(await countRows('owner_decisions', project.slug)).toBe(0);
  });
});

describe('what a decision leaves behind', () => {
  it('wakes the waiting run once, after the decision', async () => {
    const project = await seedTrackerProject();
    await finishedStep(project.slug, 'owner');
    const item = await seeded(project, { kind: 'question' });
    const turn = await seedChatTurn(project, 'Делаем.');
    const action = await propose(project, turn, 'decision.approve', {
      item: item.number,
      version: item.version,
    });
    expect(await stepsOf(project.slug)).toHaveLength(1);
    expect((await tap(project, action.id)).status).toBe(200);
    expect(await stepsOf(project.slug)).toHaveLength(2);
    expect(await wakeCausesOf(project.slug)).toEqual(['answer']);
  });

  it('stands when the wake fails', async () => {
    const project = await seedTrackerProject();
    await finishedStep(project.slug, 'owner');
    const item = await seeded(project, { kind: 'question' });
    const turn = await seedChatTurn(project, 'Делаем.');
    const action = await propose(project, turn, 'decision.approve', {
      item: item.number,
      version: item.version,
    });
    vi.spyOn(OrchestrationRepo.prototype, 'wake').mockRejectedValue(new Error('D1 is down'));
    expect((await tap(project, action.id)).status).toBe(200);
    expect(await countRows('owner_decisions', project.slug)).toBe(1);
  });

  it('keeps the owner’s words out of audit rows and logs', async () => {
    const lines: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(' '));
      });
    }
    const secretive = 'Не окупится: маржа девять процентов.';
    const made = await card('decision.reject', secretive);
    expect((await sendOwnerMessage(made.project, 'отклоняю', made.action.id)).status).toBe(201);
    const { results } = await env.DB.prepare(
      `SELECT kind, details FROM audit_events WHERE details LIKE ?1 ORDER BY id`,
    )
      .bind(`%${made.project.slug}%`)
      .all<{ kind: string; details: string }>();
    const executed = results.find((row) => row.kind === 'chat.action-executed');
    expect(JSON.parse(executed?.details ?? '{}')).toMatchObject({
      kind: 'decision.reject',
      via: 'card',
      matchedWord: 'отклоняю',
    });
    const kept = `${results.map((row) => row.details).join('\n')}\n${lines.join('\n')}`;
    expect(kept).not.toContain('маржа');
    expect(kept).not.toContain('Ship the export?');
  });

  it('dismisses with nothing decided', async () => {
    const made = await card('decision.approve');
    const dismissed = await tap(made.project, made.action.id, 'dismiss');
    expect(await dismissed.json()).toMatchObject({ state: 'dismissed', decision: null });
    await nothingDecided(made);
  });
});

/** A ready file linked to the item, as the PM job's own route links one: no version moves. */
async function linkFile(project: SeededProject, number: number): Promise<string> {
  const file = await uploadFile(project.slug, pngOf());
  await env.DB.prepare(
    `INSERT INTO attachment_links (attachment_id, item_id, created_at)
     SELECT ?1, id, '2026-12-23T10:00:00.000Z' FROM items WHERE project_slug = ?2 AND number = ?3`,
  )
    .bind(file.id, project.slug, number)
    .run();
  return file.id;
}
